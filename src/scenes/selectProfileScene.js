const logger = require('../utils/logger');
const { Scenes } = require('telegraf');
const {
  getAvailableClasses,
  getAvailableTracks,
  getAvailableSubgroups,
  setUserProfile,
  getUserProfile
} = require('../utils/userProfile');
const { dismissKeyboard } = require('../utils/navigation');
const { Class, Track, Subgroup } = require('../models');
const { sanitizeButtonText } = require('../utils/keyboards');

const CANCEL_MSG = '❌ Выбор отменен, вы сможете выбрать позже через /profile';
const CLASS_INVALID_MSG = '❌ Класс не найден или недоступен. Выберите класс из списка.';
const TRACK_INVALID_MSG = '❌ Профиль не найден для выбранного класса. Выберите профиль из списка.';
const SUBGROUP_INVALID_MSG = '❌ Подгруппа не найдена или недоступна. Выберите подгруппу из списка.';

const CANCEL_NAV_KEYBOARD = {
  reply_markup: {
    inline_keyboard: [
      [{ text: '👤 Выбрать профиль', callback_data: 'select_profile' }],
      [{ text: '🔙 В меню', callback_data: 'back_to_menu' }]
    ]
  }
};

const SCOPE_OWN = 'select_scope:own';
const SCOPE_ALL = 'select_scope:all';

/**
 * Отмена онбординга: новый profile_cancel + старый schedule_cancel (совместимость).
 * @param {string} data
 * @returns {boolean}
 */
function isCancelData(data) {
  return data === 'profile_cancel' || data === 'schedule_cancel';
}

/**
 * Явный пропуск/пустое значение callback: null, '-', '' или литерал 'null'.
 * @param {unknown} value
 * @returns {boolean}
 */
function isSkipId(value) {
  if (value == null) return true;
  const s = String(value).trim();
  return s === '' || s === '-' || s === 'null';
}

/**
 * Проверка выбранного класса: существует и не отключён.
 * @param {string} classId
 * @returns {Promise<boolean>}
 */
async function isSelectableClass(classId) {
  if (isSkipId(classId)) return false;
  try {
    const cls = await Class.findByPk(String(classId).trim());
    return !!cls && cls.enabled !== false;
  } catch (e) {
    logger.error('isSelectableClass', e.message || e);
    return false;
  }
}

/**
 * Проверка трека: существует именно в выбранном классе.
 * null/'-'/'skip' — легитимный «без профиля».
 * @param {string|null} trackId
 * @param {string} classId
 * @returns {Promise<boolean>}
 */
async function isSelectableTrack(trackId, classId) {
  if (isSkipId(trackId)) return true;
  if (isSkipId(classId)) return false;
  try {
    const track = await Track.findOne({
      where: { id: String(trackId).trim(), classId: String(classId).trim() }
    });
    return !!track;
  } catch (e) {
    logger.error('isSelectableTrack', e.message || e);
    return false;
  }
}

/**
 * Проверка подгруппы: существует, активна и подходит классу
 * (classId подгруппы null → для всех классов).
 * null/'-'/'skip' — легитимный «без подгруппы».
 * @param {string|null} subgroupId
 * @param {string|null} classId
 * @returns {Promise<boolean>}
 */
async function isSelectableSubgroup(subgroupId, classId) {
  if (isSkipId(subgroupId)) return true;
  try {
    const subgroup = await Subgroup.findByPk(String(subgroupId).trim());
    if (!subgroup || subgroup.active === false) return false;
    if (subgroup.classId == null || String(subgroup.classId).trim() === '') return true;
    if (isSkipId(classId)) return false;
    return String(subgroup.classId).trim() === String(classId).trim();
  } catch (e) {
    logger.error('isSelectableSubgroup', e.message || e);
    return false;
  }
}

function buildClassKeyboard(classes) {
  const kb = [];
  for (const c of classes) {
    kb.push([{ text: sanitizeButtonText(String(c.id)), callback_data: `select_class:${c.id}` }]);
  }
  kb.push([{ text: '❌ Отменить', callback_data: 'profile_cancel' }]);
  return kb;
}

