/**
 * P0: нормализованная уникальность аудитории (NULL-as-value).
 * Временная SQLite-БД, прод не трогаем.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p0-audience-index-'));
process.env.SQLITE_PATH = path.join(tmpDir, 'test.db');

jest.setTimeout(30000);

const logger = require('../../src/utils/logger');
const {
  sequelize,
  _ensureAudienceNormUniqueIndex,
  _getAudienceNormIndexInfo,
  _findAudienceDuplicates,
  AUDIENCE_NORM_INDEX
} = require('../../src/config/database');
const Schedule = require('../../src/models/Schedule');

const audienceRow = (overrides = {}) => ({
  dayOfWeek: 0,
  lessonNumber: 2,
  subjectName: 'Информатика',
  room: '1058',
  classId: '10А',
  trackId: null,
  subgroupId: null,
  ...overrides
});

beforeEach(async () => {
  await sequelize.sync({ force: true });
});

afterAll(async () => {
  await sequelize.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('unique_lesson_per_audience_norm', () => {
  test('индекс создаётся UNIQUE и ловит дубль с NULL track/subgroup', async () => {
    expect(await _ensureAudienceNormUniqueIndex()).toBe(true);
    const info = await _getAudienceNormIndexInfo();
    expect(info).toEqual({ exists: true, unique: true });

    await Schedule.create(audienceRow());
    await expect(Schedule.create(audienceRow({ subjectName: 'Другая информатика' }))).rejects.toMatchObject({
      name: 'SequelizeUniqueConstraintError'
    });

    // Другая аудитория того же слота не конфликтует.
    await expect(Schedule.create(audienceRow({ trackId: 'tech' }))).resolves.toBeTruthy();
  });

  test('предсуществующие дубли: warn, индекс не создан, строки не удалены', async () => {
    await Schedule.bulkCreate([audienceRow(), audienceRow({ subjectName: 'Дубль' })], { validate: false });
    expect(await Schedule.count()).toBe(2);

    const duplicates = await _findAudienceDuplicates();
    expect(duplicates).toHaveLength(1);
    expect(Number(duplicates[0].cnt)).toBe(2);

    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      expect(await _ensureAudienceNormUniqueIndex()).toBe(false);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining(AUDIENCE_NORM_INDEX));
    } finally {
      warnSpy.mockRestore();
    }

    expect(await Schedule.count()).toBe(2);
    expect(await _getAudienceNormIndexInfo()).toEqual({ exists: false, unique: false });
  });

  test('после удаления дубля индекс создаётся без потери оставшейся строки', async () => {
    const [first, second] = await Schedule.bulkCreate([audienceRow(), audienceRow()], { validate: false });
    await second.destroy();

    expect(await _ensureAudienceNormUniqueIndex()).toBe(true);
    const rows = await Schedule.findAll({ raw: true });
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(first.id);
    expect((await _getAudienceNormIndexInfo()).unique).toBe(true);
  });
});
