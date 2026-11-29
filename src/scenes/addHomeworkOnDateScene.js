const logger = require('../utils/logger');
const { Scenes } = require('telegraf');
const { Homework } = require('../models');
const scheduleService = require('../services/scheduleService');
const { getMoscowNow, getMoscowToday, getCalendarDayOfWeek, parseCalendarDate } = require('../utils/moscowTime');
const { formatDate, getDayName, toISODate } = require('../utils/dateUtils');
const { dismissKeyboard } = require('../utils/navigation');
const { homeworkCancelKeyboard, backToMenuKeyboard, sanitizeButtonText } = require('../utils/keyboards');
const { getRecentLessonRows, buildQuickPickLabel } = require('../utils/recentLessons');
const { getTagContext } = require('../utils/scheduleUtils');
const { buildAudienceTag, isSubgroupOnlyChoice, isVisibleWithScope } = require('../utils/audience');
const { isMultiprofileEnabled } = require('../utils/settings');
const { subjectsMatch } = require('../utils/subjectNormalizer');
const {
  fetchExistingHomework,
  formatExistingHomeworkText,
  existingHomeworkKeyboard,
  replaceHomeworkConditional,
  handleChoiceCallback
} = require('../utils/homeworkWrite');

/**
 * Опции аудитории для записи (D4 + P2 scope): при отсутствии профиля — null
 * (старое поведение, findBySubjectNormalized без фильтра; при выключенном флаге
 * фильтр тоже не применяется). Scope пробрасываем для классового фильтра в all.
 * @param {object} ctx - Telegraf context
 * @returns {Promise<object|null>}
 */
async function resolveAudienceOpts(ctx) {
  try {
    const { getUserProfile } = require('../utils/userProfile');
    const p = await getUserProfile(ctx.from && ctx.from.id);
    if (!p || !p.classId) return null;
    return {
      classId: p.classId,
      trackId: p.trackId || null,
      subgroupId: p.subgroupId || null,
      scope: p.scope || 'own'
    };
  } catch (_e) {
    return null;
  }
}

/**
 * Доступ к уроку для записи ДЗ (P0): при включённом мультипрофиле урок обязан
 * быть виден профилю, а без профиля — отказ (fail closed), чтобы поддельный
 * callback не писал чужой аудитории.
 * @param {object} ctx - Telegraf context
 * @param {object} schedule - строка Schedule
 * @returns {Promise<{ok: boolean, enabled: boolean, profile: object|null}>}
 */
async function checkScheduleAccess(ctx, schedule) {
  // Fail-closed: ошибка чтения флага не должна открывать доступ.
  let enabled = true;
  try {
    enabled = await isMultiprofileEnabled();
  } catch (_e) {
    enabled = true;
  }
  if (!enabled) return { ok: true, enabled, profile: null };
  const profile = await resolveAudienceOpts(ctx);
  const ok = !!profile && isVisibleWithScope(schedule, profile, enabled);
  return { ok, enabled, profile };
}

/**
 * Дата в окне пикера: завтра .. сегодня+14 московских календарных дней.
 * Сравниваем локальные полудни (parseCalendarDate/getMoscowToday), чтобы
 * host-TZ не сдвигал границу.
 * @param {Date} date - локальный полдень календарной даты
 * @param {Date} [now=new Date()] - «сейчас» для московской сегодняшней даты
 * @returns {boolean}
 */
/**
 * Дата в календарном окне: сегодня+startOffsetDays .. сегодня+endOffsetDays
 * включительно. Сравниваем локальные полудни, чтобы host-TZ не сдвигал границу.
 * @param {Date} date - локальный полдень календарной даты
 * @param {number} startOffsetDays
 * @param {number} endOffsetDays
 * @param {Date} [now=new Date()] - «сейчас» для московской сегодняшней даты
 * @returns {boolean}
 */
function isDateWithinWindow(date, startOffsetDays, endOffsetDays, now = new Date()) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return false;
  const today = getMoscowToday(now);
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() + startOffsetDays, 12, 0, 0, 0);
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate() + endOffsetDays, 12, 0, 0, 0);
  return date.getTime() >= start.getTime() && date.getTime() <= end.getTime();
}

/**
 * Дата в окне обычного пикера: завтра .. сегодня+14.
 * @param {Date} date - локальный полдень календарной даты
 * @param {Date} [now=new Date()] - «сейчас» для московской сегодняшней даты
 * @returns {boolean}
 */
function isDateWithinPickerWindow(date, now = new Date()) {
  return isDateWithinWindow(date, 1, 14, now);
}

/**
 * Дата в окне deep-link пресета: сегодня .. сегодня+14 включительно
 * (сегодня валиден: ссылки есть в week-view).
 * @param {Date} date - локальный полдень календарной даты
 * @param {Date} [now=new Date()] - «сейчас» для московской сегодняшней даты
 * @returns {boolean}
 */
