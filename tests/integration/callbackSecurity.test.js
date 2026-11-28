/**
 * P0 — поддельные/протухшие callback'и сцен домашнего задания:
 * quick:<id>, hw_date:<iso>:<id>, hw_variant:<id>:<iso>.
 * Проверяем fail-closed доступ, числа, будний день, окно пикера и строгую дату.
 * Временная SQLite, прод-БД не трогаем.
 */

'use strict';

const { setupTempDb, cleanupTempDb } = require('../e2e/db');

const tmpDir = setupTempDb('int-callback-security-');

jest.setTimeout(60000);

const { syncDatabase, sequelize } = require('../../src/config/database');
const { User } = require('../../src/models');
const { setMultiprofileEnabled, setHomeworkVisibility } = require('../../src/utils/settings');
const { setUserProfile } = require('../../src/utils/userProfile');
const scheduleService = require('../../src/services/scheduleService');
const { getMoscowToday, getCalendarDayOfWeek } = require('../../src/utils/moscowTime');
const addHomeworkScene = require('../../src/scenes/addHomeworkScene');
const addHomeworkOnDateScene = require('../../src/scenes/addHomeworkOnDateScene');
const { createMockCtx, replyTexts, replyButtons } = require('../e2e/mockCtx');

const TECH = 7101;
const NOPROFILE = 7102;

