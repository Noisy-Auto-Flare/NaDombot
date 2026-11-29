/**
 * Telegram deep links для добавления ДЗ на конкретный урок/дату.
 *
 * Формат payload: `hwadd_<scheduleId>_<YYYY-MM-DD>`.
 * Ссылка: `https://t.me/<botUsername>?start=<payload>`.
 *
 * Безопасность: username обязан быть валидным Telegram-username, scheduleId —
 * положительным целым, дата — существующей календарной датой. Иначе возвращаем
 * null, чтобы рендер просто не показывал ссылку.
 */
const { parseCalendarDate } = require('./moscowTime');
const { toISODate } = require('./dateUtils');

const HOMEWORK_ADD_PREFIX = 'hwadd';
const BOT_USERNAME_RE = /^[A-Za-z0-9_]{5,32}$/;
const PAYLOAD_RE = new RegExp(`^${HOMEWORK_ADD_PREFIX}_([1-9]\\d*)_(\\d{4}-\\d{2}-\\d{2})$`);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Валиден ли username бота для t.me-ссылки.
 * @param {unknown} value
 * @returns {boolean}
 */
function isValidBotUsername(value) {
  return typeof value === 'string' && BOT_USERNAME_RE.test(value);
}

/**
 * Нормализовать scheduleId: только положительное безопасное целое.
 * @param {unknown} value
 * @returns {number|null}
 */
function normalizeScheduleId(value) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value)) {
    const id = Number(value);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }
  return null;
}

/**
 * Проверить и вернуть ISO-дату (YYYY-MM-DD), существующую в календаре.
 * @param {unknown} value
 * @returns {string|null}
 */
function normalizeIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return null;
  try {
    const date = parseCalendarDate(value);
    return toISODate(date) === value ? value : null;
  } catch (_e) {
    return null;
  }
}

/**
 * Собрать payload deep-link: `hwadd_<id>_<YYYY-MM-DD>`.
 * @param {unknown} scheduleId
 * @param {unknown} isoDate
 * @returns {string|null}
 */
function buildHomeworkAddPayload(scheduleId, isoDate) {
  const id = normalizeScheduleId(scheduleId);
  const iso = normalizeIsoDate(isoDate);
  if (id == null || iso == null) return null;
  return `${HOMEWORK_ADD_PREFIX}_${id}_${iso}`;
}

/**
 * Собрать ссылку `https://t.me/<bot>?start=hwadd_<id>_<date>`.
 * Невалидный username/id/дата → null (ссылку не показываем).
 * @param {unknown} botUsername
 * @param {unknown} scheduleId
 * @param {unknown} isoDate
 * @returns {string|null}
 */
function buildHomeworkAddUrl(botUsername, scheduleId, isoDate) {
  if (!isValidBotUsername(botUsername)) return null;
  const payload = buildHomeworkAddPayload(scheduleId, isoDate);
  if (!payload) return null;
  return `https://t.me/${botUsername}?start=${encodeURIComponent(payload)}`;
}

/**
 * Разобрать payload `/start hwadd_<id>_<YYYY-MM-DD>`.
 * Принимает ровно формат без хвостов; malformed → null.
 * @param {unknown} payload
 * @returns {{scheduleId: number, isoDate: string}|null}
 */
function parseHomeworkAddPayload(payload) {
  if (typeof payload !== 'string') return null;
  const match = PAYLOAD_RE.exec(payload);
  if (!match) return null;
  const scheduleId = normalizeScheduleId(match[1]);
  const isoDate = normalizeIsoDate(match[2]);
  if (scheduleId == null || isoDate == null) return null;
  return { scheduleId, isoDate };
}

module.exports = {
  HOMEWORK_ADD_PREFIX,
  BOT_USERNAME_RE,
  isValidBotUsername,
  buildHomeworkAddPayload,
  buildHomeworkAddUrl,
  parseHomeworkAddPayload
};
