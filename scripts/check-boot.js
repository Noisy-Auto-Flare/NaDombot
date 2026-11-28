#!/usr/bin/env node
/**
 * scripts/check-boot.js — исполняемая проверка чистого boot (P0).
 * Приёмка P0: boot на пустой БД и на БД с дублями —
 *   grep -c '❌' == 0, grep -c 'no such table' == 0;
 *   таблицы из ожидаемого списка на месте;
 *   sync на обеих даёт одинаковую схему (канонический дамп);
 *   сиды двойным прогоном — ноль новых строк.
 *
 * Канонический дамп:
 *   SELECT sql FROM sqlite_master WHERE type IN ('table','index')
 *     AND name NOT LIKE 'sqlite_%' ORDER BY name
 *   + COUNT(*) по каждой таблице.
 *
 * Контракт sync: оба прогона syncDatabase() обязаны вернуть строго true.
 * false/undefined — FAIL (запуск бота при таком результате запрещён).
 *
 * Безопасность: по умолчанию скрипт НИКОГДА не трогает рабочую БД.
 *   - без аргументов создаётся одноразовая SQLite в os.tmpdir();
 *   - SQLITE_PATH из окружения игнорируется (иначе `docker compose exec bot
 *     npm run check-boot` писал бы в прод-том);
 *   - --db PATH — явный выбор оператора (например, копия БД), путь не удаляется;
 *   - временная БД и её артефакты (-wal/-shm/p0-backup) удаляются в finally,
 *     если не передан --keep.
 *
 * Использование:
 *   node scripts/check-boot.js [--db PATH] [--dump FILE] [--no-legacy-repair] [--keep]
 * Выход: 0 — все проверки зелёные, 1 — есть красные.
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');
const logger = require('../src/utils/logger');

function parseArgs(argv) {
  const out = { db: null, dump: null, legacyRepair: true, keep: false };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--db' && argv[i + 1]) {
      out.db = argv[++i];
    } else if (argv[i] === '--dump' && argv[i + 1]) {
      out.dump = argv[++i];
    } else if (argv[i] === '--no-legacy-repair') {
      out.legacyRepair = false;
    } else if (argv[i] === '--keep') {
      out.keep = true;
    } else if (argv[i] === '--help' || argv[i] === '-h') {
      out.help = true;
    }
  }
  return out;
}

/**
 * Уникальная временная директория для одноразовой SQLite.
 * Внутри неё же окажутся -wal/-shm/-journal и p0-backup, поэтому
 * удаление директории целиком не оставляет мусора.
 * @returns {string}
 */
function createTempDbDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), `nadombot-check-boot-${process.pid}-`));
}

// Открытый Sequelize-инстанс для гарантированного закрытия в finally main().
let activeSequelize = null;

const EXPECTED_TABLES = [
  'schedules',
  'homeworks',
  'settings',
  'lesson_times',
  'classes',
  'tracks',
  'subgroups',
  'users',
  'user_events',
  'user_profiles',
  'data_migrations'
];

/**
 * Все проверки boot-контракта на уже выбранной БД.
 * @param {{db: string|null, dump: string|null, legacyRepair: boolean, keep: boolean}} args
 * @param {string} dbPath - выбранный путь SQLite (уже записан в process.env.SQLITE_PATH)
 * @returns {Promise<number>} код выхода: 0 — PASS, 1 — есть FAIL
 */
