/**
 * P0: поддельные callback-IDs в selectProfile не сохраняются и не двигают визард.
 * Проверяем класс/трек/подгруппу, edit-потоки и валидный онбординг.
 */

'use strict';

const { setupTempDb, cleanupTempDb } = require('../e2e/db');

const tmpDir = setupTempDb('int-profile-validation-');

jest.setTimeout(60000);

const { syncDatabase, sequelize } = require('../../src/config/database');
const { Class, Subgroup, Track, User } = require('../../src/models');
const { setMultiprofileEnabled } = require('../../src/utils/settings');
const { getUserProfile } = require('../../src/utils/userProfile');
const { createMockCtx, replyTexts } = require('../e2e/mockCtx');
const selectProfileScene = require('../../src/scenes/selectProfileScene');

const VALID_USER = 8001;
const FORGED_USER = 8002;
const EDIT_USER = 8003;

async function runStep(index, ctx) {
  await selectProfileScene.steps[index](ctx);
}

beforeAll(async () => {
  await syncDatabase();
  await setMultiprofileEnabled(true);
  await User.create({ userId: VALID_USER, firstName: 'Ivan', username: 'ivan' });
  await User.create({ userId: FORGED_USER, firstName: 'Petr', username: 'petr' });
  await User.create({ userId: EDIT_USER, firstName: 'Oleg', username: 'oleg' });

  // Вспомогательные сущности для проверки несовпадения класса/активности.
  await Class.create({ id: '11Б', grade: 11, letter: 'Б', enabled: false });
  await Class.create({ id: '11Z', grade: 11, letter: 'Z', enabled: false });
  await Track.create({ id: 'other-track', classId: '11Б', name: 'Другой профиль', isCommon: false });
  await Subgroup.create({
    id: 'other-sg',
    division: 'Английский язык',
    name: 'Другая',
    teacher: 'Другая',
    subject: 'английский',
    classId: '11Б',
    active: true
  });
  await Subgroup.create({
    id: 'inactive-sg',
    division: 'Английский язык',
    name: 'Неактивная',
    teacher: 'Неактивная',
    subject: 'английский',
    classId: null,
    active: false
  });
});

afterAll(async () => {
  await sequelize.close();
  cleanupTempDb(tmpDir);
});

describe('поддельные callback-IDs отклоняются', () => {
  test('select_class:UNKNOWN → ошибка, класс не сохранён, шаг не продвинут', async () => {
    const { ctx, calls } = createMockCtx({
      userId: FORGED_USER,
      callbackData: 'select_class:UNKNOWN'
    });
    const cursorBefore = ctx.wizard.cursor;

    await runStep(1, ctx);

    expect(replyTexts(calls).join('\n')).toContain('Класс не найден');
    expect(ctx.wizard.state.classId).toBeUndefined();
    expect(ctx.wizard.cursor).toBe(cursorBefore);
    expect(calls.left).toBe(false);
    expect(await getUserProfile(FORGED_USER)).toBeNull();
  });

  test('select_class:11Z (enabled=false) → ошибка', async () => {
    const { ctx, calls } = createMockCtx({
      userId: FORGED_USER,
      callbackData: 'select_class:11Z'
    });
    await runStep(1, ctx);
    expect(replyTexts(calls).join('\n')).toContain('Класс не найден');
    expect(ctx.wizard.state.classId).toBeUndefined();
  });

  test('select_track:UNKNOWN → ошибка, профиль не сохранён', async () => {
    const { ctx, calls } = createMockCtx({
      userId: FORGED_USER,
      callbackData: 'select_track:UNKNOWN',
      wizardState: { classId: '10А' }
    });

    await runStep(3, ctx);

    expect(replyTexts(calls).join('\n')).toContain('Профиль не найден');
    expect(ctx.wizard.state.trackId).toBeUndefined();
    expect(calls.left).toBe(false);
    expect(await getUserProfile(FORGED_USER)).toBeNull();
  });

  test('select_track:other-track чужого класса → ошибка', async () => {
    const { ctx, calls } = createMockCtx({
      userId: FORGED_USER,
      callbackData: 'select_track:other-track',
      wizardState: { classId: '10А' }
    });
    await runStep(3, ctx);
    expect(replyTexts(calls).join('\n')).toContain('Профиль не найден');
    expect(ctx.wizard.state.trackId).toBeUndefined();
  });

  test('select_subgroup:UNKNOWN → ошибка, профиль не сохранён', async () => {
    const { ctx, calls } = createMockCtx({
      userId: FORGED_USER,
      callbackData: 'select_subgroup:UNKNOWN',
      wizardState: { classId: '10А', trackId: 'tech' }
    });

    await runStep(4, ctx);

    expect(replyTexts(calls).join('\n')).toContain('Подгруппа не найдена');
    expect(calls.left).toBe(false);
    expect(await getUserProfile(FORGED_USER)).toBeNull();
  });

  test('select_subgroup:other-sg чужого класса → ошибка', async () => {
    const { ctx, calls } = createMockCtx({
      userId: FORGED_USER,
      callbackData: 'select_subgroup:other-sg',
      wizardState: { classId: '10А', trackId: null }
    });
    await runStep(4, ctx);
    expect(replyTexts(calls).join('\n')).toContain('Подгруппа не найдена');
    expect(await getUserProfile(FORGED_USER)).toBeNull();
  });

  test('select_subgroup:inactive-sg (active=false) → ошибка', async () => {
    const { ctx, calls } = createMockCtx({
      userId: FORGED_USER,
      callbackData: 'select_subgroup:inactive-sg',
      wizardState: { classId: '10А', trackId: null }
    });
    await runStep(4, ctx);
    expect(replyTexts(calls).join('\n')).toContain('Подгруппа не найдена');
  });
});