function isDateWithinPresetWindow(date, now = new Date()) {
  return isDateWithinWindow(date, 0, 14, now);
}

/**
 * Ошибка deep-link пресета: ссылка устарела/урок недоступен → выйти в меню.
 * @param {object} ctx
 * @returns {Promise<void>}
 */
async function rejectPresetLink(ctx) {
  await ctx.reply('❌ Ссылка устарела или урок недоступен. Откройте расписание заново.', {
    reply_markup: backToMenuKeyboard.reply_markup
  });
  return ctx.scene.leave();
}

/**
 * Инфраструктурная ошибка пресета (БД/доступ): это не «ссылка устарела».
 * @param {object} ctx
 * @returns {Promise<void>}
 */
async function replyPresetUnavailable(ctx) {
  await ctx.reply('❌ Не удалось открыть урок. Попробуйте позже.', {
    reply_markup: backToMenuKeyboard.reply_markup
  });
  return ctx.scene.leave();
}

/**
 * Запуск сцены с готовым пресетом из deep-link: без выбора предмета/даты.
 * Валидирует id/дату/окно/будний день/доступ, затем идёт общим путём
 * proceedWithScheduleDate (текст ДЗ или клавиатура существующих записей).
 * @param {object} ctx
 * @param {{scheduleId: number|string, isoDate: string}} preset
 * @returns {Promise<void>}
 */
async function startPresetHomework(ctx, preset) {
  let rejected = false;
  const reject = async () => {
    if (rejected) return;
    rejected = true;
    return rejectPresetLink(ctx);
  };
  try {
    const scheduleId = Number(preset && preset.scheduleId);
    const isoDate = preset && preset.isoDate;
    if (!Number.isSafeInteger(scheduleId) || scheduleId <= 0 || typeof isoDate !== 'string') return reject();
    let date;
    try {
      date = parseCalendarDate(isoDate);
    } catch (_dateErr) {
      return reject();
    }
    if (!isDateWithinPresetWindow(date)) return reject();
    let schedule;
    try {
      schedule = await scheduleService.findById(scheduleId);
    } catch (error) {
      logger.error('addHomeworkOnDate preset lookup', logger.safeError(error));
      return replyPresetUnavailable(ctx);
    }
    if (!schedule) return reject();
    // Пресет обязан указывать на этот же будний день, иначе ДЗ не покажется.
    if (getCalendarDayOfWeek(date) !== schedule.dayOfWeek) return reject();
    let access;
    try {
      access = await checkScheduleAccess(ctx, schedule);
    } catch (error) {
      logger.error('addHomeworkOnDate preset access', logger.safeError(error));
      return replyPresetUnavailable(ctx);
    }
    if (!access.ok) return reject();
    await proceedWithScheduleDate(ctx, schedule, date);
  } catch (error) {
    logger.error('addHomeworkOnDate preset', logger.safeError(error));
    return replyPresetUnavailable(ctx);
  }
}

/**
 * Если в wizard.state лежит пресет — обработать его ровно один раз.
 * @param {object} ctx
 * @returns {Promise<boolean>} true если пресет был обработан
 */
async function consumePreset(ctx) {
  const preset = ctx.wizard && ctx.wizard.state && ctx.wizard.state.preset;
  if (!preset) return false;
  delete ctx.wizard.state.preset;
  await startPresetHomework(ctx, preset);
  return true;
}

/**
 * Короткое название дня недели для клавиатуры дат
 * @param {number} dayOfWeek 0=Пн ... 6=Вс
 * @returns {string}
 */
function getShortDayName(dayOfWeek) {
  const short = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  return short[dayOfWeek] || '';
}

/**
 * Сгенерировать клавиатуру дат на 14 дней вперёд для предмета
 * Показывает только даты где есть урок (начиная с завтра), без серых кнопок.
 * В scope all при >1 варианте на дату — кнопка уточнения (P2 disambiguation).
 * @param {Array} schedules - все Schedule по предмету (отфильтрованные по subjectsMatch)
 * @param {Date} baseDate - базовый Date (12:00) московской сегодняшней даты
 * @param {boolean} [isAll=false] - scope all: даты с несколькими вариантами ведут на уточнение
 * @returns {Array<Array<{text:string,callback_data:string}>>|null} null если нет дат с уроком
 */
function buildDateKeyboard(schedules, baseDate, isAll = false) {
  const buttons = [];

  for (let i = 1; i <= 14; i++) {
    const d = new Date(baseDate);
    d.setDate(baseDate.getDate() + i);

    // d — календарная дата: день её собственных Y-M-D
    const dayOfWeek = getCalendarDayOfWeek(d);
    const matching = schedules.filter((s) => s.dayOfWeek === dayOfWeek).sort((a, b) => a.lessonNumber - b.lessonNumber);

    if (matching.length === 0) continue;

    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const isoDate = toISODate(d);
    const label = `${getShortDayName(dayOfWeek)} ${dd}.${mm}`;

    if (isAll && matching.length > 1) {
      buttons.push({
        text: `${label} · ${matching.length} вар.`,
        callback_data: `hw_variants:${isoDate}`
      });
    } else {
      buttons.push({
        text: label,
        callback_data: `hw_date:${isoDate}:${matching[0].id}`
      });
    }
  }

  if (buttons.length === 0) return null;

  const keyboard = [];
  for (let i = 0; i < buttons.length; i += 3) {
    keyboard.push(buttons.slice(i, i + 3));
  }
  keyboard.push(...homeworkCancelKeyboard.reply_markup.inline_keyboard);

  return keyboard;
}

