/**
 * UI-overhaul: 14-дневное окно «Все ДЗ», profile-guard, parse_mode и ошибки.
 * Временная SQLite, прод-БД не трогаем.
 */

'use strict';

const { setupTempDb, cleanupTempDb } = require('../e2e/db');

const tmpDir = setupTempDb('int-homework-views-');

jest.setTimeout(60000);

const { syncDatabase, sequelize } = require('../../src/config/database');
const { User, UserProfile, Setting, Homework } = require('../../src/models');
const { setMultiprofileEnabled, setHomeworkVisibility } = require('../../src/utils/settings');
const { setUserProfile } = require('../../src/utils/userProfile');
const { getMoscowToday, getCalendarDayOfWeek } = require('../../src/utils/moscowTime');
const { getNextWorkDay, toISODate } = require('../../src/utils/dateUtils');
const scheduleService = require('../../src/services/scheduleService');
const {
  handleHomeworkAll,
  handleHomeworkTomorrow,
  handleHomeworkWeek,
  handleHistory
} = require('../../src/handlers/commands');
const { assertBalancedHtml } = require('../../src/utils/html');
const { createMockCtx, replyTexts, replyButtons } = require('../e2e/mockCtx');

const USER = 8101;
const OTHER = 8102;
const NO_PROFILE = 8103;

const today = getMoscowToday();
const OFFSETS = [0, 1, 3, 13, 14, 20];

function addDays(date, days) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 12, 0, 0, 0);
}

beforeAll(async () => {
  await syncDatabase();
  await setMultiprofileEnabled(true);
  await setHomeworkVisibility('shared');
  await User.create({ userId: USER, firstName: 'Ivan', username: 'ivan' });
  await User.create({ userId: OTHER, firstName: 'Petr', username: 'petr' });
  await User.create({ userId: NO_PROFILE, firstName: 'No', username: 'no' });
  await setUserProfile(USER, { classId: '10А', trackId: null, subgroupId: null, scope: 'own' });
  await setUserProfile(OTHER, { classId: '10А', trackId: null, subgroupId: null, scope: 'own' });

  let lessonNumber = 1;
  const byIso = new Map();
  for (const offset of OFFSETS) {
    const date = addDays(today, offset);
    const iso = toISODate(date);
    const schedule = await scheduleService.create({
      dayOfWeek: getCalendarDayOfWeek(date),
      lessonNumber: lessonNumber++,
      subjectName: `Предмет-${offset}`,
      classId: '10А',
      trackId: null,
      subgroupId: null
    });
    byIso.set(iso, schedule);
    await Homework.create({
      userId: USER,
      scheduleId: schedule.id,
      date: iso,
      content: `ALL_${String(offset).padStart(2, '0')}`
    });
  }

  const nextWork = getNextWorkDay(today);
  const nextWorkIso = toISODate(nextWork);
  let nextSchedule = byIso.get(nextWorkIso);
  if (!nextSchedule) {
    nextSchedule = await scheduleService.create({
      dayOfWeek: getCalendarDayOfWeek(nextWork),
      lessonNumber: lessonNumber++,
      subjectName: 'БлижайшийУчебный',
      classId: '10А',
      trackId: null,
      subgroupId: null
    });
  }
  await Homework.create({ userId: USER, scheduleId: nextSchedule.id, date: nextWorkIso, content: 'NEXT_WORK' });

  // Длинное тело для проверки чанкинга all-view (несколько сообщений).
  const longIso = toISODate(addDays(today, 13));
  const longSchedule = byIso.get(longIso);
  await Homework.create({
    userId: USER,
    scheduleId: longSchedule.id,
    date: longIso,
    content: `BIG_START ${'Я'.repeat(5000)} BIG_END`
  });
});

afterAll(async () => {
  await setHomeworkVisibility('shared');
  await sequelize.close();
  cleanupTempDb(tmpDir);
});

