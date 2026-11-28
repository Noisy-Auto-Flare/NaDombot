const { dismissKeyboard } = require('../../src/utils/navigation');

describe('navigation.dismissKeyboard', () => {
  test('гасит клавиатуру пустым inline_keyboard', async () => {
    const ctx = { editMessageReplyMarkup: jest.fn(async () => true) };
    await dismissKeyboard(ctx);
    expect(ctx.editMessageReplyMarkup).toHaveBeenCalledTimes(1);
    expect(ctx.editMessageReplyMarkup).toHaveBeenCalledWith({ inline_keyboard: [] });
  });

  test('ошибки Telegram глотаются', async () => {
    const ctx = {
      editMessageReplyMarkup: jest.fn(async () => {
        throw new Error('message not modified');
      }),
    };
    await expect(dismissKeyboard(ctx)).resolves.toBeUndefined();
  });

  test('синхронная ошибка/отсутствие метода не пробрасываются', async () => {
    const syncThrow = {
      editMessageReplyMarkup: () => {
        throw new Error('boom');
      },
    };
    await expect(dismissKeyboard(syncThrow)).resolves.toBeUndefined();
    await expect(dismissKeyboard({})).resolves.toBeUndefined();
  });
});
