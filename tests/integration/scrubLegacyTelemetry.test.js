/**
 * P0 privacy-миграция 004: legacy-текст сообщений вычищается из
 * user_events.payload/meta и users.lastAction, а команды/callback'и выживают.
 * Временная SQLite, прод-БД не трогаем.
 */

'use strict';

const { setupTempDb, cleanupTempDb } = require('../e2e/db');

const tmpDir = setupTempDb('int-scrub-telemetry-');

jest.setTimeout(60000);

const { syncDatabase, sequelize } = require('../../src/config/database');
const { User, UserEvent } = require('../../src/models');
const migration = require('../../scripts/data-migrations/004-scrub-legacy-telemetry');

const USER_ID = 8301;
const SECRET = 'пароль=SuperSecret123';

/**
 * Прогнать миграцию в транзакции, как это делает ledger-раннер.
 * @returns {Promise<void>}
 */
async function runMigration() {
  const t = await sequelize.transaction();
  try {
    await migration.up({ sequelize, transaction: t });
    await t.commit();
  } catch (e) {
    await t.rollback();
    throw e;
  }
}

beforeAll(async () => {
  await syncDatabase();
  await User.create({
    userId: USER_ID,
    firstName: 'Legacy',
    username: 'legacy',
    lastAction: `текст ${SECRET}`
  });

  await UserEvent.bulkCreate([
    {
      userId: USER_ID,
      type: 'message',
      payload: `Моё сообщение ${SECRET}`,
      meta: { text: `Моё сообщение ${SECRET}`, messageLength: 25, chatType: 'private' }
    },
    {
      userId: USER_ID,
      type: 'message',
      payload: 'message',
      meta: { text: 'уже обезличенный', messageLength: 3, chatType: 'private' }
    },
    {
      userId: USER_ID,
      type: 'message',
      payload: '/help',
      meta: { text: '/help аргументы', chatType: 'group' }
    },
    {
      userId: USER_ID,
      type: 'command',
      payload: '/start',
      meta: { text: '/start секрет', chatType: 'private' }
    },
    {
      userId: USER_ID,
      type: 'callback',
      payload: 'add_homework',
      meta: { text: 'не должно быть', callbackData: 'add_homework' }
    }
  ]);
});

afterAll(async () => {
  await sequelize.close();
  cleanupTempDb(tmpDir);
});

describe('004-scrub-legacy-telemetry', () => {
  test('контракт ledger-миграции', () => {
    expect(migration.id).toBe('004-scrub-legacy-telemetry');
    expect(typeof migration.description).toBe('string');
    expect(typeof migration.up).toBe('function');
  });

  test('up: текст сообщений вычищен, команды/callback payload выжили', async () => {
    await runMigration();

    const events = await UserEvent.findAll({ where: { userId: USER_ID }, order: [['id', 'ASC']] });
    expect(events).toHaveLength(5);

    const [scrubbed, alreadyMessage, slashMessage, command, callbackEvent] = events;

    // message с текстом → обезличенный payload, meta.text удалён, прочее цело
    expect(scrubbed.type).toBe('message');
    expect(scrubbed.payload).toBe('message');
    expect(scrubbed.meta).not.toHaveProperty('text');
    expect(scrubbed.meta.messageLength).toBe(25);
    expect(scrubbed.meta.chatType).toBe('private');

    // уже 'message' — без изменений по payload
    expect(alreadyMessage.payload).toBe('message');
    expect(alreadyMessage.meta).not.toHaveProperty('text');

    // payload-команда выживает, meta.text всё равно вычищается
    expect(slashMessage.payload).toBe('/help');
    expect(slashMessage.meta).not.toHaveProperty('text');

    // команда и callback — payload не трогаем
    expect(command.type).toBe('command');
    expect(command.payload).toBe('/start');
    expect(command.meta).not.toHaveProperty('text');
    expect(callbackEvent.type).toBe('callback');
    expect(callbackEvent.payload).toBe('add_homework');
    expect(callbackEvent.meta.callbackData).toBe('add_homework');
    expect(callbackEvent.meta).not.toHaveProperty('text');

    // users.lastAction обнулён
    const user = await User.findByPk(USER_ID);
    expect(user.lastAction).toBeNull();

    // Нигде в сырых данных не осталось секрета
    const rawEvents = await sequelize.query('SELECT payload, meta FROM user_events', {
      type: sequelize.QueryTypes.SELECT
    });
    expect(JSON.stringify(rawEvents)).not.toContain('SuperSecret123');
    const rawUsers = await sequelize.query('SELECT lastAction FROM users', { type: sequelize.QueryTypes.SELECT });
    expect(JSON.stringify(rawUsers)).not.toContain('SuperSecret123');
  });

  test('идемпотентность: повторный up не ломает данные', async () => {
    await runMigration();
    const events = await UserEvent.findAll({ where: { userId: USER_ID }, order: [['id', 'ASC']] });
    expect(events.map((e) => e.payload)).toEqual(['message', 'message', '/help', '/start', 'add_homework']);
    for (const e of events) expect(e.meta).not.toHaveProperty('text');
  });
});
