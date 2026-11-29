/**
 * Регрессия P1: активный wizard не должен проглатывать `/start hwadd_...`.
 * Проверяем реальный Telegraf + session + Stage, а не только helper.
 */
const { Telegraf, session, Scenes } = require('telegraf');
const { resetSceneOnStart, isStartCommandText } = require('../../src/middleware/resetSceneOnStart');

function update(updateId, text) {
  const command = /^\/[A-Za-z0-9_]+/.exec(text);
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 1001, type: 'private' },
      from: { id: 1001, is_bot: false, first_name: 'Test' },
      text,
      entities: command ? [{ type: 'bot_command', offset: 0, length: command[0].length }] : undefined
    }
  };
}

describe('resetSceneOnStart: helper', () => {
  test('/start, /start@bot, /start payload', () => {
    expect(isStartCommandText('/start')).toBe(true);
    expect(isStartCommandText('/start@diary_bot')).toBe(true);
    expect(isStartCommandText('/start hwadd_1_2026-11-30')).toBe(true);
    expect(isStartCommandText(' /start ')).toBe(true);
  });

  test('не /start и мусор', () => {
    for (const text of ['/help', '/startle', 'start', '', null, undefined, 123]) {
      expect(isStartCommandText(text)).toBe(false);
    }
  });
});

describe('resetSceneOnStart: реальный Stage', () => {
  test('активный wizard не получает /start hwadd_, команда срабатывает', async () => {
    let sceneStepCalls = 0;
    let startCalls = 0;
    const probe = new Scenes.WizardScene(
      'probe',
      async (ctx) => {
        sceneStepCalls += 1;
        return ctx.wizard.next();
      },
      async () => {
        sceneStepCalls += 1;
      }
    );

    const bot = new Telegraf('123:TEST');
    // Не ходим в Telegram за getMe().
    bot.botInfo = { id: 1, is_bot: true, first_name: 'Test', username: 'diary_bot' };
    bot.use(session());
    bot.use(resetSceneOnStart);
    bot.use(new Scenes.Stage([probe]).middleware());
    bot.command('enter_probe', (ctx) => ctx.scene.enter('probe'));
    bot.command('start', () => {
      startCalls += 1;
    });

    await bot.handleUpdate(update(1, '/enter_probe'));
    expect(sceneStepCalls).toBe(1);

    await bot.handleUpdate(update(2, '/start hwadd_12_2026-11-30'));
    expect(startCalls).toBe(1);
    expect(sceneStepCalls).toBe(1);
  });
});
