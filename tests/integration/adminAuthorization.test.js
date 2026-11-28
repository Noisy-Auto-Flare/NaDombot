/**
 * P0 admin/privacy matrix:
 * - глобальные админ-callback'и закрыты adminOnly;
 * - хелперы и шаги сцены manageSchedule повторно проверяют isAdmin;
 * - PII-панели (users/stats) не показываются в групповых чатах.
 *
 * config/bot замокан — тест не поднимает Telegraf и не ходит в сеть.
 * src/index.js при require из тестов не запускает startBot (require.main guard).
 */

'use strict';

const { setupTempDb, cleanupTempDb } = require('../e2e/db');

const tmpDir = setupTempDb('int-admin-auth-');

const mockActions = new Map();
const mockBot = {
  use: jest.fn(),
  command: jest.fn(),
  action: jest.fn((trigger, handler) => {
    if (typeof trigger === 'string') mockActions.set(trigger, handler);
  }),
  on: jest.fn(),
  catch: jest.fn(),
  launch: jest.fn(async () => {}),
  stop: jest.fn()
};

jest.mock('../../src/config/bot', () => mockBot);
jest.mock('../../src/utils/cleanup', () => ({
  cleanupOldUserEvents: jest.fn(async () => {}),
  startUserEventsRetentionJob: jest.fn()
}));

const { sequelize } = require('../../src/config/database');
const { createMockCtx, replyButtons, replyTexts } = require('../e2e/mockCtx');
const {
  ADMIN_DENIED_MESSAGE,
  PRIVATE_CHAT_MESSAGE
} = require('../../src/middleware/isAdmin');
const logger = require('../../src/utils/logger');
const settings = require('../../src/utils/settings');
const userAnalytics = require('../../src/utils/userAnalytics');
const {
  handleShowModes,
  handleLessonsMenu,
  handleStats,
  handleToggleHomeworkVisibility,
  handleUsersList,
  handleUserDetail
} = require('../../src/scenes/helpers/manageScheduleHelpers');
const manageScheduleScene = require('../../src/scenes/manageScheduleScene');

const NON_ADMIN = 1001;
const ADMIN = 9001;
const GLOBAL_ADMIN_ACTIONS = [
  'lessons_manage',
  'modes',
  'admin_back',
  'lessons_back',
  'schedule_back',
  'schedule_toggle_multiprofile'
];

const prevAdminId = process.env.ADMIN_ID;

beforeAll(() => {
  process.env.ADMIN_ID = String(ADMIN);
  // Регистрирует глобальные действия в mockBot.
  require('../../src/index');
});

afterEach(() => {
  jest.restoreAllMocks();
});

afterAll(async () => {
  if (prevAdminId === undefined) delete process.env.ADMIN_ID;
  else process.env.ADMIN_ID = prevAdminId;
  await sequelize.close();
  cleanupTempDb(tmpDir);
});