/**
 * Карта дат пикера: isoDate → scheduleIds всех вариантов этого дня (те же 14 дней,
 * что в buildDateKeyboard). По ней hw_date проверяет, что пришёл вариант из
 * показанного пикера, а не поддельный scheduleId.
 * @param {Array} schedules - все Schedule по предмету
 * @param {Date} baseDate - базовый Date (12:00) московской сегодняшней даты
 * @returns {Object<string, Array<number>>}
 */
function buildDateScheduleMap(schedules, baseDate) {
  const map = {};
  for (let i = 1; i <= 14; i++) {
    const d = new Date(baseDate);
    d.setDate(baseDate.getDate() + i);

    // d — календарная дата: день её собственных Y-M-D
    const dayOfWeek = getCalendarDayOfWeek(d);
    const matching = (schedules || [])
      .filter((s) => s.dayOfWeek === dayOfWeek)
      .sort((a, b) => a.lessonNumber - b.lessonNumber);

    if (matching.length === 0) continue;

    const isoDate = toISODate(d);
    map[isoDate] = matching.map((s) => s.id);
  }
  return map;
}

/**
 * Человекочитаемая метка даты для пикера вариантов (F12): «Ср, 07.10», не ISO.
 * @param {string} isoDate - YYYY-MM-DD
 * @returns {string}
 */
function humanDateLabel(isoDate) {
  try {
    const [y, m, d] = String(isoDate).split('-').map(Number);
    const dt = new Date(y, m - 1, d, 12, 0, 0, 0);
    const dd = String(dt.getDate()).padStart(2, '0');
    const mm = String(dt.getMonth() + 1).padStart(2, '0');
    return `${getShortDayName(getCalendarDayOfWeek(dt))}, ${dd}.${mm}`;
  } catch (_e) {
    return String(isoDate);
  }
}

/**
 * Общая точка: schedule + date выбраны → проверка существующих (P2 §13.1).
 * @param {object} ctx
 * @param {object} schedule
 * @param {Date} date
 */
async function proceedWithScheduleDate(ctx, schedule, date) {
  ctx.wizard.state.scheduleId = schedule.id;
  ctx.wizard.state.date = date;
  ctx.wizard.state.selectedSchedule = schedule;
  // Defensive: привязка к предмету выбранного урока, а не к тому, что остался в state.
  ctx.wizard.state.subjectName = schedule.subjectName;

  const dateStr = toISODate(date);
  let rows;
  try {
    rows = await fetchExistingHomework(schedule.id, dateStr, ctx.from && ctx.from.id);
  } catch (e) {
    // Ошибка чтения — не «нет записей»: не показываем ложное «можно писать».
    logger.error('fetchExistingHomework', e.message || e);
    await ctx.reply('❌ Не удалось проверить существующие записи. Попробуйте позже.', {
      reply_markup: {
        inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
      }
    });
    return ctx.scene.leave();
  }
  if (!rows || rows.length === 0) {
    ctx.wizard.state.pendingMode = 'add';
    // date — календарная: день её собственных Y-M-D
    const dayOfWeek = getCalendarDayOfWeek(date);
    await ctx.reply(
      `📝 Теперь введите текст домашнего задания для ${schedule.subjectName} на ${getDayName(dayOfWeek)}, ${formatDate(date)} (${schedule.lessonNumber} урок):`,
      homeworkCancelKeyboard
    );
    return ctx.wizard.next();
  }
  const last = rows[rows.length - 1];
  ctx.wizard.state.pendingMode = null;
  ctx.wizard.state.seenLastId = last.id;
  ctx.wizard.state.seenUpdatedAt = last.updatedAt;
  const text = await formatExistingHomeworkText({ subjectName: schedule.subjectName, date, rows });
  await ctx.reply(text, { reply_markup: existingHomeworkKeyboard() });
}

/**
 * Показать disambiguation вариантов на дату (P2: в all при >1 варианте — кнопки с scheduleId).
 * @param {object} ctx
 * @param {string} isoDate - YYYY-MM-DD
 * @param {Array} matching - schedule-строки этого дня недели
 */
