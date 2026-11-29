/**
 * HTML-рендер видов домашнего задания (день / неделя / все) + безопасный чанкинг.
 *
 * Контракты:
 * - экранируется всё, что приходит из БД/пользователя (предмет, тег, текст ДЗ);
 * - собственные теги не экранируются;
 * - `пусто` — подтверждённое отсутствие ДЗ, не ошибка и не «нет профиля»;
 * - урок с ДЗ помечается `✅`, пустой — `🫥` в конце названия/тега;
 * - тело ДЗ — inline `<code>` (тап копирует текст), без вложенных тегов;
 * - day/week показывают каждый урок; all — только уроки с ДЗ;
 * - чанк ≤ 4000 символов, разрез по датам → урокам → абзацам → словам.
 */
const logger = require('./logger');
const { escapeHtml, truncateForDisplay, splitEscapedText, splitHtmlSafe, MESSAGE_CHUNK_LIMIT } = require('./html');
const { buildAudienceTag } = require('./audience');
const { buildHomeworkAddUrl } = require('./deepLinks');
const { formatDate, getDayName, toISODate } = require('./dateUtils');
const { getCalendarDayOfWeek } = require('./moscowTime');

const EMPTY_STATE = '📭 <i>пусто</i>';
const EMPTY_SLOT = '<i>пусто</i>';
const ADD_LINK_TEXT = '+';
const SHORT_DAY_NAMES = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const CONTINUATION_SUFFIX = ' · <i>продолжение</i>';
const CONTINUATION_RESERVE = 420;

/**
 * HTML-ссылка «+» на deep link для конкретного урока/даты.
 * Без валидного username/урока/даты ссылка не рендерится.
 * @param {string|null} botUsername
 * @param {number} scheduleId
 * @param {string} isoDate - YYYY-MM-DD
 * @returns {string} пустая строка или `<a href="https://t.me/...">+</a>`
 */
function buildLessonLinkHtml(botUsername, scheduleId, isoDate) {
  const url = buildHomeworkAddUrl(botUsername, scheduleId, isoDate);
  if (!url) return '';
  return `<a href="${escapeHtml(url)}">${ADD_LINK_TEXT}</a>`;
}

/**
 * DD.MM без года.
 * @param {Date} date
 * @returns {string}
 */
