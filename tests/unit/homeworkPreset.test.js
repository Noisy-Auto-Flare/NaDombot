/**
 * Пресет addHomeworkOnDate из deep-link: без выбора предмета/даты,
 * с валидацией id/даты/окна/буднего дня/доступа.
 */
jest.mock('../../src/services/scheduleService', () => ({
  findById: jest.fn(),
  findBySubjectNormalized: jest.fn()
}));

jest.mock('../../src/utils/settings', () => {
  const actual = jest.requireActual('../../src/utils/settings');
  return {
    ...actual,
    isMultiprofileEnabled: jest.fn(async () => false)
  };
});

jest.mock('../../src/utils/userProfile', () => ({
  getUserProfile: jest.fn(async () => null)
}));

jest.mock('../../src/utils/homeworkWrite', () => {
  const actual = jest.requireActual('../../src/utils/homeworkWrite');
  return {
    ...actual,
    fetchExistingHomework: jest.fn(async () => []),
    formatExistingHomeworkText: jest.fn(async ({ subjectName }) => `EXISTING: ${subjectName}`)
  };
});

const scheduleService = require('../../src/services/scheduleService');
const { isMultiprofileEnabled } = require('../../src/utils/settings');
const { getUserProfile } = require('../../src/utils/userProfile');
const { fetchExistingHomework } = require('../../src/utils/homeworkWrite');
const { getMoscowToday, getCalendarDayOfWeek } = require('../../src/utils/moscowTime');
const { toISODate } = require('../../src/utils/dateUtils');
const addHomeworkOnDateScene = require('../../src/scenes/addHomeworkOnDateScene');
const { isDateWithinPresetWindow, startPresetHomework } = addHomeworkOnDateScene;
const { createMockCtx, replyTexts, replyButtons } = require('../e2e/mockCtx');

const today = getMoscowToday();
const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1, 12, 0, 0, 0);
const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1, 12, 0, 0, 0);

/** @returns {object} schedule на указанную календарную дату */
function scheduleFor(date) {
  return {
    id: 12,
    dayOfWeek: getCalendarDayOfWeek(date),
    lessonNumber: 1,
    subjectName: 'Алгебра',
    classId: '10А',
    trackId: null,
    subgroupId: null
  };
}

function presetFor(date, scheduleId = 12) {
  return { scheduleId, isoDate: toISODate(date) };
}

beforeEach(() => {
  jest.clearAllMocks();
  isMultiprofileEnabled.mockResolvedValue(false);
  getUserProfile.mockResolvedValue(null);
  fetchExistingHomework.mockResolvedValue([]);
  scheduleService.findById.mockResolvedValue(scheduleFor(tomorrow));
});

describe('isDateWithinPresetWindow', () => {
  test('сегодня и +14 включительно, вчера и +15 — нет', () => {
    expect(isDateWithinPresetWindow(today)).toBe(true);
    expect(isDateWithinPresetWindow(tomorrow)).toBe(true);
    const plus14 = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 14, 12, 0, 0, 0);
    const plus15 = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 15, 12, 0, 0, 0);
    expect(isDateWithinPresetWindow(plus14)).toBe(true);
    expect(isDateWithinPresetWindow(plus15)).toBe(false);
    expect(isDateWithinPresetWindow(yesterday)).toBe(false);
    expect(isDateWithinPresetWindow(new Date('invalid'))).toBe(false);
  });
});

describe('шаг 0: пресет пропускает выбор предмета/даты', () => {
  test('валидный пресет сразу просит текст ДЗ и переводит на шаг текста', async () => {
    const preset = presetFor(tomorrow);
    const { ctx, calls } = createMockCtx({ sceneState: { preset } });
    await addHomeworkOnDateScene.steps[0](ctx);
    expect(replyTexts(calls).join('\n')).toContain('Теперь введите текст домашнего задания');
    expect(replyTexts(calls).join('\n')).toContain('Алгебра');
    expect(ctx.wizard.cursor).toBe(2);
    expect(ctx.wizard.state.preset).toBeUndefined();
    expect(ctx.wizard.state.scheduleId).toBe(12);
    expect(calls.left).toBe(false);
  });

  test('сегодня — валидная дата deep-link (week-view)', async () => {
    scheduleService.findById.mockResolvedValue(scheduleFor(today));
    const { ctx, calls } = createMockCtx({ sceneState: { preset: presetFor(today) } });
    await addHomeworkOnDateScene.steps[0](ctx);
    expect(replyTexts(calls).join('\n')).toContain('Теперь введите текст домашнего задания');
  });
});