describe('📚 Все ДЗ: окно 14 дней', () => {
  test('today/+1/+3/+13 видны, +14/+20 — нет; пустые дни пропущены; HTML + клавиатура', async () => {
    const { ctx, calls } = createMockCtx({ userId: USER, firstName: 'Ivan' });
    await handleHomeworkAll(ctx);
    const all = replyTexts(calls).join('\n');
    for (const marker of ['ALL_00', 'ALL_01', 'ALL_03', 'ALL_13']) expect(all).toContain(marker);
    expect(all).not.toContain('ALL_14');
    expect(all).not.toContain('ALL_20');
    expect(all).toContain('📚 <b>Все ДЗ</b>');
    expect(calls.replies.every((r) => r.extra && r.extra.parse_mode === 'HTML')).toBe(true);
    expect(calls.replies.every((r) => r.extra && r.extra.disable_web_page_preview === true)).toBe(true);
    for (const r of calls.replies) assertBalancedHtml(r.text);
    const buttons = replyButtons(calls);
    expect(buttons).toEqual(expect.arrayContaining(['add_homework', 'back_to_menu']));
  });

  test('даты и уроки отсортированы, клавиатура только на последнем чанке', async () => {
    const { ctx, calls } = createMockCtx({ userId: USER, firstName: 'Ivan' });
    await handleHomeworkAll(ctx);
    expect(calls.replies.length).toBeGreaterThan(1);
    const last = calls.replies[calls.replies.length - 1];
    expect(last.extra.reply_markup).toBeTruthy();
    for (const r of calls.replies.slice(0, -1)) expect(r.extra.reply_markup).toBeUndefined();
    for (const r of calls.replies) expect(r.text.length).toBeLessThanOrEqual(4000);
    const all = replyTexts(calls).join('\n');
    expect(all.indexOf(`ALL_00`)).toBeLessThan(all.indexOf('ALL_01'));
    expect(all.indexOf('ALL_01')).toBeLessThan(all.indexOf('ALL_03'));
    expect(all.indexOf('ALL_03')).toBeLessThan(all.indexOf('ALL_13'));
  });

  test('personal: чужие тексты скрыты; shared: видны', async () => {
    const iso1 = toISODate(addDays(today, 1));
    // Находим расписание дня +1 через ту же дату/аудиторию, что использует вид.
    const { getHomeworkForDate } = require('../../src/utils/scheduleUtils');
    const dayData = await getHomeworkForDate(USER, addDays(today, 1));
    const target = dayData.schedules[0];
    expect(target).toBeTruthy();
    await Homework.create({ userId: OTHER, scheduleId: target.id, date: iso1, content: 'OTHER_SECRET' });
    try {
      await setHomeworkVisibility('personal');
      const personal = createMockCtx({ userId: USER, firstName: 'Ivan' });
      await handleHomeworkAll(personal.ctx);
      expect(replyTexts(personal.calls).join('\n')).not.toContain('OTHER_SECRET');

      await setHomeworkVisibility('shared');
      const shared = createMockCtx({ userId: USER, firstName: 'Ivan' });
      await handleHomeworkAll(shared.ctx);
      expect(replyTexts(shared.calls).join('\n')).toContain('OTHER_SECRET');
    } finally {
      await setHomeworkVisibility('shared');
    }
  });
});