function buildTrackKeyboard(tracks) {
  const kb = [];
  for (const t of tracks) {
    kb.push([{ text: sanitizeButtonText(t.name), callback_data: `select_track:${t.id}` }]);
  }
  kb.push([{ text: '👀 Видеть всё', callback_data: SCOPE_ALL }]);
  kb.push([{ text: '❌ Отменить', callback_data: 'profile_cancel' }]);
  return kb;
}

function buildSubgroupKeyboard(subgroups) {
  const kb = [];
  for (const s of subgroups) {
    kb.push([{ text: sanitizeButtonText(s.teacher || s.name || s.id), callback_data: `select_subgroup:${s.id}` }]);
  }
  kb.push([{ text: '👀 Видеть всё', callback_data: SCOPE_ALL }]);
  kb.push([{ text: '❌ Отменить', callback_data: 'profile_cancel' }]);
  return kb;
}

function buildScopeForkKeyboard() {
  return [
    [{ text: '📚 Только своё → дальше', callback_data: SCOPE_OWN }],
    [{ text: '👀 Видеть всё', callback_data: SCOPE_ALL }],
    [{ text: '❌ Отменить', callback_data: 'profile_cancel' }]
  ];
}

async function showScopeFork(ctx) {
  await ctx.reply(
    '👥 Что показывать?\n\n📚 «Только своё» — уроки твоего профиля\n👀 «Видеть всё» — весь класс сразу (режим наблюдателя)',
    {
      reply_markup: { inline_keyboard: buildScopeForkKeyboard() }
    }
  );
}

/**
 * Сохранить scope='all': класс остаётся, остальные поля — null (P2 §3.1).
 * @param {object} ctx
 * @returns {Promise<void>}
 */
async function saveScopeAll(ctx) {
  await dismissKeyboard(ctx);
  const editMode = ctx.wizard.state.editMode || ctx.scene.state.edit;
  const original = ctx.wizard.state.originalProfile;
  const classId = ctx.wizard.state.classId || (original && original.classId);
  if (!classId) {
    await ctx.reply('❌ Нет выбранного класса. Начните заново через /profile');
    return ctx.scene.leave();
  }
  try {
    await setUserProfile(ctx.from.id, { classId, trackId: null, subgroupId: null, scope: 'all' });
  } catch (e) {
    logger.error('saveScopeAll', e.message || e);
    await ctx.reply('❌ Не удалось сохранить режим. Попробуйте позже через /profile');
    return ctx.scene.leave();
  }
  const prefix = editMode ? '✅ Режим обновлён' : '✅ Профиль сохранён';
  await ctx.reply(`${prefix}: ${classId} · Видеть всё\nТеперь покажу меню`);
  try {
    const { handleStart } = require('../handlers/commands');
    await handleStart(ctx);
  } catch (_e) {
    // fallback simple
  }
  return ctx.scene.leave();
}

