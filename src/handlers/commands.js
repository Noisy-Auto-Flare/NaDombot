const logger = require('../utils/logger');
const {
  getHomeworkForDate,
  getHomeworkForWeek,
  getHomeworkForUpcomingDays,
  getTagContext
} = require('../utils/scheduleUtils');
const { buildDayChunks, buildWeekChunks, buildAllChunks } = require('../utils/homeworkView');
const { parseHomeworkAddPayload } = require('../utils/deepLinks');
const { escapeHtml } = require('../utils/html');
const { getNextWorkDay, toISODate } = require('../utils/dateUtils');
const { toggleHomeworkVisibility, getHomeworkVisibilityLabel } = require('../utils/settings');
const { isAdmin } = require('../middleware/isAdmin');
const { getMoscowNow, getMoscowToday } = require('../utils/moscowTime');
const { resolveCurrentLesson } = require('../utils/lessonResolver');
const { formatCurrentLessonMessage } = require('../utils/lessonFormatter');
const { buildMainMenuKeyboard, backToMenuKeyboard } = require('../utils/keyboards');
const LessonTimeService = require('../services/LessonTimeService');
const scheduleService = require('../services/scheduleService');

const PROFILE_REQUIRED_TEXT =
  '👋 <b>Сначала выберите профиль</b>\nНужен класс — профиль и учителя можно указать позже.';
const PROFILE_REQUIRED_KEYBOARD = {
  inline_keyboard: [
    [{ text: '👋 Выбрать профиль', callback_data: 'select_profile' }],
    [{ text: '🔙 В меню', callback_data: 'back_to_menu' }]
  ]
};
const ALL_HOMEWORK_KEYBOARD = {
  inline_keyboard: [
    [{ text: '➕ Добавить ДЗ', callback_data: 'add_homework' }],
    [{ text: '🔙 В меню', callback_data: 'back_to_menu' }]
  ]
};
/** Размер страницы «Все ДЗ» — 8 чанков на сообщение-страницу (flood control). */
const ALL_HOMEWORK_PAGE_SIZE = 8;

/**
 * Клавиатура страницы «Все ДЗ»: «Показать ещё» только если есть следующая страница.
 * @param {number|null} nextOffset
 * @returns {{inline_keyboard: Array}}
 */
function buildAllHomeworkKeyboard(nextOffset = null) {
  const rows = [];
  if (nextOffset != null) {
    rows.push([{ text: '📚 Показать ещё', callback_data: `homework_all:${nextOffset}` }]);
  }
  rows.push(...ALL_HOMEWORK_KEYBOARD.inline_keyboard);
  return { inline_keyboard: rows };
}

/**
 * Профиль нужен для чтения видов ДЗ при включённом мультипрофиле.
 * Fail-closed: ошибка чтения флага трактуется как «мультипрофиль включён».
 * @param {object} ctx
 * @returns {Promise<{enabled: boolean, profile: object|null, needsProfile: boolean}>}
 */
async function getViewAccess(ctx) {
  const settings = require('../utils/settings');
  let enabled;
  if (typeof settings.getMultiprofileState === 'function') {
    const state = await settings.getMultiprofileState();
    // Ошибка чтения флага — это ошибка БД, а не «профиль не нужен» и не «пусто».
    if (!state || !state.ok) throw new Error('MULTIPROFILE_STATE_UNAVAILABLE');
    enabled = !!state.enabled;
  } else {
    enabled = !!(await settings.isMultiprofileEnabled());
  }
  let profile = null;
  if (enabled) {
    const { getUserProfile } = require('../utils/userProfile');
    profile = await getUserProfile(ctx.from && ctx.from.id, { strict: true });
  }
  return { enabled, profile, needsProfile: enabled && (!profile || !profile.classId) };
}

/**
 * Если профиль обязателен, но не выбран — показать онбординг-промпт вместо «пусто».
 * @param {object} ctx
 * @returns {Promise<boolean>} true если ответ уже отправлен
 */