describe('edit-потоки тоже валидируют callback-IDs', () => {
  test('editMode=track + чужой трек → ошибка, без сохранения', async () => {
    const { ctx, calls } = createMockCtx({
      userId: EDIT_USER,
      callbackData: 'select_track:UNKNOWN',
      wizardState: {
        editMode: 'track',
        originalProfile: { classId: '10А', trackId: 'tech', subgroupId: 'belova', scope: 'all' }
      }
    });

    await runStep(3, ctx);

    expect(replyTexts(calls).join('\n')).toContain('Профиль не найден');
    expect(await getUserProfile(EDIT_USER)).toBeNull();
  });

  test('editMode=subgroup + чужая подгруппа → ошибка, без сохранения', async () => {
    const { ctx, calls } = createMockCtx({
      userId: EDIT_USER,
      callbackData: 'select_subgroup:other-sg',
      wizardState: {
        editMode: 'subgroup',
        originalProfile: { classId: '10А', trackId: 'tech', subgroupId: 'belova', scope: 'all' }
      }
    });

    await runStep(3, ctx);

    expect(replyTexts(calls).join('\n')).toContain('Подгруппа не найдена');
    expect(await getUserProfile(EDIT_USER)).toBeNull();
  });
});

describe('валидный онбординг не сломан', () => {
  test('10А → tech → belova сохраняет профиль', async () => {
    const { ctx, calls } = createMockCtx({ userId: VALID_USER, firstName: 'Ivan' });

    // step 0: единственный доступный класс подставляется молча → развилка scope
    await runStep(0, ctx);
    expect(ctx.wizard.state.classId).toBe('10А');
    expect(replyTexts(calls).join('\n')).toContain('Что показывать?');

    // развилка: «Только своё» → треки
    ctx.callbackQuery = { data: 'select_scope:own' };
    await runStep(2, ctx);
    expect(replyTexts(calls).join('\n')).toContain('Выберите профиль');

    // трек tech проходит валидацию по классу
    ctx.callbackQuery = { data: 'select_track:tech' };
    await runStep(3, ctx);
    expect(replyTexts(calls).join('\n')).toContain('У кого английский?');

    // подгруппа belova активна и classId=null → подходит
    ctx.callbackQuery = { data: 'select_subgroup:belova' };
    await runStep(4, ctx);
    expect(calls.left).toBe(true);

    const profile = await getUserProfile(VALID_USER);
    expect(profile).toBeTruthy();
    expect(profile.classId).toBe('10А');
    expect(profile.trackId).toBe('tech');
    expect(profile.subgroupId).toBe('belova');
    expect(replyTexts(calls).join('\n')).toContain('Профиль сохран');
  });
});
