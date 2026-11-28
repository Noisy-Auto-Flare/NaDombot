/**
 * P0: hw_date обязан принимать только scheduleId из показанного пикера этой даты
 * и только урок того предмета, для которого строили пикер. hw_variants без
 * профиля при включённом мультипрофиле — fail closed (никаких чужих ID/кабинетов).
 * Временная SQLite, прод-БД не трогаем.
 */

'use strict';

const { setupTempDb, cleanupTempDb } = require('../e2e/db');

const tmpDir = setupTempDb('int-hw-date-binding-');

jest.setTimeout(60000);

const { syncDatabase, sequelize } = require('../../src/config/database');
const { User, Homework } = require('../../src/models');
const { setMultiprofileEnabled, setHomeworkVisibility } = require('../../src/utils/settings');
const { setUserProfile } = require('../../src/utils/userProfile');
const scheduleService = require('../../src/services/scheduleService');
const { getMoscowToday, getCalendarDayOfWeek } = require('../../src/utils/moscowTime');
const addHomeworkOnDateScene = require('../../src/scenes/addHomeworkOnDateScene');
const { createMockCtx, replyTexts, replyButtons } = require('../e2e/mockCtx');

const TECH = 8201;
const NOPROFILE = 8202;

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
const TOMORROW_ISO = isoOf(TOMORROW);
const TOMORROW_DOW = getCalendarDayOfWeek(TOMORROW);

let math;
let physics;
let socVariant1;
let socVariant2;

function makeCtx(userId, callbackData, wizardState = {}) {
  const { ctx, calls } = createMockCtx({ userId, callbackData, wizardState });
  return { ctx, calls };
}

beforeAll(async () => {
  await syncDatabase();
  await setMultiprofileEnabled(true);
  await setHomeworkVisibility('personal');

  await User.create({ userId: TECH, firstName: 'Ivan', username: 'ivan' });
  await User.create({ userId: NOPROFILE, firstName: 'NoProfile', username: 'noprofile' });
  await setUserProfile(TECH, { classId: '10А', trackId: 'tech', subgroupId: null, scope: 'own' });

  math = await scheduleService.create({
    dayOfWeek: TOMORROW_DOW,
    lessonNumber: 1,
    subjectName: 'Математика',
    room: '101',
    classId: '10А',
    trackId: 'tech',
    subgroupId: null
  });
  physics = await scheduleService.create({
    dayOfWeek: TOMORROW_DOW,
    lessonNumber: 2,
    subjectName: 'Физика',
    room: '202',
    classId: '10А',
    trackId: 'tech',
    subgroupId: null
  });
  // Чужие варианты того же дня: видны только soc-профилю.
  socVariant1 = await scheduleService.create({
    dayOfWeek: TOMORROW_DOW,
    lessonNumber: 3,
    subjectName: 'ОбществознаниеЧужое',
    room: '301',
    classId: '10А',
    trackId: 'soc',
    subgroupId: null
  });
  socVariant2 = await scheduleService.create({
    dayOfWeek: TOMORROW_DOW,
    lessonNumber: 4,
    subjectName: 'ОбществознаниеЧужое',
    room: '302',
    classId: '10А',
    trackId: 'soc',
    subgroupId: null
  });
});

afterAll(async () => {
  await sequelize.close();
  cleanupTempDb(tmpDir);
});

describe('buildDateScheduleMap', () => {
  test('привязывает isoDate к id всех вариантов этого дня', () => {
    const map = addHomeworkOnDateScene.buildDateScheduleMap([math, physics], TODAY);
    expect(map[TOMORROW_ISO]).toEqual(expect.arrayContaining([math.id, physics.id]));
    expect(map[TOMORROW_ISO]).toHaveLength(2);
  });
});