async function replyProfileRequiredIfNeeded(ctx) {
  const access = await getViewAccess(ctx);
  if (!access.needsProfile) return false;
  await ctx.reply(PROFILE_REQUIRED_TEXT, {
    parse_mode: 'HTML',
    reply_markup: PROFILE_REQUIRED_KEYBOARD
  });
  return true;
}

/**
 * Отправить HTML-чанки вида: клавиатура только на последнем, без link preview.
 * @param {object} ctx
 * @param {Array<string>} chunks
 * @param {{inline_keyboard: Array}|null} keyboard
 * @returns {Promise<void>}
 */
async function sendHtmlChunks(ctx, chunks, keyboard) {
  const parts = chunks && chunks.length ? chunks : [''];
  for (let i = 0; i < parts.length; i++) {
    const isLast = i === parts.length - 1;
    const extra = { parse_mode: 'HTML', disable_web_page_preview: true };
    if (isLast && keyboard) extra.reply_markup = keyboard;
    await ctx.reply(parts[i], extra);
  }
}

/**
 * Payload команды /start: Telegraf кладёт его в ctx.payload (bot.command),
 * ctx.startPayload — совместимость с bot.start().
 * @param {object} ctx
 * @returns {string}
 */
function getStartPayload(ctx) {
  const raw = ctx && (ctx.payload || ctx.startPayload);
  return typeof raw === 'string' ? raw.trim() : '';
}

async function handleStart(ctx) {
  const payload = getStartPayload(ctx);
  if (payload.startsWith('hwadd_')) {
    const preset = parseHomeworkAddPayload(payload);
    if (preset && ctx.scene && typeof ctx.scene.enter === 'function') {
      try {
        await ctx.scene.enter('addHomeworkOnDate', { preset });
        return;
      } catch (error) {
        logger.error('handleStart deep link enter', logger.safeError(error));
        await ctx.reply('❌ Не удалось открыть добавление ДЗ. Попробуйте позже.');
      }
    }
    if (!preset) {
      await ctx.reply('❌ Ссылка устарела. Откройте расписание заново.');
    }
    // Валидный payload без сцены (нестандартный контекст) — показываем меню.
  }

  const admin = isAdmin(ctx);
  let access = { enabled: false, profile: null, needsProfile: false };
  try {
    access = await getViewAccess(ctx);
  } catch (error) {
    // Fail-closed + навигация: ошибка чтения доступа не должна скрывать вход в профиль.
    logger.warn('handleStart: не удалось прочитать доступ, меню в fail-closed', logger.safeError(error));
    access = { enabled: true, profile: null, needsProfile: true };
  }
  const keyboard = buildMainMenuKeyboard({
    hasProfile: !!(access.profile && access.profile.classId),
    isAdmin: admin,
    multiprofileEnabled: access.enabled
  });

  let profileSummaryLine = '';
  if (access.enabled && access.profile && access.profile.classId) {
    const profile = access.profile;
    let trackShort = 'Общий';
    let subShort = '—';
    try {
      const { Track, Subgroup } = require('../models');
      if (profile.trackId) {
        const t = await Track.findByPk(profile.trackId);
        trackShort = t ? t.name : profile.trackId;
      }
      if (profile.subgroupId) {
        const s = await Subgroup.findByPk(profile.subgroupId);
        subShort = s ? s.teacher || s.name || s.id : profile.subgroupId;
      }
    } catch (_e) {
      // fallback to ids
    }
    profileSummaryLine = `\n👤 ${escapeHtml(profile.classId)} · ${escapeHtml(trackShort)} · ${escapeHtml(subShort)}`;
  }

  const name = ctx.from && ctx.from.first_name ? escapeHtml(ctx.from.first_name) : 'друг';
  const greeting =
    `👋 Привет, <b>${name}</b>!` +
    profileSummaryLine +
    `\n\n📚 <b>Дневник домашнего задания</b>\n` +
    `Выберите действие:`;
  await ctx.reply(greeting, { parse_mode: 'HTML', reply_markup: keyboard });
}