async function runChecks(args, dbPath) {
  const origLog = console.log;
  const failures = [];
  const passes = [];
  function ok(name) {
    passes.push(name);
    logger.info(`✅ ${name}`);
  }
  function fail(name, detail) {
    failures.push(name);
    logger.error(`❌ ${name}${detail ? ` — ${detail}` : ''}`);
  }

  // Перехватываем console.* на время syncDatabase для grep-маркеров
  const captured = [];
  const origWarn = console.warn;
  const origError = console.error;
  function capture(...a) {
    captured.push(a.map(String).join(' '));
  }

  // Ленивый require ПОСЛЕ установки SQLITE_PATH
  let syncDatabase;
  let sequelize;
  try {
    const dbmod = require('../src/config/database');
    syncDatabase = dbmod.syncDatabase;
    sequelize = dbmod.sequelize;
  } catch (e) {
    fail('require src/config/database', e.message);
    return 1;
  }
  activeSequelize = sequelize;

  async function runSyncCapture(tag) {
    captured.length = 0;
    console.log = capture;
    console.warn = capture;
    console.error = capture;
    let synced;
    try {
      synced = await syncDatabase();
    } finally {
      console.log = origLog;
      console.warn = origWarn;
      console.error = origError;
    }
    const blob = captured.join('\n');
    const crossCount = (blob.match(/❌/g) || []).length;
    const noTableCount = (blob.match(/no such table/g) || []).length;
    // Печатаем перехваченный лог обратно для прозрачности
    if (blob.trim()) {
      origLog(`--- sync log (${tag}, db=${dbPath}) ---`);
      origLog(blob);
      origLog(`--- end sync log (${tag}) ---`);
    }
    return { blob, crossCount, noTableCount, synced };
  }

  /**
   * Проверка строгого контракта syncDatabase() === true.
   * @param {string} tag - метка прогона
   * @param {unknown} synced - фактический результат
   */
  function assertSynced(tag, synced) {
    if (synced === true) {
      ok(`syncDatabase() === true (${tag})`);
    } else {
      fail(`syncDatabase() === true (${tag})`, `получено ${String(synced)} (${typeof synced})`);
    }
  }

  async function getCounts() {
    const { QueryTypes } = require('sequelize');
    const tables = await sequelize.query(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      { type: QueryTypes.SELECT }
    );
    const counts = {};
    for (const r of tables) {
      const name = r.name;
      try {
        const c = await sequelize.query(`SELECT COUNT(*) AS cnt FROM "${name}"`, { type: QueryTypes.SELECT });
        counts[name] = Number(c[0].cnt);
      } catch (_e) {
        counts[name] = `ERR:${_e.message}`;
      }
    }
    return counts;
  }

  async function canonicalDump() {
    const { QueryTypes } = require('sequelize');
    const ddl = await sequelize.query(
      "SELECT sql FROM sqlite_master WHERE type IN ('table','index') AND name NOT LIKE 'sqlite_%' ORDER BY name",
      { type: QueryTypes.SELECT }
    );
    const counts = await getCounts();
    const lines = [];
    for (const r of ddl) {
      lines.push((r.sql || '').trim() + ';');
    }
    lines.push('--- counts ---');
    for (const name of Object.keys(counts).sort()) {
      lines.push(`${name}: ${counts[name]}`);
    }
    return lines.join('\n') + '\n';
  }

  /**
   * Legacy-repair сценарий: БД со старыми одиночными UNIQUE(dayOfWeek)/(lessonNumber)
   * чинится отдельным процессом (свежий module state + свой SQLITE_PATH).
   * Проверяем: строгий true, сохранность строк, отсутствие одиночных UNIQUE,
   * наличие нормализованного уникального индекса аудитории.
   * @returns {Promise<{ok: boolean, detail: string}>}
   */
  async function runLegacyRepairCase() {
    const { Sequelize: SequelizeCtor, QueryTypes: QT } = require('sequelize');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `nadombot-check-boot-legacy-${process.pid}-`));
    const legacyPath = path.join(tmpDir, 'legacy.db');
    let fixture = null;
    let check = null;
    try {
      fixture = new SequelizeCtor({ dialect: 'sqlite', storage: legacyPath, logging: false });
      await fixture.query(
        'CREATE TABLE schedules (' +
          'id INTEGER PRIMARY KEY AUTOINCREMENT, ' +
          'dayOfWeek INTEGER NOT NULL, lessonNumber INTEGER NOT NULL, ' +
          'subjectName VARCHAR(100) NOT NULL, room VARCHAR(20), ' +
          'createdAt DATETIME NOT NULL, updatedAt DATETIME NOT NULL, ' +
          'UNIQUE (dayOfWeek), UNIQUE (lessonNumber))'
      );
      const nowIso = new Date().toISOString();
      await fixture.query(
        'INSERT INTO schedules (dayOfWeek, lessonNumber, subjectName, room, createdAt, updatedAt) ' +
          'VALUES (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?)',
        { replacements: [0, 1, 'Математика', '304', nowIso, nowIso, 1, 2, 'Физика', null, nowIso, nowIso] }
      );
      await fixture.close();
      fixture = null;

      const script =
        "require('./src/config/database').syncDatabase()" +
        '.then((r) => process.exit(r === true ? 0 : 1))' +
        '.catch(() => process.exit(1));';
      const child = spawnSync(process.execPath, ['-e', script], {
        cwd: path.join(__dirname, '..'),
        env: { ...process.env, SQLITE_PATH: legacyPath, NODE_ENV: 'test' },
        encoding: 'utf8',
        timeout: 120000
      });
      if (child.status !== 0) {
        const tail = `${child.stderr || ''}${child.stdout || ''}`.trim().slice(-300);
        return { ok: false, detail: `strict sync exit=${String(child.status)}; ${tail}` };
      }

      check = new SequelizeCtor({ dialect: 'sqlite', storage: legacyPath, logging: false });
      const problems = [];
      const indexes = await check.query("PRAGMA index_list('schedules')", { type: QT.SELECT });
      for (const idx of indexes) {
        if (!idx.unique) continue;
        const quoted = String(idx.name).replace(/'/g, "''");
        const cols = await check.query(`PRAGMA index_info('${quoted}')`, { type: QT.SELECT });
        if (cols.length === 1 && (cols[0].name === 'dayOfWeek' || cols[0].name === 'lessonNumber')) {
          problems.push(`legacy UNIQUE всё ещё есть: ${idx.name}`);
        }
      }
      const norm = indexes.find((r) => r.name === 'unique_lesson_per_audience_norm');
      if (!norm) problems.push('нет unique_lesson_per_audience_norm');
      else if (!norm.unique) problems.push('unique_lesson_per_audience_norm не UNIQUE');
      const rows = await check.query('SELECT subjectName FROM schedules ORDER BY id', { type: QT.SELECT });
      const subjects = rows.map((r) => r.subjectName);
      if (subjects.length !== 2 || !subjects.includes('Математика') || !subjects.includes('Физика')) {
        problems.push(`строки не сохранены: ${JSON.stringify(subjects)}`);
      }
      const fkRows = await check.query('PRAGMA foreign_key_check', { type: QT.SELECT });
      if (fkRows.length !== 0) problems.push(`foreign_key_check=${fkRows.length}`);
      return { ok: problems.length === 0, detail: problems.join('; ') };
    } finally {
      if (fixture) await fixture.close().catch(() => {});
      if (check) await check.close().catch(() => {});
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // --- 1. Первый sync ---
  const run1 = await runSyncCapture('run1');
  assertSynced('run1', run1.synced);
  if (run1.crossCount === 0) ok(`grep -c '❌' == 0 (run1)`);
  else fail(`grep -c '❌' == 0 (run1)`, `found ${run1.crossCount}`);
  if (run1.noTableCount === 0) ok(`grep -c 'no such table' == 0 (run1)`);
  else fail(`grep -c 'no such table' == 0 (run1)`, `found ${run1.noTableCount}`);

  // --- 2. Таблицы из ожидаемого списка ---
  const { QueryTypes } = require('sequelize');
  let existingTables = [];
  try {
    const rows = await sequelize.query("SELECT name FROM sqlite_master WHERE type='table'", {
      type: QueryTypes.SELECT
    });
    existingTables = rows.map((r) => r.name);
  } catch (e) {
    fail('список таблиц', e.message);
  }
  const missing = EXPECTED_TABLES.filter((t) => !existingTables.includes(t));
  if (missing.length === 0) ok(`таблицы на месте (${EXPECTED_TABLES.length})`);
  else fail('таблицы на месте', `нет: ${missing.join(', ')}`);

  // --- 3. Индексы домашки (D1) ---
  try {
    const idxRows = await sequelize.query(
      "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='homeworks'",
      { type: QueryTypes.SELECT }
    );
    const names = idxRows.map((r) => r.name);
    if (names.includes('unique_homework_per_date')) {
      fail('legacy unique_homework_per_date отсутствует', 'индекс всё ещё есть');
    } else {
      ok('legacy unique_homework_per_date отсутствует');
    }
    const plain = idxRows.find((r) => r.name === 'idx_homework_schedule_date');
    if (!plain) {
      fail('idx_homework_schedule_date существует', 'не найден');
    } else if (/UNIQUE/i.test(plain.sql || '')) {
      fail('idx_homework_schedule_date обычный (не UNIQUE)', plain.sql);
    } else {
      ok('idx_homework_schedule_date обычный (не UNIQUE)');
    }
  } catch (e) {
    fail('проверка индексов homeworks', e.message);
  }

  // --- 3b. Индексы аудитории и ретеншна user_events ---
  try {
    const schedIdx = await sequelize.query("PRAGMA index_list('schedules')", { type: QueryTypes.SELECT });
    const norm = schedIdx.find((r) => r.name === 'unique_lesson_per_audience_norm');
    if (!norm) fail('unique_lesson_per_audience_norm существует', 'не найден');
    else if (!norm.unique) fail('unique_lesson_per_audience_norm UNIQUE', 'индекс не UNIQUE');
    else ok('unique_lesson_per_audience_norm UNIQUE');
  } catch (e) {
    fail('unique_lesson_per_audience_norm существует', e.message);
  }
  try {
    const evIdx = await sequelize.query("PRAGMA index_list('user_events')", { type: QueryTypes.SELECT });
    const created = evIdx.find((r) => r.name === 'idx_user_events_created');
    if (created) ok('idx_user_events_created существует');
    else fail('idx_user_events_created существует', 'не найден');
  } catch (e) {
    fail('idx_user_events_created существует', e.message);
  }

  // --- 4. schema_version ---
  try {
    const sv = await sequelize.query("SELECT value FROM settings WHERE key='schema_version'", {
      type: QueryTypes.SELECT
    });
    const { SCHEMA_VERSION: EXPECTED_SCHEMA_VERSION } = require('../src/config/database');
    if (sv[0] && sv[0].value === EXPECTED_SCHEMA_VERSION) ok(`schema_version='${EXPECTED_SCHEMA_VERSION}'`);
    else fail(`schema_version='${EXPECTED_SCHEMA_VERSION}'`, sv[0] ? `value=${sv[0].value}` : 'строки нет');
  } catch (e) {
    fail('schema_version (из кода)', e.message);
  }

  // --- 5. Маркер запуска бота (D8): строка должна быть в коде boot-пути ---
  try {
    const indexSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
    if (indexSrc.includes('Бот успешно запущен')) ok('маркер «Бот успешно запущен» в src/index.js');
    else fail('маркер «Бот успешно запущен» в src/index.js', 'строка не найдена');
  } catch (e) {
    fail('маркер «Бот успешно запущен» в src/index.js', e.message);
  }

  // --- 5b. foreign_key_check обязан быть чистым (D2: FK OFF/ON + сверка) ---
  try {
    const fkRows = await sequelize.query('PRAGMA foreign_key_check', { type: QueryTypes.SELECT });
    if (fkRows.length === 0) ok('PRAGMA foreign_key_check == 0');
    else fail('PRAGMA foreign_key_check == 0', JSON.stringify(fkRows).slice(0, 300));
  } catch (e) {
    fail('PRAGMA foreign_key_check == 0', e.message);
  }

  // --- 6. Double-run: второй sync + сверка counts (сиды — ноль новых строк) ---
  const countsBefore = await getCounts();
  const run2 = await runSyncCapture('run2');
  const countsAfter = await getCounts();
  assertSynced('run2', run2.synced);
  if (run2.crossCount === 0) ok(`grep -c '❌' == 0 (run2)`);
  else fail(`grep -c '❌' == 0 (run2)`, `found ${run2.crossCount}`);
  if (run2.noTableCount === 0) ok(`grep -c 'no such table' == 0 (run2)`);
  else fail(`grep -c 'no such table' == 0 (run2)`, `found ${run2.noTableCount}`);
  const countDiffs = [];
  for (const k of new Set([...Object.keys(countsBefore), ...Object.keys(countsAfter)])) {
    if (countsBefore[k] !== countsAfter[k]) countDiffs.push(`${k}: ${countsBefore[k]} → ${countsAfter[k]}`);
  }
  if (countDiffs.length === 0) ok('double-run сидов: ноль новых строк');
  else fail('double-run сидов: ноль новых строк', countDiffs.join('; '));

  // --- 7. Канонический дамп ---
  const dump = await canonicalDump();
  if (args.dump) {
    fs.writeFileSync(args.dump, dump, 'utf8');
    ok(`канонический дамп записан: ${args.dump}`);
  } else {
    origLog('--- canonical dump ---');
    origLog(dump.trimEnd());
    origLog('--- end canonical dump ---');
    ok('канонический дамп выведен в stdout (diff: сравнить два файла вручную)');
  }

  // --- 8. Legacy-repair: старые одиночные UNIQUE чинятся, строки сохраняются ---
  if (args.legacyRepair) {
    const legacy = await runLegacyRepairCase();
    if (legacy.ok) ok('legacy-repair: одиночные UNIQUE сняты, строки сохранены, norm-индекс на месте');
    else fail('legacy-repair: одиночные UNIQUE сняты, строки сохранены, norm-индекс на месте', legacy.detail);
  } else {
    origLog('legacy-repair: пропущен (--no-legacy-repair)');
  }

  origLog(`\nИтог: PASS ${passes.length}, FAIL ${failures.length} (db=${dbPath})`);
  if (failures.length) {
    origLog(`FAIL: ${failures.join('; ')}`);
    return 1;
  }
  return 0;
}

async function main() {
  const args = parseArgs(process.argv);
  const origLog = console.log;
  if (args.help) {
    logger.info('Usage: node scripts/check-boot.js [--db PATH] [--dump FILE] [--no-legacy-repair] [--keep]');
    return 0;
  }

  // Безопасный выбор БД: по умолчанию только одноразовая temp-БД.
  // SQLITE_PATH намеренно НЕ читаем: в Docker там прод-том (/app/data/db.sqlite).
  const envDbPath = process.env.SQLITE_PATH;
  const tempDir = args.db ? null : createTempDbDir();
  const tempDbPath = tempDir ? path.join(tempDir, `nadombot-check-boot-${process.pid}-${Date.now()}.sqlite`) : null;
  const dbPath = args.db || tempDbPath;
  process.env.SQLITE_PATH = dbPath;

  if (args.db) {
    origLog(`check-boot: явная БД (--db): ${dbPath}`);
  } else {
    origLog(`check-boot: временная БД: ${dbPath}`);
    if (envDbPath) {
      origLog('check-boot: SQLITE_PATH из окружения игнорируется (явный путь — только через --db)');
    }
  }

  let code = 1;
  try {
    code = await runChecks(args, dbPath);
  } finally {
    try {
      if (activeSequelize) await activeSequelize.close();
    } catch (_e) {
      void _e;
    }
    if (tempDir) {
      if (args.keep) {
        origLog(`check-boot: временная БД сохранена (--keep): ${dbPath}`);
      } else {
        try {
          // Удаляем директорию целиком: вместе с БД уходят -wal/-shm/-journal и p0-backup.
          fs.rmSync(tempDir, { recursive: true, force: true });
          origLog(`check-boot: временная БД удалена: ${dbPath}`);
        } catch (cleanupErr) {
          origLog(`check-boot: не удалось удалить временную БД ${tempDir}: ${cleanupErr.message}`);
        }
      }
    }
  }
  return code;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    logger.error(`❌ check-boot упал: ${e.stack || e.message}`);
    process.exit(1);
  });
