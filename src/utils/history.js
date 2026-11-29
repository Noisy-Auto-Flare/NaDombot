const { getHomeworkForDate, mergeHomeworkBySchedule } = require('./scheduleUtils');
// Единственный источник getMoscowToday — moscowTime.js (здесь ре-экспорт для совместимости)
const { getMoscowToday } = require('./moscowTime');
const { toISODate, formatDate } = require('./dateUtils');
const {
  escapeHtml,
  truncateForDisplay,
  splitEscapedText,
  splitHtmlSafe,
  splitHtmlLines,
  MESSAGE_CHUNK_LIMIT
} = require('./html');
const { buildAudienceTag } = require('./audience');
const { EMPTY_STATE } = require('./homeworkView');

/**
 * P3 §13.3 — История ДЗ вместо автоудаления.
 * Прошлое листается (недели/месяцы назад), ничего не удаляется.
 * Скоуп = профиль/scope/visibility — через getHomeworkForDate на каждую дату.
 * Компактный плотный вид: `DD.MM — Предмет: текст` (+ тег аудитории после предмета).
 */

const HISTORY_MAX_DAYS = 62;
const HISTORY_MAX_WEEK_OFFSET = 7;

const MONTH_NAMES = [
  'Январь',
  'Февраль',
  'Март',
  'Апрель',
  'Май',
  'Июнь',
  'Июль',
  'Август',
  'Сентябрь',
  'Октябрь',
  'Ноябрь',
  'Декабрь'
];

/**
 * DD.MM для компактного вида.
 * @param {Date} date
 * @returns {string}
 */