/**
 * Показать карточку профиля с inline-кнопками редактирования.
 * @param {object} ctx
 */
async function handleProfile(ctx) {
  if (ctx.callbackQuery) await ctx.answerCbQuery().catch(() => {});
  try {
    const { getUserProfile } = require('../utils/userProfile');
    const { Class, Track, Subgroup } = require('../models');
    const profile = await getUserProfile(ctx.from.id, { strict: true });
    if (!profile) {
      await ctx.reply('❌ Профиль не выбран. Нужен класс — профиль и учителя можно указать позже.', {
        reply_markup: {
          inline_keyboard: [
            [{ text: '👋 Выбрать профиль', callback_data: 'select_profile' }],
            [{ text: '🔙 В меню', callback_data: 'back_to_menu' }]
          ]
        }
      });
      return;
    }
    // загрузить человекочитаемые названия
    let classLabel = profile.classId;
    try {
      const c = await Class.findByPk(profile.classId);
      if (c) classLabel = c.id;
    } catch (_e) {
      void _e;
    }
    let trackLabel = 'Общий';
    let trackIdPart = '';
    if (profile.trackId) {
      try {
        const t = await Track.findByPk(profile.trackId);
        if (t) {
          trackLabel = t.name;
          trackIdPart = ` (${t.id})`;
        } else {
          trackLabel = profile.trackId;
          trackIdPart = ` (${profile.trackId})`;
        }
      } catch (_e) {
        trackLabel = profile.trackId;
        trackIdPart = ` (${profile.trackId})`;
      }
    }
    let subgroupLabel = 'Без группы';
    if (profile.subgroupId) {
      try {
        const s = await Subgroup.findByPk(profile.subgroupId);
        if (s) subgroupLabel = s.teacher || s.name || s.id;
        else subgroupLabel = profile.subgroupId;
      } catch (_e) {
        subgroupLabel = profile.subgroupId;
      }
    }
    const scopeLabel = profile.scope === 'all' ? 'Всё (наблюдатель)' : 'Моё';
    const toggleLabel = profile.scope === 'all' ? '👁 Переключить: Моё' : '👁 Переключить: Всё';
    const text =
      '👤 Ваш профиль\n' +
      `🏫 Класс: ${classLabel}\n` +
      `🧬 Профиль: ${trackLabel}${trackIdPart}\n` +
      `👩‍🏫 Английский: ${subgroupLabel}\n` +
      `👁 Режим: ${scopeLabel}\n` +
      '\nВыберите что изменить:';
    const keyboard = [
      [{ text: '🏫 Изменить класс', callback_data: 'profile_edit_class' }],
      [{ text: '🧬 Изменить профиль', callback_data: 'profile_edit_track' }],
      [{ text: '👩‍🏫 Изменить учителя', callback_data: 'profile_edit_subgroup' }],
      [{ text: toggleLabel, callback_data: 'profile_toggle_scope' }],
      [{ text: '🔄 Сбросить профиль', callback_data: 'profile_reset' }],
      [{ text: '🔙 В меню', callback_data: 'back_to_menu' }]
    ];
    await ctx.reply(text, { reply_markup: { inline_keyboard: keyboard } });
  } catch (e) {
    logger.error('handleProfile', e.message || e);
    await ctx.reply('❌ Ошибка при получении профиля. Попробуйте позже.');
  }
}

/**
 * Редактирование класса — re-enter selectProfile с edit=class
 * @param {object} ctx
 */
async function handleProfileEditClass(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  await ctx.scene.enter('selectProfile', { edit: 'class' });
}

/**
 * Редактирование профиля (track)
 * @param {object} ctx
 */
async function handleProfileEditTrack(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  await ctx.scene.enter('selectProfile', { edit: 'track' });
}

/**
 * Редактирование подгруппы учителя
 * @param {object} ctx
 */
async function handleProfileEditSubgroup(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  await ctx.scene.enter('selectProfile', { edit: 'subgroup' });
}

