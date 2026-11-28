/**
 * P0: defense-in-depth в админ-панели.
 * - payload событий показывается только по allowlist (message → метка);
 * - handleToggleMultiprofile сам проверяет isAdmin, не полагаясь на сцену.
 */

'use strict';

process.env.SQLITE_PATH = ':memory:';

const { formatEventPayload, handleToggleMultiprofile } = require('../../src/scenes/helpers/manageScheduleHelpers');
const { ADMIN_DENIED_MESSAGE } = require('../../src/middleware/isAdmin');
const settings = require('../../src/utils/settings');
const { createMockCtx } = require('../e2e/mockCtx');

describe('formatEventPayload — allowlist', () => {
  test('message не показывает текст, только метку', () => {
    expect(formatEventPayload('message', 'секретный текст пользователя')).toBe('message');
    expect(formatEventPayload('message', null)).toBe('message');
  });

  test('callback/command с безопасным payload показываются', () => {
    expect(formatEventPayload('callback', 'add_homework')).toBe('add_homework');
    expect(formatEventPayload('callback', 'user_detail:123:0')).toBe('user_detail:123:0');
    expect(formatEventPayload('command', '/start')).toBe('/start');
    expect(formatEventPayload('command', 'history_week:3')).toBe('history_week:3');
  });

  test('небезопасный payload маскируется', () => {
    expect(formatEventPayload('callback', 'hello world')).toBe('…');
    expect(formatEventPayload('callback', 'привет')).toBe('…');
    expect(formatEventPayload('callback', '{"token":"secret"}')).toBe('…');
    expect(formatEventPayload('callback', 'x'.repeat(65))).toBe('…');
  });

  test('пустой payload не добавляет метку', () => {
    expect(formatEventPayload('callback', null)).toBe('');
    expect(formatEventPayload('callback', '')).toBe('');
  });
});

describe('handleToggleMultiprofile — admin guard', () => {
  const originalAdminId = process.env.ADMIN_ID;

  afterEach(() => {
    if (originalAdminId === undefined) delete process.env.ADMIN_ID;
    else process.env.ADMIN_ID = originalAdminId;
    jest.restoreAllMocks();
  });

  test('не-админ получает отказ, настройка не меняется', async () => {
    process.env.ADMIN_ID = '9001';
    const getSpy = jest.spyOn(settings, 'getMultiprofileEnabled');
    const setSpy = jest.spyOn(settings, 'setMultiprofileEnabled');
    const { ctx, calls } = createMockCtx({ userId: 1001, callbackData: 'schedule_toggle_multiprofile' });

    await handleToggleMultiprofile(ctx);

    expect(getSpy).not.toHaveBeenCalled();
    expect(setSpy).not.toHaveBeenCalled();
    expect(calls.answeredTexts).toContain(ADMIN_DENIED_MESSAGE);
  });
});
