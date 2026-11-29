const bot = require('./config/bot');
const logger = require('./utils/logger');
const { testConnection, syncDatabase } = require('./config/database');
const { Scenes } = require('telegraf');
const { cleanupOldUserEvents, startUserEventsRetentionJob } = require('./utils/cleanup');
const { isAdmin, adminOnly } = require('./middleware/isAdmin');

// Импорт сцен
const addHomeworkScene = require('./scenes/addHomeworkScene');
const addHomeworkOnDateScene = require('./scenes/addHomeworkOnDateScene');
const manageScheduleScene = require('./scenes/manageScheduleScene');
const selectProfileScene = require('./scenes/selectProfileScene');

// Импорт middleware
const { lazyOnboarding } = require('./middleware/lazyOnboarding');

// Импорт обработчиков
const {
  handleStart,
  handleHelp,
  handleAddHomework,
  handleAddHomeworkOnDate,
  handleHomeworkTomorrow,
  handleHomeworkWeek,
  handleHomeworkAll,
  handleHomeworkAllPage,
  handleManageSchedule,
  handleAdminManage,
  handleBackToMenu,
  handleToggleHomeworkVisibility,
  handleCurrentLesson,
  handleProfile,
  handleSelectProfile,
  handleProfileEditClass,
  handleProfileEditTrack,
  handleProfileEditSubgroup,
  handleProfileReset,
  handleProfileToggleScope,
  handleHistory,
  handleHistoryWeek,
  handleHistoryMonth,
  handleHistoryDate,
  handleHistoryDateInput
} = require('./handlers/commands');

const { handleTextFallback } = require('./handlers/textFallback');
const { handleStaleCallback } = require('./handlers/staleCallback');
const { resetSceneOnStart } = require('./middleware/resetSceneOnStart');

// /start должен сбрасывать активный wizard ДО stage: иначе шаг сцены
// (ввод ДЗ/предмета/класса) может проглотить `/start hwadd_...`.
bot.use(resetSceneOnStart);

// Регистрация сцен
const stage = new Scenes.Stage([addHomeworkScene, addHomeworkOnDateScene, manageScheduleScene, selectProfileScene]);
bot.use(stage.middleware());

// Lazy onboarding после stage (иначе ctx.scene undefined)
bot.use(lazyOnboarding);

// Регистрация команд
bot.command('start', handleStart);
bot.command('help', handleHelp);
bot.command('profile', handleProfile);

// Регистрация обработчиков кнопок
bot.action('add_homework', handleAddHomework);
bot.action('add_homework_on_date', handleAddHomeworkOnDate);
bot.action('homework_tomorrow', handleHomeworkTomorrow);
bot.action('homework_all', handleHomeworkAll);
// Пагинация «Все ДЗ»: следующая страница (register before stale-callback fallback).
bot.action(/homework_all:(\d+)/, handleHomeworkAllPage);
bot.action('homework_week', handleHomeworkWeek);
bot.action('history', handleHistory);
bot.action(/history_week:(\d+)/, handleHistoryWeek);
bot.action(/history_month:(\d{4}-\d{2})/, handleHistoryMonth);
bot.action('history_date', handleHistoryDate);
// Ввод даты истории (текст вне сцен; внутри сцен — пропуск, чтобы не мешать визардам)
bot.on('text', async (ctx, next) => {
  try {
    if (ctx.scene && ctx.scene.current) {
      await next();
      return;
    }
    const consumed = await handleHistoryDateInput(ctx);
    if (consumed) return;
    // Текст вне сцен не молчит: совпадение с предметом → подсказка с кнопками, иначе — хинт
    const textConsumed = await handleTextFallback(ctx);
    if (!textConsumed) await next();
  } catch (_e) {
    try {
      await next();
    } catch (_e2) {
      void _e2;
    }
  }
});
bot.action('current_lesson', handleCurrentLesson);
bot.action('manage_schedule', handleManageSchedule);
bot.action('admin_manage', handleAdminManage);
bot.action('back_to_menu', handleBackToMenu);
bot.action('toggle_hw_visibility', handleToggleHomeworkVisibility);
// Новые админ-подменю — делегируем в сцену если внутри, иначе входим в сцену.
// Все глобальные админ-действия закрыты adminOnly: не-админ не получает ни
// клавиатур, ни данных, ни входа в сцену.
bot.action(
  'lessons_manage',
  adminOnly(async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    if (ctx.scene && ctx.scene.current && ctx.scene.current.id === 'manageSchedule') {
      const { handleLessonsMenu } = require('./scenes/helpers/manageScheduleHelpers');
      return handleLessonsMenu(ctx);
    }
    await ctx.scene.enter('manageSchedule');
    // Защита от сценария, когда сцена отклонила вход (например, права отозваны):
    // не показываем админ-клавиатуру анонимно.
    if (!isAdmin(ctx)) return;
    // after enter, wizard step1 shows admin menu; schedule next tick show lessons
    // we reply lessons menu as well to satisfy direct click from global menu (if any)
    const { lessonsManageKeyboard } = require('./utils/keyboards');
    await ctx.reply('📚 Управление уроками\n\nВыберите действие:', lessonsManageKeyboard).catch(() => {});
  })
);
bot.action(
  'modes',
  adminOnly(async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const { handleShowModes } = require('./scenes/helpers/manageScheduleHelpers');
    // if inside scene, just show modes
    if (ctx.scene && ctx.scene.current && ctx.scene.current.id === 'manageSchedule') {
      return handleShowModes(ctx);
    }
    // outside scene — try to enter then show
    await handleShowModes(ctx).catch(() => {});
  })
);
bot.action(
  'admin_back',
  adminOnly(async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const { adminMainKeyboard } = require('./utils/keyboards');
    await ctx.reply('⚙️ Управление\n\nВыберите действие:', adminMainKeyboard).catch(() => {});
  })
);
bot.action(
  'lessons_back',
  adminOnly(async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const { lessonsManageKeyboard } = require('./utils/keyboards');
    await ctx.reply('📚 Управление уроками\n\nВыберите действие:', lessonsManageKeyboard).catch(() => {});
  })
);
// Alias for schedule_back compatibility
bot.action(
  'schedule_back',
  adminOnly(async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const { lessonsManageKeyboard } = require('./utils/keyboards');
    await ctx.reply('📚 Управление уроками\n\nВыберите действие:', lessonsManageKeyboard).catch(() => {});
  })
);
// Legacy schedule_* aliases — handled inside scene, but keep global fallback to enter scene
bot.action('schedule_add', handleAdminManage);
bot.action('schedule_edit', handleAdminManage);
bot.action('schedule_view', handleAdminManage);
bot.action('schedule_delete', handleAdminManage);
bot.action('edit_bells', handleAdminManage);
bot.action('schedule_classes', handleAdminManage);
bot.action('schedule_tracks', handleAdminManage);
bot.action('schedule_subgroups', handleAdminManage);
bot.action('schedule_stats', handleAdminManage);
bot.action(
  'schedule_toggle_multiprofile',
  adminOnly(async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const { handleShowModes } = require('./scenes/helpers/manageScheduleHelpers');
    return handleShowModes(ctx);
  })
);
bot.action('select_profile', handleSelectProfile);
bot.action('profile', handleProfile);
bot.action('profile_edit_class', handleProfileEditClass);
bot.action('profile_edit_track', handleProfileEditTrack);
bot.action('profile_edit_subgroup', handleProfileEditSubgroup);
bot.action('profile_reset', handleProfileReset);
bot.action('profile_toggle_scope', handleProfileToggleScope);