describe('шаг 1: пресет обрабатывается ровно один раз', () => {
  test('пресет в wizard.state (fallback) — тот же путь, state очищен', async () => {
    const preset = presetFor(tomorrow);
    const { ctx, calls } = createMockCtx({ wizardState: { preset } });
    ctx.wizard.selectStep(1);
    await addHomeworkOnDateScene.steps[1](ctx);
    expect(replyTexts(calls).join('\n')).toContain('Теперь введите текст домашнего задания');
    expect(ctx.wizard.state.preset).toBeUndefined();
    expect(ctx.wizard.cursor).toBe(2);
  });

  test('существующие записи: клавиатура Добавить/Заменить/Отменить, остаёмся на шаге', async () => {
    fetchExistingHomework.mockResolvedValueOnce([
      { id: 5, userId: 1, content: 'старое', updatedAt: new Date('2026-11-29T10:00:00.000Z') }
    ]);
    const { ctx, calls } = createMockCtx({ wizardState: { preset: presetFor(tomorrow) } });
    ctx.wizard.selectStep(1);
    await addHomeworkOnDateScene.steps[1](ctx);
    expect(replyTexts(calls).join('\n')).toContain('EXISTING: Алгебра');
    expect(replyButtons(calls)).toEqual(expect.arrayContaining(['hw_add', 'hw_replace', 'hw_cancel']));
    expect(ctx.wizard.cursor).toBe(1);
  });
});

describe('ошибки пресета: устаревшая/поддельная ссылка', () => {
  test('несуществующий scheduleId → ошибка + выход', async () => {
    scheduleService.findById.mockResolvedValue(null);
    const { ctx, calls } = createMockCtx({ sceneState: { preset: presetFor(tomorrow, 999) } });
    await addHomeworkOnDateScene.steps[0](ctx);
    expect(replyTexts(calls)[0]).toBe('❌ Ссылка устарела или урок недоступен. Откройте расписание заново.');
    expect(replyButtons(calls)).toContain('back_to_menu');
    expect(calls.left).toBe(true);
  });

  test('дата не совпадает с будним днём урока → ошибка + выход', async () => {
    scheduleService.findById.mockResolvedValue({
      ...scheduleFor(tomorrow),
      dayOfWeek: (getCalendarDayOfWeek(tomorrow) + 1) % 7
    });
    const { ctx, calls } = createMockCtx({ sceneState: { preset: presetFor(tomorrow) } });
    await addHomeworkOnDateScene.steps[0](ctx);
    expect(replyTexts(calls)[0]).toContain('Ссылка устарела');
    expect(calls.left).toBe(true);
  });

  test('прошлая дата → ошибка + выход без запроса урока', async () => {
    const { ctx, calls } = createMockCtx({ sceneState: { preset: presetFor(yesterday) } });
    await addHomeworkOnDateScene.steps[0](ctx);
    expect(replyTexts(calls)[0]).toContain('Ссылка устарела');
    expect(scheduleService.findById).not.toHaveBeenCalled();
    expect(calls.left).toBe(true);
  });

  test('невалидная ISO-дата → ошибка + выход', async () => {
    const { ctx, calls } = createMockCtx({ sceneState: { preset: { scheduleId: 12, isoDate: '2026-02-31' } } });
    await addHomeworkOnDateScene.steps[0](ctx);
    expect(replyTexts(calls)[0]).toContain('Ссылка устарела');
    expect(calls.left).toBe(true);
  });

  test('доступ запрещён (чужой класс) → ошибка + выход', async () => {
    isMultiprofileEnabled.mockResolvedValue(true);
    getUserProfile.mockResolvedValue({ classId: '11Б', trackId: null, subgroupId: null, scope: 'own' });
    const { ctx, calls } = createMockCtx({ sceneState: { preset: presetFor(tomorrow) } });
    await addHomeworkOnDateScene.steps[0](ctx);
    expect(replyTexts(calls)[0]).toContain('Ссылка устарела или урок недоступен');
    expect(calls.left).toBe(true);
  });

  test('ошибка БД при findById → «Попробуйте позже», не «ссылка устарела»', async () => {
    scheduleService.findById.mockRejectedValueOnce(new Error('db down'));
    const { ctx, calls } = createMockCtx({ sceneState: { preset: presetFor(tomorrow) } });
    await addHomeworkOnDateScene.steps[0](ctx);
    expect(replyTexts(calls)[0]).toBe('❌ Не удалось открыть урок. Попробуйте позже.');
    expect(replyTexts(calls).join('\n')).not.toContain('Ссылка устарела');
    expect(calls.left).toBe(true);
  });
});

describe('startPresetHomework напрямую', () => {
  test('валидный пресет делегирует в proceedWithScheduleDate', async () => {
    const { ctx, calls } = createMockCtx();
    await startPresetHomework(ctx, presetFor(tomorrow));
    expect(replyTexts(calls).join('\n')).toContain('Теперь введите текст домашнего задания');
  });
});