async function finalizeProfile(ctx, subgroupId) {
  await dismissKeyboard(ctx);
  const { classId, trackId } = ctx.wizard.state;
  // normalize literal "null" / "-" / пустой выбор в null
  const finalSubgroupId = isSkipId(subgroupId) ? null : subgroupId;
  const finalTrackId = isSkipId(trackId) ? null : trackId || null;
  // if editMode is track/subgroup and originalProfile exists, keep unchanged fields where needed
  const editMode = ctx.wizard.state.editMode || ctx.scene.state.edit;
  const original = ctx.wizard.state.originalProfile;
  let saveClassId = classId;
  let saveTrackId = finalTrackId;
  let saveSubgroupId = finalSubgroupId;
  if (editMode && original) {
    if (editMode === 'track') {
      // class stays, subgroup stays unless we just finalized subgroup separately
      saveClassId = original.classId;
      // saveTrackId already set to new selection
      saveSubgroupId = finalSubgroupId !== undefined ? finalSubgroupId : original.subgroupId;
      // subgroup was not changed in track-only flow if we are finalizing via subgroup step later
      // when handling track selection we haven't finalized yet; finalize happens at subgroup step
    } else if (editMode === 'subgroup') {
      saveClassId = original.classId;
      saveTrackId = original.trackId;
      // saveSubgroupId already new
    }
    // for editMode class, all fields will be set via full flow, keep as is but ensure fallback to original subgroup/track if not yet set
    if (editMode === 'class' && original && (saveTrackId === undefined || saveSubgroupId === undefined)) {
      // will be filled during flow
    }
  }
  // scope: явный выбор из развилки → он; иначе сохранить исходный scope
  // (тоггл profile_toggle_scope — единственный меняющий scope).
  const scopeChoice = ctx.wizard.state.scopeChoice;
  const saveScope = scopeChoice || (original && original.scope) || 'own';
  try {
    await setUserProfile(ctx.from.id, {
      classId: saveClassId,
      trackId: saveTrackId,
      subgroupId: saveSubgroupId,
      scope: saveScope
    });
  } catch (e) {
    logger.error('finalizeProfile', e.message || e);
    await ctx.reply('❌ Не удалось сохранить профиль. Попробуйте позже через /profile');
    return ctx.scene.leave();
  }
  // build human labels
  let trackLabel = 'Общий';
  if (saveTrackId) {
    try {
      const t = await Track.findByPk(saveTrackId);
      trackLabel = t ? t.name : saveTrackId;
    } catch (_e) {
      trackLabel = saveTrackId;
    }
  }
  let subgroupLabel = 'Без группы';
  if (saveSubgroupId) {
    try {
      const s = await Subgroup.findByPk(saveSubgroupId);
      subgroupLabel = s ? s.teacher || s.name || s.id : saveSubgroupId;
    } catch (_e) {
      subgroupLabel = saveSubgroupId;
    }
  }
  const isEdit = !!(editMode || original);
  const prefix = isEdit ? '✅ Профиль обновлен' : '✅ Профиль сохранен';
  await ctx.reply(`${prefix}: ${saveClassId} ${trackLabel} ${subgroupLabel}\nТеперь покажу меню`);
  // показать меню
  try {
    const { handleStart } = require('../handlers/commands');
    await handleStart(ctx);
  } catch (_e) {
    // fallback simple
  }
  return ctx.scene.leave();
}

/**
 * После выбора «Только своё»: показать треки (или сразу подгруппы, если треков нет).
 * Переход — явным selectStep(3), т.к. вызываем из разных шагов (1/2).
 * @param {object} ctx
 */
async function showOwnNextStep(ctx) {
  await dismissKeyboard(ctx);
  ctx.wizard.state.scopeChoice = 'own';
  const goTrackStep = () => {
    if (typeof ctx.wizard.selectStep === 'function') ctx.wizard.selectStep(3);
    else ctx.wizard.cursor = 3;
  };
  const classId = ctx.wizard.state.classId;
  try {
    const grade = parseInt(String(classId), 10);
    const g = Number.isNaN(grade) ? 0 : grade;
    const tracks = await getAvailableTracks(classId);
    if (g < 10 || !tracks || tracks.length === 0) {
      ctx.wizard.state.trackId = null;
      const subgroups = await getAvailableSubgroups('английский', classId);
      const kb = buildSubgroupKeyboard(subgroups);
      await ctx.reply('У кого английский?', { reply_markup: { inline_keyboard: kb } });
      goTrackStep();
      return;
    }
    const kb = buildTrackKeyboard(tracks);
    await ctx.reply('Выберите профиль', { reply_markup: { inline_keyboard: kb } });
    goTrackStep();
  } catch (e) {
    logger.error('showOwnNextStep error', e.message || e);
    await ctx.reply('❌ Ошибка при загрузке профилей. Попробуйте позже.');
    return ctx.scene.leave();
  }
}

/**
 * Показать развилку scope и перейти на шаг 2 (вызываем из шагов 0/1).
 * @param {object} ctx
 */
async function showForkAndGo(ctx) {
  await showScopeFork(ctx);
  if (typeof ctx.wizard.selectStep === 'function') ctx.wizard.selectStep(2);
  else ctx.wizard.cursor = 2;
}

