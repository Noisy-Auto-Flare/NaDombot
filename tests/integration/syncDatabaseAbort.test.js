/**
 * P0: если ремонт schedules прерван (остаток прошлого ремонта),
 * syncDatabase обязан вернуть false, не продолжать sync и вернуть FK ON.
 * БД готовится напрямую через sqlite3 ДО require database.js.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const sqlite3 = require('sqlite3');
const { QueryTypes } = require('sequelize');
const logger = require('../../src/utils/logger');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p0-sync-abort-'));
const dbPath = path.join(tmpDir, 'legacy.db');
process.env.SQLITE_PATH = dbPath;

jest.setTimeout(30000);

function execSql(sql) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(dbPath);
    db.exec(sql, (err) => {
      db.close((closeErr) => {
        if (err) reject(err);
        else if (closeErr) reject(closeErr);
        else resolve();
      });
    });
  });
}

let sequelize;
let syncDatabase;

beforeAll(async () => {
  await execSql(`
    CREATE TABLE schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dayOfWeek INTEGER NOT NULL,
      lessonNumber INTEGER NOT NULL,
      subjectName TEXT NOT NULL
    );
    CREATE UNIQUE INDEX legacy_unique_day ON schedules (dayOfWeek);
    CREATE TABLE schedules_old_p0 (id INTEGER PRIMARY KEY);
  `);
  const db = require('../../src/config/database');
  sequelize = db.sequelize;
  syncDatabase = db.syncDatabase;
});

afterAll(async () => {
  await sequelize.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('syncDatabase: контракт при прерванном ремонте', () => {
  test('возвращает false, не бросает и восстанавливает PRAGMA foreign_keys = ON', async () => {
    const errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
    let result;
    try {
      result = await syncDatabase();
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('aborted-tmp-exists'));
    } finally {
      errorSpy.mockRestore();
    }

    expect(result).toBe(false);
    const fk = await sequelize.query('PRAGMA foreign_keys', { type: QueryTypes.SELECT });
    expect(Number(fk[0].foreign_keys)).toBe(1);
  });
});
