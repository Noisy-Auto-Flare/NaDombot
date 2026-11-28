const logger = require('../../src/utils/logger');

/**
 * Одноразовая privacy-миграция: вычистить legacy-содержимое сообщений из телеметрии.
 * До ужесточения middleware user_events.payload/meta могли хранить полный текст
 * сообщения, а users.lastAction — последнее действие целиком.
 * Идемпотентна: повторный запуск ничего не портит.
 * @param {{sequelize: import('sequelize').Sequelize, transaction: import('sequelize').Transaction}} ctx
 */
async function up({ sequelize, transaction }) {
  // 1) Текст сообщения в payload (не команда и ещё не обезличен) → 'message'.
  await sequelize.query(
    `UPDATE user_events
        SET payload = 'message'
      WHERE type = 'message'
        AND (
          payload IS NULL
          OR (payload <> 'message' AND payload NOT LIKE '/%')
        )`,
    { transaction }
  );

  // 2) meta.text (валидный JSON с полем text) → удалить только этот ключ.
  await sequelize.query(
    `UPDATE user_events
        SET meta = json_remove(meta, '$.text')
      WHERE meta IS NOT NULL
        AND json_valid(meta)
        AND json_type(meta, '$.text') IS NOT NULL`,
    { transaction }
  );

  // 3) users.lastAction репопулируется безопасно новыми событиями.
  await sequelize.query(
    'UPDATE users SET lastAction = NULL WHERE lastAction IS NOT NULL',
    { transaction }
  );

  logger.info('✅ Миграция 004: legacy-содержимое сообщений вычищено из телеметрии');
}

module.exports = {
  id: '004-scrub-legacy-telemetry',
  description: 'Privacy: убрать текст сообщений из user_events.payload/meta и users.lastAction',
  up
};
