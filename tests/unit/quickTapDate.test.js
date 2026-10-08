/**
 * Регрессия транскрипта: tap по быстрой кнопке прошедшего сегодня урока
 * давал тот же будний день через неделю (Чт 15.10) вместо ближайшего
 * будущего урока предмета (Пт 09.10 / Вт 13.10).
 * Корень: nextDateForSchedule(row) считал getNextDayOfWeek(today, row.dayOfWeek).
 * Лечение: proceedWithSchedule идёт через resolveNearestFuture.
 */
jest.mock('../../src/models', () => ({
  Schedule: { findAll: jest.fn() },
  Homework: { findAll: jest.fn() },
  UserProfile: { findByPk: jest.fn() }
}));

jest.mock('../../src/utils/settings', () => ({
  getHomeworkVisibility: jest.fn(),
  HOMEWORK_VISIBILITY_SHARED: 'shared',
  isMultiprofileEnabled: jest.fn()
}));

jest.mock('../../src/services/LessonTimeService', () => ({
  getBellScheduleMap: jest.fn()
}));

const { Schedule } = require('../../src/models');
const { isMultiprofileEnabled } = require('../../src/utils/settings');
const { getBellScheduleMap } = require('../../src/services/LessonTimeService');
const { resolveNearestFuture, findNextLesson } = require('../../src/utils/scheduleUtils');
const { getMoscowDayOfWeek } = require('../../src/utils/moscowTime');

// Расклад транскрипта: Чт 08.10.2026 — Английский L4 + Пт L2, Русский L6 (Чт) + L6 (Вт), Литература L7 (Чт) + L4 (Пт)
const TRANSCRIPT_ROWS = [
  { id: 11, subjectName: 'Английский', dayOfWeek: 3, lessonNumber: 4 },
  { id: 12, subjectName: 'Английский', dayOfWeek: 4, lessonNumber: 2 },
  { id: 13, subjectName: 'Русский язык', dayOfWeek: 3, lessonNumber: 6 },
  { id: 14, subjectName: 'Русский язык', dayOfWeek: 1, lessonNumber: 6 },
  { id: 15, subjectName: 'Литература', dayOfWeek: 3, lessonNumber: 7 },
  { id: 16, subjectName: 'Литература', dayOfWeek: 4, lessonNumber: 4 }
];

const BELLS = new Map([
  [1, { start: '08:30', end: '09:15' }],
  [2, { start: '09:25', end: '10:10' }],
  [3, { start: '10:25', end: '11:10' }],
  [4, { start: '11:20', end: '12:05' }],
  [5, { start: '12:25', end: '13:10' }],
  [6, { start: '13:30', end: '14:15' }],
  [7, { start: '14:25', end: '15:10' }],
  [8, { start: '15:25', end: '16:10' }],
  [9, { start: '16:25', end: '17:10' }],
  [10, { start: '17:25', end: '18:10' }]
]);

function ymd(date) {
  return [date.getFullYear(), date.getMonth(), date.getDate()];
}

// Чт 08.10.2026 15:15 МСК = 12:15 UTC (все три тапнутых слота L4/L6/L7 уже прошли)
const TRANSCRIPT_NOW = new Date(Date.UTC(2026, 9, 8, 12, 15, 0));
// То же утро 08:00 МСК — сегодняшние слоты ещё впереди
const MORNING_NOW = new Date(Date.UTC(2026, 9, 8, 5, 0, 0));

beforeEach(() => {
  jest.clearAllMocks();
  isMultiprofileEnabled.mockResolvedValue(false);
  getBellScheduleMap.mockResolvedValue(BELLS);
  Schedule.findAll.mockResolvedValue([...TRANSCRIPT_ROWS]);
});

describe('транскрипт Чт 08.10 15:15 МСК: tap по прошедшему уроку', () => {
  test('санity: момент — Чт 15:15 по Москве', () => {
    expect(getMoscowDayOfWeek(TRANSCRIPT_NOW)).toBe(3);
  });

  test('Английский (tap Чт L4) → Пт 09.10 L2, а не Чт 15.10', async () => {
    const res = await resolveNearestFuture({ subjectName: 'Английский', now: TRANSCRIPT_NOW, profile: null });
    expect(res).not.toBeNull();
    expect(res.schedule.id).toBe(12);
    expect(res.schedule.lessonNumber).toBe(2);
    expect(ymd(res.date)).toEqual([2026, 9, 9]);
  });

  test('Русский (tap Чт L6) → Вт 13.10 L6, а не Чт 15.10', async () => {
    const res = await resolveNearestFuture({ subjectName: 'Русский язык', now: TRANSCRIPT_NOW, profile: null });
    expect(res).not.toBeNull();
    expect(res.schedule.id).toBe(14);
    expect(res.schedule.lessonNumber).toBe(6);
    expect(ymd(res.date)).toEqual([2026, 9, 13]);
  });

  test('Литература (tap Чт L7) → Пт 09.10 L4, а не Чт 15.10', async () => {
    const res = await resolveNearestFuture({ subjectName: 'Литература', now: TRANSCRIPT_NOW, profile: null });
    expect(res).not.toBeNull();
    expect(res.schedule.id).toBe(16);
    expect(res.schedule.lessonNumber).toBe(4);
    expect(ymd(res.date)).toEqual([2026, 9, 9]);
  });
});

describe('слот сегодня впереди (утро) → сегодня', () => {
  test('Английский утром Чт 08:00 → сегодня Чт 08.10 L4', async () => {
    const res = await resolveNearestFuture({ subjectName: 'Английский', now: MORNING_NOW, profile: null });
    expect(res).not.toBeNull();
    expect(res.schedule.id).toBe(11);
    expect(ymd(res.date)).toEqual([2026, 9, 8]);
  });

  test('Русский утром Чт 08:00 → сегодня Чт 08.10 L6', async () => {
    const res = await resolveNearestFuture({ subjectName: 'Русский язык', now: MORNING_NOW, profile: null });
    expect(res).not.toBeNull();
    expect(res.schedule.id).toBe(13);
    expect(ymd(res.date)).toEqual([2026, 9, 8]);
  });
});

describe('контракт findNextLesson не изменился (day-level, без звонков)', () => {
  test('с Чт днём — ближайший день строго позже (Пт), сегодняшний игнор', async () => {
    // findNextLesson day-level: сегодня (Чт) никогда не возвращается, даже утром —
    // именно поэтому tap-пути нужен отдельный time-aware резолвер, а не он.
    const day = await findNextLesson('Английский', TRANSCRIPT_NOW, null);
    expect(day.schedule.dayOfWeek).toBe(4);
    const morning = await findNextLesson('Английский', MORNING_NOW, null);
    expect(morning.schedule.dayOfWeek).toBe(4);
  });
});

describe('границы резолвера', () => {
  test('нет совпадений → null', async () => {
    const res = await resolveNearestFuture({ subjectName: 'Химия', now: TRANSCRIPT_NOW, profile: null });
    expect(res).toBeNull();
  });

  test('ничья по дате: preferScheduleId уважает явный выбор', async () => {
    Schedule.findAll.mockResolvedValue([
      { id: 21, subjectName: 'Английский', dayOfWeek: 4, lessonNumber: 2 },
      { id: 22, subjectName: 'Английский', dayOfWeek: 4, lessonNumber: 2 }
    ]);
    const res = await resolveNearestFuture({
      subjectName: 'Английский',
      now: TRANSCRIPT_NOW,
      profile: null,
      preferScheduleId: 22
    });
    expect(res.schedule.id).toBe(22);
    expect(ymd(res.date)).toEqual([2026, 9, 9]);
  });
});
