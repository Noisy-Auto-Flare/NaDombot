/**
 * P0: гонка на UNIQUE-индексе аудитории переводится в доменную SLOT_TAKEN,
 * а не отдаётся пользователю как сырая ошибка Sequelize.
 */
jest.mock('../../src/models', () => ({
  Schedule: {
    findAll: jest.fn(),
    findOne: jest.fn(),
    findByPk: jest.fn(),
    create: jest.fn()
  },
  Homework: {
    destroy: jest.fn()
  }
}));

const { Schedule } = require('../../src/models');
const scheduleService = require('../../src/services/scheduleService');

function uniqueError() {
  const err = new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed');
  err.name = 'SequelizeUniqueConstraintError';
  return err;
}

describe('scheduleService: перевод SequelizeUniqueConstraintError → SLOT_TAKEN', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('create: предпроверка пуста, но INSERT поймал UNIQUE — SLOT_TAKEN с .existing', async () => {
    const existing = { id: 42, dayOfWeek: 0, lessonNumber: 2, classId: '10А', trackId: null, subgroupId: null };
    Schedule.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce(existing);
    Schedule.create.mockRejectedValueOnce(uniqueError());

    let caught = null;
    try {
      await scheduleService.create({
        dayOfWeek: 0,
        lessonNumber: 2,
        subjectName: 'Информатика',
        room: '1058',
        classId: '10А',
        trackId: null,
        subgroupId: null
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).not.toBeNull();
    expect(caught.message).toBe('SLOT_TAKEN');
    expect(caught.existing).toBe(existing);
  });

  test('update: UNIQUE при UPDATE — SLOT_TAKEN с .existing другого ряда', async () => {
    const schedule = {
      id: 7,
      dayOfWeek: 0,
      lessonNumber: 3,
      classId: '10А',
      trackId: null,
      subgroupId: null,
      subjectName: 'Физика',
      update: jest.fn().mockRejectedValueOnce(uniqueError())
    };
    const existing = { id: 8, dayOfWeek: 0, lessonNumber: 3, classId: '10А', trackId: null, subgroupId: null };
    Schedule.findByPk.mockResolvedValueOnce(schedule);
    Schedule.findOne.mockResolvedValueOnce(existing);

    let caught = null;
    try {
      await scheduleService.update(7, { subjectName: 'Математика' });
    } catch (err) {
      caught = err;
    }

    expect(caught).not.toBeNull();
    expect(caught.message).toBe('SLOT_TAKEN');
    expect(caught.existing).toBe(existing);
  });

  test('не-UNIQUE ошибка пробрасывается как есть', async () => {
    Schedule.findOne.mockResolvedValueOnce(null);
    Schedule.create.mockRejectedValueOnce(new Error('DB is down'));

    await expect(
      scheduleService.create({ dayOfWeek: 1, lessonNumber: 1, subjectName: 'История', room: null })
    ).rejects.toThrow('DB is down');
  });
});
