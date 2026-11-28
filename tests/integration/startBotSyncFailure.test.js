/**
 * P0: строгий контракт startBot ↔ syncDatabase.
 * Только syncDatabase() === true разрешает запуск; false/undefined/другое —
 * ошибка и process.exit(1). undefined больше НЕ считается старым успехом.
 */

'use strict';

const { setupTempDb, cleanupTempDb } = require('../e2e/db');

const tmpDir = setupTempDb('int-startbot-sync-');

const mockBot = {
  use: jest.fn(),
  command: jest.fn(),
  action: jest.fn(),
  on: jest.fn(),
  catch: jest.fn(),
  launch: jest.fn(async () => {}),
  stop: jest.fn()
};

const mockLogger = {
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
  safeError: jest.fn((e) => ({
    name: e && e.name ? String(e.name) : 'Error',
    code: e && e.code != null ? String(e.code) : undefined,
    message: e && e.message ? String(e.message).slice(0, 200) : 'unknown'
  }))
};

const mockSyncDatabase = jest.fn(async () => false);
const mockTestConnection = jest.fn(async () => true);

jest.mock('../../src/config/bot', () => mockBot);
jest.mock('../../src/utils/logger', () => mockLogger);
jest.mock('../../src/utils/cleanup', () => ({
  cleanupOldUserEvents: jest.fn(async () => {}),
  startUserEventsRetentionJob: jest.fn()
}));
jest.mock('../../src/config/database', () => {
  const actual = jest.requireActual('../../src/config/database');
  return {
    ...actual,
    testConnection: (...args) => mockTestConnection(...args),
    syncDatabase: (...args) => mockSyncDatabase(...args)
  };
});

const { startBot } = require('../../src/index');
const { sequelize } = require('../../src/config/database');

beforeEach(() => {
  mockBot.launch.mockClear();
  mockLogger.error.mockClear();
  mockSyncDatabase.mockReset();
  mockTestConnection.mockReset();
  mockTestConnection.mockResolvedValue(true);
});

afterAll(async () => {
  await sequelize.close();
  cleanupTempDb(tmpDir);
});

function syncFailedLogged() {
  return mockLogger.error.mock.calls.some((args) => String(args[0]).includes('Синхронизация базы данных не удалась'));
}

test('syncDatabase() === false → ошибка, process.exit(1), bot.launch не вызван', async () => {
  mockSyncDatabase.mockResolvedValueOnce(false);
  const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => undefined);

  await startBot();

  expect(exitSpy).toHaveBeenCalledWith(1);
  expect(mockBot.launch).not.toHaveBeenCalled();
  expect(syncFailedLogged()).toBe(true);

  exitSpy.mockRestore();
});

test('syncDatabase() === undefined (старый контракт) → ошибка, exit(1), бот не запущен', async () => {
  mockSyncDatabase.mockResolvedValueOnce(undefined);
  const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => undefined);

  await startBot();

  expect(exitSpy).toHaveBeenCalledWith(1);
  expect(mockBot.launch).not.toHaveBeenCalled();
  expect(syncFailedLogged()).toBe(true);

  exitSpy.mockRestore();
});

test('syncDatabase() === true → бот запускается', async () => {
  mockSyncDatabase.mockResolvedValueOnce(true);
  const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => undefined);
  const onceSpy = jest.spyOn(process, 'once').mockImplementation(() => process);

  await startBot();

  expect(exitSpy).not.toHaveBeenCalled();
  expect(mockBot.launch).toHaveBeenCalledTimes(1);
  expect(syncFailedLogged()).toBe(false);

  onceSpy.mockRestore();
  exitSpy.mockRestore();
});

test('testConnection() === false → ошибка, exit(1), syncDatabase и launch не вызваны', async () => {
  mockTestConnection.mockResolvedValueOnce(false);
  const exitError = new Error('process.exit(1)');
  const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {
    throw exitError;
  });

  try {
    await expect(startBot()).rejects.toBe(exitError);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(mockSyncDatabase).not.toHaveBeenCalled();
    expect(mockBot.launch).not.toHaveBeenCalled();
    expect(mockLogger.error).toHaveBeenCalledWith(
      'Не удалось подключиться к базе данных. Проверьте настройки.'
    );
  } finally {
    exitSpy.mockRestore();
  }
});

test('bot.launch rejects → safeError в лог, exit(1), signal handlers не ставятся', async () => {
  mockTestConnection.mockResolvedValueOnce(true);
  mockSyncDatabase.mockResolvedValueOnce(true);
  const launchError = Object.assign(new Error('launch failed'), { code: 'ELAUNCH' });
  mockBot.launch.mockRejectedValueOnce(launchError);
  const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => undefined);
  const onceSpy = jest.spyOn(process, 'once').mockImplementation(() => process);

  try {
    await startBot();

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(onceSpy).not.toHaveBeenCalled();
    expect(mockLogger.error).toHaveBeenCalledWith(
      'Ошибка при запуске бота:',
      expect.objectContaining({ name: 'Error', code: 'ELAUNCH', message: 'launch failed' })
    );
  } finally {
    onceSpy.mockRestore();
    exitSpy.mockRestore();
  }
});