describe('глобальные админ-callback: не-админ отсекается adminOnly', () => {
  test.each(GLOBAL_ADMIN_ACTIONS)('%s → отказ, без клавиатур/сцены/данных', async (action) => {
    const handler = mockActions.get(action);
    expect(typeof handler).toBe('function');

    const getVisibility = jest.spyOn(settings, 'getHomeworkVisibility');
    const toggleVisibility = jest.spyOn(settings, 'toggleHomeworkVisibility');
    const { ctx, calls } = createMockCtx({ userId: NON_ADMIN, callbackData: action });

    await handler(ctx);

    expect(calls.answeredTexts).toContain(ADMIN_DENIED_MESSAGE);
    expect(calls.replies).toHaveLength(0);
    expect(calls.entered).toHaveLength(0);
    expect(calls.left).toBe(false);
    expect(getVisibility).not.toHaveBeenCalled();
    expect(toggleVisibility).not.toHaveBeenCalled();
  });

  test('lessons_manage не отдаёт lessonsManageKeyboard не-админу', async () => {
    const handler = mockActions.get('lessons_manage');
    const { ctx, calls } = createMockCtx({ userId: NON_ADMIN, callbackData: 'lessons_manage' });
    await handler(ctx);
    expect(replyTexts(calls).join('\n')).not.toContain('Управление уроками');
    expect(replyButtons(calls)).not.toContain('schedule_add');
    expect(calls.entered).toHaveLength(0);
  });

  test('modes не раскрывает текущий режим не-админу', async () => {
    const handler = mockActions.get('modes');
    const { ctx, calls } = createMockCtx({ userId: NON_ADMIN, callbackData: 'modes' });
    await handler(ctx);
    expect(replyTexts(calls).join('\n')).not.toContain('Режимы');
    expect(replyTexts(calls).join('\n')).not.toContain('домашнего задания');
  });

  test('админ по-прежнему получает клавиатуру lessons_manage', async () => {
    const handler = mockActions.get('lessons_manage');
    const { ctx, calls } = createMockCtx({ userId: ADMIN, callbackData: 'lessons_manage' });
    await handler(ctx);
    expect(calls.entered).toEqual([{ scene: 'manageSchedule', state: undefined }]);
    expect(replyButtons(calls)).toContain('schedule_add');
  });

  test('админ по-прежнему получает admin_back', async () => {
    const handler = mockActions.get('admin_back');
    const { ctx, calls } = createMockCtx({ userId: ADMIN, callbackData: 'admin_back' });
    await handler(ctx);
    expect(calls.answeredTexts).toContain(null);
    expect(replyButtons(calls)).toContain('lessons_manage');
  });
});

describe('bot.catch: безопасный лог и закрытие callback', () => {
  test('логируются только name/code/message, callback получает ответ', async () => {
    const errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
    const handler = mockBot.catch.mock.calls[0][0];
    const err = Object.assign(new Error('boom'), { code: 'EFAIL', query: 'SECRET SQL' });
    const { ctx, calls } = createMockCtx({ userId: NON_ADMIN, callbackData: 'add_homework' });

    await handler(err, ctx);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const logged = errorSpy.mock.calls[0][1];
    expect(logged).toEqual({ name: 'Error', code: 'EFAIL', message: 'boom' });
    expect(logged).not.toBeInstanceOf(Error);
    expect(JSON.stringify(logged)).not.toContain('SECRET SQL');
    expect(calls.answered).toBe(1);
    expect(calls.answeredTexts[0]).toContain('Произошла ошибка');
    expect(replyTexts(calls).join('\n')).toContain('Произошла ошибка');
  });
});

describe('defense-in-depth: хелперы сами проверяют isAdmin', () => {
  test('handleShowModes', async () => {
    const spy = jest.spyOn(settings, 'getHomeworkVisibility');
    const { ctx, calls } = createMockCtx({ userId: NON_ADMIN, callbackData: 'modes' });
    await handleShowModes(ctx);
    expect(calls.answeredTexts).toContain(ADMIN_DENIED_MESSAGE);
    expect(calls.replies).toHaveLength(0);
    expect(spy).not.toHaveBeenCalled();
  });

  test('handleLessonsMenu', async () => {
    const { ctx, calls } = createMockCtx({ userId: NON_ADMIN, callbackData: 'lessons_manage' });
    await handleLessonsMenu(ctx);
    expect(calls.answeredTexts).toContain(ADMIN_DENIED_MESSAGE);
    expect(calls.replies).toHaveLength(0);
  });

  test('handleStats', async () => {
    const spy = jest.spyOn(userAnalytics, 'getStatsSummary');
    const { ctx, calls } = createMockCtx({ userId: NON_ADMIN, callbackData: 'schedule_stats' });
    await handleStats(ctx);
    expect(calls.answeredTexts).toContain(ADMIN_DENIED_MESSAGE);
    expect(calls.replies).toHaveLength(0);
    expect(spy).not.toHaveBeenCalled();
  });

  test('handleToggleHomeworkVisibility не переключает режим', async () => {
    const spy = jest.spyOn(settings, 'toggleHomeworkVisibility');
    const { ctx, calls } = createMockCtx({ userId: NON_ADMIN, callbackData: 'toggle_hw_visibility' });
    await handleToggleHomeworkVisibility(ctx);
    expect(calls.answeredTexts).toContain(ADMIN_DENIED_MESSAGE);
    expect(calls.replies).toHaveLength(0);
    expect(spy).not.toHaveBeenCalled();
  });

  test('handleUsersList / handleUserDetail не отдают PII не-админу', async () => {
    const list = createMockCtx({ userId: NON_ADMIN, callbackData: 'users_list' });
    await handleUsersList(list.ctx, 0);
    expect(list.calls.answeredTexts).toContain(ADMIN_DENIED_MESSAGE);
    expect(list.calls.replies).toHaveLength(0);

    const detail = createMockCtx({ userId: NON_ADMIN, callbackData: 'user_detail:42:0' });
    await handleUserDetail(detail.ctx);
    expect(detail.calls.answeredTexts).toContain(ADMIN_DENIED_MESSAGE);
    expect(detail.calls.replies).toHaveLength(0);
  });
});

