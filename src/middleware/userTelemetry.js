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
 * Middleware Telegraf — минимальная телеметрия пользователя на каждом апдейте.
 * Всегда делает upsert User (lastSeenAt, interactionCount, lastAction) и замеряет
 * durationMs вокруг next().
 *
 * UserEvent пишется ТОЛЬКО для команд и ошибок:
 *  - команда (текст начинается с '/') → type='command', payload=имя команды;
 *  - ошибка в следующем обработчике → status='error' (type остаётся видом апдейта).
 * Обычные сообщения и routine callback-нажатия в user_events не пишутся —
 * это основной источник объёма/write-amplification.
 *
 * Приватность: содержимое сообщений не сохраняется. В meta остаются только
 * chatType, callbackData и длина сообщения.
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

    // Короткий payload для users.lastAction: callback_data (публичное действие UI)
    // либо 'message' / имя команды. Текст сообщения никогда не попадает в БД.
    let payload;
    if (ctx.callbackQuery) {
      payload = callbackData ? callbackData.slice(0, 64) : 'callback';
    } else if (ctx.message) {
      payload = commandName || 'message';
    } else {
      payload = ctx.updateType || null;
    }

    // Вид события для редких записей (команды/ошибки); для команд — всегда 'command'.
    // Для ошибки без команды остаётся вид апдейта (callback/message) — ENUM не расширяем.
    const eventType = commandName ? 'command' : ctx.callbackQuery ? 'callback' : 'message';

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
      // Минимальная телеметрия: только команды и ошибки. Routine callbacks/messages
      // не создают строк — иначе объём user_events растёт на каждый тап.
      if (commandName || status === 'error') {
        // UserEvent — не блокировать бота если упало
        try {
          await UserEvent.create({
            userId: ctx.from.id,
            type: eventType,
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
          logger.error('UserEvent', e);
        }
      }
    }
  } catch (e) {
    logger.error('userTelemetry', e);
    // next() мог не вызваться из-за падения upsert — пробуем пропустить дальше один раз
    if (!nextCalled) {
      return next();
    }
    throw e;
  }
}

module.exports = { userTelemetry, extractCommandName };
