#!/usr/bin/env node
/**
 * Экспорт расписания и домашних заданий в JSON (в stdout).
 * Использует ту БД, которая задана в .env (Postgres или SQLite).
 *
 * Пример (Docker):
 *   docker compose exec bot node scripts/export-db.js > export.json
 *
 * Локально:
 *   node scripts/export-db.js > export.json
 */

const path = require('path');
const { QueryTypes } = require('sequelize');

// .env и конфиг БД — относительно корня проекта (родитель scripts/)
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const logger = require('../src/utils/logger');

const { sequelize } = require('../src/config/database');
const { Schedule, Homework, LessonTime, Setting } = require('../src/models');
const { Class, Track, Subgroup, User, UserProfile, UserEvent } = require('../src/models');

async function run() {
  try {
    await sequelize.authenticate();
  } catch (e) {
    logger.error('Ошибка подключения к БД:', e.message);
    process.exit(1);
  }

  const schedules = await Schedule.findAll({ order: [['id']], raw: true });
  const homeworks = await Homework.findAll({ order: [['id']], raw: true });
  const lessonTimes = await LessonTime.findAll({ order: [['lessonNumber']], raw: true });
  const settings = await Setting.findAll({ order: [['key']], raw: true });
  const classes = await Class.findAll({ order: [['id']], raw: true });
  const tracks = await Track.findAll({ order: [['id']], raw: true });
  const subgroups = await Subgroup.findAll({ order: [['id']], raw: true });
  const users = await User.findAll({ order: [['userId']], raw: true });
  const userProfiles = await UserProfile.findAll({ order: [['userId']], raw: true });
  const userEvents = await UserEvent.findAll({ order: [['id']], raw: true });
  // Ledger одноразовых миграций: без него restore заново прогонит деструктивные миграции.
  // Если таблицы нет/нечитаема — секцию НЕ экспортируем (null), а не пустой массив:
  // пустой массив при импорте означал бы осознанную замену ledger на пустой.
  let dataMigrations = null;
  try {
    dataMigrations = await sequelize.query('SELECT id, appliedAt FROM data_migrations ORDER BY id', {
      type: QueryTypes.SELECT
    });
  } catch (_e) {
    dataMigrations = null;
  }

  const out = {
    exportedAt: new Date().toISOString(),
    schedules,
    homeworks,
    lessonTimes,
    settings,
    classes,
    tracks,
    subgroups,
    users,
    userProfiles,
    userEvents,
    ...(dataMigrations ? { dataMigrations } : {})
  };

  process.stdout.write(JSON.stringify(out, null, 2));
  await sequelize.close();
  process.exit(0);
}

run().catch((e) => {
  logger.error(e);
  process.exit(1);
});
