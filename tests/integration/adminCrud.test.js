/**
 * P0: интеграция админского CRUD и звонков на реальной временной SQLite.
 *
 * Покрытие:
 * - scheduleService.create: аудитория/кабинет, SLOT_TAKEN с .existing,
 *   разные подгруппы в одном слоте;
 * - update в занятый слот → отказ без изменения исходной строки, валидный update;
 * - deleteWithHomework: каскад ДЗ + deletedCount;
 * - LessonTimeService.upsert: валидная запись, невалидные входы без записи;
 * - реальный unique_lesson_per_audience_norm (NULL track/subgroup);
 * - scene-step smoke для handleAdd/handleEdit/handleDelete/handleBellTime;
 * - handleUsersList/handleUserDetail: legacy payload не эхоится, группа закрыта.
 */

'use strict';

const { setupTempDb, cleanupTempDb } = require('../e2e/db');

const tmpDir = setupTempDb('int-admin-crud-');

jest.setTimeout(60000);

const {
  syncDatabase,
  sequelize,
  _getAudienceNormIndexInfo
} = require('../../src/config/database');
const {
  Schedule,
  Homework,
  LessonTime,
  User,
  UserProfile,
  UserEvent
} = require('../../src/models');
const scheduleService = require('../../src/services/scheduleService');
const lessonTimeService = require('../../src/services/LessonTimeService');
const manageScheduleScene = require('../../src/scenes/manageScheduleScene');
const {
  handleUsersList,
  handleUserDetail,
  ROOM_PROMPT
} = require('../../src/scenes/helpers/manageScheduleHelpers');
const { createMockCtx, replyTexts, replyButtons } = require('../e2e/mockCtx');
const {
  PRIVATE_CHAT_MESSAGE
} = require('../../src/middleware/isAdmin');

const ADMIN = 9401;
const LEGACY_USER = 4242;
const prevAdminId = process.env.ADMIN_ID;

const AUDIENCE = { classId: '10А', trackId: null, subgroupId: null };

beforeAll(async () => {
  process.env.ADMIN_ID = String(ADMIN);
  expect(await syncDatabase()).toBe(true);

  // Legacy-события с произвольным текстом: панель обязана показывать только allowlist.
  await User.create({ userId: LEGACY_USER, firstName: 'Legacy', username: 'legacy' });
  await UserProfile.create({
    userId: LEGACY_USER,
    classId: '10А',
    trackId: 'tech',
    subgroupId: null,
    version: 1
  });
  await UserEvent.create({
    userId: LEGACY_USER,
    type: 'callback',
    payload: 'free text secret callback'
  });
  await UserEvent.create({
    userId: LEGACY_USER,
    type: 'message',
    payload: 'секретный текст сообщения'
  });
});

afterAll(async () => {
  if (prevAdminId === undefined) delete process.env.ADMIN_ID;
  else process.env.ADMIN_ID = prevAdminId;
  await sequelize.close();
  cleanupTempDb(tmpDir);
});

/**
 * Мок admin-ctx для шагов сцены: wizard.back есть не во всех сценариях mockCtx,
 * а handleAddRoom/handleEditRoom/handleDelete/handleBellTime его вызывают.
 * @param {object} [options]
 * @returns {{ctx: object, calls: object}}
 */
function makeAdminCtx(options = {}) {
  const { ctx, calls } = createMockCtx({ userId: ADMIN, ...options });
  ctx.wizard.back = jest.fn(async () => {
    ctx.wizard.cursor = Math.max(0, ctx.wizard.cursor - 1);
  });
  return { ctx, calls };
}

function runSceneStep(ctx) {
  return manageScheduleScene.steps[2](ctx);
}

