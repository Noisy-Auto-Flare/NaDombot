/**
 * P0: полная матрица глобальных админ-callback'ов (18 зарегистрированных).
 *
 * Для каждого действия:
 * - не-админ получает отказ, не входит в сцену, не получает клавиатур/данных,
 *   не меняет режим видимости и не пишет в БД;
 * - админ получает ожидаемый вход в сцену / клавиатуру / ответ.
 * Дополнительно: шаг 0 manageSchedule и isAdminMiddleware.
 *
 * Временная SQLite, config/bot замокан — Telegraf и сеть не поднимаются.
 */

'use strict';

const { setupTempDb, cleanupTempDb } = require('../e2e/db');

const tmpDir = setupTempDb('int-admin-callback-matrix-');

jest.setTimeout(60000);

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

const { sequelize, syncDatabase } = require('../../src/config/database');
const { Schedule, Homework, LessonTime, Setting } = require('../../src/models');
const { createMockCtx, replyTexts, replyButtons } = require('../e2e/mockCtx');
const {
  ADMIN_DENIED_MESSAGE,
  isAdminMiddleware
} = require('../../src/middleware/isAdmin');
const settings = require('../../src/utils/settings');
const manageScheduleScene = require('../../src/scenes/manageScheduleScene');

const NON_ADMIN = 3101;
const ADMIN = 9301;

/**
 * 18 глобально зарегистрированных админ-callback'ов и ожидаемое поведение админа.
 * kind: enter — вход в manageSchedule; lessons — вход + меню уроков;
 * lessonsBack — только меню уроков; modes — карточка режимов;
 * admin — главное админ-меню; toggle — переключение режима ДЗ.
 */
const ADMIN_CALLBACKS = [
  { action: 'manage_schedule', kind: 'enter' },
  { action: 'admin_manage', kind: 'enter' },
  { action: 'toggle_hw_visibility', kind: 'toggle' },
  { action: 'lessons_manage', kind: 'lessons' },
  { action: 'modes', kind: 'modes' },
  { action: 'admin_back', kind: 'admin' },
  { action: 'lessons_back', kind: 'lessonsBack' },
  { action: 'schedule_back', kind: 'lessonsBack' },
  { action: 'schedule_add', kind: 'enter' },
  { action: 'schedule_edit', kind: 'enter' },
  { action: 'schedule_view', kind: 'enter' },
  { action: 'schedule_delete', kind: 'enter' },
  { action: 'edit_bells', kind: 'enter' },
  { action: 'schedule_classes', kind: 'enter' },
  { action: 'schedule_tracks', kind: 'enter' },
  { action: 'schedule_subgroups', kind: 'enter' },
  { action: 'schedule_stats', kind: 'enter' },
  { action: 'schedule_toggle_multiprofile', kind: 'modes' }
];

const prevAdminId = process.env.ADMIN_ID;

