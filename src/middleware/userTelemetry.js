const logger = require('../utils/logger');
const { User, UserEvent } = require('../models');

/**
 * Имя команды из текста сообщения без аргументов и @bot-суффикса.
 * Нужно для телеметрии: сам текст сообщения (потенциальные PII/секреты)
 * не сохраняем.
 * @param {string|undefined|null} text
 * @returns {string|null}
 */
function extractCommandName(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  const token = trimmed.split(/\s+/)[0].split('@')[0];
  return token.slice(0, 64) || '/';
}

/**
 * Middleware Telegraf — телеметрия пользователя на каждом апдейте.
 * Делает upsert User + создаёт UserEvent с durationMs (замер вокруг next())
 * и status (ok/error). Никогда не блокирует бота.
 *
 * Приватность: содержимое сообщений не сохраняется. Для сообщений payload —
 * 'message' (или имя команды), для callback — публичный callback_data.
 * В meta остаются только chatType, callbackData и длина сообщения.
 *
 * Корректно обрабатывает апдейты без ctx.from (например channel_post).
 *
 * @param {object} ctx - Telegraf context
 * @param {Function} next - следующий middleware
 * @returns {Promise<void>}
 */
async function userTelemetry(ctx, next) {
  const startedAt = Date.now();
  if (!ctx.from) return next();

  let nextCalled = false;
  try {
    const now = new Date();
    const messageText = typeof ctx.message?.text === 'string' ? ctx.message.text : null;
    const commandName = extractCommandName(messageText);
    const callbackData = typeof ctx.callbackQuery?.data === 'string' ? ctx.callbackQuery.data : null;

    // Короткий payload: callback_data (публичное действие UI) либо
    // 'message' / имя команды. Текст сообщения никогда не попадает в БД.
    let payload;
    if (ctx.callbackQuery) {
      payload = callbackData ? callbackData.slice(0, 64) : 'callback';
    } else if (ctx.message) {
      payload = commandName || 'message';
    } else {
      payload = ctx.updateType || null;
    }

    const type = ctx.callbackQuery ? 'callback' : ctx.message ? 'message' : 'command';

    const userData = {
      userId: ctx.from.id,
      username: ctx.from.username || null,
      firstName: ctx.from.first_name,
      lastName: ctx.from.last_name || null,
      languageCode: ctx.from.language_code || null,
      isPremium: !!ctx.from.is_premium,
      addedToAttachmentMenu: !!ctx.from.added_to_attachment_menu,
      lastSeenAt: now,
      lastAction: payload?.slice(0, 100) || null
    };

    // upsert User — firstSeenAt при создании, interactionCount++
    const [user, created] = await User.findOrCreate({
      where: { userId: ctx.from.id },
      defaults: { ...userData, firstSeenAt: now, interactionCount: 1, homeworkCount: 0 }
    });

    if (!created) {
      await user.update({
        ...userData,
        interactionCount: (user.interactionCount || 0) + 1
      });
    }

    // Замер длительности вокруг next() (P3 §12: событие = запрос → длительность → результат)
    let status = 'ok';
    try {
      nextCalled = true;
      await next();
    } catch (nextErr) {
      status = 'error';
      throw nextErr;
    } finally {
      const durationMs = Date.now() - startedAt;
      // UserEvent — не блокировать бота если упало
      try {
        await UserEvent.create({
          userId: ctx.from.id,
          type,
          payload: payload?.slice(0, 64) || null,
          meta: {
            chatType: ctx.chat?.type || null,
            callbackData: callbackData ? callbackData.slice(0, 200) : null,
            // Метрика без содержимого: длина текста, не сам текст.
            messageLength: messageText != null ? messageText.length : null
          },
          durationMs,
          status
        });
      } catch (e) {
        logger.error('UserEvent', e.message);
      }
    }
  } catch (e) {
    logger.error('userTelemetry', e.message || e);
    // next() мог не вызваться из-за падения upsert — пробуем пропустить дальше один раз
    if (!nextCalled) {
      return next();
    }
    throw e;
  }
}

module.exports = { userTelemetry, extractCommandName };