describe('scheduleService: CRUD аудитории', () => {
  test('create с аудиторией/кабинетом; дубль → SLOT_TAKEN.existing; другая подгруппа разрешена', async () => {
    const first = await scheduleService.create({
      dayOfWeek: 0,
      lessonNumber: 2,
      subjectName: 'Английский',
      room: '4005',
      classId: '10А',
      trackId: null,
      subgroupId: 'belova'
    });
    expect(first.room).toBe('4005');
    expect(first.classId).toBe('10А');
    expect(first.subgroupId).toBe('belova');

    let duplicateError = null;
    try {
      await scheduleService.create({
        dayOfWeek: 0,
        lessonNumber: 2,
        subjectName: 'Английский',
        room: '999',
        classId: '10А',
        trackId: null,
        subgroupId: 'belova'
      });
    } catch (e) {
      duplicateError = e;
    }
    expect(duplicateError).not.toBeNull();
    expect(duplicateError.message).toBe('SLOT_TAKEN');
    expect(duplicateError.existing.id).toBe(first.id);
    expect(await Schedule.count({ where: { dayOfWeek: 0, lessonNumber: 2 } })).toBe(1);

    const second = await scheduleService.create({
      dayOfWeek: 0,
      lessonNumber: 2,
      subjectName: 'Английский',
      room: 'библ',
      classId: '10А',
      trackId: null,
      subgroupId: 'firfarova'
    });
    expect(second.id).not.toBe(first.id);
    expect(second.subgroupId).toBe('firfarova');
    expect(await Schedule.count({ where: { dayOfWeek: 0, lessonNumber: 2 } })).toBe(2);
  });

  test('update в занятый слот отклоняется, исходная строка не меняется; валидный update применяется', async () => {
    const first = await scheduleService.create({
      dayOfWeek: 1,
      lessonNumber: 1,
      subjectName: 'Физика',
      room: '4003',
      ...AUDIENCE
    });
    const second = await scheduleService.create({
      dayOfWeek: 1,
      lessonNumber: 2,
      subjectName: 'Химия',
      room: '3023',
      ...AUDIENCE
    });

    let slotError = null;
    try {
      await scheduleService.update(first.id, { dayOfWeek: 1, lessonNumber: 2 });
    } catch (e) {
      slotError = e;
    }
    expect(slotError).not.toBeNull();
    expect(slotError.message).toBe('SLOT_TAKEN');
    expect(slotError.existing.id).toBe(second.id);

    const unchanged = await Schedule.findByPk(first.id);
    expect(unchanged.dayOfWeek).toBe(1);
    expect(unchanged.lessonNumber).toBe(1);
    expect(unchanged.subjectName).toBe('Физика');
    expect(unchanged.room).toBe('4003');

    const updated = await scheduleService.update(first.id, {
      dayOfWeek: 1,
      lessonNumber: 3,
      subjectName: 'Физика (практикум)',
      room: '4010'
    });
    expect(updated.lessonNumber).toBe(3);
    const refetched = await Schedule.findByPk(first.id);
    expect(refetched.lessonNumber).toBe(3);
    expect(refetched.subjectName).toBe('Физика (практикум)');
    expect(refetched.room).toBe('4010');
  });

  test('deleteWithHomework: каскадно удаляет ДЗ и возвращает deletedCount', async () => {
    const lesson = await scheduleService.create({
      dayOfWeek: 3,
      lessonNumber: 1,
      subjectName: 'История',
      room: '301',
      ...AUDIENCE
    });
    const homework = await Homework.create({
      userId: LEGACY_USER,
      scheduleId: lesson.id,
      date: '2026-11-30',
      content: 'Параграф 12'
    });

    const result = await scheduleService.deleteWithHomework(lesson.id);

    expect(result).toEqual({
      deletedSubject: 'История',
      deletedDay: 3,
      deletedLesson: 1,
      deletedCount: 1
    });
    expect(await Schedule.findByPk(lesson.id)).toBeNull();
    expect(await Homework.findByPk(homework.id)).toBeNull();
  });
});

describe('LessonTimeService: валидация до записи', () => {
  test('валидный upsert сохраняется; невалидные start/end/lessonNumber не пишут в БД', async () => {
    const valid = await lessonTimeService.upsert(2, '09:00', '09:45');
    expect(valid.lessonNumber).toBe(2);
    expect(valid.startTime).toBe('09:00');
    expect(valid.endTime).toBe('09:45');

    const persisted = await lessonTimeService.findByLessonNumber(2);
    expect(persisted.startTime).toBe('09:00');
    expect(persisted.endTime).toBe('09:45');

    const countBefore = await LessonTime.count();
    const invalidCalls = [
      () => lessonTimeService.upsert(0, '09:00', '09:45'),
      () => lessonTimeService.upsert(11, '09:00', '09:45'),
      () => lessonTimeService.upsert(2, '9:00', '10:00'),
      () => lessonTimeService.upsert(2, '25:00', '26:00'),
      () => lessonTimeService.upsert(2, '10:00', '10:00'),
      () => lessonTimeService.upsert(2, '11:00', '10:00')
    ];
    for (const call of invalidCalls) {
      await expect(call()).rejects.toThrow();
      expect(await LessonTime.count()).toBe(countBefore);
      const after = await lessonTimeService.findByLessonNumber(2);
      expect(after.startTime).toBe('09:00');
      expect(after.endTime).toBe('09:45');
    }
  });
});

