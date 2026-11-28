/**
 * P0 fail-closed: ошибка чтения флага multiprofile не должна открывать
 * нефильтрованные строки расписания/быстрых кнопок/текущего урока.
 * Временная SQLite, прод-БД не трогаем.
 */

'use strict';

const { setupTempDb, cleanupTempDb } = require('../e2e/db');

const tmpDir = setupTempDb('int-fail-closed-scope-');

jest.setTimeout(60000);

const { syncDatabase, sequelize } = require('../../src/config/database');
const { User } = require('../../src/models');
const { setMultiprofileEnabled } = require('../../src/utils/settings');
const settings = require('../../src/utils/settings');
const { setUserProfile } = require('../../src/utils/userProfile');
const scheduleService = require('../../src/services/scheduleService');
const {
  getScheduleForDay,
  findNextLesson,
  resolveNearestFuture
} = require('../../src/utils/scheduleUtils');
const { getRecentLessonRows } = require('../../src/utils/recentLessons');
const { isVisibleWithScope } = require('../../src/utils/audience');
const { getMoscowDayOfWeek } = require('../../src/utils/moscowTime');
const { handleCurrentLesson } = require('../../src/handlers/commands');
const { createMockCtx, replyTexts, replyButtons } = require('../e2e/mockCtx');

const OWNER = 8101;
const NOPROFILE = 8102;

let ownMath;
let foreignMath;
let todaySecret;

beforeAll(async () => {
  await syncDatabase();
  await setMultiprofileEnabled(true);

  await User.create({ userId: OWNER, firstName: 'Owner', username: 'owner' });
  await User.create({ userId: NOPROFILE, firstName: 'NoProfile', username: 'noprofile' });
  await setUserProfile(OWNER, { classId: '10А', trackId: 'tech', subgroupId: null, scope: 'own' });

  ownMath = await scheduleService.create({
    dayOfWeek: 0,
    lessonNumber: 1,
    subjectName: 'Математика',
    room: '101',
    classId: '10А',
    trackId: null,
    subgroupId: null
  });
  foreignMath = await scheduleService.create({
    dayOfWeek: 0,
    lessonNumber: 2,
    subjectName: 'Математика',
    room: '202',
    classId: '10Б',
    trackId: null,
    subgroupId: null
  });
  todaySecret = await scheduleService.create({
    dayOfWeek: getMoscowDayOfWeek(new Date()),
    lessonNumber: 7,
    subjectName: 'СекретКанарейка',
    room: '303',
    classId: '10Б',
    trackId: null,
    subgroupId: null
  });
});

afterAll(async () => {
  await sequelize.close();
  cleanupTempDb(tmpDir);
});

describe('ошибка чтения флага = мультипрофиль включён (fail-closed)', () => {
  let spy;

  beforeEach(() => {
    spy = jest.spyOn(settings, 'isMultiprofileEnabled').mockRejectedValue(new Error('settings db down'));
  });

  afterEach(() => {
    spy.mockRestore();
  });

  test('getScheduleForDay без профиля → [], а не все строки', async () => {
    expect(await getScheduleForDay(0, null)).toEqual([]);
  });

  test('getScheduleForDay с профилем → только свой класс', async () => {
    const rows = await getScheduleForDay(0, { classId: '10А', trackId: null, subgroupId: null, scope: 'own' });
    const ids = rows.map((r) => r.id);
    expect(ids).toContain(ownMath.id);
    expect(ids).not.toContain(foreignMath.id);
    expect(ids).not.toContain(todaySecret.id);
  });

  test('findNextLesson без профиля → null', async () => {
    const from = new Date(Date.UTC(2026, 9, 5, 9, 0, 0)); // Mon 12:00 MSK
    expect(await findNextLesson('Математика', from, null)).toBeNull();
  });

  test('resolveNearestFuture без профиля → null', async () => {
    const res = await resolveNearestFuture({ subjectName: 'Математика', now: new Date(), profile: null });
    expect(res).toBeNull();
  });

  test('recentLessons без профиля → [] (не все строки)', async () => {
    const now = new Date(Date.UTC(2026, 9, 5, 15, 0, 0)); // Mon 18:00 MSK
    expect(await getRecentLessonRows({ now, profile: null })).toEqual([]);
  });

  test('handleCurrentLesson без профиля → «Профиль не выбран», чужих строк нет', async () => {
    const { ctx, calls } = createMockCtx({ userId: NOPROFILE, firstName: 'NoProfile' });
    await handleCurrentLesson(ctx);
    const text = replyTexts(calls).join('\n');
    expect(text.toLowerCase()).toContain('профиль не выбран');
    expect(text).not.toContain('СекретКанарейка');
    expect(text).not.toContain('303');
    expect(replyButtons(calls)).toContain('select_profile');
  });
});

describe('isVisibleWithScope: scope=all без класса — fail closed', () => {
  test('класс есть с обеих сторон и совпадает → видимо', () => {
    expect(isVisibleWithScope({ classId: '10А', trackId: 'tech' }, { classId: '10А', scope: 'all' }, true)).toBe(true);
  });

  test('нет класса у урока или у профиля → невидимо', () => {
    expect(isVisibleWithScope({ classId: null }, { classId: '10А', scope: 'all' }, true)).toBe(false);
    expect(isVisibleWithScope({ classId: '10А' }, { classId: null, scope: 'all' }, true)).toBe(false);
    expect(isVisibleWithScope({}, { scope: 'all' }, true)).toBe(false);
  });

  test('чужой класс → невидимо', () => {
    expect(isVisibleWithScope({ classId: '10Б' }, { classId: '10А', scope: 'all' }, true)).toBe(false);
  });

  test('master OFF по-прежнему видит всё', () => {
    expect(isVisibleWithScope({ classId: null }, { classId: null }, false)).toBe(true);
  });
});