/**
 * Тоггл персонального охвата 👁 Моё / Всё (P2 §3.1).
 * Возврат на «Моё» без выбранного профиля (track+subgroup пусты) →
 * частичный онбординг через существующий editMode.
 * @param {object} ctx
 */
async function handleProfileToggleScope(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  try {
    const { getUserProfile, setUserScope } = require('../utils/userProfile');
    const profile = await getUserProfile(ctx.from.id, { strict: true });
    if (!profile) {
      await ctx.reply('❌ Профиль не выбран. Нужен класс — профиль и учителя можно указать позже.', {
        reply_markup: {
          inline_keyboard: [
            [{ text: '👋 Выбрать профиль', callback_data: 'select_profile' }],
            [{ text: '🔙 В меню', callback_data: 'back_to_menu' }]
          ]
        }
      });
      return;
    }
    const nextScope = profile.scope === 'all' ? 'own' : 'all';
    await setUserScope(ctx.from.id, nextScope);
    if (nextScope === 'own' && !profile.trackId && !profile.subgroupId) {
      // в «Моём» нужны поля профиля — частичный онбординг (существующий editMode)
      await ctx.reply('👁 Режим «Моё»: теперь выбери свой профиль');
      await ctx.scene.enter('selectProfile', { edit: 'track' });
      return;
    }
    await ctx.reply(nextScope === 'all' ? '👀 Включён режим «Видеть всё»' : '📚 Включён режим «Моё»');
    await handleProfile(ctx);
  } catch (e) {
    logger.error('handleProfileToggleScope', e.message || e);
    await ctx.reply('❌ Не удалось переключить режим. Попробуйте позже.');
  }
}

/**
 * Сброс профиля — удаление UserProfile + денорма User
 * @param {object} ctx
 */
async function handleProfileReset(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  try {
    const { UserProfile, User } = require('../models');
    const uid = ctx.from.id;
    try {
      const p = await UserProfile.findByPk(uid);
      if (p) await p.destroy();
      else {
        const p2 = await UserProfile.findByPk(String(uid));
        if (p2) await p2.destroy();
      }
    } catch (_e) {
      // fallback direct destroy
      try {
        await UserProfile.destroy({ where: { userId: uid } });
      } catch (_e2) {
        void _e2;
      }
      try {
        await UserProfile.destroy({ where: { userId: String(uid) } });
      } catch (_e3) {
        void _e3;
      }
    }
    try {
      await User.update({ classId: null, trackId: null, subgroupId: null }, { where: { userId: uid } });
    } catch (_e) {
      try {
        await User.update({ classId: null, trackId: null, subgroupId: null }, { where: { userId: String(uid) } });
      } catch (_e2) {
        void _e2;
      }
    }
    await ctx.reply('🗑 Профиль сброшен', {
      reply_markup: {
        inline_keyboard: [
          [{ text: '👋 Выбрать профиль', callback_data: 'select_profile' }],
          [{ text: '🔙 В меню', callback_data: 'back_to_menu' }]
        ]
      }
    });
  } catch (e) {
    logger.error('handleProfileReset', e.message || e);
    await ctx.reply('❌ Не удалось сбросить профиль. Попробуйте позже.');
  }
}

async function handleHelp(ctx) {
  const admin = isAdmin(ctx);
  let helpText =
    '📚 Справка по использованию бота:\n\n' +
    'Основные функции:\n' +
    '• 📅 ДЗ на завтра — задания на ближайший учебный день\n' +
    '• 📚 Все ДЗ — все известные задания на 14 дней, включая сегодня\n' +
    '• 📆 ДЗ на неделю — задания на ближайшие 7 дней\n' +
    '• 📜 История — прошлые задания (недели/месяцы назад)\n' +
    '• ➕ Добавить ДЗ — добавить задание по любому предмету\n' +
    '• 🗓 Выбрать дату — добавить ДЗ на выбранную дату\n' +
    '• 🔙 В меню — вернуться в главное меню\n\n';
  if (admin) {
    helpText += 'Функции администратора:\n' + '• ⚙️ Управление — расписание и звонки\n\n';
  }
  helpText += 'Команды:\n' + '/start - Главное меню\n' + '/help - Эта справка';
  await ctx.reply(helpText);
}