describe('unique_lesson_per_audience_norm: NULL-as-value на реальной БД', () => {
  test('два NULL track/subgroup дубля: service → SLOT_TAKEN, прямой model.create → ограничение БД', async () => {
    expect(await _getAudienceNormIndexInfo()).toEqual({ exists: true, unique: true });

    const row = {
      dayOfWeek: 6,
      lessonNumber: 1,
      subjectName: 'Информатика',
      room: '1058',
      classId: '10А',
      trackId: null,
      subgroupId: null
    };
    const first = await scheduleService.create(row);

    let serviceError = null;
    try {
      await scheduleService.create({ ...row, subjectName: 'Другая информатика' });
    } catch (e) {
      serviceError = e;
    }
    expect(serviceError).not.toBeNull();
    expect(serviceError.message).toBe('SLOT_TAKEN');
    expect(serviceError.existing.id).toBe(first.id);
    expect(await Schedule.count({ where: { dayOfWeek: 6, lessonNumber: 1 } })).toBe(1);

    // Обходим предварительный isSlotTaken: ограничение обязано сработать на уровне БД.
    await expect(Schedule.create({ ...row, subjectName: 'Дубль мимо сервиса' })).rejects.toMatchObject({
      name: 'SequelizeUniqueConstraintError'
    });
    expect(await Schedule.count({ where: { dayOfWeek: 6, lessonNumber: 1 } })).toBe(1);
  });
});

describe('scene-step smoke: admin ctx', () => {
  test('handleAdd: класс → профиль → подгруппа → кабинет, урок в БД и русский ответ', async () => {
    const { ctx, calls } = makeAdminCtx({
      wizardState: { action: 'add' },
      messageText: '2 5 География'
    });

    await runSceneStep(ctx);
    expect(replyTexts(calls).join('\n')).toContain('Выберите класс');
    expect(ctx.wizard.state.pending).toEqual({
      dayOfWeek: 2,
      lessonNumber: 5,
      subjectName: 'География'
    });
    expect(ctx.wizard.state.action).toBe('add_audience_class');

    ctx.message = { text: '-' };
    await runSceneStep(ctx);
    expect(replyTexts(calls).join('\n')).toContain('Выберите профиль');
    expect(ctx.wizard.state.audience.classId).toBe('10А');

    ctx.message = { text: 'tech' };
    await runSceneStep(ctx);
    expect(replyTexts(calls).join('\n')).toContain('Выберите подгруппу');
    expect(ctx.wizard.state.audience.trackId).toBe('tech');

    ctx.message = { text: '-' };
    await runSceneStep(ctx);
    expect(replyTexts(calls).join('\n')).toContain(ROOM_PROMPT);
    expect(ctx.wizard.state.action).toBe('add_room');

    ctx.message = { text: '312' };
    await runSceneStep(ctx);

    const allText = replyTexts(calls).join('\n');
    expect(allText).toContain('✅ Урок успешно добавлен!');
    expect(allText).toContain('каб. 312');
    expect(ctx.wizard.back).toHaveBeenCalled();

    const created = await Schedule.findOne({
      where: {
        dayOfWeek: 2,
        lessonNumber: 5,
        classId: '10А',
        trackId: 'tech',
        subgroupId: null
      }
    });
    expect(created).not.toBeNull();
    expect(created.subjectName).toBe('География');
    expect(created.room).toBe('312');
  });

  test('handleEdit: сцена обновляет урок и отвечает по-русски', async () => {
    const original = await scheduleService.create({
      dayOfWeek: 4,
      lessonNumber: 6,
      subjectName: 'Геометрия',
      room: '3046',
      ...AUDIENCE
    });
    const { ctx, calls } = makeAdminCtx({
      wizardState: { action: 'edit', editId: original.id },
      messageText: '4 7 Геометрия новая'
    });

    await runSceneStep(ctx);
    expect(replyTexts(calls).join('\n')).toContain('Выберите класс');
    expect(ctx.wizard.state.pendingEdit).toEqual({
      dayOfWeek: 4,
      lessonNumber: 7,
      subjectName: 'Геометрия новая'
    });

    ctx.message = { text: '-' };
    await runSceneStep(ctx);
    ctx.message = { text: '-' };
    await runSceneStep(ctx);
    ctx.message = { text: '-' };
    await runSceneStep(ctx);
    expect(replyTexts(calls).join('\n')).toContain(ROOM_PROMPT);

    ctx.message = { text: '999' };
    await runSceneStep(ctx);

    expect(replyTexts(calls).join('\n')).toContain('✅ Урок успешно отредактирован!');
    const updated = await Schedule.findByPk(original.id);
    expect(updated.dayOfWeek).toBe(4);
    expect(updated.lessonNumber).toBe(7);
    expect(updated.subjectName).toBe('Геометрия новая');
    expect(updated.room).toBe('999');
  });

  test('handleDelete: удаляет урок с ДЗ и сообщает deletedCount', async () => {
    const lesson = await scheduleService.create({
      dayOfWeek: 5,
      lessonNumber: 2,
      subjectName: 'ОБЖ',
      room: '101',
      ...AUDIENCE
    });
    await Homework.create({
      userId: LEGACY_USER,
      scheduleId: lesson.id,
      date: '2026-12-01',
      content: 'Конспект'
    });
    const { ctx, calls } = makeAdminCtx({
      wizardState: { action: 'delete' },
      messageText: String(lesson.id)
    });

    await runSceneStep(ctx);

    const text = replyTexts(calls).join('\n');
    expect(text).toContain('✅ Урок удален');
    expect(text).toContain('Также удалено 1 связанных домашних заданий.');
    expect(await Schedule.findByPk(lesson.id)).toBeNull();
    expect(await Homework.count({ where: { scheduleId: lesson.id } })).toBe(0);
  });

  test('handleBellTime: валидный диапазон сохраняется, невалидный не пишет', async () => {
    const { ctx, calls } = makeAdminCtx({
      wizardState: { action: 'edit_bells_time', bellLessonNumber: 3 },
      messageText: '10:00–10:45'
    });

    await runSceneStep(ctx);

    expect(replyTexts(calls).join('\n')).toContain('✅ Звонки обновлены!');
    expect(replyTexts(calls).join('\n')).toContain('3 урок: 10:00–10:45');
    const saved = await lessonTimeService.findByLessonNumber(3);
    expect(saved.startTime).toBe('10:00');
    expect(saved.endTime).toBe('10:45');

    const before = await lessonTimeService.findByLessonNumber(4);
    const { ctx: badCtx, calls: badCalls } = makeAdminCtx({
      wizardState: { action: 'edit_bells_time', bellLessonNumber: 4 },
      messageText: '11:00-10:00'
    });
    await runSceneStep(badCtx);

    expect(replyTexts(badCalls).join('\n')).toContain('❌ Неверный диапазон времени');
    expect(replyTexts(badCalls).join('\n')).not.toContain('✅ Звонки обновлены!');
    const after = await lessonTimeService.findByLessonNumber(4);
    expect(after.startTime).toBe(before.startTime);
    expect(after.endTime).toBe(before.endTime);
  });
});

