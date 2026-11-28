/**
 * Централизованный логгер — обёртка над console с уровнями.
 *
 * Обоснование: 40 вызовов console.* разбросаны по проекту.
 * Вместо тяжёлых pino/winston (оверкилл для бота <10k строк) используем
 * лёгкую централизацию: один модуль, уровни через LOG_LEVEL env,
 * префиксы и возможность заглушить в тестах. При росте проекта легко
 * заменить на pino без изменения call sites.
 *
 * Уровни: error < warn < info < debug
 *
 * Безопасность: error/warn автоматически нормализуют любой Error через
 * safeError() — в лог попадают только name/code/message, без stack, SQL,
 * параметров и путей к БД. Строковые аргументы с признаками SQL/диагностики
 * БД заменяются на 'database error'; остальные строки передаются как есть
 * (ответственность за их содержимое — на вызывающем коде).
 */

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const currentLevel = LEVELS[(process.env.LOG_LEVEL || 'info').toLowerCase()] ?? LEVELS.info;

const MAX_MESSAGE_LENGTH = 200;
// Признаки утечки SQL/хоста/стека в текст ошибки — сообщение заменяем целиком.
const SENSITIVE_MESSAGE_RE = /(SQLITE_|SELECT\s|INSERT\s|UPDATE\s|DELETE\s|parameters|stack)/i;
// Sequelize* / *SQLite* / DatabaseError — имена ошибок БД.
const DB_ERROR_NAME_RE = /(^Sequelize|sqlite|database)/i;

function shouldLog(level) {
  return LEVELS[level] <= currentLevel;
}

/**
 * Безопасное представление ошибки для логов.
 * Никогда не возвращает исходный Error/stack: только плоские поля.
 * Сообщения с SQL/хостом/параметрами маскируются до 'database error',
 * остальные обрезаются до 200 символов.
 * @param {unknown} err - Error или произвольное значение
 * @returns {{name: string, code: string|undefined, message: string}}
 */
function safeError(err) {
  if (err == null || typeof err !== 'object') {
    const message = err == null ? 'unknown' : String(err).slice(0, MAX_MESSAGE_LENGTH);
    return { name: 'Error', code: undefined, message };
  }
  const name = err.name ? String(err.name) : 'Error';
  const code = err.code != null ? String(err.code) : undefined;
  const rawMessage = err.message != null ? String(err.message) : 'unknown';
  let message;
  if (DB_ERROR_NAME_RE.test(name) || SENSITIVE_MESSAGE_RE.test(rawMessage)) {
    message = 'database error';
  } else {
    message = rawMessage.slice(0, MAX_MESSAGE_LENGTH);
  }
  return { name, code, message };
}

/**
 * Ошибкоподобный аргумент (включая Sequelize-ошибки и ошибки из другого realm).
 * @param {unknown} arg
 * @returns {boolean}
 */
function isErrorLike(arg) {
  if (arg instanceof Error) return true;
  return Boolean(arg && typeof arg === 'object' && typeof arg.message === 'string' && typeof arg.stack === 'string');
}

/**
 * Нормализация аргумента лога для error/warn.
 * Error-подобные → safeError; строки с SQL/диагностикой БД → 'database error';
 * остальные значения без изменений.
 * @param {unknown} arg
 * @returns {unknown}
 */
function normalizeArg(arg) {
  if (isErrorLike(arg)) return safeError(arg);
  if (typeof arg === 'string' && SENSITIVE_MESSAGE_RE.test(arg)) return 'database error';
  return arg;
}

function error(...args) {
  if (shouldLog('error')) console.error(...args.map(normalizeArg));
}
function warn(...args) {
  if (shouldLog('warn')) console.warn(...args.map(normalizeArg));
}
function info(...args) {
  if (shouldLog('info')) console.log(...args);
}
function debug(...args) {
  if (shouldLog('debug')) console.log('[debug]', ...args);
}
module.exports = { error, warn, info, debug, safeError, LEVELS };