describe('hw_date:<iso>:<scheduleId> — subject/picker binding', () => {
  test('поддельный урок другого предмета отклоняется, записи нет', async () => {
    const countBefore = await Homework.count();
    const state = {
      subjectName: 'Математика',
      dateScheduleIds: { [TOMORROW_ISO]: [math.id, physics.id] }
    };
    const { ctx, calls } = makeCtx(TECH, `hw_date:${TOMORROW_ISO}:${physics.id}`, state);
    await addHomeworkOnDateScene.steps[1](ctx);

    const text = replyTexts(calls).join('\n');
    expect(text).toContain('не соответствует выбранному предмету');
    expect(text).not.toContain('введите текст домашнего задания');
    expect(ctx.wizard.state.scheduleId).toBeUndefined();
    expect(calls.left).toBe(true);
    expect(await Homework.count()).toBe(countBefore);
  });

  test('scheduleId не из карты показанных дат отклоняется', async () => {
    const state = {
      subjectName: 'Физика',
      dateScheduleIds: { [TOMORROW_ISO]: [math.id] }
    };
    const { ctx, calls } = makeCtx(TECH, `hw_date:${TOMORROW_ISO}:${physics.id}`, state);
    await addHomeworkOnDateScene.steps[1](ctx);

    const text = replyTexts(calls).join('\n');
    expect(text).toContain('Вариант не найден');
    expect(text).not.toContain('введите текст домашнего задания');
    expect(ctx.wizard.state.scheduleId).toBeUndefined();
    expect(calls.left).toBe(true);
  });

  test('устаревшая клавиатура без карты дат отклоняется', async () => {
    const state = { subjectName: 'Математика' };
    const { ctx, calls } = makeCtx(TECH, `hw_date:${TOMORROW_ISO}:${math.id}`, state);
    await addHomeworkOnDateScene.steps[1](ctx);

    const text = replyTexts(calls).join('\n');
    expect(text).toContain('Вариант не найден');
    expect(text).not.toContain('введите текст домашнего задания');
    expect(calls.left).toBe(true);
  });

  test('валидный урок своего предмета принимается (только приглашение ввести текст)', async () => {
    const countBefore = await Homework.count();
    const state = {
      subjectName: 'Математика',
      dateScheduleIds: { [TOMORROW_ISO]: [math.id, physics.id] }
    };
    const { ctx, calls } = makeCtx(TECH, `hw_date:${TOMORROW_ISO}:${math.id}`, state);
    await addHomeworkOnDateScene.steps[1](ctx);

    const text = replyTexts(calls).join('\n');
    expect(text).toContain('введите текст домашнего задания');
    expect(ctx.wizard.state.scheduleId).toBe(math.id);
    expect(ctx.wizard.state.subjectName).toBe('Математика');
    expect(ctx.wizard.cursor).toBe(1);
    // Приглашение — ещё не запись.
    expect(await Homework.count()).toBe(countBefore);
  });
});

describe('hw_variants:<iso> — fail closed без профиля/для чужого трека', () => {
  test('без профиля: ни вариантов, ни кабинетов, ни scheduleId', async () => {
    const state = { subjectName: 'ОбществознаниеЧужое' };
    const { ctx, calls } = makeCtx(NOPROFILE, `hw_variants:${TOMORROW_ISO}`, state);
    await addHomeworkOnDateScene.steps[1](ctx);

    const text = replyTexts(calls).join('\n');
    expect(text.toLowerCase()).toContain('профиль не выбран');
    expect(text).not.toContain('ОбществознаниеЧужое');
    expect(text).not.toContain('301');
    expect(text).not.toContain('302');
    expect(ctx.wizard.state.pendingVariants).toBeUndefined();
    const buttons = replyButtons(calls);
    expect(buttons.some((b) => b.startsWith('hw_variant:'))).toBe(false);
    expect(buttons).toContain('select_profile');
  });

  test('чужой трек: варианты не найдены, ID/кабинеты не утекают', async () => {
    const state = { subjectName: 'ОбществознаниеЧужое' };
    const { ctx, calls } = makeCtx(TECH, `hw_variants:${TOMORROW_ISO}`, state);
    await addHomeworkOnDateScene.steps[1](ctx);

    const text = replyTexts(calls).join('\n');
    expect(text).toContain('Варианты не найдены');
    expect(text).not.toContain(String(socVariant1.id));
    expect(text).not.toContain(String(socVariant2.id));
    expect(text).not.toContain('301');
    expect(text).not.toContain('302');
    expect(ctx.wizard.state.pendingVariants).toBeUndefined();
    expect(replyButtons(calls).some((b) => b.startsWith('hw_variant:'))).toBe(false);
  });
});
