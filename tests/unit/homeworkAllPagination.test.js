/**
 * «Все ДЗ» — пагинация по 8 чанков (flood control) + регистрация callback.
 * Моки вида/истории настроек, БД не нужна.
 */
const mockBot = {
  order: [],
  use: jest.fn((...args) => mockBot.order.push(['use', args[0]])),
  command: jest.fn((...args) => mockBot.order.push(['command', args[0]])),
  action: jest.fn((...args) => mockBot.order.push(['action', args[0]])),
  on: jest.fn((...args) => mockBot.order.push(['on', args[0]])),
  catch: jest.fn(),
  launch: jest.fn(async () => {}),
  stop: jest.fn()
};

jest.mock('../../src/config/bot', () => mockBot);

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
    getHomeworkForUpcomingDays: jest.fn(async () => []),
    getTagContext: jest.fn(async () => null)
  };
});

jest.mock('../../src/utils/homeworkView', () => {
  const actual = jest.requireActual('../../src/utils/homeworkView');
  return {
    ...actual,
    buildAllChunks: jest.fn()
  };
});

const { buildAllChunks } = require('../../src/utils/homeworkView');
const { handleHomeworkAll, handleHomeworkAllPage } = require('../../src/handlers/commands');
const { createMockCtx, replyTexts, replyButtons } = require('../e2e/mockCtx');

function chunks(count) {
  return Array.from({ length: count }, (_, i) => `CHUNK_${i}`);
}

function pageButtons(calls) {
  return replyButtons(calls).filter((data) => data.startsWith('homework_all:'));
}

describe('handleHomeworkAll: пагинация по 8 чанков', () => {
  beforeEach(() => jest.clearAllMocks());

  test('>8 чанков: отправлено ровно 8, «Показать ещё» → homework_all:8', async () => {
    buildAllChunks.mockReturnValue(chunks(20));
    const { ctx, calls } = createMockCtx({ userId: 1, firstName: 'T' });
    await handleHomeworkAll(ctx);
    expect(calls.replies).toHaveLength(8);
    expect(replyTexts(calls)).toEqual(chunks(8));
    const last = calls.replies[calls.replies.length - 1];
    expect(last.extra.reply_markup).toBeTruthy();
    expect(pageButtons(calls)).toEqual(['homework_all:8']);
    expect(replyButtons(calls)).toEqual(expect.arrayContaining(['add_homework', 'back_to_menu']));
    expect(calls.replies.slice(0, -1).every((r) => r.extra.reply_markup === undefined)).toBe(true);
  });

  test('вторая страница: offset 8 → CHUNK_8…CHUNK_15 и homework_all:16', async () => {
    buildAllChunks.mockReturnValue(chunks(20));
    const { ctx, calls } = createMockCtx({ userId: 1, firstName: 'T', callbackData: 'homework_all:8' });
    await handleHomeworkAllPage(ctx);
    expect(calls.answered).toBe(1);
    expect(calls.replies).toHaveLength(8);
    expect(replyTexts(calls)).toEqual(chunks(8).map((_, i) => `CHUNK_${i + 8}`));
    expect(pageButtons(calls)).toEqual(['homework_all:16']);
  });

  test('последняя страница: без «Показать ещё», только добавить/меню', async () => {
    buildAllChunks.mockReturnValue(chunks(10));
    const { ctx, calls } = createMockCtx({ userId: 1, firstName: 'T', callbackData: 'homework_all:8' });
    await handleHomeworkAllPage(ctx);
    expect(calls.replies).toHaveLength(2);
    expect(pageButtons(calls)).toEqual([]);
    expect(replyButtons(calls)).toEqual(expect.arrayContaining(['add_homework', 'back_to_menu']));
  });

  test('offset за концом: короткое «Больше заданий нет» без падения', async () => {
    buildAllChunks.mockReturnValue(chunks(5));
    const { ctx, calls } = createMockCtx({ userId: 1, firstName: 'T', callbackData: 'homework_all:40' });
    await handleHomeworkAllPage(ctx);
    expect(calls.replies).toHaveLength(1);
    expect(calls.replies[0].text).toBe('📭 Больше заданий нет.');
    expect(replyButtons(calls)).toEqual(['back_to_menu']);
  });

  test('маленький вид (≤8 чанков): без «Показать ещё», add/menu на месте', async () => {
    buildAllChunks.mockReturnValue(chunks(3));
    const { ctx, calls } = createMockCtx({ userId: 1, firstName: 'T' });
    await handleHomeworkAll(ctx);
    expect(calls.replies).toHaveLength(3);
    expect(pageButtons(calls)).toEqual([]);
    expect(replyButtons(calls)).toEqual(expect.arrayContaining(['add_homework', 'back_to_menu']));
  });
});

describe('регистрация callback homework_all:<offset>', () => {
  test('regex-action зарегистрирован до stale-callback fallback', () => {
    require('../../src/index');
    const regexIndex = mockBot.order.findIndex(
      ([kind, arg]) => kind === 'action' && arg instanceof RegExp && arg.test('homework_all:8')
    );
    const exactIndex = mockBot.order.findIndex(([kind, arg]) => kind === 'action' && arg === 'homework_all');
    const staleIndex = mockBot.order.findIndex(([kind, arg]) => kind === 'on' && arg === 'callback_query');
    expect(exactIndex).toBeGreaterThanOrEqual(0);
    expect(regexIndex).toBeGreaterThanOrEqual(0);
    expect(staleIndex).toBeGreaterThan(regexIndex);
  });
});
