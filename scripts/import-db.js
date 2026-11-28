#!/usr/bin/env node
/**
 * Импорт расписания, домашних заданий и пользовательских данных из JSON (из stdin).
 * Заменяет ТОЛЬКО те таблицы, чьи секции присутствуют в дампе (Array.isArray).
 * Использует ту БД, что в .env.
 *
 * Пример (Docker):
 *   docker compose exec -T bot node scripts/import-db.js --yes --allow-user-wipe < export.json
 *
 * Локально:
 *   node scripts/import-db.js --yes --allow-user-wipe < export.json
 *
 * Без --yes скрипт только проверяет JSON и выводит, что будет импортировано (без записи).
 * Если в дампе есть users/userProfiles/userEvents, для их замены нужны ОБА флага:
 * --yes и --allow-user-wipe (защита от случайной потери пользователей).
 */

const path = require('path');
const logger = require('../src/utils/logger');
const { createInterface } = require('readline');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const { sequelize } = require('../src/config/database');
const { Schedule, Homework, LessonTime, Setting } = require('../src/models');
const { Class, Track, Subgroup, User, UserProfile, UserEvent } = require('../src/models');

async function readStdin() {
  const lines = [];
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) lines.push(line);
  return lines.join('\n');
}

async function resetSequence(table, idColumn) {
  try {
    await sequelize.query(
      `UPDATE sqlite_sequence SET seq = (SELECT COALESCE(MAX(${idColumn}), 1) FROM ${table}) WHERE name='${table}'`,
      { raw: true }
    );
  } catch (_e) {
    // таблица без sqlite_sequence (STRING PK или нет AUTOINCREMENT) — игнорируем
  }
}

/**
 * P1 item 6 — whitelist полей из модели (не дрейфует от схемы):
 * берём только ключи из Model.rawAttributes, неизвестные поля — warn и пропуск.
 * @param {import('sequelize').Model} Model
 * @param {string} label
 * @param {Array<object>} rows
 * @returns {Array<object>}
 */
function pickKnownFields(Model, label, rows) {
  const allowed = new Set(Object.keys(Model.rawAttributes));
  return (rows || []).map((row) => {
    const out = {};
    for (const key of Object.keys(row)) {
      if (allowed.has(key)) {
        out[key] = row[key];
      } else {
        logger.warn(`⚠️ import-db: неизвестное поле ${label}.${key} пропущено`);
      }
    }
    return out;
  });
}

/**
 * Секция присутствует в дампе? Пустой массив — тоже присутствие:
 * это осознанная замена таблицы на пустую.
 * @param {object} data
 * @param {string} section
 * @returns {boolean}
 */
function hasSection(data, section) {
  return Array.isArray(data[section]);
}

/**
 * Группы секций, которые нельзя восстанавливать частично: удаление одной таблицы
 * без парной оставит БД в несогласованном состоянии (сироты/битые ссылки).
 * @type {Array<{name: string, sections: Array<string>}>}
 */
const SECTION_GROUPS = [
  { name: 'пользователи', sections: ['users', 'userProfiles', 'userEvents'] },
  { name: 'расписание', sections: ['schedules', 'homeworks'] },
  { name: 'справочники', sections: ['classes', 'tracks', 'subgroups'] }
];

/**
 * Проверить, что присутствующие секции образуют полные группы.
 * @param {object} data - распарсенный дамп
 * @returns {Array<string>} человекочитаемые проблемы (пусто — всё ок)
 */
function validateSectionGroups(data) {
  const problems = [];
  for (const group of SECTION_GROUPS) {
    const present = group.sections.filter((section) => hasSection(data, section));
    if (present.length === 0 || present.length === group.sections.length) continue;
    const missing = group.sections.filter((section) => !hasSection(data, section));
    problems.push(`группа «${group.name}»: есть [${present.join(', ')}], отсутствует [${missing.join(', ')}]`);
  }
  return problems;
}

/**
 * Восстанавливает ledger data_migrations внутри общей транзакции импорта,
 * чтобы после restore не перезапускались деструктивные одноразовые миграции.
 * @param {Array<object>} rows
 * @param {import('sequelize').Transaction} transaction
 */
