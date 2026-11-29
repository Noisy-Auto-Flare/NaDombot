const { Op } = require('sequelize');
const { Schedule } = require('../models');
const { getNextDayOfWeek } = require('./dateUtils');
const {
  getMoscowDayOfWeek,
  getCalendarDayOfWeek,
  getMoscowToday,
  getMoscowNow,
  parseHHMM,
  parseCalendarDate
} = require('./moscowTime');
const { getHomeworkVisibility, HOMEWORK_VISIBILITY_SHARED } = require('./settings');
const { getUserProfile } = require('./userProfile');
const { subjectsMatch } = require('./subjectNormalizer');
const { isVisibleWithScope } = require('./audience');
const { MESSAGE_CHUNK_LIMIT, mergeHomeworkBySchedule, renderDayView } = require('./homeworkView');

/**
 * Утилиты для работы с расписанием
 */

/**
 * Получить ближайший будущий урок по указанному предмету (case-insensitive, Cyrillic-safe)
 * @param {string} subjectName - Название предмета
 * @param {Date} fromDate - Дата, от которой ищем (обычно сегодня)
 * @param {object|null} userProfile - опционально профиль аудитории
 * @returns {Promise<{schedule: Schedule, date: Date}|null>} - Расписание и дата урока
 */
async function findNextLesson(subjectName, fromDate = new Date(), userProfile = null) {
  // Fetch all ordered then filter via subjectsMatch (normalize + firstToken fallback)
  const all = await Schedule.findAll({
    order: [
      ['dayOfWeek', 'ASC'],
      ['lessonNumber', 'ASC']
    ]
  });

  let schedules = all.filter((s) => subjectsMatch(s.subjectName, subjectName));

  // Fail-closed: ошибка чтения флага трактуется как «мультипрофиль включён».
  let enabled = true;
  try {
    const { isMultiprofileEnabled } = require('./settings');
    enabled = await isMultiprofileEnabled();
  } catch (_e) {
    enabled = true;
  }
  if (enabled) {
    // Без профиля/класса при включённом мультипрофиле — не показываем ничего.
    if (!userProfile || !userProfile.classId) return null;
    // P2 scope='all'/master OFF: фильтр только по классу (наблюдатель видит все варианты)
    schedules = schedules.filter((s) => isVisibleWithScope(s, userProfile, enabled));
  }

  if (schedules.length === 0) {
    return null;
  }

  // fromDate — instant «сейчас»: московский день МОМЕНТА (см. правило в moscowTime.js)
  const currentDayOfWeek = getMoscowDayOfWeek(fromDate);
  const currentDate = new Date(fromDate);
  currentDate.setHours(0, 0, 0, 0);

  // Ищем ближайший урок на этой неделе (> today)
  for (const schedule of schedules) {
    if (schedule.dayOfWeek > currentDayOfWeek) {
      const lessonDate = getNextDayOfWeek(currentDate, schedule.dayOfWeek);
      return {
        schedule: schedule,
        date: lessonDate
      };
    }
  }

  // Если на этой неделе нет, берем первый урок следующей недели
  const firstSchedule = schedules[0];
  const lessonDate = getNextDayOfWeek(currentDate, firstSchedule.dayOfWeek);
  return {
    schedule: firstSchedule,
    date: lessonDate
  };
}

/**
 * Ближайший будущий occurrence урока по предмету с учётом времени звонков (tap-путь).
 * Контракт findNextLesson НЕ меняет (тот day-level, без звонков); это отдельный
 * time-aware резолвер для быстрых кнопок / hw_pick.
 * Кандидаты — те же, что в findNextLesson (subjectsMatch + фильтр аудитории
 * при профиле+флаге). Для каждого кандидата — ближайший будущий occurrence:
 * сегодня, если слот сегодня ещё не начался (bell.start > now по Москве),
 * иначе ближайшая будущая дата этого буднего дня (getNextDayOfWeek, <=0 → +7).
 * Возвращает минимум по datetime {schedule, date} или null, если совпадений нет.
 * @param {{subjectName:string, now?:Date, profile?:object|null, preferScheduleId?:number|null}} options
 * @returns {Promise<{schedule: object, date: Date}|null>}
 */