async function showDateVariantPicker(ctx, isoDate, matching) {
  let tagCtx = null;
  try {
    tagCtx = await getTagContext();
  } catch (_e) {
    tagCtx = null;
  }
  const humanDate = humanDateLabel(isoDate);
  // P0: дата пикера фиксируется в state — callback обязан вернуть ровно её
  ctx.wizard.state.pendingDate = isoDate;
  ctx.wizard.state.pendingVariants = matching.map((s) => s.id);
  // F11: различаются только подгруппой → явный вопрос «У кого именно?» с кнопками-учителями
  if (isSubgroupOnlyChoice(matching)) {
    const subMap = (tagCtx && tagCtx.subgroupNames) || new Map();
    const keyboard = matching.map((s) => {
      const info = subMap.get(s.subgroupId) || {};
      const label = info.teacher || info.name || s.subgroupId || s.subjectName;
      return [{ text: sanitizeButtonText(label, 40), callback_data: `hw_variant:${s.id}:${isoDate}` }];
    });
    keyboard.push(...homeworkCancelKeyboard.reply_markup.inline_keyboard);
    await ctx.reply(`📚 ${humanDate}: у кого именно?`, {
      reply_markup: { inline_keyboard: keyboard }
    });
    return;
  }
  const keyboard = matching.map((s) => {
    const tag = buildAudienceTag(s, tagCtx || {}, tagCtx || {});
    const label = `${tag || s.subjectName} · ${s.lessonNumber} ур.`;
    return [{ text: sanitizeButtonText(label, 40), callback_data: `hw_variant:${s.id}:${isoDate}` }];
  });
  keyboard.push(...homeworkCancelKeyboard.reply_markup.inline_keyboard);
  await ctx.reply(`📚 ${humanDate}: несколько вариантов — выбери:`, {
    reply_markup: { inline_keyboard: keyboard }
  });
}

/**
 * Сцена выбора даты для домашнего задания
 * Шаг 1: ввод предмета
 * Шаг 2: выбор даты из 14 дней (в all — уточнение варианта) + показ существующих
 * Шаг 3: ввод текста домашки (добавление / условная замена)
 */