async function handleAddHomework(ctx) {
  await ctx.answerCbQuery();
  await ctx.scene.enter('addHomework');
}

async function handleAddHomeworkOnDate(ctx) {
  await ctx.answerCbQuery();
  await ctx.scene.enter('addHomeworkOnDate');
}

async function handleHomeworkTomorrow(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  try {
    if (await replyProfileRequiredIfNeeded(ctx)) return;
    // База «завтра» — московская календарная дата, не instant «сейчас»
    const today = getMoscowToday();
    const nextWorkDay = getNextWorkDay(today);
    const literalTomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1, 12, 0, 0, 0);
    const nearestWorkday = toISODate(nextWorkDay) !== toISODate(literalTomorrow);
    const homeworkData = await getHomeworkForDate(ctx.from.id, nextWorkDay);
    const tagCtx = await getTagContext().catch(() => null);
    const chunks = buildDayChunks({
      date: nextWorkDay,
      schedules: homeworkData.schedules,
      homeworks: homeworkData.homeworks,
      tagCtx,
      nearestWorkday,
      botUsername: ctx.botInfo && ctx.botInfo.username
    });
    await sendHtmlChunks(ctx, chunks, backToMenuKeyboard.reply_markup);
  } catch (error) {
    logger.error('Ошибка при получении домашнего задания:', error);
    await ctx.reply('❌ Произошла ошибка при получении домашнего задания. Попробуйте позже.', {
      reply_markup: backToMenuKeyboard.reply_markup
    });
  }
}

async function handleHomeworkWeek(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  try {
    if (await replyProfileRequiredIfNeeded(ctx)) return;
    // База недели — московская календарная дата, не instant «сейчас»
    const today = getMoscowToday();
    const weekHomework = await getHomeworkForWeek(ctx.from.id, today);
    const tagCtx = await getTagContext().catch(() => null);
    const chunks = buildWeekChunks({
      days: weekHomework,
      tagCtx,
      today,
      botUsername: ctx.botInfo && ctx.botInfo.username
    });
    await sendHtmlChunks(ctx, chunks, backToMenuKeyboard.reply_markup);
  } catch (error) {
    logger.error('Ошибка при получении домашнего задания на неделю:', error);
    await ctx.reply('❌ Произошла ошибка при получении домашнего задания. Попробуйте позже.', {
      reply_markup: backToMenuKeyboard.reply_markup
    });
  }
}

/**
 * 📚 Все ДЗ — сегодня + следующие 13 календарных дней (окно date-picker).
 * Пустые дни/слоты не показываем; visibility и аудитория — внутри getHomeworkForDate.
 * Flood control: отдаём страницу по ALL_HOMEWORK_PAGE_SIZE чанков, «Показать ещё» ведёт
 * на `homework_all:<offset>`.
 * @param {object} ctx
 * @param {number} [offset=0] - индекс первого чанка страницы
 */
async function handleHomeworkAll(ctx, offset = 0) {
  await ctx.answerCbQuery().catch(() => {});
  try {
    if (await replyProfileRequiredIfNeeded(ctx)) return;
    const safeOffset = Number.isInteger(offset) && offset > 0 ? offset : 0;
    const today = getMoscowToday();
    const days = await getHomeworkForUpcomingDays(ctx.from.id, today, 14);
    const tagCtx = await getTagContext().catch(() => null);
    const allChunks = buildAllChunks({ days, tagCtx, today });
    if (safeOffset >= allChunks.length) {
      await ctx.reply('📭 Больше заданий нет.', { reply_markup: backToMenuKeyboard.reply_markup });
      return;
    }
    const page = allChunks.slice(safeOffset, safeOffset + ALL_HOMEWORK_PAGE_SIZE);
    const nextOffset =
      safeOffset + ALL_HOMEWORK_PAGE_SIZE < allChunks.length ? safeOffset + ALL_HOMEWORK_PAGE_SIZE : null;
    await sendHtmlChunks(ctx, page, buildAllHomeworkKeyboard(nextOffset));
  } catch (error) {
    logger.error('Ошибка при получении всех домашних заданий:', error);
    await ctx.reply('❌ Не удалось получить список домашних заданий. Попробуйте позже.', {
      reply_markup: backToMenuKeyboard.reply_markup
    });
  }
}