async function resolveNearestFuture({ subjectName, now = new Date(), profile = null, preferScheduleId = null } = {}) {
  const all = await Schedule.findAll({
    order: [
      ['dayOfWeek', 'ASC'],
      ['lessonNumber', 'ASC']
    ]
  });

  let schedules = all.filter((s) => subjectsMatch(s.subjectName, subjectName));

  // Fail-closed: ошибка чтения флага трактуется как «мультипрофиль включён».
  let enabled = true;
  try {
    const { isMultiprofileEnabled } = require('./settings');
    enabled = await isMultiprofileEnabled();
  } catch (_e) {
    enabled = true;
  }
  if (enabled) {
    // Без профиля/класса при включённом мультипрофиле — не резолвим урок.
    if (!profile || !profile.classId) return null;
    // Тот же фильтр, что в findNextLesson (P2 scope='all'/master OFF — только класс)
    schedules = schedules.filter((s) => isVisibleWithScope(s, profile, enabled));
  }

  if (schedules.length === 0) {
    return null;
  }

  // now — instant «сейчас»: московский день/время МОМЕНТА (правило moscowTime.js)
  const moscow = getMoscowNow(now);
  const today = getMoscowToday(now);
  let nowMinutes = null;
  try {
    nowMinutes = parseHHMM(moscow.hhmm);
  } catch (_e) {
    nowMinutes = null;
  }

  let bellMap = null;
  try {
    const LessonTimeService = require('../services/LessonTimeService');
    bellMap = await LessonTimeService.getBellScheduleMap();
  } catch (_e) {
    bellMap = null;
  }

  let best = null;
  for (const schedule of schedules) {
    let occurrence = null;
    if (schedule.dayOfWeek === moscow.dayOfWeek && bellMap && nowMinutes != null) {
      const bell = bellMap.get(schedule.lessonNumber);
      let startsLater = false;
      if (bell && bell.start) {
        try {
          startsLater = parseHHMM(bell.start) > nowMinutes;
        } catch (_e) {
          startsLater = false;
        }
      }
      // Слот сегодня ещё не начался → occurrence сегодня; иначе — на следующей неделе
      occurrence = startsLater ? new Date(today) : getNextDayOfWeek(today, schedule.dayOfWeek);
    } else {
      occurrence = getNextDayOfWeek(today, schedule.dayOfWeek);
    }
    const candidate = { schedule, date: occurrence };
    if (!best) {
      best = candidate;
      continue;
    }
    const t = occurrence.getTime();
    const bt = best.date.getTime();
    if (t < bt) {
      best = candidate;
    } else if (t === bt) {
      // Ничья по дате: явный выбор (tap/hw_pick) важнее, иначе меньший номер урока
      const bestPreferred = preferScheduleId != null && best.schedule.id === preferScheduleId;
      const candPreferred = preferScheduleId != null && schedule.id === preferScheduleId;
      if (
        (candPreferred && !bestPreferred) ||
        (candPreferred === bestPreferred && schedule.lessonNumber < best.schedule.lessonNumber)
      ) {
        best = candidate;
      }
    }
  }
  return best;
}

/**
 * Получить расписание на конкретный день недели
 * @param {number} dayOfWeek
 * @param {object|null} userProfile - профиль аудитории (classId/trackId/subgroupId)
 * @returns {Promise<Array>}
 */
async function getScheduleForDay(dayOfWeek, userProfile = null) {
  // Fail-closed: ошибка чтения флага трактуется как «мультипрофиль включён».
  let enabled = true;
  try {
    const { isMultiprofileEnabled } = require('./settings');
    enabled = await isMultiprofileEnabled();
  } catch (_e) {
    enabled = true;
  }
  if (!enabled) {
    return Schedule.findAll({
      where: {
        dayOfWeek: dayOfWeek
      },
      order: [['lessonNumber', 'ASC']]
    });
  }
  // При включённом мультипрофиле без профиля/класса — пусто, не «всё».
  if (!userProfile || !userProfile.classId) return [];
  const { normalizeAudience, getAudienceWhere } = require('./audience');
  const normalized = normalizeAudience(userProfile);
  if (!normalized) return [];
  const audienceWhere = getAudienceWhere(normalized);
  const where = { dayOfWeek, ...audienceWhere };
  return Schedule.findAll({
    where,
    order: [['lessonNumber', 'ASC']]
  });
}

