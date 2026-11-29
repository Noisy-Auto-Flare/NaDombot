/**
 * Переиспользуемые клавиатуры
 */

/**
 * Безопасный текст inline-кнопки: plain text, без переводов строк, ≤ maxLength.
 * Режем по code points (эмодзи/суррогатные пары не рвутся).
 * HTML в кнопках Telegram не поддерживает — теги здесь не нужны и опасны.
 * @param {unknown} value
 * @param {number} [maxLength=28]
 * @returns {string}
 */
function sanitizeButtonText(value, maxLength = 28) {
  const normalized = String(value == null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim();
  const raw = Number(maxLength);
  const limit = Math.max(1, Number.isFinite(raw) ? Math.floor(raw) : 28);
  const chars = Array.from(normalized);
  if (chars.length <= limit) return normalized;
  return `${chars
    .slice(0, limit - 1)
    .join('')
    .trimEnd()}…`;
}

const cancelKeyboard = {
  reply_markup: {
    inline_keyboard: [[{ text: '❌ Отменить', callback_data: 'schedule_cancel' }]]
  }
};

const backKeyboard = {
  reply_markup: {
    inline_keyboard: [[{ text: '🔙 Назад', callback_data: 'schedule_back' }]]
  }
};

const backToMenuKeyboard = {
  reply_markup: {
    inline_keyboard: [[{ text: '🔙 В меню', callback_data: 'back_to_menu' }]]
  }
};

const adminBackKeyboard = {
  reply_markup: {
    inline_keyboard: [[{ text: '🔙 Назад', callback_data: 'admin_back' }]]
  }
};

/**
 * Отмена ввода домашнего задания (те же текст и callback, что в сценах).
 */
const homeworkCancelKeyboard = {
  reply_markup: {
    inline_keyboard: [[{ text: '❌ Отменить', callback_data: 'homework_cancel' }]]
  }
};

/**
 * Главное меню пользователя. Порядок стабилен и не зависит от onboarding-состояния:
 * завтра → все → неделя/история → добавить/выбрать дату → профиль/где урок → админ.
 * @param {{hasProfile?: boolean, isAdmin?: boolean, multiprofileEnabled?: boolean}} [options]
 * @returns {{inline_keyboard: Array<Array<{text: string, callback_data: string}>>}}
 */
function buildMainMenuKeyboard(options = {}) {
  const opts = options || {};
  const hasProfile = !!opts.hasProfile;
  const isAdmin = !!opts.isAdmin;
  const multiprofileEnabled = !!opts.multiprofileEnabled;
  const rows = [
    [{ text: sanitizeButtonText('📅 ДЗ на завтра'), callback_data: 'homework_tomorrow' }],
    [{ text: sanitizeButtonText('📚 Все ДЗ'), callback_data: 'homework_all' }],
    [
      { text: sanitizeButtonText('📆 ДЗ на неделю'), callback_data: 'homework_week' },
      { text: sanitizeButtonText('📜 История'), callback_data: 'history' }
    ],
    [
      { text: sanitizeButtonText('➕ Добавить ДЗ'), callback_data: 'add_homework' },
      { text: sanitizeButtonText('🗓 Выбрать дату'), callback_data: 'add_homework_on_date' }
    ]
  ];
  if (multiprofileEnabled) {
    if (hasProfile) {
      rows.push([
        { text: sanitizeButtonText('👤 Профиль'), callback_data: 'profile' },
        { text: sanitizeButtonText('🏫 Где урок'), callback_data: 'current_lesson' }
      ]);
    } else {
      rows.push([
        { text: sanitizeButtonText('👋 Выбрать профиль'), callback_data: 'select_profile' },
        { text: sanitizeButtonText('🏫 Где урок'), callback_data: 'current_lesson' }
      ]);
    }
  } else {
    rows.push([{ text: sanitizeButtonText('🏫 Где урок'), callback_data: 'current_lesson' }]);
  }
  if (isAdmin) {
    rows.push([{ text: sanitizeButtonText('⚙️ Управление'), callback_data: 'admin_manage' }]);
  }
  return { inline_keyboard: rows };
}

/**
 * Главное админ-меню "Управление"
 * P1 item 4: кнопок каталога (Классы/Профили/Подгруппы) нет — каталог правится
 * в config/audience.json; код сервисов и хендлеры оставлены для сидов/стенда.
 */
const adminMainKeyboard = {
  reply_markup: {
    inline_keyboard: [
      [{ text: '📚 Управление уроками', callback_data: 'lessons_manage' }],
      [{ text: '🧩 Режимы', callback_data: 'modes' }],
      [{ text: '📊 Пользователи', callback_data: 'users_list' }],
      [{ text: '📈 Статистика', callback_data: 'schedule_stats' }],
      [{ text: '🔙 В меню', callback_data: 'back_to_menu' }]
    ]
  }
};

/**
 * Подменю управления уроками
 */
const lessonsManageKeyboard = {
  reply_markup: {
    inline_keyboard: [
      [{ text: '➕ Добавить урок', callback_data: 'schedule_add' }],
      [{ text: '✏️ Редактировать урок', callback_data: 'schedule_edit' }],
      [{ text: '📋 Просмотреть расписание', callback_data: 'schedule_view' }],
      [{ text: '🗑 Удалить урок', callback_data: 'schedule_delete' }],
      [{ text: '🔔 Настроить звонки', callback_data: 'edit_bells' }],
      [{ text: '🔙 Назад', callback_data: 'admin_back' }]
    ]
  }
};

module.exports = {
  cancelKeyboard,
  homeworkCancelKeyboard,
  backKeyboard,
  backToMenuKeyboard,
  adminBackKeyboard,
  adminMainKeyboard,
  lessonsManageKeyboard,
  buildMainMenuKeyboard,
  sanitizeButtonText
};
