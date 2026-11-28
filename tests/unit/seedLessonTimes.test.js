/**
 * P0: сид звонков не перезаписывает ручные настройки админа.
 * Существующие lessonNumber сохраняются, создаются только отсутствующие.
 */
process.env.SQLITE_PATH = ':memory:';

describe('seedLessonTimes — сохранение настроенных звонков', () => {
  let sequelize;
  let LessonTime;
  let seedLessonTimes;
  let DEFAULT_LESSON_TIMES;

  beforeAll(async () => {
    const db = require('../../src/config/database');
    sequelize = db.sequelize;
    LessonTime = require('../../src/models/LessonTime');
    const mod = require('../../src/utils/seedLessonTimes');
    seedLessonTimes = mod.seedLessonTimes;
    DEFAULT_LESSON_TIMES = mod.DEFAULT_LESSON_TIMES;
    await sequelize.sync({ force: true });
  });

  afterAll(async () => {
    await sequelize.close();
  });

  test('пустая таблица получает все 10 дефолтных звонков', async () => {
    const created = await seedLessonTimes();
    expect(created).toBe(10);
    const rows = await LessonTime.findAll({ order: [['lessonNumber']] });
    expect(rows).toHaveLength(10);
    expect(rows[0].startTime).toBe(DEFAULT_LESSON_TIMES[0].startTime);
  });

  test('ручное время lesson 1 переживает повторный сид, отсутствующий урок добивается', async () => {
    await LessonTime.update({ startTime: '09:00', endTime: '09:45' }, { where: { lessonNumber: 1 } });
    await LessonTime.destroy({ where: { lessonNumber: 7 } });

    const created = await seedLessonTimes();
    expect(created).toBe(1);

    const lesson1 = await LessonTime.findByPk(1);
    expect(lesson1.startTime).toBe('09:00');
    expect(lesson1.endTime).toBe('09:45');

    const lesson7 = await LessonTime.findByPk(7);
    expect(lesson7.startTime).toBe('14:25');
    expect(lesson7.endTime).toBe('15:10');
    expect(await LessonTime.count()).toBe(10);
  });

  test('повторный сид на полной таблице — ноль изменений', async () => {
    const before = await LessonTime.findAll({ order: [['lessonNumber']], raw: true });
    const created = await seedLessonTimes();
    expect(created).toBe(0);
    const after = await LessonTime.findAll({ order: [['lessonNumber']], raw: true });
    expect(after.map((r) => [r.lessonNumber, r.startTime, r.endTime])).toEqual(
      before.map((r) => [r.lessonNumber, r.startTime, r.endTime])
    );
  });
});
