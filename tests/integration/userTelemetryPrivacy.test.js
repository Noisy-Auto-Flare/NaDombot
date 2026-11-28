/**
 * P0 privacy + минимальная телеметрия:
 * user_events пишется только для команд и ошибок, routine message/callback
 * не создаёт строк; содержимое сообщений не сохраняется.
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
const ERROR_USER = 7004;

/**
 * Прогнать middleware с no-op next (или своим next).
 * @param {object} ctx
 * @param {Function} [next]
 * @returns {Promise<void>}
 */
async function runTelemetry(ctx, next = async () => {}) {
  await userTelemetry(ctx, next);
}

/**
 * Все события пользователя.
 * @param {number} userId
 * @returns {Promise<import('sequelize').Model[]>}
 */
function eventsFor(userId) {
  return UserEvent.findAll({ where: { userId }, order: [['id', 'ASC']] });
}

beforeAll(async () => {
  await syncDatabase();
});

afterAll(async () => {
  await sequelize.close();
  cleanupTempDb(tmpDir);
});

describe('userTelemetry: минимальная телеметрия и приватность', () => {
  test('обычное сообщение не создаёт UserEvent, User.lastAction без секрета', async () => {
    const text = `Мой пароль ${SECRET}`;
    const { ctx } = createMockCtx({
      userId: MESSAGE_USER,
      messageText: text,
      chatType: 'private'
    });

    await runTelemetry(ctx);

    expect(await eventsFor(MESSAGE_USER)).toHaveLength(0);

    const user = await User.findByPk(MESSAGE_USER);
    expect(user).toBeTruthy();
    expect(user.lastAction).toBe('message');
    expect(user.interactionCount).toBe(1);
    expect(JSON.stringify(user.get({ plain: true }))).not.toContain('SuperSecret123');
  });

  test('routine callback не создаёт UserEvent, lastAction — публичный callback_data', async () => {
    const { ctx } = createMockCtx({
      userId: CALLBACK_USER,
      callbackData: 'add_homework',
      chatType: 'private'
    });

    await runTelemetry(ctx);

    expect(await eventsFor(CALLBACK_USER)).toHaveLength(0);

    const user = await User.findByPk(CALLBACK_USER);
    expect(user.lastAction).toBe('add_homework');
    expect(user.interactionCount).toBe(1);
  });

  test('команда создаёт одно событие type=command без аргументов и текста', async () => {
    const text = `/start ${SECRET}`;
    const { ctx } = createMockCtx({
      userId: COMMAND_USER,
      messageText: text,
      chatType: 'group'
    });

    await runTelemetry(ctx);

    const events = await eventsFor(COMMAND_USER);
    expect(events).toHaveLength(1);

    const [event] = events;
    expect(event.type).toBe('command');
    expect(event.payload).toBe('/start');
    expect(event.status).toBe('ok');
    expect(typeof event.durationMs).toBe('number');
    expect(event.meta.chatType).toBe('group');
    expect(event.meta.messageLength).toBe(text.length);
    expect(event.meta).not.toHaveProperty('text');

    const raw = JSON.stringify(event.get({ plain: true }));
    expect(raw).not.toContain('SuperSecret123');
    expect(raw).not.toContain('Мой пароль');
    expect((await User.findByPk(COMMAND_USER)).lastAction).toBe('/start');
  });

  test('ошибка в next() создаёт событие status=error без секрета', async () => {
    const { ctx } = createMockCtx({
      userId: ERROR_USER,
      messageText: `пароль ${SECRET}`,
      chatType: 'private'
    });

    await expect(
      runTelemetry(ctx, async () => {
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');

    const events = await eventsFor(ERROR_USER);
    expect(events).toHaveLength(1);

    const [event] = events;
    expect(event.status).toBe('error');
    expect(event.type).toBe('message');
    expect(event.payload).toBe('message');
    expect(typeof event.durationMs).toBe('number');
    expect(event.meta.messageLength).toBe(`пароль ${SECRET}`.length);
    expect(JSON.stringify(event.get({ plain: true }))).not.toContain('SuperSecret123');

    const user = await User.findByPk(ERROR_USER);
    expect(user.lastAction).toBe('message');
  });

  test('секрет не встречается в persisted user_events/users', async () => {
    const events = await UserEvent.findAll({ raw: true });
    const users = await User.findAll({ raw: true });
    expect(JSON.stringify(events)).not.toContain('SuperSecret123');
    expect(JSON.stringify(users)).not.toContain('SuperSecret123');
  });

  test('extractCommandName отбрасывает @bot-суффикс и аргументы', () => {
    expect(extractCommandName('/start@nadom_bot secret')).toBe('/start');
    expect(extractCommandName('обычный текст')).toBeNull();
    expect(extractCommandName(undefined)).toBeNull();
  });
});