function addDays(date, days) {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

function isoOf(date) {
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${mm}-${dd}`;
}

const TODAY = getMoscowToday();
const TOMORROW = addDays(TODAY, 1);
const TODAY_ISO = isoOf(TODAY);
const TOMORROW_ISO = isoOf(TOMORROW);
const LATE_ISO = isoOf(addDays(TODAY, 15));

let visibleTech;
let variantTech2;
let foreignSoc;
let wrongDay;
let todaySchedule;
let lateSchedule;

/**
 * Мок ctx + текст answerCbQuery.
 * @param {number} userId
 * @param {string|null} callbackData
 * @param {object} [wizardState]
 * @returns {{ctx: object, calls: object, answers: Array<string|undefined>}}
 */
function makeCtx(userId, callbackData = null, wizardState = {}) {
  const { ctx, calls } = createMockCtx({ userId, callbackData, wizardState });
  const answers = [];
  ctx.answerCbQuery = async (text) => {
    answers.push(text);
    calls.answered += 1;
    return true;
  };
  return { ctx, calls, answers };
}

beforeAll(async () => {
  await syncDatabase();
  await setMultiprofileEnabled(true);
  await setHomeworkVisibility('personal');

  await User.create({ userId: TECH, firstName: 'Ivan', username: 'ivan' });
  await User.create({ userId: NOPROFILE, firstName: 'NoProfile', username: 'noprofile' });
  await setUserProfile(TECH, { classId: '10А', trackId: 'tech', subgroupId: null, scope: 'own' });

  visibleTech = await scheduleService.create({
    dayOfWeek: getCalendarDayOfWeek(TOMORROW),
    lessonNumber: 5,
    subjectName: 'ПроверкаДат',
    room: '101',
    classId: '10А',
    trackId: 'tech',
    subgroupId: null
  });
  // Второй вариант того же предмета/дня — для hw_variants (plural) пикера
  variantTech2 = await scheduleService.create({
    dayOfWeek: getCalendarDayOfWeek(TOMORROW),
    lessonNumber: 3,
    subjectName: 'ПроверкаДат',
    room: '102',
    classId: '10А',
    trackId: 'tech',
    subgroupId: null
  });
  foreignSoc = await scheduleService.create({
    dayOfWeek: getCalendarDayOfWeek(TOMORROW),
    lessonNumber: 5,
    subjectName: 'ПроверкаДатЧужая',
    room: '202',
    classId: '10А',
    trackId: 'soc',
    subgroupId: null
  });
  wrongDay = await scheduleService.create({
    dayOfWeek: (getCalendarDayOfWeek(TOMORROW) + 1) % 7,
    lessonNumber: 6,
    subjectName: 'ПроверкаДатДругая',
    room: '303',
    classId: '10А',
    trackId: 'tech',
    subgroupId: null
  });
  todaySchedule = await scheduleService.create({
    dayOfWeek: getCalendarDayOfWeek(TODAY),
    lessonNumber: 7,
    subjectName: 'ПроверкаДатСегодня',
    room: '404',
    classId: '10А',
    trackId: 'tech',
    subgroupId: null
  });
  lateSchedule = await scheduleService.create({
    dayOfWeek: getCalendarDayOfWeek(addDays(TODAY, 15)),
    lessonNumber: 8,
    subjectName: 'ПроверкаДатПоздно',
    room: '505',
    classId: '10А',
    trackId: 'tech',
    subgroupId: null
  });
});

afterAll(async () => {
  await sequelize.close();
  cleanupTempDb(tmpDir);
});

describe('quick:<id> — поддельный/нечисловой id', () => {
  test.each(['quick:0', 'quick:-1', 'quick:1.5', 'quick:abc'])(
    '%s: не ищем в БД и не продолжаем сцену',
    async (callbackData) => {
      const spy = jest.spyOn(scheduleService, 'findById');
      try {
        const { ctx, calls, answers } = makeCtx(TECH, callbackData);
        await addHomeworkScene.steps[1](ctx);
        await addHomeworkOnDateScene.steps[1](ctx);
        expect(spy).not.toHaveBeenCalled();
        expect(calls.replies).toEqual([]);
        expect(answers).toEqual(['❌ Урок не найден', '❌ Урок не найден']);
      } finally {
        spy.mockRestore();
      }
    }
  );

  test('несуществующий id → «Урок не найден», сцена не продолжается', async () => {
    const { ctx, calls, answers } = makeCtx(TECH, 'quick:999999');
    await addHomeworkScene.steps[1](ctx);
    expect(answers).toContain('❌ Урок не найден');
    expect(calls.replies).toEqual([]);
    expect(ctx.wizard.state.scheduleId).toBeUndefined();
  });

  test('видимый урок → сцена продолжает (нет ложного блока)', async () => {
    const { ctx, calls } = makeCtx(TECH, `quick:${visibleTech.id}`);
    await addHomeworkScene.steps[1](ctx);
    expect(replyTexts(calls).join('\n')).toContain('введите текст домашнего задания');
    expect(ctx.wizard.state.scheduleId).toBe(visibleTech.id);
  });

  test('addHomework: чужой урок при мультипрофиле → «Урок недоступен», без продолжения', async () => {
    const { ctx, calls, answers } = makeCtx(TECH, `quick:${foreignSoc.id}`);
    await addHomeworkScene.steps[1](ctx);
    expect(answers).toContain('❌ Урок недоступен');
    expect(calls.replies).toEqual([]);
    expect(ctx.wizard.state.scheduleId).toBeUndefined();
  });

  test('addHomeworkOnDate: чужой урок при мультипрофиле → «Урок недоступен»', async () => {
    const { ctx, calls, answers } = makeCtx(TECH, `quick:${foreignSoc.id}`);
    await addHomeworkOnDateScene.steps[1](ctx);
    expect(answers).toContain('❌ Урок недоступен');
    expect(calls.replies).toEqual([]);
  });

  test('addHomeworkOnDate: без профиля при мультипрофиле → fail closed', async () => {
    const { ctx, calls, answers } = makeCtx(NOPROFILE, `quick:${visibleTech.id}`);
    await addHomeworkOnDateScene.steps[1](ctx);
    expect(answers).toContain('❌ Урок недоступен');
    expect(calls.replies).toEqual([]);
  });

  test('addHomeworkOnDate: видимый урок → пикер дат', async () => {
    const { ctx, calls } = makeCtx(TECH, `quick:${visibleTech.id}`);
    await addHomeworkOnDateScene.steps[1](ctx);
    const text = replyTexts(calls).join('\n');
    expect(text).toContain('Выберите дату');
    expect(ctx.wizard.state.subjectName).toBe(visibleTech.subjectName);
  });
});

describe('proceedWithSchedule — fail closed без фолбэка на поддельный schedule', () => {
  test('чужой schedule при мультипрофиле → отказ и выход из сцены', async () => {
    const { ctx, calls } = makeCtx(TECH);
    await addHomeworkScene.proceedWithSchedule(ctx, foreignSoc);
    expect(replyTexts(calls).join('\n')).toContain('Урок недоступен');
    expect(calls.left).toBe(true);
    expect(ctx.wizard.state.scheduleId).toBeUndefined();
    expect(ctx.wizard.state.date).toBeUndefined();
  });

  test('без профиля при мультипрофиле → отказ (fail closed)', async () => {
    const { ctx, calls } = makeCtx(NOPROFILE);
    await addHomeworkScene.proceedWithSchedule(ctx, visibleTech);
    expect(replyTexts(calls).join('\n')).toContain('Урок недоступен');
    expect(calls.left).toBe(true);
  });
});

describe('hw_date:<iso>:<scheduleId>', () => {
  test('валидная дата в окне и совпадающий будний день → шаг ввода текста', async () => {
    const state = {
      subjectName: visibleTech.subjectName,
      dateScheduleIds: { [TOMORROW_ISO]: [visibleTech.id, variantTech2.id] }
    };
    const { ctx, calls } = makeCtx(TECH, `hw_date:${TOMORROW_ISO}:${visibleTech.id}`, state);
    await addHomeworkOnDateScene.steps[1](ctx);
    expect(replyTexts(calls).join('\n')).toContain('введите текст домашнего задания');
    expect(ctx.wizard.state.scheduleId).toBe(visibleTech.id);
    expect(ctx.wizard.cursor).toBe(1);
  });

  test('чужой будний день → «не соответствует», без продолжения', async () => {
    const { ctx, calls } = makeCtx(TECH, `hw_date:${TOMORROW_ISO}:${wrongDay.id}`);
    await addHomeworkOnDateScene.steps[1](ctx);
    const text = replyTexts(calls).join('\n');
    expect(text).toContain('не соответствует выбранной дате');
    expect(ctx.wizard.cursor).toBe(0);
    expect(ctx.wizard.state.scheduleId).toBeUndefined();
  });

  test('сегодня (вне окна: завтра..+14) → «вне доступного диапазона»', async () => {
    const { ctx, calls } = makeCtx(TECH, `hw_date:${TODAY_ISO}:${todaySchedule.id}`);
    await addHomeworkOnDateScene.steps[1](ctx);
    expect(replyTexts(calls).join('\n')).toContain('вне доступного диапазона');
    expect(ctx.wizard.cursor).toBe(0);
  });

  test('сегодня+15 (вне окна) → «вне доступного диапазона»', async () => {
    const { ctx, calls } = makeCtx(TECH, `hw_date:${LATE_ISO}:${lateSchedule.id}`);
    await addHomeworkOnDateScene.steps[1](ctx);
    expect(replyTexts(calls).join('\n')).toContain('вне доступного диапазона');
    expect(ctx.wizard.cursor).toBe(0);
  });

  test.each(['2026-02-31', '2026-13-99', '2026-00-00', '2026-1-1'])(
    'невалидная дата %s → «Некорректная дата», без продолжения',
    async (isoDate) => {
      const { ctx, calls } = makeCtx(TECH, `hw_date:${isoDate}:${visibleTech.id}`);
      await addHomeworkOnDateScene.steps[1](ctx);
      expect(replyTexts(calls).join('\n')).toContain('Некорректная дата');
      expect(ctx.wizard.cursor).toBe(0);
    }
  );

  test('несуществующий scheduleId → «Урок не найден»', async () => {
    const { ctx, calls } = makeCtx(TECH, `hw_date:${TOMORROW_ISO}:999999`);
    await addHomeworkOnDateScene.steps[1](ctx);
    expect(replyTexts(calls).join('\n')).toContain('Урок не найден');
    expect(calls.left).toBe(true);
  });

  test('нечисловой scheduleId → «Урок не найден»', async () => {
    const { ctx, calls } = makeCtx(TECH, `hw_date:${TOMORROW_ISO}:abc`);
    await addHomeworkOnDateScene.steps[1](ctx);
    expect(replyTexts(calls).join('\n')).toContain('Урок не найден');
    expect(calls.left).toBe(true);
  });

  test('чужой урок при мультипрофиле → «Урок недоступен» (fail closed)', async () => {
    const { ctx, calls } = makeCtx(TECH, `hw_date:${TOMORROW_ISO}:${foreignSoc.id}`);
    await addHomeworkOnDateScene.steps[1](ctx);
    expect(replyTexts(calls).join('\n')).toContain('Урок недоступен');
    expect(calls.left).toBe(true);
    expect(ctx.wizard.state.scheduleId).toBeUndefined();
  });

  test('без профиля при мультипрофиле → «Урок недоступен» (fail closed)', async () => {
    const { ctx, calls } = makeCtx(NOPROFILE, `hw_date:${TOMORROW_ISO}:${visibleTech.id}`);
    await addHomeworkOnDateScene.steps[1](ctx);
    expect(replyTexts(calls).join('\n')).toContain('Урок недоступен');
    expect(calls.left).toBe(true);
  });
});

describe('hw_variants:<iso> — источник pendingDate для hw_variant', () => {
  test('дата в окне → пикер вариантов + pendingDate сохранён', async () => {
    const state = { subjectName: 'ПроверкаДат' };
    const { ctx, calls } = makeCtx(TECH, `hw_variants:${TOMORROW_ISO}`, state);
    await addHomeworkOnDateScene.steps[1](ctx);
    expect(replyTexts(calls).join('\n')).toContain('несколько вариантов');
    expect(ctx.wizard.state.pendingDate).toBe(TOMORROW_ISO);
    expect(ctx.wizard.state.pendingVariants).toEqual(
      expect.arrayContaining([visibleTech.id, variantTech2.id])
    );
  });

  test('дата вне окна (сегодня+15) → «вне доступного диапазона», pendingDate не ставится', async () => {
    const state = { subjectName: 'ПроверкаДат' };
    const { ctx, calls } = makeCtx(TECH, `hw_variants:${LATE_ISO}`, state);
    await addHomeworkOnDateScene.steps[1](ctx);
    expect(replyTexts(calls).join('\n')).toContain('вне доступного диапазона');
    expect(ctx.wizard.state.pendingDate).toBeUndefined();
    expect(ctx.wizard.state.pendingVariants).toBeUndefined();
  });

  test.each(['2026-02-31', '2026-13-99', '2026-00-00', '2026-1-1'])(
    'невалидная дата %s → «Некорректная дата»',
    async (isoDate) => {
      const state = { subjectName: 'ПроверкаДат' };
      const { ctx, calls } = makeCtx(TECH, `hw_variants:${isoDate}`, state);
      await addHomeworkOnDateScene.steps[1](ctx);
      expect(replyTexts(calls).join('\n')).toContain('Некорректная дата');
      expect(ctx.wizard.state.pendingDate).toBeUndefined();
    }
  );

  test('без профиля при мультипрофиле: ни вариантов, ни ID/кабинетов/предметов', async () => {
    const state = { subjectName: 'ПроверкаДат' };
    const { ctx, calls } = makeCtx(NOPROFILE, `hw_variants:${TOMORROW_ISO}`, state);
    await addHomeworkOnDateScene.steps[1](ctx);

    const text = replyTexts(calls).join('\n');
    expect(text.toLowerCase()).toContain('профиль не выбран');
    expect(text).not.toContain('ПроверкаДат');
    expect(text).not.toContain(String(visibleTech.id));
    expect(text).not.toContain(String(variantTech2.id));
    expect(text).not.toContain('101');
    expect(text).not.toContain('102');
    expect(ctx.wizard.state.pendingVariants).toBeUndefined();
    const buttons = replyButtons(calls);
    expect(buttons.some((b) => b.startsWith('hw_variant:'))).toBe(false);
    expect(buttons).toContain('select_profile');
  });

  test('чужой трек при мультипрофиле: варианты не найдены, данные не утекают', async () => {
    const state = { subjectName: 'ПроверкаДатЧужая' };
    const { ctx, calls } = makeCtx(TECH, `hw_variants:${TOMORROW_ISO}`, state);
    await addHomeworkOnDateScene.steps[1](ctx);

    const text = replyTexts(calls).join('\n');
    expect(text).toContain('Варианты не найдены');
    expect(text).not.toContain('ПроверкаДатЧужая');
    expect(text).not.toContain(String(foreignSoc.id));
    expect(text).not.toContain('202');
    expect(ctx.wizard.state.pendingVariants).toBeUndefined();
    expect(replyButtons(calls).some((b) => b.startsWith('hw_variant:'))).toBe(false);
  });
});

describe('hw_variant:<scheduleId>:<iso>', () => {
  test('showDateVariantPicker сохраняет pendingDate', async () => {
    const { ctx } = makeCtx(TECH);
    await addHomeworkOnDateScene.showDateVariantPicker(ctx, TOMORROW_ISO, [visibleTech, foreignSoc]);
    expect(ctx.wizard.state.pendingDate).toBe(TOMORROW_ISO);
    expect(ctx.wizard.state.pendingVariants).toEqual(
      expect.arrayContaining([visibleTech.id, foreignSoc.id])
    );
  });

  test('валидный вариант из пикера и совпадающий будний день → шаг ввода текста', async () => {
    const state = { pendingDate: TOMORROW_ISO, pendingVariants: [visibleTech.id] };
    const { ctx, calls } = makeCtx(TECH, `hw_variant:${visibleTech.id}:${TOMORROW_ISO}`, state);
    await addHomeworkOnDateScene.steps[1](ctx);
    expect(replyTexts(calls).join('\n')).toContain('введите текст домашнего задания');
    expect(ctx.wizard.state.scheduleId).toBe(visibleTech.id);
  });

  test('pendingDate не совпадает с callback-датой → «Вариант не найден»', async () => {
    const otherIso = isoOf(addDays(TODAY, 7));
    const state = { pendingDate: TOMORROW_ISO, pendingVariants: [visibleTech.id] };
    const { ctx, calls } = makeCtx(TECH, `hw_variant:${visibleTech.id}:${otherIso}`, state);
    await addHomeworkOnDateScene.steps[1](ctx);
    expect(replyTexts(calls).join('\n')).toContain('Вариант не найден');
    expect(ctx.wizard.cursor).toBe(0);
  });

  test('scheduleId не из pendingVariants → «Вариант не найден»', async () => {
    const state = { pendingDate: TOMORROW_ISO, pendingVariants: [foreignSoc.id] };
    const { ctx, calls } = makeCtx(TECH, `hw_variant:${visibleTech.id}:${TOMORROW_ISO}`, state);
    await addHomeworkOnDateScene.steps[1](ctx);
    expect(replyTexts(calls).join('\n')).toContain('Вариант не найден');
    expect(ctx.wizard.cursor).toBe(0);
  });

  test('дата не соответствует буднему дню урока → «не соответствует выбранной дате»', async () => {
    const state = { pendingDate: TOMORROW_ISO, pendingVariants: [wrongDay.id] };
    const { ctx, calls } = makeCtx(TECH, `hw_variant:${wrongDay.id}:${TOMORROW_ISO}`, state);
    await addHomeworkOnDateScene.steps[1](ctx);
    expect(replyTexts(calls).join('\n')).toContain('не соответствует выбранной дате');
    expect(ctx.wizard.cursor).toBe(0);
  });

  test.each(['2026-02-31', '2026-13-99', '2026-00-00', '2026-1-1'])(
    'невалидная дата %s → «Некорректная дата»',
    async (isoDate) => {
      const state = { pendingDate: isoDate, pendingVariants: [visibleTech.id] };
      const { ctx, calls } = makeCtx(TECH, `hw_variant:${visibleTech.id}:${isoDate}`, state);
      await addHomeworkOnDateScene.steps[1](ctx);
      expect(replyTexts(calls).join('\n')).toContain('Некорректная дата');
      expect(ctx.wizard.cursor).toBe(0);
    }
  );

  test('чужой урок при мультипрофиле → «Урок недоступен» (fail closed)', async () => {
    const state = { pendingDate: TOMORROW_ISO, pendingVariants: [foreignSoc.id] };
    const { ctx, calls } = makeCtx(TECH, `hw_variant:${foreignSoc.id}:${TOMORROW_ISO}`, state);
    await addHomeworkOnDateScene.steps[1](ctx);
    expect(replyTexts(calls).join('\n')).toContain('Урок недоступен');
    expect(calls.left).toBe(true);
  });

  test('без профиля при мультипрофиле → «Урок недоступен» (fail closed)', async () => {
    const state = { pendingDate: TOMORROW_ISO, pendingVariants: [visibleTech.id] };
    const { ctx, calls } = makeCtx(NOPROFILE, `hw_variant:${visibleTech.id}:${TOMORROW_ISO}`, state);
    await addHomeworkOnDateScene.steps[1](ctx);
    expect(replyTexts(calls).join('\n')).toContain('Урок недоступен');
    expect(calls.left).toBe(true);
  });
});

describe('isDateWithinPickerWindow', () => {
  test('завтра и сегодня+14 — в окне, сегодня и сегодня+15 — нет', () => {
    expect(addHomeworkOnDateScene.isDateWithinPickerWindow(TOMORROW, TODAY)).toBe(true);
    expect(addHomeworkOnDateScene.isDateWithinPickerWindow(addDays(TODAY, 14), TODAY)).toBe(true);
    expect(addHomeworkOnDateScene.isDateWithinPickerWindow(TODAY, TODAY)).toBe(false);
    expect(addHomeworkOnDateScene.isDateWithinPickerWindow(addDays(TODAY, 15), TODAY)).toBe(false);
    expect(addHomeworkOnDateScene.isDateWithinPickerWindow(new Date('invalid'), TODAY)).toBe(false);
  });
});