/**
 * Получить домашнее задание на конкретную дату.
 * Если режим personal — показываем ДЗ только текущего пользователя.
 * Если режим shared  — показываем ДЗ всех пользователей.
 * С фильтром аудитории через UserProfile → getScheduleForDay.
 * Чтение профиля/visibility — strict: ошибка БД пробрасывается, а не превращается
 * в ложный «нет профиля» + `📭 пусто`.
 * @param {number|string} userId
 * @param {Date} date
 * @returns {Promise<{date: Date, schedules: Array, homeworks: Array}>}
 */
async function getHomeworkForDate(userId, date) {
  const { Homework } = require('../models');
  // date — КАЛЕНДАРНАЯ дата: будний день её собственных Y-M-D (не дня instant-момента)
  const dayOfWeek = getCalendarDayOfWeek(date);

  // Резолвим профиль пользователя (strict: ошибка БД не маскируется под «нет профиля»)
  let userProfile = null;
  if (userId != null) {
    userProfile = await getUserProfile(userId, { strict: true });
  }

  // Получаем расписание на этот день с учётом аудитории
  const schedules = await getScheduleForDay(dayOfWeek, userProfile);

  const visibility = await getHomeworkVisibility({ strict: true });
  // Строка даты из тех же локальных Y-M-D, что и будний день выше (инвариант заголовка)
  const dateStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

  const scheduleIds = schedules.map((s) => s.id);

  if (scheduleIds.length === 0) {
    return {
      date,
      schedules,
      homeworks: []
    };
  }

  const where = {
    date: dateStr,
    scheduleId: { [Op.in]: scheduleIds }
  };

  // В личном режиме фильтруем по userId, в общем — нет
  if (visibility !== HOMEWORK_VISIBILITY_SHARED) {
    where.userId = userId;
  }

  const homeworks = await Homework.findAll({
    where,
    include: [
      {
        model: Schedule,
        as: 'schedule'
      }
    ],
    order: [['schedule', 'lessonNumber', 'ASC']]
  });

  return {
    date,
    schedules,
    homeworks
  };
}

/**
 * Получить домашнее задание на неделю
 */
async function getHomeworkForWeek(userId, startDate) {
  const { getWeekDates } = require('./dateUtils');
  // База недели — московская календарная дата, не instant «сейчас»
  const base = startDate || getMoscowToday();
  const weekDates = getWeekDates(base);
  const weekHomework = [];

  for (const date of weekDates) {
    const dayData = await getHomeworkForDate(userId, date);
    weekHomework.push(dayData);
  }

  return weekHomework;
}

/**
 * Нормализовать daysCount окна «Все ДЗ»: конечное целое, clamp 1..31.
 * NaN/Infinity/не-число → 14 (исторический дефолт), 14.7 → 14.
 * @param {unknown} value
 * @returns {number}
 */
function normalizeUpcomingDaysCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 14;
  const count = Math.trunc(value);
  if (count < 1) return 1;
  if (count > 31) return 31;
  return count;
}

/**
 * Базовая календарная дата окна: Date как есть, 'YYYY-MM-DD' — через
 * parseCalendarDate (полдень тех же Y-M-D, без UTC-сдвига). Иначе — throw.
 * @param {unknown} value
 * @returns {Date}
 */
function resolveUpcomingBaseDate(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error('INVALID_START_DATE');
    return value;
  }
  if (typeof value === 'string') return parseCalendarDate(value);
  throw new Error('INVALID_START_DATE');
}

/**
 * 14 календарных дней «известного» ДЗ: сегодня + 13 (окно date-picker).
 * Для каждого дня — штатный getHomeworkForDate (visibility/audience внутри).
 * @param {string|number} userId
 * @param {Date|string} [startDate] - московская календарная дата (полдень) или 'YYYY-MM-DD'
 * @param {number} [daysCount=14] - конечное целое, clamp 1..31; иначе 14
 * @returns {Promise<Array<{date: Date, schedules: Array, homeworks: Array}>>}
 */
async function getHomeworkForUpcomingDays(userId, startDate = getMoscowToday(), daysCount = 14) {
  const base = resolveUpcomingBaseDate(startDate);
  const count = normalizeUpcomingDaysCount(daysCount);
  const days = [];
  for (let i = 0; i < count; i++) {
    const date = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i, 12, 0, 0, 0);
    days.push(await getHomeworkForDate(userId, date));
  }
  return days;
}