describe('шаги manageSchedule: не-админ выкидывается из сцены', () => {
  test.each([1, 2])('step %i → отказ и scene.leave()', async (stepIndex) => {
    const { ctx, calls } = createMockCtx({
      userId: NON_ADMIN,
      callbackData: 'schedule_add',
      wizardState: { action: 'add' }
    });
    await manageScheduleScene.steps[stepIndex](ctx);
    expect(calls.answeredTexts).toContain(ADMIN_DENIED_MESSAGE);
    expect(calls.replies).toHaveLength(0);
    expect(calls.left).toBe(true);
  });
});

describe('PII-панели только в личном чате', () => {
  test('handleUsersList в группе: предупреждение, без списка пользователей', async () => {
    const { ctx, calls } = createMockCtx({
      userId: ADMIN,
      chatType: 'group',
      chatId: -100500,
      callbackData: 'users_list'
    });
    await handleUsersList(ctx, 0);
    expect(calls.replies).toHaveLength(1);
    expect(replyTexts(calls)[0]).toBe(PRIVATE_CHAT_MESSAGE);
    expect(replyTexts(calls).join('\n')).not.toContain('Пользователи');
    expect(replyTexts(calls).join('\n')).not.toContain('@');
  });

  test('handleUserDetail в группе: предупреждение, без карточки пользователя', async () => {
    const { ctx, calls } = createMockCtx({
      userId: ADMIN,
      chatType: 'group',
      chatId: -100500,
      callbackData: 'user_detail:42:0'
    });
    await handleUserDetail(ctx);
    expect(calls.replies).toHaveLength(1);
    expect(replyTexts(calls)[0]).toBe(PRIVATE_CHAT_MESSAGE);
    expect(replyTexts(calls).join('\n')).not.toContain('ID:');
    expect(replyTexts(calls).join('\n')).not.toContain('Имя:');
  });

  test('handleStats в группе: предупреждение, без статистики', async () => {
    const spy = jest.spyOn(userAnalytics, 'getStatsSummary');
    const { ctx, calls } = createMockCtx({
      userId: ADMIN,
      chatType: 'group',
      chatId: -100500,
      callbackData: 'schedule_stats'
    });
    await handleStats(ctx);
    expect(calls.replies).toHaveLength(1);
    expect(replyTexts(calls)[0]).toBe(PRIVATE_CHAT_MESSAGE);
    expect(replyTexts(calls).join('\n')).not.toContain('Статистика');
    expect(spy).not.toHaveBeenCalled();
  });

  test('не-админ в группе получает отказ админа, а не PII-предупреждение', async () => {
    const { ctx, calls } = createMockCtx({
      userId: NON_ADMIN,
      chatType: 'group',
      chatId: -100500,
      callbackData: 'users_list'
    });
    await handleUsersList(ctx, 0);
    expect(calls.replies).toHaveLength(0);
    expect(calls.answeredTexts).toContain(ADMIN_DENIED_MESSAGE);
    expect(calls.answeredTexts).not.toContain(PRIVATE_CHAT_MESSAGE);
  });
});
