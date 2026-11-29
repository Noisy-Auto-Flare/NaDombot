/**
 * История: готовые HTML-чанки (заголовок/продолжение), single-date header,
 * отсутствие header-only сообщений, future-date guard и wiring хендлеров.
 * Чистые данные + моки истории/настроек, БД не нужна.
 */
jest.mock('../../src/utils/settings', () => {
  const actual = jest.requireActual('../../src/utils/settings');
  return {
    ...actual,
    getMultiprofileState: jest.fn(async () => ({ enabled: false, ok: true }))
  };
});

jest.mock('../../src/utils/scheduleUtils', () => {
  const actual = jest.requireActual('../../src/utils/scheduleUtils');
  return {
    ...actual,
    getTagContext: jest.fn(async () => null)
  };
});

jest.mock('../../src/utils/history', () => {
  const actual = jest.requireActual('../../src/utils/history');
  return {
    ...actual,
    getHistoryWeek: jest.fn(),
    getHistoryMonth: jest.fn(),
    getHistoryForRange: jest.fn()
  };
});

const history = require('../../src/utils/history');
const { assertBalancedHtml, MESSAGE_CHUNK_LIMIT } = require('../../src/utils/html');
const { createMockCtx, replyTexts, replyButtons } = require('../e2e/mockCtx');
const {
  handleHistory,
  handleHistoryWeek,
  handleHistoryMonth,
  handleHistoryDateInput
} = require('../../src/handlers/commands');

const CONT_HEADER = '📜 <b>История</b> · <i>продолжение</i>';

/**
 * Один день с уроками.
 * @param {Date} date
 * @param {Array<{id:number, lessonNumber:number, subjectName:string, content:string}>} lessons
 * @returns {{date: Date, schedules: Array, homeworks: Array}}
 */
function dayData(date, lessons) {
  return {
    date,
    schedules: lessons.map((l) => ({
      id: l.id,
      lessonNumber: l.lessonNumber,
      subjectName: l.subjectName,
      trackId: null,
      subgroupId: null
    })),
    homeworks: lessons.map((l) => ({
      scheduleId: l.id,
      content: l.content,
      updatedAt: new Date('2026-11-29T10:00:00.000Z')
    }))
  };
}

function smallDay() {
  return dayData(new Date(2026, 10, 20, 12, 0, 0), [
    { id: 1, lessonNumber: 2, subjectName: 'Биология', content: '§ 12 повторить' }
  ]);
}

describe('buildHistoryChunks: заголовки и чанкинг', () => {
  test('один день: одна дата без диапазона; контент в первом чанке', () => {
    const date = new Date(2026, 10, 29, 12, 0, 0);
    const chunks = history.buildHistoryChunks([smallDay()], { start: date, end: date });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toContain('📜 <b>История</b>');
    expect(chunks[0]).toContain('29.11.2026');
    expect(chunks[0]).not.toContain('–');
    expect(chunks[0]).toContain('20.11 — Биология: § 12 повторить');
    assertBalancedHtml(chunks[0]);
  });

  test('диапазон разных дат остаётся диапазоном', () => {
    const start = new Date(2026, 10, 20, 12, 0, 0);
    const end = new Date(2026, 10, 26, 12, 0, 0);
    const chunks = history.buildHistoryChunks([smallDay()], { start, end });
    expect(chunks[0]).toContain('20.11.2026 – 26.11.2026');
  });

  test('>4000: каждый чанк ≤4000, сбалансирован; продолжения с заголовком; нет header-only', () => {
    const lessons = Array.from({ length: 5 }, (_, i) => ({
      id: i + 1,
      lessonNumber: i + 1,
      subjectName: `Предмет-${i + 1}`,
      content: 'Т'.repeat(5000)
    }));
    const date = new Date(2026, 10, 29, 12, 0, 0);
    const chunks = history.buildHistoryChunks([dayData(date, lessons)], { start: date, end: date });
    expect(chunks.length).toBeGreaterThan(2);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(MESSAGE_CHUNK_LIMIT);
      assertBalancedHtml(chunk);
      expect(chunk).not.toBe('📜 <b>История</b>');
      expect(chunk).not.toBe(CONT_HEADER);
    }
    expect(chunks[0].startsWith('📜 <b>История</b>')).toBe(true);
    for (const chunk of chunks.slice(1)) expect(chunk.startsWith(CONT_HEADER)).toBe(true);
    // Заголовок не один: каждая часть содержит хотя бы одну строку контента
    for (const chunk of chunks) {
      const nonEmpty = chunk.split('\n').filter((line) => line.length > 0);
      expect(nonEmpty.length).toBeGreaterThan(1);
    }
    // Контент не потерян
    expect(chunks.join('').match(/Т/g).length).toBe(25000);
  });

  test('пустая история: header + 📭 пусто одним сообщением', () => {
    const date = new Date(2026, 10, 29, 12, 0, 0);
    const chunks = history.buildHistoryChunks([], { start: date, end: date });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toContain('📜 <b>История</b>');
    expect(chunks[0]).toContain('📭 <i>пусто</i>');
    assertBalancedHtml(chunks[0]);
  });
});