// Сеть безопасности для протухших кнопок (G1): регистрируется ПОСЛЕДНИМ —
// Telegraf останавливает цепочку после обработанного bot.action, сюда доходят
// только необработанные колбэки (например кнопки мертвых сессий после рестарта).
bot.on('callback_query', handleStaleCallback);

// Обработка ошибок: логируем только безопасные поля (без payload/SQL/параметров),
// пользователю пытаемся ответить и всегда закрываем callback-«часики».
// safeError дополнительно маскирует SQL/хост/стек и обрезает message.
bot.catch(async (err, ctx) => {
  logger.error('Ошибка в боте:', logger.safeError(err));
  try {
    if (ctx && typeof ctx.reply === 'function') {
      await ctx.reply('❌ Произошла ошибка. Попробуйте позже или обратитесь к администратору.');
    }
  } catch (_replyErr) {
    /* ответ мог не пройти — не роняем обработчик ошибок */
  }
  if (ctx && ctx.callbackQuery) {
    try {
      await ctx.answerCbQuery('❌ Произошла ошибка. Попробуйте позже.');
    } catch (_cbErr) {
      /* ignore */
    }
  }
});

// Запуск бота
async function startBot() {
  try {
    // Проверяем подключение к БД
    const dbConnected = await testConnection();
    if (!dbConnected) {
      logger.error('Не удалось подключиться к базе данных. Проверьте настройки.');
      process.exit(1);
    }

    // Синхронизируем модели с БД.
    // Строгий контракт: syncDatabase() → true только при полностью успешном
    // основном пути. false/undefined/любое другое значение = схема не подтверждена,
    // запуск небезопасен.
    const synced = await syncDatabase();
    if (synced !== true) {
      logger.error(`❌ Синхронизация базы данных не удалась (результат: ${String(synced)}). Запуск бота остановлен.`);
      process.exit(1);
      return;
    }

    // P3: прошлое ДЗ больше не удаляем (cleanupOldHomeworks оставлен для ручного запуска).
    // Ретеншн ленты событий: проверка при старте + in-process джоба раз в 24ч (только user_events).
    await cleanupOldUserEvents();
    startUserEventsRetentionJob();

    // Запускаем бота
    await bot.launch();
    logger.info('✅ Бот успешно запущен!');

    // Graceful shutdown
    process.once('SIGINT', () => bot.stop('SIGINT'));
    process.once('SIGTERM', () => bot.stop('SIGTERM'));
  } catch (error) {
    // Только нормализованные поля: без stack, SQL и параметров.
    logger.error('Ошибка при запуске бота:', logger.safeError(error));
    process.exit(1);
  }
}

// Запускаем только при прямом вызове `node src/index.js` — require из тестов
// не поднимает бота и не трогает прод-БД.
if (require.main === module) {
  startBot();
}

module.exports = { startBot };
