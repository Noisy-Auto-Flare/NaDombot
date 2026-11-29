/**
 * Сброс активного wizard перед командой /start.
 *
 * Telegraf Stage обрабатывает любой update раньше bot.command(), поэтому
 * `/start hwadd_...` внутри сцены мог попасть в шаг ввода ДЗ и сохраниться
 * как текст домашнего задания. Команда /start всегда должна начинать заново:
 * очищаем __scenes до stage, чтобы дальше сработал handleStart.
 */

const START_COMMAND_RE = /^\/start(?:@[A-Za-z0-9_]+)?(?:\s|$)/;

/**
 * Является ли текст командой /start (с optional @bot и payload).
 * @param {unknown} text
 * @returns {boolean}
 */
function isStartCommandText(text) {
  return typeof text === 'string' && START_COMMAND_RE.test(text.trim());
}

/**
 * Middleware: /start сбрасывает активную сцену до stage.middleware().
 * @param {object} ctx - Telegraf context
 * @param {Function} next
 * @returns {Promise<void>}
 */
async function resetSceneOnStart(ctx, next) {
  if (ctx && ctx.message && isStartCommandText(ctx.message.text) && ctx.session) {
    ctx.session.__scenes = {};
  }
  return next();
}

module.exports = { resetSceneOnStart, isStartCommandText };