describe('PII-панели: allowlist payload и групповой чат', () => {
  test('handleUserDetail не эхоит свободный текст legacy-событий', async () => {
    const { ctx, calls } = makeAdminCtx({
      callbackData: `user_detail:${LEGACY_USER}:0`
    });

    await handleUserDetail(ctx);

    const text = replyTexts(calls).join('\n');
    expect(text).toContain(`ID: ${LEGACY_USER}`);
    expect(text).toContain('Последние 10 действий');
    expect(text).toContain('…');
    expect(text).toContain('message');
    expect(text).not.toContain('free text secret callback');
    expect(text).not.toContain('секретный текст сообщения');
    expect(replyButtons(calls)).toContain('users_page:0');
  });

  test('handleUsersList не показывает свободный текст legacy-событий', async () => {
    const { ctx, calls } = makeAdminCtx({ callbackData: 'users_list' });

    await handleUsersList(ctx, 0);

    const text = replyTexts(calls).join('\n');
    expect(text).toContain('Пользователи');
    expect(text).toContain(String(LEGACY_USER));
    expect(text).not.toContain('free text secret callback');
    expect(text).not.toContain('секретный текст сообщения');
  });

  test('group chat: список и карточка пользователя остаются закрытыми', async () => {
    const list = createMockCtx({
      userId: ADMIN,
      chatType: 'group',
      chatId: -100500,
      callbackData: 'users_list'
    });
    await handleUsersList(list.ctx, 0);
    expect(replyTexts(list.calls)).toEqual([PRIVATE_CHAT_MESSAGE]);
    expect(replyTexts(list.calls).join('\n')).not.toContain('Пользователи');
    expect(replyTexts(list.calls).join('\n')).not.toContain(String(LEGACY_USER));

    const detail = createMockCtx({
      userId: ADMIN,
      chatType: 'group',
      chatId: -100500,
      callbackData: `user_detail:${LEGACY_USER}:0`
    });
    await handleUserDetail(detail.ctx);
    expect(replyTexts(detail.calls)).toEqual([PRIVATE_CHAT_MESSAGE]);
    expect(replyTexts(detail.calls).join('\n')).not.toContain('ID:');
  });
});
