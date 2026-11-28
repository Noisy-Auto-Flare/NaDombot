/**
 * P0: import-db не должен терять таблицы, которых нет в дампе,
 * требовать --allow-user-wipe для пользовательских секций и
 * восстанавливать ledger data_migrations.
 * Временная SQLite-БД, прод не трогаем.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { QueryTypes } = require('sequelize');

const ROOT = path.join(__dirname, '..', '..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p0-import-sections-'));
const dbPath = path.join(tmpDir, 'test.db');

process.env.SQLITE_PATH = dbPath;
delete process.env.MULTIPROFILE_FORCE;
delete process.env.AUDIENCE_CONFIG_PATH;

jest.setTimeout(60000);

const { syncDatabase, sequelize } = require('../../src/config/database');
const {
  Class,
  Track,
  Subgroup,
  Schedule,
  Homework,
  LessonTime,
  Setting,
  User,
  UserProfile,
  UserEvent
} = require('../../src/models');

const TEST_USER_ID = 9001;

function childEnv() {
  return { ...process.env, SQLITE_PATH: dbPath };
}

function runImport(dump, args = ['--yes']) {
  return spawnSync('node', [path.join(ROOT, 'scripts', 'import-db.js'), ...args], {
    cwd: ROOT,
    env: childEnv(),
    input: JSON.stringify(dump),
    encoding: 'utf8'
  });
}

function runExport() {
  const r = spawnSync('node', [path.join(ROOT, 'scripts', 'export-db.js')], {
    cwd: ROOT,
    env: childEnv(),
    encoding: 'utf8'
  });
  expect(r.status).toBe(0);
  return JSON.parse(r.stdout);
}

async function ledgerIds() {
  const rows = await sequelize.query('SELECT id FROM data_migrations ORDER BY id', { type: QueryTypes.SELECT });
  return rows.map((r) => r.id);
}

beforeAll(async () => {
  const synced = await syncDatabase();
  expect(synced).toBe(true);

  await User.create({ userId: TEST_USER_ID, firstName: 'Тест', classId: '10А', trackId: 'tech', subgroupId: 'belova' });
  await UserProfile.create({
    userId: TEST_USER_ID,
    classId: '10А',
    trackId: 'tech',
    subgroupId: 'belova',
    version: 1
  });
  await UserEvent.create({ userId: TEST_USER_ID, type: 'command', payload: '/start' });

  const schedule = await Schedule.create({
    dayOfWeek: 5,
    lessonNumber: 1,
    subjectName: 'История',
    room: '301',
    classId: '10А',
    trackId: null,
    subgroupId: null
  });
  await Homework.create({
    userId: TEST_USER_ID,
    scheduleId: schedule.id,
    date: '2026-11-30',
    content: 'Параграф 12'
  });
});

afterAll(async () => {
  await sequelize.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('import-db: посекционная замена и защита пользователей', () => {
  test('дамп только schedules/homeworks не удаляет users/profiles/events и справочники', async () => {
    const before = {
      users: await User.count(),
      profiles: await UserProfile.count(),
      events: await UserEvent.count(),
      classes: await Class.count(),
      tracks: await Track.count(),
      subgroups: await Subgroup.count(),
      lessonTimes: await LessonTime.count(),
      settings: await Setting.count()
    };

    const imp = runImport({
      schedules: [
        {
          dayOfWeek: 4,
          lessonNumber: 6,
          subjectName: 'ОБЖ',
          room: '101',
          classId: '10А',
          trackId: null,
          subgroupId: null
        }
      ],
      homeworks: []
    });
    expect(imp.status).toBe(0);

    expect(await User.count()).toBe(before.users);
    expect(await UserProfile.count()).toBe(before.profiles);
    expect(await UserEvent.count()).toBe(before.events);
    expect(await User.findByPk(TEST_USER_ID)).not.toBeNull();
    expect(await UserProfile.findByPk(TEST_USER_ID)).not.toBeNull();
    expect(await UserEvent.count({ where: { userId: TEST_USER_ID } })).toBe(1);

    expect(await Class.count()).toBe(before.classes);
    expect(await Track.count()).toBe(before.tracks);
    expect(await Subgroup.count()).toBe(before.subgroups);
    expect(await LessonTime.count()).toBe(before.lessonTimes);
    expect(await Setting.count()).toBe(before.settings);

    expect(await Schedule.count()).toBe(1);
    expect((await Schedule.findOne()).subjectName).toBe('ОБЖ');
    expect(await Homework.count()).toBe(0);
  });

  test('полный дамп с users без --allow-user-wipe отклоняется и ничего не пишет', async () => {
    const usersBefore = await User.findAll({ raw: true });
    const schedulesBefore = await Schedule.count();

    const imp = runImport({ users: usersBefore, userProfiles: [], userEvents: [] });
    expect(imp.status).toBe(1);
    expect(String(imp.stderr)).toContain('--allow-user-wipe');
    expect(String(imp.stderr)).toContain('Отказ');

    expect(await User.count()).toBe(usersBefore.length);
    expect(await Schedule.count()).toBe(schedulesBefore);
  });

  test('dry-run без --yes по-прежнему ничего не пишет и предупреждает о --allow-user-wipe', async () => {
    const usersBefore = await User.count();
    const imp = runImport(
      {
        users: await User.findAll({ raw: true }),
        userProfiles: await UserProfile.findAll({ raw: true }),
        userEvents: await UserEvent.findAll({ raw: true })
      },
      []
    );
    expect(imp.status).toBe(0);
    expect(String(imp.stderr)).toContain('Запустите с флагом --yes');
    expect(String(imp.stderr)).toContain('--allow-user-wipe');
    expect(await User.count()).toBe(usersBefore);
  });

  test('data_migrations экспортируется и восстанавливается при полном restore', async () => {
    await sequelize.query('DELETE FROM data_migrations');
    await sequelize.query("INSERT INTO data_migrations (id) VALUES ('p0-ledger-a'), ('p0-ledger-b')");
    expect(await ledgerIds()).toEqual(['p0-ledger-a', 'p0-ledger-b']);

    const dump = runExport();
    expect(Array.isArray(dump.dataMigrations)).toBe(true);
    expect(dump.dataMigrations.map((r) => r.id)).toEqual(['p0-ledger-a', 'p0-ledger-b']);

    // Имитируем потерю ledger на целевой БД.
    await sequelize.query('DELETE FROM data_migrations');
    await sequelize.query("INSERT INTO data_migrations (id) VALUES ('should-be-replaced')");

    const imp = runImport(dump, ['--yes', '--allow-user-wipe']);
    expect(imp.status).toBe(0);

    expect(await ledgerIds()).toEqual(['p0-ledger-a', 'p0-ledger-b']);
    expect(await User.findByPk(TEST_USER_ID)).not.toBeNull();
    expect(await UserProfile.findByPk(TEST_USER_ID)).not.toBeNull();
  });
});

describe('import-db: closure секционных групп', () => {
  test('{users} без profiles/events → exit 1, ничего не пишет', async () => {
    const usersBefore = await User.findAll({ order: [['userId']], raw: true });
    const schedulesBefore = await Schedule.count();
    const homeworksBefore = await Homework.count();

    const imp = runImport({ users: usersBefore });
    expect(imp.status).toBe(1);
    expect(String(imp.stderr)).toContain('неполный дамп');
    expect(String(imp.stderr)).toContain('userProfiles');
    expect(String(imp.stderr)).toContain('userEvents');
    expect(String(imp.stderr)).not.toContain('--allow-user-wipe');

    expect(await User.findAll({ order: [['userId']], raw: true })).toEqual(usersBefore);
    expect(await Schedule.count()).toBe(schedulesBefore);
    expect(await Homework.count()).toBe(homeworksBefore);
  });

  test('{schedules} без homeworks → exit 1, расписание и ДЗ не тронуты', async () => {
    const schedulesBefore = await Schedule.findAll({ order: [['id']], raw: true });
    const homeworksBefore = await Homework.findAll({ order: [['id']], raw: true });

    const imp = runImport({ schedules: [{ dayOfWeek: 0, lessonNumber: 1, subjectName: 'Подмена' }] });
    expect(imp.status).toBe(1);
    expect(String(imp.stderr)).toContain('неполный дамп');
    expect(String(imp.stderr)).toContain('homeworks');

    expect(await Schedule.findAll({ order: [['id']], raw: true })).toEqual(schedulesBefore);
    expect(await Homework.findAll({ order: [['id']], raw: true })).toEqual(homeworksBefore);
  });

  test('{schedules} без homeworks при существующем целевом ДЗ → отказ до записи, ДЗ на месте', async () => {
    const targetSchedule = await Schedule.create({
      dayOfWeek: 6,
      lessonNumber: 9,
      subjectName: 'Целевой урок',
      room: '900',
      classId: '10А',
      trackId: null,
      subgroupId: null
    });
    const targetHomework = await Homework.create({
      userId: TEST_USER_ID,
      scheduleId: targetSchedule.id,
      date: '2026-12-01',
      content: 'Целевое ДЗ'
    });
    const schedulesBefore = await Schedule.findAll({ order: [['id']], raw: true });
    const homeworksBefore = await Homework.findAll({ order: [['id']], raw: true });

    const imp = runImport({
      schedules: [
        {
          dayOfWeek: 0,
          lessonNumber: 1,
          subjectName: 'Подмена',
          classId: '10А',
          trackId: null,
          subgroupId: null
        }
      ]
    });

    expect(imp.status).toBe(1);
    expect(String(imp.stderr)).toContain('неполный дамп');
    expect(String(imp.stderr)).toContain('homeworks');
    expect(String(imp.stderr)).toContain('Ни одна таблица не изменена');

    const savedHomework = await Homework.findByPk(targetHomework.id);
    expect(savedHomework).not.toBeNull();
    expect(savedHomework.content).toBe('Целевое ДЗ');
    expect(await Schedule.findByPk(targetSchedule.id)).not.toBeNull();
    expect(await Schedule.findAll({ order: [['id']], raw: true })).toEqual(schedulesBefore);
    expect(await Homework.findAll({ order: [['id']], raw: true })).toEqual(homeworksBefore);
  });

  test.each([
    ['userProfiles', { userProfiles: [] }],
    ['userEvents', { userEvents: [] }]
  ])('{%s} без users → exit 1, ничего не пишет', async (_section, dump) => {
    const usersBefore = await User.findAll({ order: [['userId']], raw: true });
    const profilesBefore = await UserProfile.findAll({ order: [['userId']], raw: true });
    const eventsBefore = await UserEvent.findAll({ order: [['id']], raw: true });

    const imp = runImport(dump, ['--yes']);

    expect(imp.status).toBe(1);
    expect(String(imp.stderr)).toContain('неполный дамп');
    expect(String(imp.stderr)).toContain('users');
    expect(await User.findAll({ order: [['userId']], raw: true })).toEqual(usersBefore);
    expect(await UserProfile.findAll({ order: [['userId']], raw: true })).toEqual(profilesBefore);
    expect(await UserEvent.findAll({ order: [['id']], raw: true })).toEqual(eventsBefore);
  });
});

describe('import-db: ledger не затирается legacy/пустым дампом', () => {
  test('export без таблицы ledger не содержит секцию', async () => {
    await sequelize.query('DROP TABLE IF EXISTS data_migrations');
    const dump = runExport();
    expect(dump).not.toHaveProperty('dataMigrations');
    expect(Array.isArray(dump.schedules)).toBe(true);
    expect(Array.isArray(dump.users)).toBe(true);
  });

  test('legacy-дамп без ledger не стирает существующий ledger', async () => {
    await sequelize.query('DROP TABLE IF EXISTS data_migrations');
    const legacyDump = runExport();
    expect(legacyDump).not.toHaveProperty('dataMigrations');

    // На целевой БД ledger уже есть и должен пережить импорт старого дампа.
    await sequelize.query(
      'CREATE TABLE IF NOT EXISTS data_migrations (id TEXT PRIMARY KEY, appliedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)'
    );
    await sequelize.query('DELETE FROM data_migrations');
    await sequelize.query("INSERT INTO data_migrations (id) VALUES ('keep-me-legacy')");

    const imp = runImport(legacyDump, ['--yes', '--allow-user-wipe']);
    expect(imp.status).toBe(0);
    expect(await ledgerIds()).toEqual(['keep-me-legacy']);
  });

  test('пустой ledger не стирает существующий ledger', async () => {
    await sequelize.query('DELETE FROM data_migrations');
    const dump = runExport();
    expect(dump.dataMigrations).toEqual([]);

    await sequelize.query("INSERT INTO data_migrations (id) VALUES ('keep-me-empty')");
    const imp = runImport(dump, ['--yes', '--allow-user-wipe']);
    expect(imp.status).toBe(0);
    expect(await ledgerIds()).toEqual(['keep-me-empty']);
  });
});
