/**
 * P0: fallback остаётся диагностическим и НЕ считается успехом.
 * Принудительно роняем основной sequelize.sync(), проверяем false + FK ON.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { QueryTypes } = require('sequelize');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p0-sync-fallback-'));
process.env.SQLITE_PATH = path.join(tmpDir, 'test.db');
delete process.env.MULTIPROFILE_FORCE;
delete process.env.AUDIENCE_CONFIG_PATH;

jest.setTimeout(30000);

const logger = require('../../src/utils/logger');
const { syncDatabase, sequelize } = require('../../src/config/database');

afterAll(async () => {
  await sequelize.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('syncDatabase: fallback не рапортует успех', () => {
  test('ошибка основного sync → false, fallback создал таблицы, FK восстановлен', async () => {
    const syncSpy = jest.spyOn(sequelize, 'sync').mockRejectedValueOnce(new Error('forced sync failure'));
    const errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
    let result;
    try {
      result = await syncDatabase();
      expect(errorSpy).toHaveBeenCalledWith('❌ Ошибка синхронизации:', expect.any(Error));
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('основной путь не завершён'));
    } finally {
      syncSpy.mockRestore();
      errorSpy.mockRestore();
    }

    expect(result).toBe(false);
    const fk = await sequelize.query('PRAGMA foreign_keys', { type: QueryTypes.SELECT });
    expect(Number(fk[0].foreign_keys)).toBe(1);

    const tables = await sequelize.query(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
      { type: QueryTypes.SELECT }
    );
    const names = tables.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['schedules', 'homeworks', 'lesson_times', 'users']));
  });
});
