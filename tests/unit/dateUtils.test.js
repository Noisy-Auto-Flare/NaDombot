const { toISODate } = require('../../src/utils/dateUtils');

describe('dateUtils.toISODate', () => {
  test('локальная календарная дата без UTC-сдвига', () => {
    // Поздний вечер локального времени не должен «уехать» на следующий день.
    expect(toISODate(new Date(2026, 0, 5, 23, 30, 0, 0))).toBe('2026-01-05');
    expect(toISODate(new Date(2026, 11, 31, 23, 59, 59, 999))).toBe('2026-12-31');
  });

  test('ведущие нули месяца и дня', () => {
    expect(toISODate(new Date(2026, 0, 1, 12))).toBe('2026-01-01');
    expect(toISODate(new Date(2026, 8, 9, 12))).toBe('2026-09-09');
  });

  test('високосный день', () => {
    expect(toISODate(new Date(2024, 1, 29, 12))).toBe('2024-02-29');
  });

  test('совпадает с прежней inline-формулой', () => {
    const samples = [
      new Date(2024, 0, 1, 0, 0, 0, 0),
      new Date(2024, 11, 31, 23, 59, 0, 0),
      new Date(2026, 5, 15, 12, 0, 0, 0),
      new Date(2028, 1, 29, 18, 30, 0, 0),
    ];
    for (const date of samples) {
      const legacy = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
        date.getDate()
      ).padStart(2, '0')}`;
      expect(toISODate(date)).toBe(legacy);
    }
  });
});