const selectProfileScene = new Scenes.WizardScene(
  'selectProfile',
  // Step 0 — entry: edit-диспетч или классы (с автоскипом единственного класса → развилка)
  async (ctx) => {
    if (ctx.callbackQuery && ctx.callbackQuery.data === 'back_to_menu') {
      await ctx.answerCbQuery().catch(() => {});
      return ctx.scene.leave();
    }
    if (ctx.callbackQuery && isCancelData(ctx.callbackQuery.data)) {
      await ctx.answerCbQuery().catch(() => {});
      await ctx.reply(CANCEL_MSG, CANCEL_NAV_KEYBOARD);
      return ctx.scene.leave();
    }
    const edit = ctx.scene.state.edit || ctx.wizard.state.editMode || null;
    // partial edit handling
    if (edit === 'track' || edit === 'subgroup' || edit === 'class') {
      ctx.wizard.state.editMode = edit;
      // preload original profile for merge
      try {
        const prof = await getUserProfile(ctx.from.id);
        if (prof) {
          ctx.wizard.state.originalProfile = {
            classId: prof.classId,
            trackId: prof.trackId,
            subgroupId: prof.subgroupId,
            scope: prof.scope
          };
          ctx.wizard.state.classId = prof.classId;
          ctx.wizard.state.trackId = prof.trackId;
          ctx.wizard.state.subgroupId = prof.subgroupId;
        }
      } catch (_e) {
        void _e;
      }
      if (edit === 'class') {
        // show class picker same as normal
        try {
          const classes = await getAvailableClasses();
          if (!classes || classes.length === 0) {
            await ctx.reply('❌ Нет доступных классов. Обратитесь к администратору.');
            return ctx.scene.leave();
          }
          const kb = buildClassKeyboard(classes);
          await ctx.reply('👋 Выберите класс', { reply_markup: { inline_keyboard: kb } });
          return ctx.wizard.next();
        } catch (e) {
          logger.error('selectProfile step0 edit class', e.message || e);
          await ctx.reply('❌ Ошибка при загрузке классов. Попробуйте позже.');
          return ctx.scene.leave();
        }
      }
      if (edit === 'track') {
        const prof = ctx.wizard.state.originalProfile;
        if (!prof || !prof.classId) {
          // no profile — fallback to full flow
          try {
            const classes = await getAvailableClasses();
            if (!classes || classes.length === 0) {
              await ctx.reply('❌ Нет доступных классов. Обратитесь к администратору.');
              return ctx.scene.leave();
            }
            if (classes.length === 1) {
              ctx.wizard.state.classId = classes[0].id;
              ctx.wizard.state.editMode = null;
              await showForkAndGo(ctx);
              return;
            }
            const kb = buildClassKeyboard(classes);
            await ctx.reply('👋 Выберите класс', { reply_markup: { inline_keyboard: kb } });
            ctx.wizard.state.editMode = null;
            return ctx.wizard.next();
          } catch (e) {
            logger.error('selectProfile edit track fallback', e.message || e);
            await ctx.reply('❌ Ошибка при загрузке классов. Попробуйте позже.');
            return ctx.scene.leave();
          }
        }
        // check grade <10 → no tracks
        const grade = parseInt(String(prof.classId), 10);
        const g = Number.isNaN(grade) ? 0 : grade;
        const tracks = await getAvailableTracks(prof.classId);
        if (g < 10 || !tracks || tracks.length === 0) {
          await ctx.reply('ℹ️ Для вашего класса нет выбора профиля. Профиль остается Общим.');
          // keep track null, go to subgroup edit? just keep as is
          ctx.wizard.state.trackId = null;
          // if track not applicable, finish directly keeping other fields
          try {
            await setUserProfile(ctx.from.id, {
              classId: prof.classId,
              trackId: null,
              subgroupId: prof.subgroupId,
              scope: (prof && prof.scope) || 'own'
            });
            await ctx.reply('✅ Профиль обновлен: ' + prof.classId + ' Общий ' + (prof.subgroupId || 'Без группы'));
            try {
              const { handleStart } = require('../handlers/commands');
              await handleStart(ctx);
            } catch (_e) {
              void _e;
            }
            return ctx.scene.leave();
          } catch (e) {
            logger.error('edit track no tracks finalize', e.message || e);
            await ctx.reply('❌ Не удалось сохранить профиль. Попробуйте позже через /profile');
            return ctx.scene.leave();
          }
        }
        const kb = buildTrackKeyboard(tracks);
        await ctx.reply('🧬 Выберите профиль', { reply_markup: { inline_keyboard: kb } });
        // jump to track handling step (index 3)
        if (typeof ctx.wizard.selectStep === 'function') {
          ctx.wizard.selectStep(3);
        } else {
          ctx.wizard.cursor = 3;
        }
        return;
      }
      if (edit === 'subgroup') {
        const prof = ctx.wizard.state.originalProfile;
        if (!prof || !prof.classId) {
          try {
            const classes = await getAvailableClasses();
            if (!classes || classes.length === 0) {
              await ctx.reply('❌ Нет доступных классов. Обратитесь к администратору.');
              return ctx.scene.leave();
            }
            if (classes.length === 1) {
              ctx.wizard.state.classId = classes[0].id;
              ctx.wizard.state.editMode = null;
              await showForkAndGo(ctx);
              return;
            }
            const kb = buildClassKeyboard(classes);
            await ctx.reply('👋 Выберите класс', { reply_markup: { inline_keyboard: kb } });
            ctx.wizard.state.editMode = null;
            return ctx.wizard.next();
          } catch (e) {
            logger.error('selectProfile edit subgroup fallback', e.message || e);
            await ctx.reply('❌ Ошибка при загрузке классов. Попробуйте позже.');
            return ctx.scene.leave();
          }
        }
        try {
          const subgroups = await getAvailableSubgroups('английский', prof.classId);
          const kb = buildSubgroupKeyboard(subgroups);
          await ctx.reply('👩‍🏫 У кого английский?', { reply_markup: { inline_keyboard: kb } });
          // jump to track/subgroup handling step (index 3, handles both)
          if (typeof ctx.wizard.selectStep === 'function') {
            ctx.wizard.selectStep(3);
          } else {
            ctx.wizard.cursor = 3;
          }
          return;
        } catch (e) {
          logger.error('selectProfile edit subgroup', e.message || e);
          await ctx.reply('❌ Ошибка при загрузке подгрупп. Попробуйте позже.');
          return ctx.scene.leave();
        }
      }
    }
    // normal flow — класс: один доступный → молча подставляем и сразу развилка (A1)
    try {
      const classes = await getAvailableClasses();
      if (!classes || classes.length === 0) {
        await ctx.reply('❌ Нет доступных классов. Обратитесь к администратору.');
        return ctx.scene.leave();
      }
      if (classes.length === 1) {
        ctx.wizard.state.classId = classes[0].id;
        await showForkAndGo(ctx);
        return;
      }
      const kb = buildClassKeyboard(classes);
      await ctx.reply('👋 Выберите класс', { reply_markup: { inline_keyboard: kb } });
      return ctx.wizard.next();
    } catch (e) {
      logger.error('selectProfile step0', e.message || e);
      await ctx.reply('❌ Ошибка при загрузке классов. Попробуйте позже.');
      return ctx.scene.leave();
    }
  },
  // Step 1 — выбор класса → развилка scope (P2 §3.1)
  async (ctx) => {
    if (ctx.callbackQuery) {
      const data = ctx.callbackQuery.data;
      if (isCancelData(data) || data === 'back_to_menu') {
        await ctx.answerCbQuery().catch(() => {});
        await ctx.reply(CANCEL_MSG, CANCEL_NAV_KEYBOARD);
        return ctx.scene.leave();
      }
      if (data.startsWith('select_class:')) {
        await ctx.answerCbQuery().catch(() => {});
        const classId = data.split(':').slice(1).join(':').trim();
        // Не доверяем callback_data: класс может быть подделан/удалён/выключен.
        if (!(await isSelectableClass(classId))) {
          await ctx.reply(CLASS_INVALID_MSG);
          return;
        }
        await dismissKeyboard(ctx);
        ctx.wizard.state.classId = classId;
        await showForkAndGo(ctx);
        return;
      }
      // развилка могла быть показана уже на step 0 (автоскип класса) — обработать здесь же
      if (data === SCOPE_OWN) {
        await ctx.answerCbQuery().catch(() => {});
        return showOwnNextStep(ctx);
      }
      if (data === SCOPE_ALL) {
        await ctx.answerCbQuery().catch(() => {});
        return saveScopeAll(ctx);
      }
      await ctx.answerCbQuery().catch(() => {});
      return;
    }
    // текстовые сообщения игнорируем
  },
  // Step 2 — развилка scope после явного выбора класса
  async (ctx) => {
    if (ctx.callbackQuery) {
      const data = ctx.callbackQuery.data;
      if (isCancelData(data) || data === 'back_to_menu') {
        await ctx.answerCbQuery().catch(() => {});
        await ctx.reply(CANCEL_MSG, CANCEL_NAV_KEYBOARD);
        return ctx.scene.leave();
      }
      if (data === SCOPE_OWN) {
        await ctx.answerCbQuery().catch(() => {});
        return showOwnNextStep(ctx);
      }
      if (data === SCOPE_ALL) {
        await ctx.answerCbQuery().catch(() => {});
        return saveScopeAll(ctx);
      }
      await ctx.answerCbQuery().catch(() => {});
      return;
    }
  },
  // Step 3 — обработка выбора трека ИЛИ подгруппы (если трек скипнут) + третья кнопка scope
  async (ctx) => {
    if (ctx.callbackQuery) {
      const data = ctx.callbackQuery.data;
      if (isCancelData(data) || data === 'back_to_menu') {
        await ctx.answerCbQuery().catch(() => {});
        await ctx.reply(CANCEL_MSG, CANCEL_NAV_KEYBOARD);
        return ctx.scene.leave();
      }
      if (data === SCOPE_ALL) {
        await ctx.answerCbQuery().catch(() => {});
        return saveScopeAll(ctx);
      }
      if (data.startsWith('select_track:')) {
        await ctx.answerCbQuery().catch(() => {});
        const trackId = data.split(':').slice(1).join(':').trim();
        const editMode = ctx.wizard.state.editMode;
        const original = ctx.wizard.state.originalProfile;
        const classIdForValidation = editMode === 'track' && original ? original.classId : ctx.wizard.state.classId;
        // Не доверяем callback_data: трек должен существовать в выбранном классе.
        if (!(await isSelectableTrack(trackId, classIdForValidation))) {
          await ctx.reply(TRACK_INVALID_MSG);
          return;
        }
        await dismissKeyboard(ctx);
        ctx.wizard.state.trackId = isSkipId(trackId) ? null : trackId;
        // if editMode track — after picking new track we should save directly preserving subgroup
        if (editMode === 'track') {
          const finalTrackId = isSkipId(trackId) ? null : trackId;
          const finalClassId = original ? original.classId : ctx.wizard.state.classId;
          const finalSubgroupId = original ? original.subgroupId : null;
          try {
            await setUserProfile(ctx.from.id, {
              classId: finalClassId,
              trackId: finalTrackId,
              subgroupId: finalSubgroupId,
              scope: (original && original.scope) || 'own'
            });
            let trackLabel = finalTrackId || 'Общий';
            if (finalTrackId) {
              try {
                const t = await Track.findByPk(finalTrackId);
                trackLabel = t ? t.name : finalTrackId;
              } catch (_e) {
                trackLabel = finalTrackId;
              }
            }
            let subLabel = finalSubgroupId || 'Без группы';
            if (finalSubgroupId) {
              try {
                const s = await Subgroup.findByPk(finalSubgroupId);
                subLabel = s ? s.teacher || s.name || s.id : finalSubgroupId;
              } catch (_e) {
                subLabel = finalSubgroupId;
              }
            }
            await ctx.reply(`✅ Профиль обновлен: ${finalClassId} ${trackLabel} ${subLabel}\nТеперь покажу меню`);
            try {
              const { handleStart } = require('../handlers/commands');
              await handleStart(ctx);
            } catch (_e) {
              void _e;
            }
            return ctx.scene.leave();
          } catch (e) {
            logger.error('edit track finalize', e.message || e);
            await ctx.reply('❌ Не удалось сохранить профиль. Попробуйте позже через /profile');
            return ctx.scene.leave();
          }
        }
        try {
          const classId = ctx.wizard.state.classId;
          const subgroups = await getAvailableSubgroups('английский', classId);
          const kb = buildSubgroupKeyboard(subgroups);
          await ctx.reply('У кого английский?', { reply_markup: { inline_keyboard: kb } });
          return ctx.wizard.next();
        } catch (e) {
          logger.error('select_track error', e.message || e);
          await ctx.reply('❌ Ошибка при загрузке подгрупп. Попробуйте позже.');
          return ctx.scene.leave();
        }
      }
      if (data.startsWith('select_subgroup:')) {
        // это случай когда трек был скипнут и второй шаг уже ждёт подгруппу (grade<10) или edit subgroup direct
        await ctx.answerCbQuery().catch(() => {});
        const subgroupId = data.split(':').slice(1).join(':').trim();
        // for edit subgroup, finalize with original class/track
        const editMode = ctx.wizard.state.editMode;
        const original = ctx.wizard.state.originalProfile;
        const classIdForValidation =
          (editMode === 'subgroup' || editMode === 'track') && original ? original.classId : ctx.wizard.state.classId;
        // Не доверяем callback_data: подгруппа должна быть активной и подходить классу.
        if (!(await isSelectableSubgroup(subgroupId, classIdForValidation))) {
          await ctx.reply(SUBGROUP_INVALID_MSG);
          return;
        }
        await dismissKeyboard(ctx);
        if (editMode === 'subgroup' || editMode === 'track') {
          if (editMode === 'subgroup' && original) {
            // directly save
            const finalSubgroupId = isSkipId(subgroupId) ? null : subgroupId;
            try {
              await setUserProfile(ctx.from.id, {
                classId: original.classId,
                trackId: original.trackId,
                subgroupId: finalSubgroupId,
                scope: (original && original.scope) || 'own'
              });
              let trackLabel = original.trackId || 'Общий';
              if (original.trackId) {
                try {
                  const t = await Track.findByPk(original.trackId);
                  trackLabel = t ? t.name : original.trackId;
                } catch (_e) {
                  trackLabel = original.trackId;
                }
              }
              let subLabel = finalSubgroupId || 'Без группы';
              if (finalSubgroupId) {
                try {
                  const s = await Subgroup.findByPk(finalSubgroupId);
                  subLabel = s ? s.teacher || s.name || s.id : finalSubgroupId;
                } catch (_e) {
                  subLabel = finalSubgroupId;
                }
              }
              await ctx.reply(`✅ Профиль обновлен: ${original.classId} ${trackLabel} ${subLabel}\nТеперь покажу меню`);
              try {
                const { handleStart } = require('../handlers/commands');
                await handleStart(ctx);
              } catch (_e) {
                void _e;
              }
              return ctx.scene.leave();
            } catch (e) {
              logger.error('edit subgroup finalize', e.message || e);
              await ctx.reply('❌ Не удалось сохранить профиль. Попробуйте позже через /profile');
              return ctx.scene.leave();
            }
          }
        }
        return finalizeProfile(ctx, subgroupId);
      }
      await ctx.answerCbQuery().catch(() => {});
      return;
    }
  },
  // Step 4 — обработка выбора подгруппы (после трека) + третья кнопка scope
  async (ctx) => {
    if (ctx.callbackQuery) {
      const data = ctx.callbackQuery.data;
      if (isCancelData(data) || data === 'back_to_menu') {
        await ctx.answerCbQuery().catch(() => {});
        await ctx.reply(CANCEL_MSG, CANCEL_NAV_KEYBOARD);
        return ctx.scene.leave();
      }
      if (data === SCOPE_ALL) {
        await ctx.answerCbQuery().catch(() => {});
        return saveScopeAll(ctx);
      }
      if (data.startsWith('select_subgroup:')) {
        await ctx.answerCbQuery().catch(() => {});
        const subgroupId = data.split(':').slice(1).join(':').trim();
        const original = ctx.wizard.state.originalProfile;
        const classIdForValidation = ctx.wizard.state.classId || (original && original.classId);
        if (!(await isSelectableSubgroup(subgroupId, classIdForValidation))) {
          await ctx.reply(SUBGROUP_INVALID_MSG);
          return;
        }
        await dismissKeyboard(ctx);
        return finalizeProfile(ctx, subgroupId);
      }
      await ctx.answerCbQuery().catch(() => {});
    }
  }
);

module.exports = selectProfileScene;
module.exports.buildSubgroupKeyboard = buildSubgroupKeyboard;
module.exports.dismissKeyboard = dismissKeyboard;
module.exports.buildTrackKeyboard = buildTrackKeyboard;
module.exports.buildClassKeyboard = buildClassKeyboard;
module.exports.CANCEL_NAV_KEYBOARD = CANCEL_NAV_KEYBOARD;
