/**
 * P2 item 2–4 — scope-миграция, disambiguation, optimistic-конфликт, personal+all приватность.
 * Временный SQLITE_PATH, прод-БД не трогаем.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p2-scope-write-'));
process.env.SQLITE_PATH = path.join(tmpDir, 'test.db');
delete process.env.MULTIPROFILE_FORCE;
delete process.env.AUDIENCE_CONFIG_PATH;

jest.setTimeout(60000);

const { syncDatabase, sequelize, _ensureUserProfileScopeColumn } = require('../../src/config/database');
const { User, UserProfile, Setting } = require('../../src/models');
const { setUserProfile, setUserScope } = require('../../src/utils/userProfile');
const { setMultiprofileEnabled, setHomeworkVisibility } = require('../../src/utils/settings');
const { isVisibleWithScope, getEffectiveScope } = require('../../src/utils/audience');
const scheduleService = require('../../src/services/scheduleService');
const { getHomeworkForDate, formatHomeworkMerged, getTagContext } = require('../../src/utils/scheduleUtils');
const { replaceHomeworkConditional, fetchExistingHomework } = require('../../src/utils/homeworkWrite');
const { parseCalendarDate } = require('../../src/utils/moscowTime');
const { proceedWithScheduleDate } = require('../../src/scenes/addHomeworkOnDateScene');
const { createMockCtx, replyTexts } = require('../e2e/mockCtx');

const MONDAY = new Date(Date.UTC(2026, 9, 5, 12, 0, 0));
const MONDAY_STR = '2026-10-05';
const TECH_ID = 1001;
const SOC_ID = 1002;

beforeAll(async () => {
  await syncDatabase();
});

afterAll(async () => {
  await sequelize.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('P2 scope-миграция user_profiles.scope', () => {
  test('дефолт own для новых профилей', async () => {
    await User.create({ userId: TECH_ID, firstName: 'Ivan', username: 'ivan' });
    const p = await setUserProfile(TECH_ID, { classId: '10А', trackId: 'tech', subgroupId: 'belova' });
    expect(p.scope).toBe('own');
  });

  test('prelim-миграция чинит legacy-таблицу без колонки + backfill own', async () => {
    await sequelize.query('ALTER TABLE user_profiles DROP COLUMN scope');
    const qi = sequelize.getQueryInterface();
    const before = await qi.describeTable('user_profiles');
    expect(before.scope).toBeUndefined();
    await _ensureUserProfileScopeColumn();
    const after = await qi.describeTable('user_profiles');
    expect(after.scope).toBeTruthy();
    // существующая строка на месте и с own
    const p = await UserProfile.findByPk(TECH_ID);
    expect(p).toBeTruthy();
    expect(p.scope).toBe('own');
    // setUserScope переключает
    await setUserScope(TECH_ID, 'all');
    expect((await UserProfile.findByPk(TECH_ID)).scope).toBe('all');
    await setUserScope(TECH_ID, 'own');
  });

  test('невалидный scope отклоняется', async () => {
    await expect(setUserScope(TECH_ID, 'everyone')).rejects.toThrow('SCOPE_INVALID');
  });
});

describe('P2 стенд A2–A5: слоты, приватность, disambiguation', () => {
  let bio;
  let informTech;
  let informSoc;

  beforeAll(async () => {
    await setMultiprofileEnabled(true);
    await setHomeworkVisibility('personal');
    bio = await scheduleService.create({
      dayOfWeek: 0,
      lessonNumber: 3,
      subjectName: 'Биология',
      room: '3026',
      classId: '10А',
      trackId: null,
      subgroupId: null
    });
    informTech = await scheduleService.create({
      dayOfWeek: 0,
      lessonNumber: 2,
      subjectName: 'Информатика',
      room: '1058',
      classId: '10А',
      trackId: 'tech',
      subgroupId: null
    });
    informSoc = await scheduleService.create({
      dayOfWeek: 0,
      lessonNumber: 2,
      subjectName: 'Информатика',
      room: '2040',
      classId: '10А',
      trackId: 'soc',
      subgroupId: null
    });
    await User.create({ userId: SOC_ID, firstName: 'Petr', username: 'petr' });
    await setUserProfile(TECH_ID, { classId: '10А', trackId: 'tech', subgroupId: 'belova', scope: 'own' });
    await setUserProfile(SOC_ID, { classId: '10А', trackId: null, subgroupId: null, scope: 'all' });
    const { Homework } = require('../../src/models');
    await Homework.create({ userId: TECH_ID, scheduleId: bio.id, date: MONDAY_STR, content: 'био от теха' });
    await Homework.create({ userId: TECH_ID, scheduleId: informTech.id, date: MONDAY_STR, content: 'прога тех' });
    await Homework.create({ userId: SOC_ID, scheduleId: informSoc.id, date: MONDAY_STR, content: 'прога соц' });
  });

  test('A2 own: tech видит свои уроки (био + информатика-тех), без соц-варианта', async () => {
    const data = await getHomeworkForDate(TECH_ID, MONDAY);
    const ids = data.schedules.map((s) => s.id);
    expect(ids).toContain(bio.id);
    expect(ids).toContain(informTech.id);
    expect(ids).not.toContain(informSoc.id);
  });

  test('A5 disambiguation: scope all + информатика → 2 варианта; own → 1', async () => {
    const all = await scheduleService.findBySubjectNormalized('информатика', { classId: '10А', scope: 'all' });
    expect(all.map((s) => s.id).sort()).toEqual([informTech.id, informSoc.id].sort());
    const own = await scheduleService.findBySubjectNormalized('информатика', {
      classId: '10А',
      trackId: 'tech',
      subgroupId: 'belova'
    });
    expect(own.map((s) => s.id)).toEqual([informTech.id]);
  });

  test('A3 personal+all: ВСЕ уроки видны, но чужие тексты — НЕТ', async () => {
    const data = await getHomeworkForDate(SOC_ID, MONDAY);
    expect(data.schedules.map((s) => s.id).sort()).toEqual([bio.id, informTech.id, informSoc.id].sort());
    // personal: только свои строки
    for (const hw of data.homeworks) expect(String(hw.userId)).toBe(String(SOC_ID));
    const tagCtx = await getTagContext();
    const text = formatHomeworkMerged(data, tagCtx);
    expect(text).toContain('прога соц');
    expect(text).not.toContain('био от теха');
    expect(text).not.toContain('прога тех');
    // теги вариантов обязательны
    expect(text).toContain('[Тех]');
    expect(text).toContain('[Соц.-эконом.]');
  });

  test('shared+all: видно всё всё', async () => {
    await setHomeworkVisibility('shared');
    try {
      const data = await getHomeworkForDate(SOC_ID, MONDAY);
      const tagCtx = await getTagContext();
      const text = formatHomeworkMerged(data, tagCtx);
      expect(text).toContain('био от теха');
      expect(text).toContain('прога тех');
      expect(text).toContain('прога соц');
    } finally {
      await setHomeworkVisibility('personal');
    }
  });

  test('A4 общий урок: биология techa видна soc в shared', async () => {
    await setHomeworkVisibility('shared');
    try {
      const data = await getHomeworkForDate(SOC_ID, MONDAY);
      const bioTexts = data.homeworks.filter((h) => h.scheduleId === bio.id).map((h) => h.content);
      expect(bioTexts).toContain('био от теха');
    } finally {
      await setHomeworkVisibility('personal');
    }
  });

  test('master OFF ≡ forced all', () => {
    const foreign = { classId: '10А', trackId: 'soc', subgroupId: null };
    expect(isVisibleWithScope({ classId: '10А', trackId: 'tech' }, foreign, false)).toBe(true);
    expect(getEffectiveScope(foreign, false)).toBe('all');
    expect(getEffectiveScope({ ...foreign, scope: 'all' }, true)).toBe('all');
    expect(getEffectiveScope({ ...foreign, scope: 'own' }, true)).toBe('own');
    expect(isVisibleWithScope({ classId: '10А', trackId: 'tech' }, { classId: '10А', scope: 'all' }, true)).toBe(true);
    expect(isVisibleWithScope({ classId: '10А', trackId: 'tech' }, foreign, true)).toBe(false);
  });
});

describe('P2 запись: optimistic locking замены', () => {
  const DATE2 = '2026-10-06';
  let schedId;

  beforeAll(async () => {
    const s = await scheduleService.create({
      dayOfWeek: 1,
      lessonNumber: 1,
      subjectName: 'Математика',
      room: null,
      classId: '10А',
      trackId: null,
      subgroupId: null
    });
    schedId = s.id;
    const { Homework } = require('../../src/models');
    await Homework.create({ userId: TECH_ID, scheduleId: schedId, date: DATE2, content: 'вариант 1' });
  });

  test('stale updatedAt → конфликт (0 affected) + свежие строки', async () => {
    await setHomeworkVisibility('personal');
    const rows = await fetchExistingHomework(schedId, DATE2, TECH_ID);
    expect(rows.length).toBe(1);
    const res = await replaceHomeworkConditional({
      scheduleId: schedId,
      dateStr: DATE2,
      lastId: rows[0].id,
      seenUpdatedAt: new Date(0),
      content: 'попытка замены',
      userId: TECH_ID
    });
    expect(res.ok).toBe(false);
    expect(res.conflict).toBe(true);
    expect(res.rows.length).toBe(1);
    expect(res.rows[0].content).toBe('вариант 1');
  });

  test('P0 personal: свежий updatedAt не даёт заменить чужую строку', async () => {
    await setHomeworkVisibility('personal');
    try {
      const rows = await fetchExistingHomework(schedId, DATE2, TECH_ID);
      const res = await replaceHomeworkConditional({
        scheduleId: schedId,
        dateStr: DATE2,
        lastId: rows[0].id,
        seenUpdatedAt: rows[0].updatedAt,
        content: 'чужая замена',
        userId: SOC_ID
      });
      expect(res.ok).toBe(false);
      expect(res.conflict).toBe(true);
      // Конфликтные строки — через тот же personal-фильтр: чужих не показываем
      expect(res.rows).toEqual([]);
      const after = await fetchExistingHomework(schedId, DATE2, TECH_ID);
      expect(after.length).toBe(1);
      expect(after[0].content).toBe('вариант 1');
      expect(String(after[0].userId)).toBe(String(TECH_ID));
    } finally {
      await setHomeworkVisibility('personal');
    }
  });

  test('P0 personal: без userId существующие строки не возвращаются', async () => {
    await setHomeworkVisibility('personal');
    try {
      expect(await fetchExistingHomework(schedId, DATE2)).toEqual([]);
      expect(await fetchExistingHomework(schedId, DATE2, null)).toEqual([]);
    } finally {
      await setHomeworkVisibility('personal');
    }
  });

  test('P0 personal: замена без userId → конфликт без строк', async () => {
    await setHomeworkVisibility('personal');
    try {
      const rows = await fetchExistingHomework(schedId, DATE2, TECH_ID);
      const res = await replaceHomeworkConditional({
        scheduleId: schedId,
        dateStr: DATE2,
        lastId: rows[0].id,
        seenUpdatedAt: rows[0].updatedAt,
        content: 'анонимная замена',
        userId: null
      });
      expect(res).toEqual({ ok: false, conflict: true, rows: [] });
      const after = await fetchExistingHomework(schedId, DATE2, TECH_ID);
      expect(after[0].content).toBe('вариант 1');
    } finally {
      await setHomeworkVisibility('personal');
    }
  });

  test('P0 personal: add-flow не показывает чужие строки и авторов', async () => {
    await setHomeworkVisibility('personal');
    try {
      const { ctx, calls } = createMockCtx({ userId: SOC_ID, firstName: 'Petr', username: 'petr' });
      const schedule = { id: schedId, subjectName: 'Математика', lessonNumber: 1, dayOfWeek: 1 };
      await proceedWithScheduleDate(ctx, schedule, parseCalendarDate(DATE2));
      const text = replyTexts(calls).join('\n');
      // Чужая строка (TECH_ID) не показана → сразу просим текст, без автора/текста
      expect(text).toContain('введите текст домашнего задания');
      expect(text).not.toContain('уже есть записи');
      expect(text).not.toContain('вариант 1');
      expect(text).not.toContain('@ivan');
      expect(ctx.wizard.state.pendingMode).toBe('add');
    } finally {
      await setHomeworkVisibility('personal');
    }
  });

  test('P0 shared: add-flow показывает не-владельцу чужую строку и даёт её заменить', async () => {
    const DATE_ADD = '2026-10-08';
    const { Homework } = require('../../src/models');
    await Homework.create({ userId: TECH_ID, scheduleId: schedId, date: DATE_ADD, content: 'старая домашка' });
    await setHomeworkVisibility('shared');
    try {
      const { ctx, calls } = createMockCtx({ userId: SOC_ID, firstName: 'Petr', username: 'petr' });
      const schedule = { id: schedId, subjectName: 'Математика', lessonNumber: 1, dayOfWeek: 1 };
      await proceedWithScheduleDate(ctx, schedule, parseCalendarDate(DATE_ADD));
      const text = replyTexts(calls).join('\n');
      // shared: чужая строка видна с автором и предлагается к замене
      expect(text).toContain('уже есть записи');
      expect(text).toContain('старая домашка');
      expect(text).toContain('@ivan');
      expect(ctx.wizard.state.pendingMode).toBeNull();
      const res = await replaceHomeworkConditional({
        scheduleId: schedId,
        dateStr: DATE_ADD,
        lastId: ctx.wizard.state.seenLastId,
        seenUpdatedAt: ctx.wizard.state.seenUpdatedAt,
        content: 'новая домашка от soc',
        userId: SOC_ID
      });
      expect(res.ok).toBe(true);
      const after = await fetchExistingHomework(schedId, DATE_ADD, SOC_ID);
      expect(after.length).toBe(1);
      expect(after[0].content).toBe('новая домашка от soc');
      expect(String(after[0].userId)).toBe(String(SOC_ID));
    } finally {
      await setHomeworkVisibility('personal');
    }
  });

  test('P0 shared: замена чужой строки ok — автором становится заменивший', async () => {
    await setHomeworkVisibility('shared');
    try {
      const rows = await fetchExistingHomework(schedId, DATE2, SOC_ID);
      expect(rows.length).toBe(1);
      const res = await replaceHomeworkConditional({
        scheduleId: schedId,
        dateStr: DATE2,
        lastId: rows[0].id,
        seenUpdatedAt: rows[0].updatedAt,
        content: 'чужая замена (shared)',
        userId: SOC_ID
      });
      expect(res.ok).toBe(true);
      const after = await fetchExistingHomework(schedId, DATE2, SOC_ID);
      // Замена, а не вторая строка
      expect(after.length).toBe(1);
      expect(after[0].content).toBe('чужая замена (shared)');
      // Прод-поведение shared: авторство переходит к тому, кто заменил
      expect(String(after[0].userId)).toBe(String(SOC_ID));
    } finally {
      await setHomeworkVisibility('personal');
    }
  });

  test('P0 shared: замена СВОЕЙ строки ok, автор сохраняется', async () => {
    await setHomeworkVisibility('shared');
    try {
      const rows = await fetchExistingHomework(schedId, DATE2, SOC_ID);
      expect(rows.length).toBe(1);
      const res = await replaceHomeworkConditional({
        scheduleId: schedId,
        dateStr: DATE2,
        lastId: rows[0].id,
        seenUpdatedAt: rows[0].updatedAt,
        content: 'вариант 2 (shared, своя)',
        userId: SOC_ID
      });
      expect(res.ok).toBe(true);
      const after = await fetchExistingHomework(schedId, DATE2, SOC_ID);
      expect(after.length).toBe(1);
      expect(after[0].content).toBe('вариант 2 (shared, своя)');
      expect(String(after[0].userId)).toBe(String(SOC_ID));
    } finally {
      await setHomeworkVisibility('personal');
    }
  });

  test('P0 personal: замена СВОЕЙ строки ok, автор сохраняется', async () => {
    await setHomeworkVisibility('personal');
    const { Homework } = require('../../src/models');
    // Предыдущий shared-тест передал авторство SOC_ID — возвращаем строку TECH_ID.
    const row = await Homework.findOne({ where: { scheduleId: schedId, date: DATE2 } });
    await Homework.update({ userId: TECH_ID }, { where: { id: row.id }, silent: true });
    try {
      const rows = await fetchExistingHomework(schedId, DATE2, TECH_ID);
      expect(rows.length).toBe(1);
      const res = await replaceHomeworkConditional({
        scheduleId: schedId,
        dateStr: DATE2,
        lastId: rows[0].id,
        seenUpdatedAt: rows[0].updatedAt,
        content: 'вариант 3 (personal, своя)',
        userId: TECH_ID
      });
      expect(res.ok).toBe(true);
      const after = await fetchExistingHomework(schedId, DATE2, TECH_ID);
      expect(after.length).toBe(1);
      expect(after[0].content).toBe('вариант 3 (personal, своя)');
      expect(String(after[0].userId)).toBe(String(TECH_ID));
    } finally {
      await setHomeworkVisibility('personal');
    }
  });

  test('P0: ошибка БД при замене пробрасывается и не считается успехом', async () => {
    const { Homework } = require('../../src/models');
    const before = await fetchExistingHomework(schedId, DATE2, TECH_ID);
    const spy = jest.spyOn(Homework, 'update').mockRejectedValueOnce(new Error('db down'));
    try {
      await expect(
        replaceHomeworkConditional({
          scheduleId: schedId,
          dateStr: DATE2,
          lastId: before[0].id,
          seenUpdatedAt: before[0].updatedAt,
          content: 'не должно записаться',
          userId: TECH_ID
        })
      ).rejects.toThrow('db down');
    } finally {
      spy.mockRestore();
    }
    const after = await fetchExistingHomework(schedId, DATE2, TECH_ID);
    expect(after[0].content).toBe('вариант 3 (personal, своя)');
  });

  test('P0 on-date: ошибка чтения существующих не превращается в «нет записей»', async () => {
    const { Homework } = require('../../src/models');
    const countBefore = await Homework.count();
    const spy = jest.spyOn(Homework, 'findAll').mockRejectedValueOnce(new Error('read down'));
    try {
      const { ctx, calls } = createMockCtx({ userId: TECH_ID, firstName: 'Ivan', username: 'ivan' });
      const schedule = { id: schedId, subjectName: 'Математика', lessonNumber: 1, dayOfWeek: 1 };
      await proceedWithScheduleDate(ctx, schedule, parseCalendarDate(DATE2));
      const text = replyTexts(calls).join('\n');
      expect(text).toContain('Не удалось проверить существующие записи');
      expect(text).not.toContain('введите текст домашнего задания');
      expect(calls.left).toBe(true);
      expect(ctx.wizard.state.pendingMode).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
    expect(await Homework.count()).toBe(countBefore);
  });

  test('P0 addHomework: ошибка чтения существующих не превращается в «нет записей»', async () => {
    const { Homework } = require('../../src/models');
    const addHomeworkScene = require('../../src/scenes/addHomeworkScene');
    const countBefore = await Homework.count();
    const spy = jest.spyOn(Homework, 'findAll').mockRejectedValueOnce(new Error('read down'));
    try {
      const { ctx, calls } = createMockCtx({ userId: TECH_ID, firstName: 'Ivan', username: 'ivan' });
      // Реальная строка нужна для fail-closed проверки аудитории (classId/trackId).
      const schedule = await scheduleService.findById(schedId);
      await addHomeworkScene.proceedWithSchedule(ctx, schedule);
      const text = replyTexts(calls).join('\n');
      expect(text).toContain('Не удалось проверить существующие записи');
      expect(text).not.toContain('введите текст домашнего задания');
      expect(calls.left).toBe(true);
      expect(ctx.wizard.state.pendingMode).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
    expect(await Homework.count()).toBe(countBefore);
  });

  test('Setting multiprofile читается (sanity)', async () => {
    const row = await Setting.findByPk('multiprofile_enabled');
    expect(row && String(row.value)).toBe('1');
  });
});
