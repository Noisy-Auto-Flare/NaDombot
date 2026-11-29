/**
 * getHomeworkForUpcomingDays: нормализация daysCount и календарной базы.
 * Модели/настройки замоканы — БД не нужна.
 */
jest.mock('../../src/models', () => ({
  Schedule: { findAll: jest.fn(async () => []) },
  Homework: { findAll: jest.fn(async () => []) }
}));

jest.mock('../../src/utils/settings', () => ({
  getHomeworkVisibility: jest.fn(async () => 'personal'),
  isMultiprofileEnabled: jest.fn(async () => false),
  HOMEWORK_VISIBILITY_SHARED: 'shared'
}));

const { getHomeworkForUpcomingDays } = require('../../src/utils/scheduleUtils');
const { toISODate } = require('../../src/utils/dateUtils');

const START_ISO = '2026-11-29';

describe('getHomeworkForUpcomingDays: daysCount', () => {
  test('1 день от строки YYYY-MM-DD', async () => {
    const days = await getHomeworkForUpcomingDays(null, START_ISO, 1);
    expect(days).toHaveLength(1);
    expect(toISODate(days[0].date)).toBe(START_ISO);
  });

  test('14 по умолчанию/Date', async () => {
    const days = await getHomeworkForUpcomingDays(null, new Date(2026, 10, 29, 12, 0, 0, 0));
    expect(days).toHaveLength(14);
    expect(toISODate(days[0].date)).toBe(START_ISO);
    expect(toISODate(days[13].date)).toBe('2026-12-12');
  });

  test('NaN/Infinity/не-число → 14', async () => {
    expect(await getHomeworkForUpcomingDays(null, START_ISO, Number.NaN)).toHaveLength(14);
    expect(await getHomeworkForUpcomingDays(null, START_ISO, Number.POSITIVE_INFINITY)).toHaveLength(14);
    expect(await getHomeworkForUpcomingDays(null, START_ISO, '7')).toHaveLength(14);
    expect(await getHomeworkForUpcomingDays(null, START_ISO, null)).toHaveLength(14);
  });

  test('14.7 → 14, 40 → 31, 0 → 1', async () => {
    expect(await getHomeworkForUpcomingDays(null, START_ISO, 14.7)).toHaveLength(14);
    expect(await getHomeworkForUpcomingDays(null, START_ISO, 40)).toHaveLength(31);
    expect(await getHomeworkForUpcomingDays(null, START_ISO, 0)).toHaveLength(1);
  });

  test('инвалидная база — throw, а не тихий сдвиг', async () => {
    await expect(getHomeworkForUpcomingDays(null, '2026-02-31', 1)).rejects.toThrow();
    await expect(getHomeworkForUpcomingDays(null, 'не-дата', 1)).rejects.toThrow();
    await expect(getHomeworkForUpcomingDays(null, new Date('invalid'), 1)).rejects.toThrow();
    await expect(getHomeworkForUpcomingDays(null, 42, 1)).rejects.toThrow('INVALID_START_DATE');
  });
});
