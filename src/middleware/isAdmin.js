/**
 * Middleware для проверки прав администратора в сценах и обработчиках.
 * Здесь же — централизованные отказы (callback/сообщение) и защита PII-панелей
 * от показа в групповых чатах.
 */

const ADMIN_DENIED_MESSAGE = '❌ У вас нет прав администратора';
const PRIVATE_CHAT_MESSAGE = '❌ Админ-панели доступны только в личном чате';

/**
 * Нормализованный ADMIN_ID: trim, пустой/отсутствующий → null (fail-closed).
 * @returns {string|null}
 */
function getAdminId() {
  if (process.env.ADMIN_ID == null) return null;
  const adminId = String(process.env.ADMIN_ID).trim();
  return adminId ? adminId : null;
}

/**
 * Проверка прав администратора. Fail-closed: пустой/невалидный ADMIN_ID или
 * отсутствующий ctx.from.id не дают доступа.
 * @param {object} ctx - Telegraf context
 * @returns {boolean}
 */
function isAdmin(ctx) {
  const adminId = getAdminId();
  if (!adminId) return false;
  if (!ctx || !ctx.from || ctx.from.id == null) return false;
  return ctx.from.id.toString() === adminId;
}

/**
 * Ответить отказом: для callback — answerCbQuery, иначе — reply.
 * Никогда не бросает: отказ не должен ронять обработчик.
 * @param {object} ctx - Telegraf context
 * @param {string} [message] - текст отказа
 * @returns {Promise<void>}
 */
async function denyAdmin(ctx, message = ADMIN_DENIED_MESSAGE) {
  if (ctx.callbackQuery) {
    try {
      await ctx.answerCbQuery(message);
    } catch (_e) {
      /* ignore */
    }
    return;
  }
  try {
    await ctx.reply(message);
  } catch (_e) {
    /* ignore */
  }
}

/**
 * Является ли чат личным (PII-панели нельзя показывать в группах).
 * @param {object} ctx
 * @returns {boolean}
 */
function isPrivateChat(ctx) {
  return !!(ctx && ctx.chat && ctx.chat.type === 'private');
}

/**
 * Пропустить только личный чат. В группе — предупреждение и false без данных.
 * @param {object} ctx
 * @returns {Promise<boolean>} true — чат личный, можно показывать панель
 */
async function requirePrivateChat(ctx) {
  if (isPrivateChat(ctx)) return true;
  if (ctx.callbackQuery) {
    try {
      await ctx.answerCbQuery(PRIVATE_CHAT_MESSAGE);
    } catch (_e) {
      /* ignore */
    }
  }
  try {
    await ctx.reply(PRIVATE_CHAT_MESSAGE);
  } catch (_e) {
    /* ignore */
  }
  return false;
}

/**
 * Обёртка для глобальных админ-действий: не-админу отвечает отказом и не
 * вызывает обработчик (никаких клавиатур/данных/записей в БД).
 * @param {Function} handler - Telegraf handler
 * @returns {Function} обёрнутый handler
 */
function adminOnly(handler) {
  if (typeof handler !== 'function') {
    throw new TypeError('adminOnly expects a handler function');
  }
  return async function adminOnlyHandler(ctx, ...args) {
    if (!isAdmin(ctx)) {
      await denyAdmin(ctx);
      return;
    }
    return handler(ctx, ...args);
  };
}

/**
 * Middleware для Telegraf — прерывает выполнение если не админ
 */
async function isAdminMiddleware(ctx, next) {
  if (!isAdmin(ctx)) {
    await denyAdmin(ctx);
    if (ctx.scene) {
      return ctx.scene.leave();
    }
    return;
  }
  return next();
}

module.exports = {
  isAdmin,
  isAdminMiddleware,
  adminOnly,
  denyAdmin,
  isPrivateChat,
  requirePrivateChat,
  ADMIN_DENIED_MESSAGE,
  PRIVATE_CHAT_MESSAGE
};