function formatDDMM(date) {
  const d = String(date.getDate()).padStart(2, '0');
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${d}.${m}`;
}

/**
 * Календарный сдвиг даты (полдень сохраняется, без UTC-сдвига).
 * @param {Date} date
 * @param {number} days
 * @returns {Date}
 */
function addCalendarDays(date, days) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 12, 0, 0, 0);
}

/**
 * Сгруппировать строки домашки по scheduleId с дедупом одинаковых текстов (P2 §4a).
 * Дубли одного урока: уникальные тексты (trim) в порядке updatedAt, join — на показе.
 * @param {Array} homeworks - строки Homework (scheduleId, content, updatedAt)
 * @returns {Map<number, Array<string>>} scheduleId → уникальные тексты
 */
function mergeHomeworkBySchedule(homeworks) {
  const bySchedule = new Map();
  const sorted = [...(homeworks || [])].sort((a, b) => {
    const ta = a && a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
    const tb = b && b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
    return ta - tb;
  });
  for (const hw of sorted) {
    const text = hw && hw.content != null ? String(hw.content).trim() : '';
    if (!text) continue;
    if (!bySchedule.has(hw.scheduleId)) bySchedule.set(hw.scheduleId, []);
    const list = bySchedule.get(hw.scheduleId);
    if (!list.includes(text)) list.push(text);
  }
  logger.debug(
    `merge: homeworks=${(homeworks || []).length} schedules=${bySchedule.size} texts=${[...bySchedule.values()].reduce((n, l) => n + l.length, 0)}`
  );
  return bySchedule;
}

/**
 * Уроки в порядке номера, варианты одного номера — по schedule.id.
 * @param {Array} schedules
 * @returns {Array}
 */
function orderSchedules(schedules) {
  return [...(schedules || [])].sort((a, b) => {
    if (a.lessonNumber !== b.lessonNumber) return a.lessonNumber - b.lessonNumber;
    return (a.id || 0) - (b.id || 0);
  });
}

/**
 * Есть ли в дне хотя бы один непустой текст ДЗ.
 * @param {{schedules: Array, homeworks: Array}} dayData
 * @returns {boolean}
 */
function hasVisibleHomework(dayData) {
  if (!dayData) return false;
  const merged = mergeHomeworkBySchedule(dayData.homeworks);
  return orderSchedules(dayData.schedules).some((s) => (merged.get(s.id) || []).length > 0);
}

/**
 * Заголовок урока: `<b>2. Информатика</b> <i>[Тех]</i> ✅` (+ deep-link).
 * Предмет и тег аудитории обрезаются для показа (тело ДЗ не трогаем).
 * @param {object} schedule
 * @param {object|null} tagCtx
 * @param {string} [linkHtml] - готовая HTML-ссылка или пустая строка
 * @param {string} [marker] - `✅` для урока с ДЗ, `🫥` для пустого
 * @returns {string}
 */
function buildLessonHeading(schedule, tagCtx, linkHtml = '', marker = '') {
  const rawSubject = schedule && schedule.subjectName ? schedule.subjectName : 'Урок';
  const subject = escapeHtml(truncateForDisplay(rawSubject));
  const number = escapeHtml(schedule && schedule.lessonNumber != null ? schedule.lessonNumber : '');
  const tag = buildAudienceTag(schedule || {}, tagCtx || {}, tagCtx || {});
  const tagPart = tag ? ` <i>${escapeHtml(truncateForDisplay(tag))}</i>` : '';
  const markerPart = marker ? ` ${marker}` : '';
  const linkPart = linkHtml ? ` ${linkHtml}` : '';
  return `<b>${number}. ${subject}</b>${tagPart}${markerPart}${linkPart}`;
}

/**
 * Фрагменты одного урока: если текст не влезает в бюджет — режем plain text
 * и каждый кусок оборачиваем в свой <code> (контент не теряем).
 * Inline <code> в Telegram копируется тапом; вложенные теги внутрь не попадают.
 * @param {object} schedule
 * @param {Array<string>|undefined} texts
 * @param {object|null} tagCtx
 * @param {number} limit
 * @param {{linkForSchedule?: (schedule: object) => string}} [options]
 * @returns {Array<string>}
 */
function buildLessonFragments(schedule, texts, tagCtx, limit = MESSAGE_CHUNK_LIMIT, options = {}) {
  const opts = options || {};
  const linkHtml = typeof opts.linkForSchedule === 'function' ? String(opts.linkForSchedule(schedule) || '') : '';
  const safeLimit = Math.max(200, limit - CONTINUATION_RESERVE);
  const heading = buildLessonHeading(schedule, tagCtx, linkHtml, '✅');
  if (!texts || texts.length === 0) {
    const emptyHeading = buildLessonHeading(schedule, tagCtx, '', '🫥');
    const emptyLine = linkHtml ? `<i>пусто ${linkHtml}</i>` : EMPTY_SLOT;
    return [`${emptyHeading}\n${emptyLine}`];
  }
  const body = texts.map((t) => escapeHtml(t)).join('\n\n');
  const full = `${heading}\n<code>${body}</code>`;
  if (full.length <= safeLimit) return [full];
  const overhead = heading.length + '\n<code>'.length + '</code>'.length;
  const maxBody = Math.max(40, safeLimit - overhead);
  return splitEscapedText(body, maxBody).map((part) => `${heading}\n<code>${part}</code>`);
}

/**
 * Все блоки дня. `includeEmptySlots=false` — только уроки с ДЗ (all-view).
 * @param {{schedules: Array, homeworks: Array}} dayData
 * @param {object|null} tagCtx
 * @param {number} [limit]
 * @param {{includeEmptySlots?: boolean, linkForSchedule?: (schedule: object) => string}} [options]
 * @returns {Array<string>}
 */
function buildDayLessonBlocks(dayData, tagCtx, limit = MESSAGE_CHUNK_LIMIT, options = {}) {
  const { includeEmptySlots = true, linkForSchedule = null } = options || {};
  const merged = mergeHomeworkBySchedule(dayData.homeworks);
  const blocks = [];
  for (const schedule of orderSchedules(dayData.schedules)) {
    const texts = merged.get(schedule.id);
    if (!includeEmptySlots && (!texts || texts.length === 0)) continue;
    blocks.push(...buildLessonFragments(schedule, texts, tagCtx, limit, { linkForSchedule }));
  }
  return blocks;
}

/**
 * Заголовок дня: `📅 <b>Понедельник, 30.11.2026</b>`.
 * @param {Date} date
 * @param {boolean} [nearestWorkday]
 * @returns {string}
 */
function buildDayHeader(date, nearestWorkday = false) {
  const dayOfWeek = getCalendarDayOfWeek(date);
  let header = `📅 <b>${getDayName(dayOfWeek)}, ${formatDate(date)}</b>`;
  if (nearestWorkday) header += '\n<i>ближайший учебный день</i>';
  return header;
}

/**
 * Полный day-view (HTML): заголовок + все уроки дня или `📭 пусто`.
 * Если расписание есть, показываем каждый урок (без ДЗ — `<i>пусто</i>`),
 * даже когда ДЗ нет ни у одного урока. Без расписания — `📭 пусто`.
 * @param {{date: Date, schedules: Array, homeworks: Array, tagCtx?: object|null, nearestWorkday?: boolean, botUsername?: string|null}} options
 * @returns {string}
 */
function renderDayView({ date, schedules, homeworks, tagCtx = null, nearestWorkday = false, botUsername = null }) {
  const header = buildDayHeader(date, nearestWorkday);
  const list = schedules || [];
  if (list.length === 0) return `${header}\n${EMPTY_STATE}`;
  const isoDate = toISODate(date);
  const blocks = buildDayLessonBlocks({ schedules: list, homeworks: homeworks || [] }, tagCtx, MESSAGE_CHUNK_LIMIT, {
    linkForSchedule: (schedule) => buildLessonLinkHtml(botUsername, schedule.id, isoDate)
  });
  return `${header}\n${blocks.join('\n')}`;
}

/**
 * Подпись секции даты: `📅 <b>Пн, 30.11</b>` / Сегодня / Завтра.
 * @param {Date} date
 * @param {Date|null} today
 * @returns {string}
 */
function buildDateSectionHeading(date, today) {
  const iso = toISODate(date);
  if (today) {
    if (iso === toISODate(today)) return `📅 <b>Сегодня, ${formatDDMM(date)}</b>`;
    if (iso === toISODate(addCalendarDays(today, 1))) return `📅 <b>Завтра, ${formatDDMM(date)}</b>`;
  }
  const dow = getCalendarDayOfWeek(date);
  return `📅 <b>${SHORT_DAY_NAMES[dow] || '—'}, ${formatDDMM(date)}</b>`;
}

/**
 * Секции только с непустыми днями и уроками (all-view, rolling window).
 * @param {Array<{date: Date, schedules: Array, homeworks: Array}>} days
 * @param {object|null} tagCtx
 * @param {Date|null} today
 * @param {number} [limit]
 * @returns {Array<{heading: string, blocks: Array<string>}>}
 */
function buildNonEmptySections(days, tagCtx, today, limit = MESSAGE_CHUNK_LIMIT) {
  const sections = [];
  for (const dayData of days || []) {
    if (!dayData || !dayData.date) continue;
    if (!hasVisibleHomework(dayData)) continue;
    sections.push({
      heading: buildDateSectionHeading(dayData.date, today),
      blocks: buildDayLessonBlocks(dayData, tagCtx, limit, { includeEmptySlots: false })
    });
  }
  return sections;
}

/**
 * Секции week-view: каждый день окна и каждый урок дня.
 * День без расписания — heading + `📭 пусто`; урок без ДЗ — `<i>пусто</i>`.
 * Ссылки «+» привязаны к дате своей секции; для пустого урока — `пусто +`.
 * @param {Array<{date: Date, schedules: Array, homeworks: Array}>} days
 * @param {object|null} tagCtx
 * @param {Date|null} today
 * @param {number} [limit]
 * @param {string|null} [botUsername]
 * @returns {Array<{heading: string, blocks: Array<string>}>}
 */
function buildWeekSections(days, tagCtx, today, limit = MESSAGE_CHUNK_LIMIT, botUsername = null) {
  const sections = [];
  for (const dayData of days || []) {
    if (!dayData || !dayData.date) continue;
    const schedules = dayData.schedules || [];
    const isoDate = toISODate(dayData.date);
    const blocks =
      schedules.length === 0
        ? [EMPTY_STATE]
        : buildDayLessonBlocks(dayData, tagCtx, limit, {
            linkForSchedule: (schedule) => buildLessonLinkHtml(botUsername, schedule.id, isoDate)
          });
    sections.push({
      heading: buildDateSectionHeading(dayData.date, today),
      blocks
    });
  }
  return sections;
}

/**
 * Упаковать секции в чанки ≤ limit.
 * Контракт заголовков:
 * - первый чанк начинается с `header`, продолжения — с `continuationHeader`;
 * - каждый чанк, содержащий уроки секции, один раз получает `section.heading`
 *   (даже если это продолжение предыдущего чанка и даже в oversized-фолбэке);
 * - внутри одного чанка заголовок секции не повторяется;
 * - финальная страховка: ни один чанк не длиннее limit (splitHtmlSafe).
 * @param {{header: string, continuationHeader: string, sections: Array<{heading?: string|null, blocks: Array<string>}>, limit?: number}} options
 * @returns {Array<string>}
 */
function packSections({ header, continuationHeader, sections, limit = MESSAGE_CHUNK_LIMIT }) {
  const rawLimit = Number(limit);
  const max = Math.max(32, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : MESSAGE_CHUNK_LIMIT);
  const firstHeader = String(header == null ? '' : header);
  const nextHeader = continuationHeader == null ? firstHeader : String(continuationHeader);
  const chunks = [];
  let current = '';
  let currentHasBlock = false;
  let currentSection = -1;

  const openChunk = () => {
    current = chunks.length === 0 ? firstHeader : nextHeader;
    currentHasBlock = false;
    currentSection = -1;
  };

  const flush = () => {
    if (currentHasBlock) chunks.push(current);
    openChunk();
  };

  /**
   * Попробовать добавить блок в текущий чанк (с заголовком секции, если нужно).
   * @param {number} sectionIndex
   * @param {string} heading
   * @param {string} block
   * @returns {boolean}
   */
  const appendBlock = (sectionIndex, heading, block) => {
    const needHeading = !!heading && currentSection !== sectionIndex;
    const unit = needHeading ? `${heading}\n${block}` : block;
    const candidate = current ? `${current}\n${unit}` : unit;
    if (candidate.length > max) return false;
    current = candidate;
    currentHasBlock = true;
    if (needHeading) currentSection = sectionIndex;
    return true;
  };

  openChunk();
  (sections || []).forEach((section, sectionIndex) => {
    const heading = section.heading || '';
    for (const block of section.blocks || []) {
      if (appendBlock(sectionIndex, heading, block)) continue;
      if (currentHasBlock) {
        flush();
        if (appendBlock(sectionIndex, heading, block)) continue;
      }
      // Свежий чанк, а блок всё равно не влез — делим его по pre/blockquote.
      const needHeading = !!heading && currentSection !== sectionIndex;
      const prefix = `${current ? `${current}\n` : ''}${needHeading ? `${heading}\n` : ''}`;
      const available = Math.max(80, max - prefix.length);
      const pieces = splitOversizedHtmlUnit(block, available);
      for (let i = 0; i < pieces.length; i++) {
        if (i > 0) flush();
        if (appendBlock(sectionIndex, heading, pieces[i])) continue;
        // Патология: кусок не влезает даже в пустой чанк. Кладём как есть —
        // финальный guard разрежет чанк через splitHtmlSafe.
        flush();
        const headPart = heading && currentSection !== sectionIndex ? `${heading}\n` : '';
        current = `${current ? `${current}\n` : ''}${headPart}${pieces[i]}`;
        currentHasBlock = true;
        if (heading) currentSection = sectionIndex;
      }
    }
  });
  if (currentHasBlock) chunks.push(current);
  if (chunks.length === 0) chunks.push(firstHeader);

  const out = [];
  for (const chunk of chunks) {
    const text = String(chunk).trimEnd();
    if (!text) continue;
    if (text.length <= max) {
      out.push(text);
      continue;
    }
    for (const part of splitHtmlSafe(text, max)) {
      const trimmed = part.trimEnd();
      if (trimmed) out.push(trimmed);
    }
  }
  return out.length ? out : [firstHeader.trimEnd()];
}

/**
 * Аварийное деление HTML-блока: режем только содержимое <code>, <pre> или <blockquote>.
 * @param {string} unit
 * @param {number} available
 * @returns {Array<string>}
 */
function splitOversizedHtmlUnit(unit, available) {
  const blocks = [
    ['<code>', '</code>'],
    ['<pre>', '</pre>'],
    ['<blockquote>', '</blockquote>']
  ];
  for (const [open, close] of blocks) {
    const start = unit.indexOf(open);
    const end = unit.lastIndexOf(close);
    if (start === -1 || end <= start + open.length) continue;
    const prefix = unit.slice(0, start + open.length);
    const body = unit.slice(start + open.length, end);
    const suffix = unit.slice(end);
    const maxBody = Math.max(40, available - prefix.length - suffix.length);
    return splitEscapedText(body, maxBody).map((part) => `${prefix}${part}${suffix}`);
  }
  return [unit];
}

/**
 * Чанки day-view. `date` — дата вида (не «сейчас»).
 * @param {{date: Date, schedules: Array, homeworks: Array, tagCtx?: object|null, nearestWorkday?: boolean, botUsername?: string|null, limit?: number}} options
 * @returns {Array<string>}
 */
function buildDayChunks({
  date,
  schedules,
  homeworks,
  tagCtx = null,
  nearestWorkday = false,
  botUsername = null,
  limit = MESSAGE_CHUNK_LIMIT
}) {
  const header = buildDayHeader(date, nearestWorkday);
  const list = schedules || [];
  const isoDate = toISODate(date);
  const blocks =
    list.length === 0
      ? [EMPTY_STATE]
      : buildDayLessonBlocks({ schedules: list, homeworks: homeworks || [] }, tagCtx, limit, {
          linkForSchedule: (schedule) => buildLessonLinkHtml(botUsername, schedule.id, isoDate)
        });
  const baseHeader = `📅 <b>${getDayName(getCalendarDayOfWeek(date))}, ${formatDate(date)}</b>`;
  const sections = [{ heading: null, blocks }];
  return packSections({
    header,
    continuationHeader: `${baseHeader}${CONTINUATION_SUFFIX}`,
    sections,
    limit
  });
}

/**
 * Чанки week-view (rolling 7 дней): все дни и все уроки, пустые — `пусто`.
 * @param {{days: Array, tagCtx?: object|null, today?: Date|null, botUsername?: string|null, limit?: number}} options
 * @returns {Array<string>}
 */
function buildWeekChunks({ days, tagCtx = null, today = null, botUsername = null, limit = MESSAGE_CHUNK_LIMIT }) {
  const list = days || [];
  const base = today || new Date();
  const start = list.length ? list[0].date : base;
  const end = list.length ? list[list.length - 1].date : addCalendarDays(base, 6);
  const header = `📆 <b>ДЗ на неделю</b>\n<i>${formatDate(start)} – ${formatDate(end)}</i>`;
  const sections = buildWeekSections(list, tagCtx, today, limit, botUsername);
  if (sections.length === 0) return [`${header}\n${EMPTY_STATE}`];
  return packSections({
    header,
    continuationHeader: `📆 <b>ДЗ на неделю</b>${CONTINUATION_SUFFIX}`,
    sections,
    limit
  });
}

/**
 * Чанки all-view (14 календарных дней, сегодня включительно).
 * Только уроки с ДЗ, без пустых слотов и без deep-link-ссылок.
 * @param {{days: Array, tagCtx?: object|null, today?: Date|null, limit?: number}} options
 * @returns {Array<string>}
 */
function buildAllChunks({ days, tagCtx = null, today = null, limit = MESSAGE_CHUNK_LIMIT }) {
  const list = days || [];
  const base = today || new Date();
  const start = list.length ? list[0].date : base;
  const end = list.length ? list[list.length - 1].date : addCalendarDays(base, 13);
  const header = `📚 <b>Все ДЗ</b>\n<i>${formatDate(start)} – ${formatDate(end)}</i>`;
  const sections = buildNonEmptySections(list, tagCtx, today, limit);
  if (sections.length === 0) return [`${header}\n${EMPTY_STATE}`];
  return packSections({
    header,
    continuationHeader: `📚 <b>Все ДЗ</b>${CONTINUATION_SUFFIX}`,
    sections,
    limit
  });
}

module.exports = {
  MESSAGE_CHUNK_LIMIT,
  EMPTY_STATE,
  EMPTY_SLOT,
  ADD_LINK_TEXT,
  CONTINUATION_SUFFIX,
  mergeHomeworkBySchedule,
  orderSchedules,
  hasVisibleHomework,
  buildLessonLinkHtml,
  buildLessonHeading,
  buildLessonFragments,
  buildDayLessonBlocks,
  buildDayHeader,
  buildDateSectionHeading,
  buildNonEmptySections,
  buildWeekSections,
  renderDayView,
  buildDayChunks,
  buildWeekChunks,
  buildAllChunks,
  packSections
};