/**
 * Загрузить контекст тегов для merged-рендера: шаблон из audience.json (через БД,
 * записано лоадером; TAG_TEMPLATE из ENV не используем) + имена треков/подгрупп.
 * @returns {Promise<{template:string, showClass:boolean, maxSegments:number, trackNames:Map, subgroupNames:Map}>}
 */
async function getTagContext() {
  let tags = null;
  try {
    const { getTagsConfig } = require('./audienceLoader');
    tags = await getTagsConfig();
  } catch (_e) {
    tags = null;
  }
  const template = (tags && tags.template) || '{track} · {subgroup}';
  const showClass = !!(tags && tags.showClass);
  const maxSegments = (tags && tags.maxSegments) || 4;
  const trackNames = new Map();
  const subgroupNames = new Map();
  try {
    const { Track, Subgroup } = require('../models');
    const tracks = await Track.findAll({ raw: true });
    for (const t of tracks || []) trackNames.set(t.id, t.name);
    const subs = await Subgroup.findAll({ raw: true });
    for (const s of subs || []) subgroupNames.set(s.id, { name: s.name || null, teacher: s.teacher || null });
  } catch (_e) {
    // fallback: теги построятся по голым id
  }
  return { template, showClass, maxSegments, trackNames, subgroupNames };
}

/**
 * Merged-рендер домашки на дату (P2 §4, display-time merge, HTML).
 * - Дубли одного scheduleId: join уникальных текстов через "\n\n", без audience-тегов.
 * - Варианты аудиторий (разные scheduleId): соседние блоки, каждый с обязательным
 *   тегом по tags.template (дефолт "[Тех · Белова]").
 * - Пустой день — `📭 <i>пусто</i>`; пустой урок внутри дня — `<i>пусто</i>`.
 * Чистая синхронная функция; tagCtx опционален (null → теги по голым id).
 * @deprecated legacy/test-only HTML-алиас renderDayView; продуктовые виды используют buildDayChunks.
 * @param {{date: Date, schedules: Array, homeworks: Array}} homeworkData
 * @param {{template:string, showClass:boolean, maxSegments:number, trackNames:Map, subgroupNames:Map}|null} [tagCtx]
 * @returns {string}
 */
function formatHomeworkMerged(homeworkData, tagCtx = null) {
  return renderDayView({
    date: homeworkData.date,
    schedules: homeworkData.schedules,
    homeworks: homeworkData.homeworks,
    tagCtx
  });
}

/**
 * Форматировать домашнее задание для отображения (merged-view; P2 §4).
 * При выключенном флаге это и есть поведение OFF (тот же код, что scope all).
 * @deprecated legacy/test-only HTML-алиас formatHomeworkMerged; оставлен для совместимости тестов.
 * @param {{date: Date, schedules: Array, homeworks: Array}} homeworkData
 * @param {object|null} [tagCtx]
 * @returns {string}
 */
function formatHomework(homeworkData, tagCtx = null) {
  return formatHomeworkMerged(homeworkData, tagCtx);
}

/**
 * Разбить длинный текст на чанки ≤ limit по границам строк (P2: лимит 4000).
 * @param {string} text
 * @param {number} [limit=4000]
 * @returns {Array<string>}
 */
function splitMessageChunks(text, limit = MESSAGE_CHUNK_LIMIT) {
  const src = String(text == null ? '' : text);
  if (src.length <= limit) return [src];
  const lines = src.split('\n');
  const parts = [];
  let current = '';
  const pushLine = (line) => {
    const candidate = current ? current + '\n' + line : line;
    if (candidate.length > limit) {
      if (current) parts.push(current);
      current = line;
    } else {
      current = candidate;
    }
  };
  for (const line of lines) {
    // строка длиннее лимита — режем на куски, каждый идёт через обычный аккумулятор
    if (line.length > limit) {
      for (let i = 0; i < line.length; i += limit) {
        pushLine(line.slice(i, i + limit));
      }
      continue;
    }
    pushLine(line);
  }
  if (current) parts.push(current);
  return parts.length ? parts : [''];
}

module.exports = {
  findNextLesson,
  resolveNearestFuture,
  getScheduleForDay,
  getHomeworkForDate,
  getHomeworkForWeek,
  getHomeworkForUpcomingDays,
  formatHomework,
  formatHomeworkMerged,
  mergeHomeworkBySchedule,
  getTagContext,
  splitMessageChunks,
  MESSAGE_CHUNK_LIMIT
};