describe('Deep links в day/week видах', () => {
  test('«ДЗ на завтра»: ссылка hwadd_<id>_<ISO> на каждом уроке дня', async () => {
    const { getHomeworkForDate } = require('../../src/utils/scheduleUtils');
    const nextWork = getNextWorkDay(today);
    const iso = toISODate(nextWork);
    const dayData = await getHomeworkForDate(USER, nextWork);
    const { ctx, calls } = createMockCtx({
      userId: USER,
      firstName: 'Ivan',
      botInfo: { username: 'diary_bot' }
    });
    await handleHomeworkTomorrow(ctx);
    const text = replyTexts(calls).join('\n');
    expect(dayData.schedules.length).toBeGreaterThan(0);
    for (const schedule of dayData.schedules) {
      expect(text).toContain(`https://t.me/diary_bot?start=hwadd_${schedule.id}_${iso}`);
    }
    expect(text.match(/>\+<\/a>/g)).toHaveLength(dayData.schedules.length);
    const anchors = text.match(/<a [^>]*>[^<]*<\/a>/g) || [];
    expect(anchors).toHaveLength(dayData.schedules.length);
    for (const anchor of anchors) expect(anchor.endsWith('>+</a>')).toBe(true);
    expect(text).not.toContain('? — добавить');
    expect(text).not.toContain('<pre>');
    expect(text).not.toContain('<blockquote>');
    for (const r of calls.replies) assertBalancedHtml(r.text);
  });

  test('«ДЗ на неделю»: все дни, пустые дни/слоты и ссылки с датой секции', async () => {
    const { getHomeworkForWeek } = require('../../src/utils/scheduleUtils');
    const { ctx, calls } = createMockCtx({
      userId: USER,
      firstName: 'Ivan',
      botInfo: { username: 'diary_bot' }
    });
    await handleHomeworkWeek(ctx);
    const text = replyTexts(calls).join('\n');
    expect(text).toContain('📆 <b>ДЗ на неделю</b>');
    expect(text).toContain('📭 <i>пусто</i>');
    expect(text).toContain('<i>пусто</i>');
    expect(text.match(/📅 <b>/g)).toHaveLength(7);
    const days = await getHomeworkForWeek(USER, today);
    let expectedLinks = 0;
    for (const day of days) {
      const iso = toISODate(day.date);
      for (const schedule of day.schedules) {
        expect(text).toContain(`https://t.me/diary_bot?start=hwadd_${schedule.id}_${iso}`);
        expectedLinks += 1;
      }
    }
    expect(text.match(/>\+<\/a>/g)).toHaveLength(expectedLinks);
    expect(text).not.toContain('? — добавить');
    expect(text).not.toContain('<pre>');
    expect(text).not.toContain('<blockquote>');
    for (const r of calls.replies) {
      expect(r.text.length).toBeLessThanOrEqual(4000);
      assertBalancedHtml(r.text);
    }
  });

  test('«Все ДЗ» с botInfo: ссылок нет, только уроки с ДЗ', async () => {
    const { ctx, calls } = createMockCtx({
      userId: USER,
      firstName: 'Ivan',
      botInfo: { username: 'diary_bot' }
    });
    await handleHomeworkAll(ctx);
    const text = replyTexts(calls).join('\n');
    expect(text).not.toContain('<a ');
    expect(text).not.toContain('? — добавить');
    expect(text).not.toContain('добавить');
    expect(text).not.toContain('<pre>');
    expect(text).not.toContain('<blockquote>');
    expect(text).toContain('<code>');
    expect(text).not.toContain('<i>пусто</i>');
  });

  test('без botInfo ссылок нет (тесты/старый контекст)', async () => {
    const { ctx, calls } = createMockCtx({ userId: USER, firstName: 'Ivan' });
    await handleHomeworkTomorrow(ctx);
    const text = replyTexts(calls).join('\n');
    expect(text).not.toContain('<a ');
    expect(text).not.toContain('? — добавить');
    expect(text).not.toContain('добавить');
    expect(text).not.toContain('<pre>');
    expect(text).not.toContain('<blockquote>');
  });
});

describe('profile guard', () => {
  test('мультипрофиль ON без профиля: промпт, а не пусто', async () => {
    const { ctx, calls } = createMockCtx({ userId: NO_PROFILE, firstName: 'No' });
    await handleHomeworkAll(ctx);
    const text = replyTexts(calls).join('\n');
    expect(text).toContain('👋 <b>Сначала выберите профиль</b>');
    expect(text).toContain('Нужен класс — профиль и учителя можно указать позже');
    expect(text).not.toContain('📭 <i>пусто</i>');
    const buttons = replyButtons(calls);
    expect(buttons).toEqual(expect.arrayContaining(['select_profile', 'back_to_menu']));
    expect(calls.replies[0].extra.parse_mode).toBe('HTML');
  });
});