/**
 * Callback `homework_all:<offset>` — следующая страница «Все ДЗ».
 * @param {object} ctx
 */
async function handleHomeworkAllPage(ctx) {
  const data = (ctx.callbackQuery && ctx.callbackQuery.data) || '';
  const match = /^homework_all:(\d+)$/.exec(data);
  const offset = match ? Number(match[1]) : 0;
  await handleHomeworkAll(ctx, Number.isFinite(offset) ? offset : 0);
}

async function handleAdminManage(ctx) {
  if (!isAdmin(ctx)) {
    await ctx.answerCbQuery('❌ У вас нет прав администратора');
    return;
  }
  await ctx.answerCbQuery();
  await ctx.scene.enter('manageSchedule');
}

// @deprecated alias — оставлен для совместимости
const handleManageSchedule = handleAdminManage;

async function handleToggleHomeworkVisibility(ctx) {
  if (!isAdmin(ctx)) {
    await ctx.answerCbQuery('❌ У вас нет прав администратора');
    return;
  }
  await ctx.answerCbQuery();
  const newMode = await toggleHomeworkVisibility();
  const label = getHomeworkVisibilityLabel(newMode);
  await ctx.reply(`👥 Режим домашнего задания переключён.\n\nТеперь домашнее задание: ${label}.`, {
    reply_markup: { inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]] }
  });
}

async function handleCurrentLesson(ctx) {
  await ctx.answerCbQuery();
  try {
    const moscowNow = getMoscowNow(new Date());
    const bellMap = await LessonTimeService.getBellScheduleMap();
    const allRows = await scheduleService.findAll();
    let todayRows = allRows.filter((r) => r.dayOfWeek === moscowNow.dayOfWeek);
    // Fail-closed: ошибка чтения флага трактуется как «мультипрофиль включён».
    let enabled = true;
    try {
      const { isMultiprofileEnabled } = require('../utils/settings');
      enabled = await isMultiprofileEnabled();
    } catch (_e) {
      enabled = true;
    }
    if (enabled) {
      const { UserProfile } = require('../models');
      let profile = null;
      try {
        profile = await UserProfile.findByPk(ctx.from.id);
        if (!profile) profile = await UserProfile.findByPk(String(ctx.from.id));
      } catch (_e) {
        profile = null;
      }
      // Без профиля/класса не показываем нефильтрованные строки.
      if (!profile || !profile.classId) {
        await ctx.reply('❌ Профиль не выбран. Чтобы узнать текущий кабинет, выберите профиль.', {
          reply_markup: {
            inline_keyboard: [
              [{ text: '👋 Выбрать профиль', callback_data: 'select_profile' }],
              [{ text: '🔙 В меню', callback_data: 'back_to_menu' }]
            ]
          }
        });
        return;
      }
      const { isVisibleWithScope } = require('../utils/audience');
      todayRows = todayRows.filter((r) => isVisibleWithScope(r, profile, enabled));
    }
    const result = resolveCurrentLesson({ now: moscowNow, scheduleRows: todayRows, bellMap });
    const message = formatCurrentLessonMessage(result);
    await ctx.reply(message, {
      reply_markup: { inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]] }
    });
  } catch (error) {
    logger.error('Ошибка при получении текущего кабинета:', error && error.message ? error.message : String(error));
    await ctx.reply('❌ Не удалось определить текущий урок. Попробуйте позже.', {
      reply_markup: { inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]] }
    });
  }
}

async function handleBackToMenu(ctx) {
  await ctx.answerCbQuery();
  await handleStart(ctx);
}