const addHomeworkOnDateScene = new Scenes.WizardScene(
  'addHomeworkOnDate',
  async (ctx) => {
    if (ctx.callbackQuery && ctx.callbackQuery.data === 'back_to_menu') {
      await ctx.answerCbQuery();
      return ctx.scene.leave();
    }

    // Deep-link пресет: без выбора предмета/даты. Копируем в wizard.state
    // (шаг 1 тоже умеет обработать preset, если обновление пришло отдельно)
    // и сразу запускаем, чтобы пользователь не ждал следующего сообщения.
    const scenePreset = ctx.scene && ctx.scene.state && ctx.scene.state.preset;
    if (scenePreset) {
      const preset = { ...scenePreset };
      if (ctx.scene.state) delete ctx.scene.state.preset;
      ctx.wizard.state.preset = preset;
      ctx.wizard.next();
      await consumePreset(ctx);
      return;
    }

    let quickRows = [];
    try {
      const quickProfile = await resolveAudienceOpts(ctx);
      quickRows = await getRecentLessonRows({ limit: 4, now: new Date(), profile: quickProfile });
    } catch (e) {
      logger.error('quick rows error', e);
      quickRows = [];
    }
    let quickTagCtx = null;
    try {
      quickTagCtx = await getTagContext();
    } catch (_e) {
      quickTagCtx = null;
    }
    const keyboard = [];
    for (const row of quickRows) {
      keyboard.push([
        { text: sanitizeButtonText(buildQuickPickLabel(row, quickTagCtx), 40), callback_data: `quick:${row.id}` }
      ]);
    }
    keyboard.push(...homeworkCancelKeyboard.reply_markup.inline_keyboard);

    const quickHint = quickRows.length ? '\n\nИли выберите быстрый вариант из последних уроков:' : '';
    await ctx.reply(
      '📚 Введите название предмета, по которому хотите добавить домашнее задание на конкретную дату:' + quickHint,
      {
        reply_markup: {
          inline_keyboard: keyboard
        }
      }
    );
    return ctx.wizard.next();
  },
  async (ctx) => {
    // Пресет из deep-link (если шаг 0 не успел/не смог обработать его сам).
    if (await consumePreset(ctx)) return;

    // Обработка callback_query (выбор даты / варианта / отмена)
    if (ctx.callbackQuery) {
      const data = ctx.callbackQuery.data;

      if (await handleChoiceCallback(ctx, data)) return;

      if (data === 'back_to_menu' || data === 'homework_cancel') {
        await ctx.answerCbQuery();
        await ctx.reply('❌ Действие отменено.', {
          reply_markup: {
            inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
          }
        });
        return ctx.scene.leave();
      }

      if (data.startsWith('quick:')) {
        const id = Number(data.split(':')[1]);
        if (!Number.isInteger(id) || id <= 0) {
          await ctx.answerCbQuery('❌ Урок не найден').catch(() => {});
          return;
        }
        let row;
        try {
          row = await scheduleService.findById(id);
        } catch (e) {
          logger.error('quick lookup error', e);
          row = null;
        }
        if (!row) {
          await ctx.answerCbQuery('❌ Урок не найден').catch(() => {});
          return;
        }
        // P0: поддельный quick-id не должен открывать чужой урок
        const access = await checkScheduleAccess(ctx, row);
        if (!access.ok) {
          await ctx.answerCbQuery('❌ Урок недоступен').catch(() => {});
          return;
        }
        await ctx.answerCbQuery();
        await dismissKeyboard(ctx);
        const subjectName = row.subjectName;
        ctx.wizard.state.subjectName = subjectName;
        try {
          const schedules = await scheduleService.findBySubjectNormalized(subjectName, await resolveAudienceOpts(ctx));
          if (!schedules || schedules.length === 0) {
            await ctx.reply(
              `❌ Предмет "${subjectName}" не найден в расписании.\n\n` +
                `Пожалуйста, убедитесь, что название предмета совпадает с расписанием, ` +
                `или обратитесь к администратору для добавления предмета в расписание.`,
              {
                reply_markup: {
                  inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
                }
              }
            );
            return ctx.scene.leave();
          }
          const { isoDate } = getMoscowNow();
          const [y, m, d] = isoDate.split('-').map(Number);
          const baseDate = new Date(y, m - 1, d, 12, 0, 0, 0);
          const isAll = await isWriteScopeAll(ctx);
          // Привязка показанных дат к scheduleId: hw_date принимает только их.
          ctx.wizard.state.dateScheduleIds = buildDateScheduleMap(schedules, baseDate);
          const keyboard = buildDateKeyboard(schedules, baseDate, isAll);
          if (!keyboard) {
            await ctx.reply(`❌ В ближайшие 2 недели нет уроков по предмету "${subjectName}".`, {
              reply_markup: {
                inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
              }
            });
            return ctx.scene.leave();
          }
          await ctx.reply(
            `📅 Выберите дату для предмета "${subjectName}" на ближайшие 2 недели:\n\nПоказаны только дни с уроком (начиная с завтра):`,
            {
              reply_markup: {
                inline_keyboard: keyboard
              }
            }
          );
          return;
        } catch (error) {
          logger.error('Ошибка при поиске предмета:', error);
          await ctx.reply('❌ Произошла ошибка при поиске предмета. Попробуйте позже.', {
            reply_markup: {
              inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
            }
          });
          return ctx.scene.leave();
        }
      }

      // Уточнение варианта на дату: hw_variants:YYYY-MM-DD
      if (data.startsWith('hw_variants:')) {
        await ctx.answerCbQuery().catch(() => {});
        await dismissKeyboard(ctx);
        const isoDate = data.split(':')[1];
        const subjectName = ctx.wizard.state.subjectName;
        try {
          if (!subjectName) {
            await ctx.reply('❌ Варианты не найдены. Выберите дату заново.');
            return;
          }
          // Fail-closed: без профиля при включённом мультипрофиле пикер вариантов
          // не показываем — иначе утекают чужие scheduleId/кабинеты/предметы.
          let enabled = true;
          try {
            enabled = await isMultiprofileEnabled();
          } catch (_e) {
            enabled = true;
          }
          const audienceOpts = await resolveAudienceOpts(ctx);
          if (enabled && (!audienceOpts || !audienceOpts.classId)) {
            await ctx.reply('❌ Профиль не выбран. Чтобы выбрать вариант, выберите профиль.', {
              reply_markup: {
                inline_keyboard: [
                  [{ text: '👋 Выбрать профиль', callback_data: 'select_profile' }],
                  [{ text: '🔙 В меню', callback_data: 'back_to_menu' }]
                ]
              }
            });
            return ctx.scene.leave();
          }
          const schedules = await scheduleService.findBySubjectNormalized(subjectName, audienceOpts);
          let date;
          try {
            date = parseCalendarDate(isoDate);
          } catch (_dateErr) {
            await ctx.reply('❌ Некорректная дата. Выберите дату заново.');
            return;
          }
          // P0: пикер вариантов открываем только для дат окна завтра..+14,
          // иначе он станет источником поддельного pendingDate для hw_variant.
          if (!isDateWithinPickerWindow(date)) {
            await ctx.reply('❌ Дата вне доступного диапазона. Выберите дату заново.');
            return;
          }
          // date — календарная: день её собственных Y-M-D
          const dayOfWeek = getCalendarDayOfWeek(date);
          const matching = (schedules || [])
            .filter((s) => s.dayOfWeek === dayOfWeek)
            .sort((a, b) => a.lessonNumber - b.lessonNumber);
          if (matching.length <= 1) {
            await ctx.reply('❌ Варианты не найдены. Выберите дату заново.');
            return;
          }
          await showDateVariantPicker(ctx, isoDate, matching);
          return;
        } catch (error) {
          logger.error('Ошибка при уточнении варианта:', error);
          await ctx.reply('❌ Произошла ошибка. Попробуйте позже.');
          return;
        }
      }

      // Выбор варианта: hw_variant:<scheduleId>:<YYYY-MM-DD>
      if (data.startsWith('hw_variant:')) {
        const parts = data.split(':');
        const scheduleId = Number(parts[1]);
        const isoDate = parts[2];
        await ctx.answerCbQuery().catch(() => {});
        await dismissKeyboard(ctx);
        // P0: id — положительное целое, дата обязана совпасть с показанным пикером,
        // а вариант — быть из этого пикера. Иначе поддельный callback уводит запись.
        if (!Number.isInteger(scheduleId) || scheduleId <= 0) {
          await ctx.reply('❌ Вариант не найден. Попробуйте ещё раз.');
          return;
        }
        if (ctx.wizard.state.pendingDate !== isoDate) {
          await ctx.reply('❌ Вариант не найден. Попробуйте ещё раз.');
          return;
        }
        if (!(ctx.wizard.state.pendingVariants || []).includes(scheduleId)) {
          await ctx.reply('❌ Вариант не найден. Попробуйте ещё раз.');
          return;
        }
        try {
          const schedule = await scheduleService.findById(scheduleId);
          if (!schedule) {
            await ctx.reply('❌ Урок не найден. Попробуйте ещё раз.');
            return;
          }
          let date;
          try {
            date = parseCalendarDate(isoDate);
          } catch (_dateErr) {
            await ctx.reply('❌ Некорректная дата. Выберите дату заново.');
            return;
          }
          if (schedule.dayOfWeek !== getCalendarDayOfWeek(date)) {
            await ctx.reply('❌ Урок не соответствует выбранной дате. Выберите дату заново.');
            return;
          }
          const access = await checkScheduleAccess(ctx, schedule);
          if (!access.ok) {
            await ctx.reply('❌ Урок недоступен. Выберите дату заново.', {
              reply_markup: {
                inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
              }
            });
            return ctx.scene.leave();
          }
          ctx.wizard.state.pendingVariants = null;
          await proceedWithScheduleDate(ctx, schedule, date);
          return;
        } catch (error) {
          logger.error('Ошибка при выборе варианта:', error);
          await ctx.reply('❌ Произошла ошибка. Попробуйте позже.');
          return;
        }
      }

      if (data.startsWith('hw_date:')) {
        // Формат hw_date:YYYY-MM-DD:scheduleId
        const parts = data.split(':');
        // parts[0]=hw_date, parts[1]=YYYY-MM-DD, parts[2]=scheduleId
        const isoDate = parts[1];
        const scheduleId = Number(parts[2]);

        try {
          if (!Number.isInteger(scheduleId) || scheduleId <= 0) {
            await ctx.answerCbQuery();
            await ctx.reply('❌ Урок не найден. Попробуйте ещё раз.', {
              reply_markup: {
                inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
              }
            });
            return ctx.scene.leave();
          }
          const schedule = await scheduleService.findById(scheduleId);
          if (!schedule) {
            await ctx.answerCbQuery();
            await ctx.reply('❌ Урок не найден. Попробуйте ещё раз.', {
              reply_markup: {
                inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
              }
            });
            return ctx.scene.leave();
          }
          // P0: fail closed — при флаге без профиля/невидимый урок не пропускаем
          const access = await checkScheduleAccess(ctx, schedule);
          if (!access.ok) {
            await ctx.answerCbQuery();
            await ctx.reply('❌ Урок недоступен. Выберите дату заново.', {
              reply_markup: {
                inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
              }
            });
            return ctx.scene.leave();
          }

          // P0: строгая дата + будний день урока + окно пикера (завтра..сегодня+14)
          let date;
          try {
            date = parseCalendarDate(isoDate);
          } catch (_dateErr) {
            await ctx.answerCbQuery();
            await ctx.reply('❌ Некорректная дата. Выберите дату заново.', {
              reply_markup: {
                inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
              }
            });
            return ctx.scene.leave();
          }
          if (schedule.dayOfWeek !== getCalendarDayOfWeek(date)) {
            await ctx.answerCbQuery();
            await ctx.reply('❌ Урок не соответствует выбранной дате. Выберите дату заново.', {
              reply_markup: {
                inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
              }
            });
            return ctx.scene.leave();
          }
          if (!isDateWithinPickerWindow(date)) {
            await ctx.answerCbQuery();
            await ctx.reply('❌ Дата вне доступного диапазона. Выберите дату заново.', {
              reply_markup: {
                inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
              }
            });
            return ctx.scene.leave();
          }
          // P0: scheduleId обязан быть из показанного пикера этой даты.
          const dateScheduleIds = ctx.wizard.state.dateScheduleIds;
          const pickedIds = dateScheduleIds && dateScheduleIds[isoDate];
          if (!Array.isArray(pickedIds) || !pickedIds.includes(scheduleId)) {
            await ctx.answerCbQuery();
            await ctx.reply('❌ Вариант не найден. Выберите дату заново.', {
              reply_markup: {
                inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
              }
            });
            return ctx.scene.leave();
          }
          // P0: урок обязан соответствовать предмету, для которого строили пикер.
          if (!ctx.wizard.state.subjectName || !subjectsMatch(schedule.subjectName, ctx.wizard.state.subjectName)) {
            await ctx.answerCbQuery();
            await ctx.reply('❌ Урок не соответствует выбранному предмету. Выберите дату заново.', {
              reply_markup: {
                inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
              }
            });
            return ctx.scene.leave();
          }

          await ctx.answerCbQuery();

          await dismissKeyboard(ctx);
          await proceedWithScheduleDate(ctx, schedule, date);
          return;
        } catch (error) {
          logger.error('Ошибка при выборе даты:', error);
          await ctx.answerCbQuery();
          await ctx.reply('❌ Произошла ошибка. Попробуйте позже.', {
            reply_markup: {
              inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
            }
          });
          return ctx.scene.leave();
        }
      }

      await ctx.answerCbQuery();
      return;
    }

    // Показан список существующих — ждём кнопки, а не текст
    if (ctx.wizard.state.seenLastId != null && ctx.wizard.state.pendingMode == null) {
      if (ctx.message && ctx.message.text) {
        await ctx.reply('Выбери действие кнопками: ➕ Добавить / 🔄 Заменить / ❌ Отменить');
      }
      return;
    }

    // Проверяем текстовое сообщение — ввод названия предмета
    if (!ctx.message || !ctx.message.text) {
      return;
    }

    const subjectName = ctx.message.text.trim();
    ctx.wizard.state.subjectName = subjectName;
    ctx.wizard.state.pendingVariants = null;
    ctx.wizard.state.seenLastId = null;

    try {
      const schedules = await scheduleService.findBySubjectNormalized(subjectName, await resolveAudienceOpts(ctx));

      if (!schedules || schedules.length === 0) {
        await ctx.reply(
          `❌ Предмет "${subjectName}" не найден в расписании.\n\n` +
            `Пожалуйста, убедитесь, что название предмета совпадает с расписанием, ` +
            `или обратитесь к администратору для добавления предмета в расписание.`,
          {
            reply_markup: {
              inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
            }
          }
        );
        return ctx.scene.leave();
      }

      // Генерируем клавиатуру на 14 дней от сегодня по Москве
      const { isoDate } = getMoscowNow();
      const [y, m, d] = isoDate.split('-').map(Number);
      const baseDate = new Date(y, m - 1, d, 12, 0, 0, 0);

      const isAll = await isWriteScopeAll(ctx);
      // Привязка показанных дат к scheduleId: hw_date принимает только их.
      ctx.wizard.state.dateScheduleIds = buildDateScheduleMap(schedules, baseDate);
      const keyboard = buildDateKeyboard(schedules, baseDate, isAll);

      if (!keyboard) {
        await ctx.reply(`❌ В ближайшие 2 недели нет уроков по предмету "${subjectName}".`, {
          reply_markup: {
            inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
          }
        });
        return ctx.scene.leave();
      }

      await ctx.reply(
        `📅 Выберите дату для предмета "${subjectName}" на ближайшие 2 недели:\n\nПоказаны только дни с уроком (начиная с завтра):` +
          (isAll ? '\n\nДаты с пометкой «· N вар.» — несколько вариантов, уточню после выбора.' : ''),
        {
          reply_markup: {
            inline_keyboard: keyboard
          }
        }
      );
      // Остаёмся на этом же шаге — ждём callback с выбором даты
      return;
    } catch (error) {
      logger.error('Ошибка при поиске предмета:', error);
      await ctx.reply('❌ Произошла ошибка при поиске предмета. Попробуйте позже.', {
        reply_markup: {
          inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
        }
      });
      return ctx.scene.leave();
    }
  },
  async (ctx) => {
    if (ctx.callbackQuery) {
      const data = ctx.callbackQuery.data;
      if (await handleChoiceCallback(ctx, data)) return;
      await ctx.answerCbQuery();
      const action = ctx.callbackQuery.data;

      if (action === 'back_to_menu' || action === 'homework_cancel') {
        await ctx.reply('❌ Действие отменено.', {
          reply_markup: {
            inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
          }
        });
        return ctx.scene.leave();
      }
      return;
    }

    if (!ctx.message || !ctx.message.text) {
      return;
    }

    const content = ctx.message.text.trim();
    const { scheduleId, date, subjectName, selectedSchedule, pendingMode, seenLastId, seenUpdatedAt } =
      ctx.wizard.state;

    if (pendingMode == null) {
      await ctx.reply('Выбери действие кнопками: ➕ Добавить / 🔄 Заменить / ❌ Отменить');
      return;
    }

    if (!content || content.length === 0) {
      await ctx.reply('❌ Текст домашнего задания не может быть пустым. Попробуйте еще раз:', homeworkCancelKeyboard);
      return;
    }

    if (pendingMode === 'replace') {
      try {
        // Строка даты из тех же локальных Y-M-D (инвариант с заголовком и расписанием)
        const dateStr = toISODate(date);
        const res = await replaceHomeworkConditional({
          scheduleId,
          dateStr,
          lastId: seenLastId,
          seenUpdatedAt,
          content,
          userId: ctx.from.id
        });
        if (res.ok) {
          // date — календарная: день её собственных Y-M-D
          const dayOfWeek = getCalendarDayOfWeek(date);
          const lessonNumber = selectedSchedule ? selectedSchedule.lessonNumber : '';
          await ctx.reply(
            `✅ Домашнее задание заменено!\n\n` +
              `📅 ${getDayName(dayOfWeek)}, ${formatDate(date)}\n` +
              `📚 ${subjectName} (${lessonNumber} урок)\n` +
              `📝 ${content}`,
            {
              reply_markup: {
                inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
              }
            }
          );
          return ctx.scene.leave();
        }
        const rows = res.rows || [];
        if (rows.length === 0) {
          await ctx.reply('⚠️ Запись пропала, пока ты писал. Попробуй добавить заново:', {
            reply_markup: {
              inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
            }
          });
          return ctx.scene.leave();
        }
        const last = rows[rows.length - 1];
        ctx.wizard.state.pendingMode = null;
        ctx.wizard.state.seenLastId = last.id;
        ctx.wizard.state.seenUpdatedAt = last.updatedAt;
        const fresh = await formatExistingHomeworkText({ subjectName, date, rows });
        await ctx.reply(`⚠️ Пока ты писал, запись изменилась. Вот свежие:\n\n${fresh}`, {
          reply_markup: existingHomeworkKeyboard()
        });
        return;
      } catch (error) {
        logger.error('Ошибка при замене домашнего задания:', error);
        await ctx.reply('❌ Произошла ошибка при замене домашнего задания. Попробуйте позже.', {
          reply_markup: {
            inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
          }
        });
        return ctx.scene.leave();
      }
    }

    try {
      await Homework.create({
        userId: ctx.from.id,
        scheduleId: scheduleId,
        date: toISODate(date),
        content: content
      });
      // P3: счётчик добавленных ДЗ (путь «Заменить» — не инкрементит, создания нет)
      try {
        const { incrementHomeworkCount } = require('../utils/homeworkWrite');
        await incrementHomeworkCount(ctx.from.id);
      } catch (_hc) {
        void _hc;
      }

      // date — календарная: день её собственных Y-M-D
      const dayOfWeek = getCalendarDayOfWeek(date);
      const lessonNumber = selectedSchedule ? selectedSchedule.lessonNumber : '';

      await ctx.reply(
        `✅ Домашнее задание успешно добавлено!\n\n` +
          `📅 ${getDayName(dayOfWeek)}, ${formatDate(date)}\n` +
          `📚 ${subjectName} (${lessonNumber} урок)\n` +
          `📝 ${content}`,
        {
          reply_markup: {
            inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
          }
        }
      );
    } catch (error) {
      logger.error('Ошибка при сохранении домашнего задания:', error);
      await ctx.reply('❌ Произошла ошибка при сохранении домашнего задания. Попробуйте позже.', {
        reply_markup: {
          inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
        }
      });
    }

    return ctx.scene.leave();
  }
);

