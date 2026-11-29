/**
 * Гарантии командного слоя: fail-closed меню при ошибке чтения доступа,
 * экранирование имени и копирайт справки/профиля.
 */
jest.mock('../../src/utils/settings', () => {
  const actual = jest.requireActual('../../src/utils/settings');
  return {
    ...actual,
    getMultiprofileState: jest.fn(async () => ({ enabled: false, ok: true }))
  };
});

const settings = require('../../src/utils/settings');
const { handleStart, handleHelp } = require('../../src/handlers/commands');
const { assertBalancedHtml } = require('../../src/utils/html');
const { createMockCtx, replyTexts, replyButtons } = require('../e2e/mockCtx');

describe('handleStart: fail-closed при ошибке доступа', () => {
  beforeEach(() => jest.clearAllMocks());

  test('getMultiprofileState ok:false → меню сохраняет вход в профиль, без данных', async () => {
    settings.getMultiprofileState.mockResolvedValueOnce({ enabled: true, ok: false });
    const { ctx, calls } = createMockCtx({ userId: 9101, firstName: 'T' });
    await handleStart(ctx);
    const text = replyTexts(calls).join('\n');
    expect(replyButtons(calls)).toContain('select_profile');
    expect(replyButtons(calls)).toContain('current_lesson');
    // Никакого профиля/данных: только приветствие и меню
    expect(text).not.toContain('👤');
    expect(text).not.toContain('📭');
    expect(calls.replies).toHaveLength(1);
  });

  test('имя пользователя экранируется в приветствии', async () => {
    const { ctx, calls } = createMockCtx({ userId: 9102, firstName: '<b>x</b>&' });
    await handleStart(ctx);
    const text = replyTexts(calls).join('\n');
    expect(text).toContain('&lt;b&gt;x&lt;/b&gt;&amp;');
    expect(text).not.toContain('<b>x</b>');
    assertBalancedHtml(text);
  });
});

describe('handleHelp: копирайт окна «Все ДЗ»', () => {
  test('«14 дней, включая сегодня», не «вперёд»', async () => {
    const { ctx, calls } = createMockCtx({ userId: 9103, firstName: 'T' });
    await handleHelp(ctx);
    const text = replyTexts(calls).join('\n');
    expect(text).toContain('14 дней, включая сегодня');
    expect(text).not.toContain('14 дней вперёд');
  });
});