async function restoreDataMigrations(rows, transaction) {
  await sequelize.query(
    'CREATE TABLE IF NOT EXISTS data_migrations (id TEXT PRIMARY KEY, appliedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)',
    { transaction }
  );
  await sequelize.query('DELETE FROM data_migrations', { transaction });
  for (const row of rows) {
    if (!row || row.id == null || String(row.id).trim() === '') continue;
    await sequelize.query(
      'INSERT INTO data_migrations (id, appliedAt) VALUES (:id, COALESCE(:appliedAt, CURRENT_TIMESTAMP))',
      {
        replacements: { id: String(row.id), appliedAt: row.appliedAt != null ? row.appliedAt : null },
        transaction
      }
    );
  }
}

async function run() {
  const doImport = process.argv.includes('--yes');
  const allowUserWipe = process.argv.includes('--allow-user-wipe');

  let raw;
  try {
    raw = await readStdin();
  } catch (e) {
    logger.error('Не удалось прочитать stdin:', e.message);
    process.exit(1);
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    logger.error('Некорректный JSON:', e.message);
    process.exit(1);
  }

  // Fail-closed ДО любых записей: частичная группа секций = отказ целиком.
  const groupProblems = validateSectionGroups(data);
  if (groupProblems.length > 0) {
    logger.error('❌ Отказ: неполный дамп — секции должны импортироваться группой целиком.');
    for (const problem of groupProblems) logger.error(`   • ${problem}`);
    logger.error('Ни одна таблица не изменена. Соберите полный дамп или дополните JSON.');
    process.exit(1);
  }

  const schedules = hasSection(data, 'schedules') ? data.schedules : [];
  const homeworks = hasSection(data, 'homeworks') ? data.homeworks : [];
  const lessonTimes = hasSection(data, 'lessonTimes') ? data.lessonTimes : [];
  const settings = hasSection(data, 'settings') ? data.settings : [];
  const classes = hasSection(data, 'classes') ? data.classes : [];
  const tracks = hasSection(data, 'tracks') ? data.tracks : [];
  const subgroups = hasSection(data, 'subgroups') ? data.subgroups : [];
  const users = hasSection(data, 'users') ? data.users : [];
  const userProfiles = hasSection(data, 'userProfiles') ? data.userProfiles : [];
  const userEvents = hasSection(data, 'userEvents') ? data.userEvents : [];
  const dataMigrations = hasSection(data, 'dataMigrations') ? data.dataMigrations : [];

  const hasUserSections =
    hasSection(data, 'users') || hasSection(data, 'userProfiles') || hasSection(data, 'userEvents');

  logger.error(
    `Будет импортировано: расписание ${schedules.length} записей, домашние задания ${homeworks.length} записей, звонки ${lessonTimes.length}, настройки ${settings.length}, классы ${classes.length}, треки ${tracks.length}, подгруппы ${subgroups.length}, пользователи ${users.length}, профили ${userProfiles.length}, события ${userEvents.length}, ledger ${dataMigrations.length}.`
  );
  logger.error('Секции, отсутствующие в дампе, не затрагиваются.');

  if (!doImport) {
    if (hasUserSections) {
      logger.error('⚠️ Дамп содержит пользовательские секции: для их замены потребуется --allow-user-wipe.');
    }
    logger.error('Запустите с флагом --yes, чтобы выполнить импорт.');
    process.exit(0);
  }

  if (hasUserSections && !allowUserWipe) {
    logger.error(
      '❌ Отказ: дамп содержит users/userProfiles/userEvents. Замена пользовательских данных требует ОБА флага: --yes и --allow-user-wipe.'
    );
    process.exit(1);
  }

  try {
    await sequelize.authenticate();
  } catch (e) {
    logger.error('Ошибка подключения к БД:', e.message);
    process.exit(1);
  }

  const t = await sequelize.transaction();
  try {
    // Порядок удаления: от зависимых к базовым (FK).
    // Чистим ТОЛЬКО таблицы, чьи секции реально присутствуют в дампе:
    // отсутствующая секция = «не трогать», а не «очистить».
    if (hasSection(data, 'homeworks')) {
      await Homework.destroy({ where: {}, transaction: t });
    }
    if (hasSection(data, 'schedules')) {
      await Schedule.destroy({ where: {}, transaction: t });
    }
    if (hasSection(data, 'userEvents')) {
      await UserEvent.destroy({ where: {}, transaction: t });
    }
    if (hasSection(data, 'userProfiles')) {
      await UserProfile.destroy({ where: {}, transaction: t });
    }
    if (hasSection(data, 'users')) {
      await User.destroy({ where: {}, transaction: t });
    }
    if (hasSection(data, 'subgroups')) {
      await Subgroup.destroy({ where: {}, transaction: t });
    }
    if (hasSection(data, 'tracks')) {
      await Track.destroy({ where: {}, transaction: t });
    }
    if (hasSection(data, 'classes')) {
      await Class.destroy({ where: {}, transaction: t });
    }
    if (hasSection(data, 'lessonTimes')) {
      await LessonTime.destroy({ where: {}, transaction: t });
    }
    if (hasSection(data, 'settings')) {
      await Setting.destroy({ where: {}, transaction: t });
    }

    // Порядок создания: от базовых к зависимым (обратный удалению)
    if (classes.length > 0) {
      await Class.bulkCreate(pickKnownFields(Class, 'classes', classes), { transaction: t, validate: false });
    }

    if (tracks.length > 0) {
      await Track.bulkCreate(pickKnownFields(Track, 'tracks', tracks), { transaction: t, validate: false });
    }

    if (subgroups.length > 0) {
      await Subgroup.bulkCreate(pickKnownFields(Subgroup, 'subgroups', subgroups), { transaction: t, validate: false });
    }

    if (users.length > 0) {
      await User.bulkCreate(pickKnownFields(User, 'users', users), { transaction: t, validate: false });
    }

    if (userProfiles.length > 0) {
      await UserProfile.bulkCreate(pickKnownFields(UserProfile, 'userProfiles', userProfiles), {
        transaction: t,
        validate: false
      });
    }

    if (lessonTimes.length > 0) {
      await LessonTime.bulkCreate(pickKnownFields(LessonTime, 'lessonTimes', lessonTimes), {
        transaction: t,
        validate: false
      });
    }

    if (settings.length > 0) {
      await Setting.bulkCreate(pickKnownFields(Setting, 'settings', settings), { transaction: t, validate: false });
    }

    if (schedules.length > 0) {
      await Schedule.bulkCreate(pickKnownFields(Schedule, 'schedules', schedules), { transaction: t, validate: false });
    }

    if (homeworks.length > 0) {
      await Homework.bulkCreate(pickKnownFields(Homework, 'homeworks', homeworks), { transaction: t, validate: false });
    }

    if (userEvents.length > 0) {
      await UserEvent.bulkCreate(pickKnownFields(UserEvent, 'userEvents', userEvents), {
        transaction: t,
        validate: false
      });
    }

    // Ledger — в той же транзакции: restore либо целиком, либо никак.
    // Пустой/отсутствующий ledger в дампе НЕ очищает целевой: старый export
    // не должен откатывать уже применённые деструктивные миграции.
    if (hasSection(data, 'dataMigrations') && dataMigrations.length > 0) {
      await restoreDataMigrations(dataMigrations, t);
    }

    await t.commit();
  } catch (e) {
    await t.rollback();
    logger.error('Ошибка импорта:', e.message);
    process.exit(1);
  }

  try {
    await resetSequence('schedules', 'id');
    await resetSequence('homeworks', 'id');
    await resetSequence('user_events', 'id');
    // lesson_times использует lessonNumber PK (1-10) — sequence не нужен
    // classes/tracks/subgroups — STRING PK, без sequence
  } catch (e) {
    logger.warn('Не удалось сбросить sqlite_sequence:', e.message || e);
  }

  logger.error('Импорт завершён.');
  await sequelize.close();
  process.exit(0);
}

run().catch((e) => {
  logger.error(e);
  process.exit(1);
});