beforeAll(async () => {
  process.env.ADMIN_ID = String(ADMIN);
  expect(await syncDatabase()).toBe(true);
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

async function dbCounts() {
  return {
    schedules: await Schedule.count(),
    homeworks: await Homework.count(),
    lessonTimes: await LessonTime.count(),
    settings: await Setting.count()
  };
}

describe('матрица 18 глобальных админ-callback', () => {
  test('перечислены все 18 уникальных callback и все зарегистрированы', () => {
    expect(ADMIN_CALLBACKS).toHaveLength(18);
    expect(new Set(ADMIN_CALLBACKS.map((c) => c.action)).size).toBe(18);
    for (const { action } of ADMIN_CALLBACKS) {
      expect(typeof mockActions.get(action)).toBe('function');
    }
  });

  test.each(ADMIN_CALLBACKS)('не-админ: $action → отказ без сцены/клавиатур/записи', async ({ action }) => {
    const modeBefore = await settings.getHomeworkVisibility();
    const countsBefore = await dbCounts();
    const { ctx, calls } = createMockCtx({ userId: NON_ADMIN, callbackData: action });

    await mockActions.get(action)(ctx);

    expect(calls.answeredTexts).toContain(ADMIN_DENIED_MESSAGE);
    expect(calls.replies).toHaveLength(0);
    expect(calls.entered).toHaveLength(0);
    expect(calls.left).toBe(false);
    expect(replyButtons(calls)).toEqual([]);
    expect(await settings.getHomeworkVisibility()).toBe(modeBefore);
    expect(await dbCounts()).toEqual(countsBefore);
  });

  test.each(ADMIN_CALLBACKS.filter((c) => c.kind !== 'toggle'))(
    'админ: $action → ожидаемый вход/клавиатура/ответ',
    async ({ action, kind }) => {
      const { ctx, calls } = createMockCtx({ userId: ADMIN, callbackData: action });

      await mockActions.get(action)(ctx);

      expect(calls.answered).toBeGreaterThan(0);
      if (kind === 'enter') {
        expect(calls.entered).toEqual([{ scene: 'manageSchedule', state: undefined }]);
        expect(calls.replies).toHaveLength(0);
        return;
      }
      if (kind === 'lessons') {
        expect(calls.entered).toEqual([{ scene: 'manageSchedule', state: undefined }]);
        expect(replyTexts(calls).join('\n')).toContain('Управление уроками');
        expect(replyButtons(calls)).toContain('schedule_add');
        return;
      }
      if (kind === 'lessonsBack') {
        expect(calls.entered).toHaveLength(0);
        expect(replyTexts(calls).join('\n')).toContain('Управление уроками');
        expect(replyButtons(calls)).toContain('schedule_add');
        return;
      }
      if (kind === 'modes') {
        expect(calls.entered).toHaveLength(0);
        expect(replyTexts(calls).join('\n')).toContain('Режимы');
        expect(replyButtons(calls)).toContain('toggle_hw_visibility');
        return;
      }
      if (kind === 'admin') {
        expect(calls.entered).toHaveLength(0);
        expect(replyTexts(calls).join('\n')).toContain('Управление');
        expect(replyButtons(calls)).toContain('lessons_manage');
        return;
      }
      throw new Error(`неизвестный kind: ${kind}`);
    }
  );

  test('toggle_hw_visibility: переключает режим только админу, затем восстанавливаем', async () => {
    await settings.setHomeworkVisibility('personal');
    try {
      const { ctx, calls } = createMockCtx({
        userId: ADMIN,
        callbackData: 'toggle_hw_visibility'
      });

      await mockActions.get('toggle_hw_visibility')(ctx);

      expect(await settings.getHomeworkVisibility()).toBe('shared');
      expect(replyTexts(calls).join('\n')).toContain('Режим домашнего задания переключён');
      expect(replyTexts(calls).join('\n')).toContain('общий для всех');
      expect(calls.entered).toHaveLength(0);
    } finally {
      await settings.setHomeworkVisibility('personal');
    }
  });
});

describe('manageScheduleScene.steps[0]: вход в сцену', () => {
  test('не-админ: отказ и scene.leave, шаг не продолжается', async () => {
    const { ctx, calls } = createMockCtx({
      userId: NON_ADMIN,
      callbackData: 'admin_manage'
    });

    await manageScheduleScene.steps[0](ctx);

    expect(replyTexts(calls).join('\n')).toContain(ADMIN_DENIED_MESSAGE);
    expect(calls.left).toBe(true);
    expect(ctx.wizard.cursor).toBe(0);
  });

  test('админ: главное меню и переход на следующий шаг', async () => {
    const { ctx, calls } = createMockCtx({
      userId: ADMIN,
      callbackData: 'admin_manage'
    });

    await manageScheduleScene.steps[0](ctx);

    expect(replyTexts(calls).join('\n')).toContain('⚙️ Управление');
    expect(replyButtons(calls)).toEqual(
      expect.arrayContaining(['lessons_manage', 'modes', 'users_list', 'schedule_stats'])
    );
    expect(calls.left).toBe(false);
    expect(ctx.wizard.cursor).toBe(1);
  });
});

describe('isAdminMiddleware: fail-closed без вызова next', () => {
  test('не-админ (callback): отказ, scene.leave, next не вызван', async () => {
    const next = jest.fn();
    const { ctx, calls } = createMockCtx({
      userId: NON_ADMIN,
      callbackData: 'admin_manage'
    });

    await isAdminMiddleware(ctx, next);

    expect(calls.answeredTexts).toContain(ADMIN_DENIED_MESSAGE);
    expect(calls.left).toBe(true);
    expect(next).not.toHaveBeenCalled();
  });

  test('не-админ (текст, без scene): отказ, next не вызван', async () => {
    const next = jest.fn();
    const { ctx, calls } = createMockCtx({
      userId: NON_ADMIN,
      messageText: 'привет'
    });
    delete ctx.scene;

    await isAdminMiddleware(ctx, next);

    expect(replyTexts(calls).join('\n')).toContain(ADMIN_DENIED_MESSAGE);
    expect(next).not.toHaveBeenCalled();
  });

  test('админ: next вызван, отказа и выхода из сцены нет', async () => {
    const next = jest.fn(async () => {});
    const { ctx, calls } = createMockCtx({
      userId: ADMIN,
      callbackData: 'admin_manage'
    });

    await isAdminMiddleware(ctx, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(calls.answered).toBe(0);
    expect(calls.replies).toHaveLength(0);
    expect(calls.left).toBe(false);
  });
});
