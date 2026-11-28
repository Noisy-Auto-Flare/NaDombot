/**
 * P0 privacy: телеметрия не сохраняет содержимое сообщений.
 * Проверяем UserEvent.payload/meta и User.lastAction на секрето-подобной строке.
 */

'use strict';

const { setupTempDb, cleanupTempDb } = require('../e2e/db');

const tmpDir = setupTempDb('int-telemetry-privacy-');

jest.setTimeout(60000);

const { syncDatabase, sequelize } = require('../../src/config/database');
const { User, UserEvent } = require('../../src/models');
const { userTelemetry, extractCommandName } = require('../../src/middleware/userTelemetry');
const { createMockCtx } = require('../e2e/mockCtx');

const SECRET = 'password=SuperSecret123';
const MESSAGE_USER = 7001;
const COMMAND_USER = 7002;
const CALLBACK_USER = 7003;

/**
 * Прогнать middleware с no-op next.
 * @param {object} ctx
 * @returns {Promise<void>}
 */
async function runTelemetry(ctx) {
  await userTelemetry(ctx, async () => {});
}

beforeAll(async () => {
  await syncDatabase();
});

afterAll(async () => {
  await sequelize.close();
  cleanupTempDb(tmpDir);
});

describe('userTelemetry: содержимое сообщений не persists', () => {
  test('секрет из текста сообщения не попадает в UserEvent.payload/meta и User.lastAction', async () => {
    const { ctx } = createMockCtx({
      userId: MESSAGE_USER,
      messageText: `Мой пароль ${SECRET}`,
      chatType: 'private'
    });

    await runTelemetry(ctx);

    const event = await UserEvent.findOne({ where: { userId: MESSAGE_USER }, order: [['id', 'DESC']] });
    expect(event).toBeTruthy();
    expect(event.type).toBe('message');
    expect(event.payload).toBe('message');
    expect(event.meta).not.toHaveProperty('text');
    expect(event.meta.messageLength).toBe(`Мой пароль ${SECRET}`.length);

    const raw = JSON.stringify(event.get({ plain: true }));
    expect(raw).not.toContain('SuperSecret123');
    expect(raw).not.toContain('Мой пароль');

    const user = await User.findByPk(MESSAGE_USER);
    expect(user).toBeTruthy();
    expect(user.lastAction).toBe('message');
    expect(String(user.lastAction)).not.toContain('SuperSecret123');
  });

  test('команда сохраняется как имя команды без аргументов', async () => {
    const { ctx } = createMockCtx({
      userId: COMMAND_USER,
      messageText: `/start ${SECRET}`,
      chatType: 'group'
    });

    await runTelemetry(ctx);

    const event = await UserEvent.findOne({ where: { userId: COMMAND_USER }, order: [['id', 'DESC']] });
    expect(event.payload).toBe('/start');
    expect(JSON.stringify(event.get({ plain: true }))).not.toContain('SuperSecret123');
    expect((await User.findByPk(COMMAND_USER)).lastAction).toBe('/start');
    expect(event.meta.chatType).toBe('group');
    expect(event.meta.messageLength).toBe(`/start ${SECRET}`.length);
  });

  test('callback_data остаётся публичным действием UI', async () => {
    const { ctx } = createMockCtx({
      userId: CALLBACK_USER,
      callbackData: 'add_homework',
      chatType: 'private'
    });

    await runTelemetry(ctx);

    const event = await UserEvent.findOne({ where: { userId: CALLBACK_USER }, order: [['id', 'DESC']] });
    expect(event.type).toBe('callback');
    expect(event.payload).toBe('add_homework');
    expect(event.meta.callbackData).toBe('add_homework');
    expect(event.meta).not.toHaveProperty('text');
    expect((await User.findByPk(CALLBACK_USER)).lastAction).toBe('add_homework');
  });

  test('extractCommandName отбрасывает @bot-суффикс и аргументы', () => {
    expect(extractCommandName('/start@nadom_bot secret')).toBe('/start');
    expect(extractCommandName('обычный текст')).toBeNull();
    expect(extractCommandName(undefined)).toBeNull();
  });
});
