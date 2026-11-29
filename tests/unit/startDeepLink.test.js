/**
 * /start с deep-link payload: hwadd_<scheduleId>_<YYYY-MM-DD>.
 * Валидный payload сразу входит в addHomeworkOnDate с пресетом;
 * malformed — ошибка + обычное меню.
 */
jest.mock('../../src/utils/settings', () => {
  const actual = jest.requireActual('../../src/utils/settings');
  return {
    ...actual,
    getMultiprofileState: jest.fn(async () => ({ enabled: false, ok: true })),
    isMultiprofileEnabled: jest.fn(async () => false)
  };
});

const { handleStart } = require('../../src/handlers/commands');
const { createMockCtx, replyTexts } = require('../e2e/mockCtx');

const PRESET = { scheduleId: 12, isoDate: '2026-11-30' };

describe('handleStart: deep link hwadd_', () => {
  test('валидный ctx.payload входит в addHomeworkOnDate с пресетом и не показывает меню', async () => {
    const { ctx, calls } = createMockCtx({ userId: 9201, firstName: 'T' });
    ctx.payload = 'hwadd_12_2026-11-30';
    await handleStart(ctx);
    expect(calls.entered).toEqual([{ scene: 'addHomeworkOnDate', state: { preset: PRESET } }]);
    expect(calls.replies).toHaveLength(0);
  });

  test('валидный ctx.startPayload — тот же путь (совместимость)', async () => {
    const { ctx, calls } = createMockCtx({ userId: 9202, firstName: 'T' });
    ctx.startPayload = 'hwadd_12_2026-11-30';
    await handleStart(ctx);
    expect(calls.entered).toEqual([{ scene: 'addHomeworkOnDate', state: { preset: PRESET } }]);
    expect(calls.replies).toHaveLength(0);
  });

  test('malformed hwadd_ — ошибка, затем обычное меню', async () => {
    const { ctx, calls } = createMockCtx({ userId: 9203, firstName: 'T' });
    ctx.payload = 'hwadd_12_2026-13-01';
    await handleStart(ctx);
    const texts = replyTexts(calls);
    expect(texts[0]).toBe('❌ Ссылка устарела. Откройте расписание заново.');
    expect(texts.join('\n')).toContain('Привет');
    expect(texts.join('\n')).toContain('Выберите действие');
    expect(calls.entered).toHaveLength(0);
  });

  test('обычный /start и не-hwadd payload показывают меню без ошибки', async () => {
    for (const payload of [undefined, '', 'other_payload']) {
      const { ctx, calls } = createMockCtx({ userId: 9204, firstName: 'T' });
      ctx.payload = payload;
      await handleStart(ctx);
      const texts = replyTexts(calls).join('\n');
      expect(texts).toContain('Привет');
      expect(texts).not.toContain('Ссылка устарела');
      expect(calls.entered).toHaveLength(0);
    }
  });

  test('ошибка входа в сцену — ошибка + обычное меню, без падения', async () => {
    const { ctx, calls } = createMockCtx({ userId: 9205, firstName: 'T' });
    ctx.payload = 'hwadd_12_2026-11-30';
    ctx.scene.enter = async () => {
      throw new Error('scene down');
    };
    await handleStart(ctx);
    const texts = replyTexts(calls);
    expect(texts[0]).toContain('Не удалось открыть добавление ДЗ');
    expect(texts.join('\n')).toContain('Привет');
    expect(texts.join('\n')).toContain('Выберите действие');
  });
});