/**
 * Пишет ли текущий пользователь в scope all (нужен disambiguation).
 * Master OFF ≡ all для всех (P2 §3.1) — но запись идёт как в OLD, без уточнений.
 * @param {object} ctx
 * @returns {Promise<boolean>}
 */
async function isWriteScopeAll(ctx) {
  try {
    const { isMultiprofileEnabled } = require('../utils/settings');
    const enabled = await isMultiprofileEnabled();
    if (!enabled) return false;
    const opts = await resolveAudienceOpts(ctx);
    return !!(opts && opts.scope === 'all');
  } catch (_e) {
    return false;
  }
}

module.exports = addHomeworkOnDateScene;
module.exports.buildDateKeyboard = buildDateKeyboard;
module.exports.buildDateScheduleMap = buildDateScheduleMap;
module.exports.showDateVariantPicker = showDateVariantPicker;
module.exports.humanDateLabel = humanDateLabel;
module.exports.dismissKeyboard = dismissKeyboard;
module.exports.isDateWithinPickerWindow = isDateWithinPickerWindow;
module.exports.isDateWithinPresetWindow = isDateWithinPresetWindow;
module.exports.startPresetHomework = startPresetHomework;
module.exports.consumePreset = consumePreset;
module.exports.checkScheduleAccess = checkScheduleAccess;
module.exports.proceedWithScheduleDate = proceedWithScheduleDate;
