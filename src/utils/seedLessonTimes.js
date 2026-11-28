const LessonTime = require('../models/LessonTime');

const DEFAULT_LESSON_TIMES = [
  { lessonNumber: 1, startTime: '08:30', endTime: '09:15' },
  { lessonNumber: 2, startTime: '09:25', endTime: '10:10' },
  { lessonNumber: 3, startTime: '10:25', endTime: '11:10' },
  { lessonNumber: 4, startTime: '11:20', endTime: '12:05' },
  { lessonNumber: 5, startTime: '12:25', endTime: '13:10' },
  { lessonNumber: 6, startTime: '13:30', endTime: '14:15' },
  { lessonNumber: 7, startTime: '14:25', endTime: '15:10' },
  { lessonNumber: 8, startTime: '15:25', endTime: '16:10' },
  { lessonNumber: 9, startTime: '16:25', endTime: '17:10' },
  { lessonNumber: 10, startTime: '17:25', endTime: '18:10' },
];

/**
 * Идемпотентный сид звонков: создаёт только отсутствующие lessonNumber.
 * Существующие строки (ручная настройка админом) НИКОГДА не перезаписываются.
 * @returns {Promise<number>} сколько строк добавлено
 */
async function seedLessonTimes() {
  const existing = await LessonTime.findAll({ attributes: ['lessonNumber'], raw: true });
  const existingNumbers = new Set(existing.map((row) => Number(row.lessonNumber)));
  const missing = DEFAULT_LESSON_TIMES.filter((lt) => !existingNumbers.has(lt.lessonNumber));
  if (missing.length === 0) return 0;
  await LessonTime.bulkCreate(missing);
  return missing.length;
}

module.exports = { seedLessonTimes, DEFAULT_LESSON_TIMES };