describe('parse_mode и ошибки', () => {
  test('успешный «ДЗ на завтра» — HTML', async () => {
    const { ctx, calls } = createMockCtx({ userId: USER, firstName: 'Ivan' });
    await handleHomeworkTomorrow(ctx);
    expect(calls.replies.length).toBeGreaterThan(0);
    for (const r of calls.replies) {
      expect(r.extra.parse_mode).toBe('HTML');
      assertBalancedHtml(r.text);
    }
    expect(replyTexts(calls).join('\n')).toContain('NEXT_WORK');
  });

  test('ошибка чтения — plain text ❌ без parse_mode', async () => {
    const spy = jest.spyOn(Homework, 'findAll').mockRejectedValueOnce(new Error('read down'));
    try {
      const { ctx, calls } = createMockCtx({ userId: USER, firstName: 'Ivan' });
      await handleHomeworkTomorrow(ctx);
      expect(calls.replies).toHaveLength(1);
      const reply = calls.replies[0];
      expect(reply.text).toContain('❌');
      expect(reply.text).toContain('Попробуйте позже');
      expect(reply.extra.parse_mode).toBeUndefined();
      expect(reply.extra.reply_markup).toBeTruthy();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('strict-чтение: ошибка БД ≠ «нет профиля»/«пусто»', () => {
  const handlers = [
    ['tomorrow', handleHomeworkTomorrow],
    ['week', handleHomeworkWeek],
    ['all', handleHomeworkAll],
    ['history', handleHistory]
  ];

  /**
   * Ошибка должна быть явной: ❌ plain text, без промпта профиля и без 📭.
   * @param {object} calls
   */
  function expectDbErrorReply(calls) {
    expect(calls.replies).toHaveLength(1);
    const reply = calls.replies[0];
    expect(reply.text).toContain('❌');
    expect(reply.text).toContain('Попробуйте позже');
    expect(reply.text).not.toContain('Сначала выберите профиль');
    expect(reply.text).not.toContain('📭');
    expect(reply.extra.parse_mode).toBeUndefined();
  }

  test('UserProfile.findByPk reject → ❌ для tomorrow/week/all/history', async () => {
    for (const [name, handler] of handlers) {
      const spy = jest.spyOn(UserProfile, 'findByPk').mockRejectedValue(new Error(`profile read down (${name})`));
      try {
        const { ctx, calls } = createMockCtx({ userId: USER, firstName: 'Ivan' });
        await handler(ctx);
        expectDbErrorReply(calls);
      } finally {
        spy.mockRestore();
      }
    }
  });

  test('Setting.findByPk(homework_visibility) reject → ❌ без 📭', async () => {
    const original = Setting.findByPk.bind(Setting);
    const spy = jest
      .spyOn(Setting, 'findByPk')
      .mockImplementation((key, ...rest) =>
        key === 'homework_visibility' ? Promise.reject(new Error('setting read down')) : original(key, ...rest)
      );
    try {
      for (const [, handler] of handlers) {
        const { ctx, calls } = createMockCtx({ userId: USER, firstName: 'Ivan' });
        await handler(ctx);
        expect(calls.replies).toHaveLength(1);
        expectDbErrorReply(calls);
      }
    } finally {
      spy.mockRestore();
    }
  });

  test('штатное «нет профиля» (strict вернул null) — по-прежнему промпт, не ошибка', async () => {
    const { ctx, calls } = createMockCtx({ userId: NO_PROFILE, firstName: 'No' });
    await handleHomeworkTomorrow(ctx);
    const text = replyTexts(calls).join('\n');
    expect(text).toContain('Сначала выберите профиль');
    expect(text).not.toContain('❌');
    expect(text).not.toContain('📭');
  });
});