describe('history handlers: buildHistoryChunks + sendHtmlChunks', () => {
  beforeEach(() => jest.clearAllMocks());

  test('handleHistory: HTML-чанки, клавиатура только на последнем', async () => {
    const date = new Date(2026, 10, 29, 12, 0, 0);
    history.getHistoryWeek.mockResolvedValue({ days: [smallDay()], offset: 0, start: date, end: date });
    const { ctx, calls } = createMockCtx({ userId: 1, firstName: 'T' });
    await handleHistory(ctx);
    expect(calls.replies.length).toBeGreaterThan(0);
    for (const reply of calls.replies) {
      expect(reply.extra.parse_mode).toBe('HTML');
      assertBalancedHtml(reply.text);
    }
    expect(calls.replies[0].text).toContain('📜 <b>История</b>');
    const last = calls.replies[calls.replies.length - 1];
    expect(last.extra.reply_markup).toBeTruthy();
    expect(replyButtons(calls)).toContain('history_week:1');
  });

  test('handleHistoryWeek: offset из callback, навигация на последнем чанке', async () => {
    const date = new Date(2026, 10, 20, 12, 0, 0);
    history.getHistoryWeek.mockResolvedValue({ days: [smallDay()], offset: 2, start: date, end: date });
    const { ctx, calls } = createMockCtx({ userId: 1, firstName: 'T', callbackData: 'history_week:2' });
    await handleHistoryWeek(ctx);
    expect(history.getHistoryWeek).toHaveBeenCalledWith(1, 2);
    expect(replyButtons(calls)).toEqual(expect.arrayContaining(['history_week:3', 'history_week:1', 'back_to_menu']));
    expect(replyTexts(calls).join('\n')).toContain('📜 <b>История</b>');
  });

  test('handleHistoryMonth: YYYY-MM из callback', async () => {
    const start = new Date(2026, 9, 1, 12, 0, 0);
    const end = new Date(2026, 9, 31, 12, 0, 0);
    history.getHistoryMonth.mockResolvedValue({ days: [smallDay()], start, end });
    const { ctx, calls } = createMockCtx({ userId: 1, firstName: 'T', callbackData: 'history_month:2026-10' });
    await handleHistoryMonth(ctx);
    expect(history.getHistoryMonth).toHaveBeenCalledWith(1, 2026, 10);
    expect(replyTexts(calls).join('\n')).toContain('01.10.2026 – 31.10.2026');
  });

  test('будущая дата отклоняется без пустого диапазона', async () => {
    const { ctx, calls } = createMockCtx({ userId: 1, firstName: 'T', messageText: '31.12.2099' });
    ctx.session = { pendingHistoryDate: true };
    const consumed = await handleHistoryDateInput(ctx);
    expect(consumed).toBe(true);
    const text = replyTexts(calls).join('\n');
    expect(text).toContain('Эта дата ещё не наступила');
    expect(text).toContain('Введите прошедшую дату');
    expect(text).not.toContain('📭');
    expect(history.getHistoryForRange).not.toHaveBeenCalled();
    expect(ctx.session.pendingHistoryDate).toBe(true);
  });
});