function formatDDMM(date) {
  const d = String(date.getDate()).padStart(2, '0');
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${d}.${m}`;
}

/**
 * Сдвиг даты на n дней (полдень сохраняется).
 * @param {Date} date
 * @param {number} n
 * @returns {Date}
 */
function addDays(date, n) {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
}

/**
 * История за диапазон дат включительно (прошлое и сегодня; будущее отсекается).
 * Скоуп/visibility — внутри getHomeworkForDate.
 * @param {string|number} userId
 * @param {Date} startDate
 * @param {Date} endDate
 * @returns {Promise<Array<{date: Date, schedules: Array, homeworks: Array}>>}
 */
async function getHistoryForRange(userId, startDate, endDate) {
  const today = getMoscowToday();
  const end = endDate > today ? today : new Date(endDate);
  const start = new Date(startDate);
  const daysCount = Math.round((end - start) / (24 * 60 * 60 * 1000)) + 1;
  if (daysCount <= 0) return [];
  if (daysCount > HISTORY_MAX_DAYS) throw new Error('HISTORY_RANGE_TOO_BIG');

  const days = [];
  for (let i = 0; i < daysCount; i++) {
    const date = addDays(start, i);
    days.push(await getHomeworkForDate(userId, date));
  }
  return days;
}

/**
 * Недельное окно истории: 7 дней, конец = сегодня − offset*7.
 * @param {string|number} userId
 * @param {number} [weekOffset=0] - недель назад (0 — текущая)
 * @returns {Promise<{days: Array, start: Date, end: Date, offset: number}>}
 */
async function getHistoryWeek(userId, weekOffset = 0) {
  const offset = Math.max(0, Math.min(HISTORY_MAX_WEEK_OFFSET, Number(weekOffset) || 0));
  const today = getMoscowToday();
  const end = addDays(today, -offset * 7);
  const start = addDays(end, -6);
  const days = await getHistoryForRange(userId, start, end);
  return { days, start, end, offset };
}

/**
 * История за календарный месяц (с 1-го числа по сегодня/конец месяца).
 * @param {string|number} userId
 * @param {number} year
 * @param {number} month - 1-12
 * @returns {Promise<{days: Array, start: Date, end: Date}>}
 */
async function getHistoryMonth(userId, year, month) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error('HISTORY_BAD_MONTH');
  }
  const today = getMoscowToday();
  const start = new Date(year, month - 1, 1, 12, 0, 0, 0);
  const lastDay = new Date(year, month, 0, 12, 0, 0, 0);
  const end = lastDay > today ? today : lastDay;
  if (start > today) return { days: [], start, end: start };
  const days = await getHistoryForRange(userId, start, end);
  return { days, start, end };
}

/**
 * Последние n месяцев (текущий + предыдущие) для кнопок выбора месяца.
 * @param {number} [count=3]
 * @returns {Array<{year: number, month: number, label: string, callback: string}>}
 */
function getRecentMonths(count = 3) {
  const today = getMoscowToday();
  const out = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(today.getFullYear(), today.getMonth() - i, 1, 12, 0, 0, 0);
    const year = d.getFullYear();
    const month = d.getMonth() + 1;
    const mm = String(month).padStart(2, '0');
    out.push({
      year,
      month,
      label: `${MONTH_NAMES[month - 1]} ${year}`,
      callback: `history_month:${year}-${mm}`
    });
  }
  return out;
}

/**
 * Строки компактной истории: `DD.MM — Предмет <i>[Тег]</i>: текст` (HTML-safe).
 * Дубли одного урока схлопнуты (дедуп как в merged-view); пустые уроки пропущены.
 * Предмет и audience-тег обрезаются для показа, тело ДЗ — нет.
 * @param {Array<{date: Date, schedules: Array, homeworks: Array}>} daysData
 * @param {object|null} [tagCtx]
 * @returns {Array<string>}
 */
function buildHistoryLines(daysData, tagCtx = null) {
  const lines = [];
  for (const day of daysData || []) {
    if (!day || !day.date) continue;
    const ddmm = formatDDMM(day.date instanceof Date ? day.date : new Date(day.date));
    const merged = mergeHomeworkBySchedule(day.homeworks);
    const ordered = [...(day.schedules || [])].sort((a, b) => {
      if (a.lessonNumber !== b.lessonNumber) return a.lessonNumber - b.lessonNumber;
      return (a.id || 0) - (b.id || 0);
    });
    for (const schedule of ordered) {
      const texts = merged.get(schedule.id);
      if (!texts || texts.length === 0) continue;
      const subject = escapeHtml(truncateForDisplay(schedule.subjectName || 'Урок'));
      const tag = buildAudienceTag(schedule, tagCtx || {}, tagCtx || {});
      const tagPart = tag ? ` <i>${escapeHtml(truncateForDisplay(tag))}</i>` : '';
      const prefix = `${ddmm} — ${subject}${tagPart}: `;
      for (const text of texts) {
        const escaped = escapeHtml(text);
        const maxBody = Math.max(80, MESSAGE_CHUNK_LIMIT - prefix.length - 16);
        for (const part of splitEscapedText(escaped, maxBody)) {
          lines.push(`${prefix}${part}`);
        }
      }
    }
  }
  return lines;
}

/**
 * Заголовок истории: `📜 История` + диапазон.
 * Один и тот же день start/end — одна дата, иначе `start – end`.
 * @param {Date|null} [start]
 * @param {Date|null} [end]
 * @returns {string}
 */
function buildHistoryHeader(start = null, end = null) {
  let header = '📜 <b>История</b>';
  if (start && end) {
    const range = toISODate(start) === toISODate(end) ? formatDate(start) : `${formatDate(start)} – ${formatDate(end)}`;
    header += `\n<i>${range}</i>`;
  }
  return header;
}

/**
 * Компактный плотный вид истории (legacy-строка для тестов/совместимости).
 * Для отправки используйте buildHistoryChunks.
 * @param {Array<{date: Date, schedules: Array, homeworks: Array}>} daysData
 * @param {{tagCtx?: object|null, start?: Date|null, end?: Date|null, includeHeader?: boolean}} [options]
 * @returns {string}
 */
function formatHistoryCompact(daysData, options = {}) {
  const opts = options || {};
  const { tagCtx = null, start = null, end = null } = opts;
  const includeHeader = opts.includeHeader != null ? !!opts.includeHeader : !!(start && end);
  const lines = buildHistoryLines(daysData, tagCtx);
  const header = includeHeader ? buildHistoryHeader(start, end) : '';
  if (lines.length === 0) return header ? `${header}\n\n${EMPTY_STATE}` : EMPTY_STATE;
  return header ? `${header}\n\n${lines.join('\n')}` : lines.join('\n');
}

/**
 * Готовые HTML-чанки истории: заголовок + диапазон в первом, continuation-хедер
 * (`📜 История · продолжение`) во всех следующих. Header-only чанков нет:
 * заголовок всегда делит чанк с первой строкой (эмодзи пустого вида — с 📭).
 * @param {Array<{date: Date, schedules: Array, homeworks: Array}>} daysData
 * @param {{tagCtx?: object|null, start?: Date|null, end?: Date|null}} [options]
 * @returns {Array<string>}
 */
function buildHistoryChunks(daysData, options = {}) {
  const opts = options || {};
  const { tagCtx = null, start = null, end = null } = opts;
  const lines = buildHistoryLines(daysData, tagCtx);
  const header = buildHistoryHeader(start, end);
  if (lines.length === 0) return [`${header}\n\n${EMPTY_STATE}`];

  const contHeader = '📜 <b>История</b> · <i>продолжение</i>';
  const max = MESSAGE_CHUNK_LIMIT;
  const reserve = Math.max(header.length, contHeader.length);
  const pieceBudget = Math.max(80, max - reserve - 2);
  const chunks = [];
  let current = header;
  let hasLine = false;

  const append = (line) => {
    current = `${current}${hasLine ? '\n' : '\n\n'}${line}`;
    hasLine = true;
  };
  const flush = () => {
    if (hasLine) chunks.push(current);
    current = contHeader;
    hasLine = false;
  };
  const appendLongLine = (line) => {
    const available = max - current.length - 2;
    const parts = splitHtmlSafe(line, Math.max(1, Math.min(pieceBudget, available)));
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) flush();
      append(parts[i]);
    }
  };

  for (const line of lines) {
    if (hasLine && current.length + 1 + line.length <= max) {
      append(line);
      continue;
    }
    if (hasLine) flush();
    if (current.length + 2 + line.length <= max) {
      append(line);
      continue;
    }
    appendLongLine(line);
  }
  if (hasLine) chunks.push(current);
  return chunks;
}

/**
 * Legacy-совместимость: разрезать готовый текст истории на чанки.
 * @param {string} text
 * @returns {Array<string>}
 * @deprecated используйте buildHistoryChunks (заголовки продолжений).
 */
function splitHistoryChunks(text) {
  return splitHtmlLines(text, MESSAGE_CHUNK_LIMIT);
}

module.exports = {
  HISTORY_MAX_DAYS,
  HISTORY_MAX_WEEK_OFFSET,
  getMoscowToday,
  toISODate,
  formatDDMM,
  addDays,
  getHistoryForRange,
  getHistoryWeek,
  getHistoryMonth,
  getRecentMonths,
  buildHistoryLines,
  buildHistoryHeader,
  formatHistoryCompact,
  buildHistoryChunks,
  splitHistoryChunks
};