async function handleSelectProfile(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  await ctx.scene.enter('selectProfile');
}

/**
 * P3 §13.3 — клавиатура навигации истории: неделя назад/вперёд + выбор месяца.
 * @param {number} weekOffset - текущее недельное окно
 * @returns {{inline_keyboard: Array}}
 */
function historyNavKeyboard(weekOffset) {
  const { getRecentMonths, HISTORY_MAX_WEEK_OFFSET } = require('../utils/history');
  const rows = [];
  const navRow = [];
  if (weekOffset < HISTORY_MAX_WEEK_OFFSET) {
    navRow.push({ text: '◀ Неделя назад', callback_data: `history_week:${weekOffset + 1}` });
  }
  if (weekOffset > 0) {
    navRow.push({ text: 'Вперёд ▶', callback_data: `history_week:${weekOffset - 1}` });
  }
  if (navRow.length) rows.push(navRow);
  const months = getRecentMonths(3).map((m) => ({ text: m.label, callback_data: m.callback }));
  // по 2 кнопки месяцев в ряд
  for (let i = 0; i < months.length; i += 2) {
    rows.push(months.slice(i, i + 2));
  }
  rows.push([{ text: '📅 Ввести дату', callback_data: 'history_date' }]);
  rows.push([{ text: '🔙 В меню', callback_data: 'back_to_menu' }]);
  return { inline_keyboard: rows };
}

/**
 * P3 §13.3 — вход в историю: текущее недельное окно (последние 7 дней).
 * @param {object} ctx
 */
async function handleHistory(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  try {
    if (await replyProfileRequiredIfNeeded(ctx)) return;
    const { getHistoryWeek, buildHistoryChunks } = require('../utils/history');
    const { days, offset, start, end } = await getHistoryWeek(ctx.from.id, 0);
    const tagCtx = await getTagContext().catch(() => null);
    const chunks = buildHistoryChunks(days, { tagCtx, start, end });
    await sendHtmlChunks(ctx, chunks, historyNavKeyboard(offset));
  } catch (error) {
    logger.error('Ошибка при получении истории:', error);
    await ctx.reply('❌ Не удалось получить историю. Попробуйте позже.', {
      reply_markup: backToMenuKeyboard.reply_markup
    });
  }
}

/**
 * P3 §13.3 — недельное окно истории (callback history_week:<offset>).
 * @param {object} ctx
 */
async function handleHistoryWeek(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  try {
    if (await replyProfileRequiredIfNeeded(ctx)) return;
    const data = (ctx.callbackQuery && ctx.callbackQuery.data) || '';
    const offset = Number(data.split(':')[1]) || 0;
    const { getHistoryWeek, buildHistoryChunks } = require('../utils/history');
    const { days, offset: real, start, end } = await getHistoryWeek(ctx.from.id, offset);
    const tagCtx = await getTagContext().catch(() => null);
    const chunks = buildHistoryChunks(days, { tagCtx, start, end });
    await sendHtmlChunks(ctx, chunks, historyNavKeyboard(real));
  } catch (error) {
    logger.error('Ошибка при получении истории:', error);
    await ctx.reply('❌ Не удалось получить историю. Попробуйте позже.', {
      reply_markup: backToMenuKeyboard.reply_markup
    });
  }
}

/**
 * P3 §13.3 — история за календарный месяц (callback history_month:<YYYY-MM>).
 * @param {object} ctx
 */
async function handleHistoryMonth(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  try {
    if (await replyProfileRequiredIfNeeded(ctx)) return;
    const data = (ctx.callbackQuery && ctx.callbackQuery.data) || '';
    const ym = (data.split(':')[1] || '').split('-');
    const year = Number(ym[0]);
    const month = Number(ym[1]);
    const { getHistoryMonth, buildHistoryChunks } = require('../utils/history');
    const { days, start, end } = await getHistoryMonth(ctx.from.id, year, month);
    const tagCtx = await getTagContext().catch(() => null);
    const chunks = buildHistoryChunks(days, { tagCtx, start, end });
    await sendHtmlChunks(ctx, chunks, historyNavKeyboard(0));
  } catch (error) {
    logger.error('Ошибка при получении истории:', error);
    await ctx.reply('❌ Не удалось получить историю. Попробуйте позже.', {
      reply_markup: backToMenuKeyboard.reply_markup
    });
  }
}

