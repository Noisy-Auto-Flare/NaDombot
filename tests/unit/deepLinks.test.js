/**
 * Deep links добавления ДЗ: payload hwadd_<scheduleId>_<YYYY-MM-DD>.
 * Чистые синхронные тесты, БД не нужна.
 */
const {
  isValidBotUsername,
  buildHomeworkAddPayload,
  buildHomeworkAddUrl,
  parseHomeworkAddPayload
} = require('../../src/utils/deepLinks');

describe('deepLinks: username', () => {
  test('валидные Telegram username (5..32, A-Za-z0-9_)', () => {
    expect(isValidBotUsername('school_bot')).toBe(true);
    expect(isValidBotUsername('a'.repeat(5))).toBe(true);
    expect(isValidBotUsername('a'.repeat(32))).toBe(true);
  });

  test('невалидные username → false', () => {
    for (const value of [null, undefined, '', 'bot', 'a'.repeat(33), 'bad-name', 'bad name', 'бот', 123]) {
      expect(isValidBotUsername(value)).toBe(false);
    }
  });
});

describe('deepLinks: payload', () => {
  test('build: hwadd_<id>_<ISO>', () => {
    expect(buildHomeworkAddPayload(12, '2026-11-30')).toBe('hwadd_12_2026-11-30');
    expect(buildHomeworkAddPayload('12', '2026-11-30')).toBe('hwadd_12_2026-11-30');
  });

  test('build: невалидный id/дата → null', () => {
    for (const [id, date] of [
      [0, '2026-11-30'],
      [-1, '2026-11-30'],
      [1.5, '2026-11-30'],
      ['x', '2026-11-30'],
      [1, '2026-02-31'],
      [1, '30.11.2026'],
      [1, '2026-11-30T00:00:00'],
      [1, null],
      [true, '2026-11-30'],
      [[12], '2026-11-30'],
      [' 12 ', '2026-11-30']
    ]) {
      expect(buildHomeworkAddPayload(id, date)).toBeNull();
    }
  });

  test('parse: точный формат, без хвостов', () => {
    expect(parseHomeworkAddPayload('hwadd_12_2026-11-30')).toEqual({ scheduleId: 12, isoDate: '2026-11-30' });
  });

  test('parse: malformed/лишний текст/невалидная дата → null', () => {
    for (const payload of [
      'hwadd_12_2026-11-30_extra',
      'hwadd_12_2026-11-30 ',
      'hwadd_0_2026-11-30',
      'hwadd_01_2026-11-30',
      'hwadd_-1_2026-11-30',
      'hwadd_12_2026-13-01',
      'hwadd_12_2026-02-31',
      'hwadd_12',
      'hwadd__2026-11-30',
      'start_hwadd_12_2026-11-30',
      '',
      null
    ]) {
      expect(parseHomeworkAddPayload(payload)).toBeNull();
    }
  });
});

describe('deepLinks: URL', () => {
  test('build URL: t.me/<bot>?start=<payload>', () => {
    expect(buildHomeworkAddUrl('school_bot', 12, '2026-11-30')).toBe(
      'https://t.me/school_bot?start=hwadd_12_2026-11-30'
    );
  });

  test('build URL: невалидный username/id/дата → null', () => {
    expect(buildHomeworkAddUrl('bot', 12, '2026-11-30')).toBeNull();
    expect(buildHomeworkAddUrl('bad-name', 12, '2026-11-30')).toBeNull();
    expect(buildHomeworkAddUrl('school_bot', 0, '2026-11-30')).toBeNull();
    expect(buildHomeworkAddUrl('school_bot', 12, '2026-02-31')).toBeNull();
  });

  test('round-trip: payload из URL парсится обратно', () => {
    const url = buildHomeworkAddUrl('school_bot', 12, '2026-11-30');
    const payload = new URL(url).searchParams.get('start');
    expect(parseHomeworkAddPayload(payload)).toEqual({ scheduleId: 12, isoDate: '2026-11-30' });
  });
});