/**
 * P3 §13.3 — ввод даты истории: промпт `ДД.ММ` (год — текущий).
 * Ставит флаг ожидания в ctx.session, следующий текст разберёт handleHistoryDateInput.
 * @param {object} ctx
 */
async function handleHistoryDate(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  try {
    if (ctx.session) ctx.session.pendingHistoryDate = true;
  } catch (_e) {
    void _e;
  }
  const { HISTORY_DATE_PROMPT } = require('../utils/historyDate');
  await ctx.reply(HISTORY_DATE_PROMPT);
}

/**
 * P3 §13.3 — разбор введённой даты истории (текст вне сцен).
 * При ошибке — переспрос; будущая дата отклоняется; при успехе — компактный вид
 * одного дня через getHistoryForRange(date, date) + buildHistoryChunks.
 * @param {object} ctx
 * @returns {Promise<boolean>} true если сообщение потреблено (был pending-флаг)
 */
async function handleHistoryDateInput(ctx) {
  let pending = false;
  try {
    pending = !!(ctx.session && ctx.session.pendingHistoryDate);
  } catch (_e) {
    pending = false;
  }
  if (!pending) return false;
  const text = ctx.message && ctx.message.text ? ctx.message.text.trim() : '';
  // команды обрабатываются отдельно — флаг снимаем, сообщение не потребляем
  if (!text || text.startsWith('/')) {
    try {
      if (ctx.session) ctx.session.pendingHistoryDate = false;
    } catch (_e) {
      void _e;
    }
    return false;
  }
  const { parseHistoryDateInput, HISTORY_DATE_ERROR } = require('../utils/historyDate');
  let date;
  try {
    date = parseHistoryDateInput(text);
  } catch (_e) {
    await ctx.reply(HISTORY_DATE_ERROR);
    return true;
  }
  // История смотрит назад: будущая дата — явная ошибка, а не «пусто» за будущий диапазон.
  if (date > getMoscowToday()) {
    await ctx.reply('❌ Эта дата ещё не наступила. Введите прошедшую дату.');
    return true;
  }
  try {
    if (ctx.session) ctx.session.pendingHistoryDate = false;
  } catch (_e) {
    void _e;
  }
  try {
    if (await replyProfileRequiredIfNeeded(ctx)) return true;
    const { getHistoryForRange, buildHistoryChunks } = require('../utils/history');
    const days = await getHistoryForRange(ctx.from.id, date, date);
    const tagCtx = await getTagContext().catch(() => null);
    const chunks = buildHistoryChunks(days, { tagCtx, start: date, end: date });
    await sendHtmlChunks(ctx, chunks, historyNavKeyboard(0));
  } catch (error) {
    logger.error('Ошибка при получении истории за дату:', error);
    await ctx.reply('❌ Не удалось получить историю. Попробуйте позже.', {
      reply_markup: backToMenuKeyboard.reply_markup
    });
  }
  return true;
}

module.exports = {
  handleStart,
  handleHelp,
  handleAddHomework,
  handleAddHomeworkOnDate,
  handleHomeworkTomorrow,
  handleHomeworkWeek,
  handleHomeworkAll,
  handleHomeworkAllPage,
  handleManageSchedule,
  handleAdminManage,
  handleBackToMenu,
  handleToggleHomeworkVisibility,
  handleCurrentLesson,
  handleProfile,
  handleProfileToggleScope,
  handleSelectProfile,
  handleProfileEditClass,
  handleProfileEditTrack,
  handleProfileEditSubgroup,
  handleProfileReset,
  handleHistory,
  handleHistoryWeek,
  handleHistoryMonth,
  handleHistoryDate,
  handleHistoryDateInput
};
