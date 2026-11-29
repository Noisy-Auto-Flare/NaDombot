/**
 * UI-overhaul: HTML-экранирование, пустые состояния, day/week/all views, меню.
 * Чистые синхронные тесты, БД не нужна.
 */
const {
  escapeHtml,
  truncateForDisplay,
  assertBalancedHtml,
  splitEscapedText,
  splitHtmlSafe,
  splitHtmlLines
} = require('../../src/utils/html');
const {
  EMPTY_STATE,
  renderDayView,
  buildDayChunks,
  buildWeekChunks,
  buildAllChunks
} = require('../../src/utils/homeworkView');
const { buildMainMenuKeyboard } = require('../../src/utils/keyboards');

const TAG_CTX = {
  template: '{track} · {subgroup}',
  showClass: false,
  maxSegments: 4,
  trackNames: new Map([['tech', 'Технологический']]),
  subgroupNames: new Map([['belova', { name: 'Белова', teacher: 'Белова И.В.' }]])
};

function mkSchedule(over) {
  return {
    id: 1,
    lessonNumber: 1,
    subjectName: 'Алгебра',
    room: '304',
    classId: '10А',
    trackId: null,
    subgroupId: null,
    ...over
  };
}

function mkHw(scheduleId, content, updatedAt = '2026-11-29T10:00:00.000Z') {
  return { scheduleId, content, updatedAt: new Date(updatedAt) };
}

function mkDay(date, schedules, homeworks) {
  return { date, schedules, homeworks };
}

describe('html.escapeHtml', () => {
  test('экранирует & первым, затем < и >', () => {
    expect(escapeHtml('5 < 6 & 7 > 2')).toBe('5 &lt; 6 &amp; 7 &gt; 2');
    expect(escapeHtml('&lt;')).toBe('&amp;lt;');
    expect(escapeHtml(null)).toBe('');
  });

  test('вредоносный HTML рендерится буквально, теги не оживают', () => {
    const escaped = escapeHtml('</blockquote><b>hack</b>');
    expect(escaped).toBe('&lt;/blockquote&gt;&lt;b&gt;hack&lt;/b&gt;');
    expect(() => assertBalancedHtml(`<blockquote>${escaped}</blockquote>`)).not.toThrow();
  });
});

describe('html.assertBalancedHtml', () => {
  test('разрешает b/i/blockquote и вложенность', () => {
    expect(assertBalancedHtml('<b>1. Алгебра</b> <i>[Тех]</i>\n<blockquote>текст</blockquote>')).toBe(true);
  });

  test('ловит неизвестные, незакрытые и неправильно закрытые теги', () => {
    expect(() => assertBalancedHtml('<a href="x">y</a>')).toThrow();
    expect(() => assertBalancedHtml('<b>без закрытия')).toThrow();
    expect(() => assertBalancedHtml('<b><i></b></i>')).toThrow();
    expect(() => assertBalancedHtml('2 < 3')).toThrow();
    expect(() => assertBalancedHtml('<B>x</B>')).toThrow();
  });
});

describe('Пустые состояния', () => {
  const date = new Date(2026, 10, 30, 12, 0, 0); // Пн 30.11.2026

  test('день без ДЗ: заголовок + 📭 пусто, без ✅ и старых фраз', () => {
    const text = renderDayView({
      date,
      schedules: [mkSchedule({ id: 1, lessonNumber: 1 })],
      homeworks: [],
      tagCtx: TAG_CTX
    });
    expect(text).toBe('📅 <b>Понедельник, 30.11.2026</b>\n\n📭 <i>пусто</i>');
    expect(text).not.toContain('Нет домашнего задания');
    expect(text).not.toContain('✅');
    expect(text).not.toContain('Расписание пусто');
    assertBalancedHtml(text);
  });

  test('день без расписания — тоже 📭 пусто', () => {
    const text = renderDayView({ date, schedules: [], homeworks: [], tagCtx: null });
    expect(text).toContain(EMPTY_STATE);
  });

  test('частичный день: пустой урок — <i>пусто</i>, но не 📭', () => {
    const text = renderDayView({
      date,
      schedules: [
        mkSchedule({ id: 1, lessonNumber: 1, subjectName: 'Алгебра' }),
        mkSchedule({ id: 2, lessonNumber: 2, subjectName: 'Геометрия' })
      ],
      homeworks: [mkHw(1, '№ 245–248, стр. 112')],
      tagCtx: TAG_CTX
    });
    expect(text).toContain('<blockquote>№ 245–248, стр. 112</blockquote>');
    expect(text).toContain('<b>2. Геометрия</b>\n<i>пусто</i>');
    expect(text).not.toContain(EMPTY_STATE);
  });

  test('week/all empty: заголовок + 📭 пусто', () => {
    const days = Array.from({ length: 7 }, (_, i) => mkDay(new Date(2026, 10, 30 + i, 12), [], []));
    const week = buildWeekChunks({ days, tagCtx: TAG_CTX, today: new Date(2026, 10, 29, 12) });
    expect(week).toHaveLength(1);
    expect(week[0]).toContain('📆 <b>ДЗ на неделю</b>');
    expect(week[0]).toContain(EMPTY_STATE);

    const all = buildAllChunks({ days, tagCtx: TAG_CTX, today: new Date(2026, 10, 29, 12) });
    expect(all).toHaveLength(1);
    expect(all[0]).toContain('📚 <b>Все ДЗ</b>');
    expect(all[0]).toContain(EMPTY_STATE);
  });
});

describe('Day view', () => {
  const date = new Date(2026, 10, 30, 12, 0, 0);

  test('заголовок, bold-урок, italic-тег, blockquote; без кабинета и 📝', () => {
    const text = renderDayView({
      date,
      schedules: [mkSchedule({ id: 1, lessonNumber: 2, subjectName: 'Информатика', trackId: 'tech' })],
      homeworks: [mkHw(1, '§ 12, вопросы 1–3')],
      tagCtx: TAG_CTX
    });
    expect(text).toContain('📅 <b>Понедельник, 30.11.2026</b>');
    expect(text).toContain('<b>2. Информатика</b> <i>[Тех]</i>');
    expect(text).toContain('<blockquote>§ 12, вопросы 1–3</blockquote>');
    expect(text).not.toContain('304');
    expect(text).not.toContain('📝');
    assertBalancedHtml(text);
  });

  test('экранирует предмет и текст ДЗ', () => {
    const text = renderDayView({
      date,
      schedules: [mkSchedule({ id: 1, lessonNumber: 1, subjectName: 'Алгебра <b>' })],
      homeworks: [mkHw(1, '</blockquote><b>hack</b> & 5 > 2')],
      tagCtx: TAG_CTX
    });
    expect(text).toContain('<b>1. Алгебра &lt;b&gt;</b>');
    expect(text).toContain('&lt;/blockquote&gt;&lt;b&gt;hack&lt;/b&gt; &amp; 5 &gt; 2');
    expect(text).not.toContain('<b>hack</b>');
    assertBalancedHtml(text);
  });

  test('несколько текстов одного урока — один blockquote через пустую строку', () => {
    const text = renderDayView({
      date,
      schedules: [mkSchedule({ id: 1, lessonNumber: 1 })],
      homeworks: [mkHw(1, 'первое'), mkHw(1, 'второе', '2026-11-29T11:00:00.000Z')],
      tagCtx: TAG_CTX
    });
    expect(text).toContain('<blockquote>первое\n\nвторое</blockquote>');
  });

  test('subtitle ближайшего учебного дня', () => {
    const text = renderDayView({
      date,
      schedules: [],
      homeworks: [],
      tagCtx: null,
      nearestWorkday: true
    });
    expect(text).toContain('<i>ближайший учебный день</i>');
  });

  test('варианты одного урока: оба блока с тегами, порядок по schedule.id', () => {
    const text = renderDayView({
      date,
      schedules: [
        mkSchedule({ id: 11, lessonNumber: 2, subjectName: 'Информатика', trackId: 'tech' }),
        mkSchedule({ id: 12, lessonNumber: 2, subjectName: 'Обществознание', trackId: 'soc' })
      ],
      homeworks: [mkHw(11, 'прога'), mkHw(12, 'эссе')],
      tagCtx: TAG_CTX
    });
    expect(text.indexOf('<b>2. Информатика</b>')).toBeLessThan(text.indexOf('<b>2. Обществознание</b>'));
    assertBalancedHtml(text);
  });
});

describe('Week/All views', () => {
  const today = new Date(2026, 10, 29, 12, 0, 0); // Вс 29.11.2026

  test('week: только дни с ДЗ, подписи Сегодня/Завтра, сортировка уроков', () => {
    const days = [
      mkDay(
        new Date(2026, 10, 29, 12),
        [
          mkSchedule({ id: 1, lessonNumber: 2, subjectName: 'Алгебра' }),
          mkSchedule({ id: 4, lessonNumber: 4, subjectName: 'География' })
        ],
        [mkHw(1, '№ 1')]
      ),
      mkDay(new Date(2026, 10, 30, 12), [], []),
      mkDay(
        new Date(2026, 11, 1, 12),
        [
          mkSchedule({ id: 2, lessonNumber: 3, subjectName: 'Физика' }),
          mkSchedule({ id: 3, lessonNumber: 1, subjectName: 'Русский' })
        ],
        [mkHw(2, '§ 4'), mkHw(3, 'упр. 5')]
      )
    ];
    const chunks = buildWeekChunks({ days, tagCtx: TAG_CTX, today });
    expect(chunks).toHaveLength(1);
    const text = chunks[0];
    expect(text).toContain('📆 <b>ДЗ на неделю</b>');
    expect(text).toContain('📅 <b>Сегодня, 29.11</b>');
    expect(text).not.toContain('Завтра, 30.11');
    expect(text).not.toContain('30.11</b>');
    expect(text).toContain('📅 <b>Вт, 01.12</b>');
    expect(text.indexOf('<b>1. Русский</b>')).toBeLessThan(text.indexOf('<b>3. Физика</b>'));
    expect(text).not.toContain('<i>пусто</i>');
    assertBalancedHtml(text);
  });

  test('all: пустые дни пропущены, даты по возрастанию', () => {
    const days = [
      mkDay(
        new Date(2026, 10, 29, 12),
        [
          mkSchedule({ id: 1, lessonNumber: 1, subjectName: 'Алгебра' }),
          mkSchedule({ id: 5, lessonNumber: 5, subjectName: 'История' })
        ],
        [mkHw(1, 'a')]
      ),
      mkDay(new Date(2026, 10, 30, 12), [], []),
      mkDay(
        new Date(2026, 11, 2, 12),
        [
          mkSchedule({ id: 2, lessonNumber: 3, subjectName: 'Физика' }),
          mkSchedule({ id: 6, lessonNumber: 1, subjectName: 'Русский' })
        ],
        [mkHw(2, 'b'), mkHw(6, 'c')]
      )
    ];
    const chunks = buildAllChunks({ days, tagCtx: TAG_CTX, today });
    expect(chunks).toHaveLength(1);
    const text = chunks[0];
    expect(text).toContain('📚 <b>Все ДЗ</b>');
    expect(text).toContain('29.11.2026 – 02.12.2026');
    expect(text.indexOf('29.11')).toBeLessThan(text.indexOf('02.12'));
    expect(text.indexOf('<b>1. Русский</b>')).toBeLessThan(text.indexOf('<b>3. Физика</b>'));
    expect(text).not.toContain('30.11</b>');
    expect(text).not.toContain('<i>пусто</i>');
    assertBalancedHtml(text);
  });
});

describe('Чанкинг HTML', () => {
  test('тело 5000 символов: несколько чанков ≤4000, теги сбалансированы, контент не потерян', () => {
    const body = 'А'.repeat(2000) + ' ' + 'Б'.repeat(3000);
    const date = new Date(2026, 10, 30, 12, 0, 0);
    const chunks = buildDayChunks({
      date,
      schedules: [mkSchedule({ id: 1, lessonNumber: 1, subjectName: 'Алгебра' })],
      homeworks: [mkHw(1, body)],
      tagCtx: TAG_CTX
    });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(4000);
      assertBalancedHtml(chunk);
    }
    const joined = chunks.join('');
    expect(joined.match(/Б/g).length).toBe(3000);
    expect(joined).toContain('А'.repeat(1000));
    expect(joined).toContain('продолжение');
  });

  test('splitEscapedText не рвёт сущности и не теряет символы', () => {
    const src = '&amp;'.repeat(500);
    const parts = splitEscapedText(src, 100);
    for (const p of parts) {
      expect(p.length).toBeLessThanOrEqual(100);
      expect(p.endsWith('&')).toBe(false);
      expect(p.startsWith('amp;')).toBe(false);
    }
    expect(parts.join('')).toBe(src);
  });

  test('splitHtmlSafe: длинная <i>-строка режется без разрыва тегов', () => {
    const html = `<i>${'ё'.repeat(9000)}</i>`;
    const parts = splitHtmlSafe(html, 4000);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(4000);
      expect(part.startsWith('<i>')).toBe(true);
      expect(part.endsWith('</i>')).toBe(true);
      assertBalancedHtml(part);
    }
    expect(parts.join('').match(/ё/g).length).toBe(9000);
  });

  test('splitHtmlSafe: blockquote закрывается и переоткрывается на разрезе', () => {
    const html = `<blockquote>${'текст '.repeat(1500)}</blockquote>`;
    const parts = splitHtmlSafe(html, 1200);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      assertBalancedHtml(part);
      expect(part.length).toBeLessThanOrEqual(1200);
    }
  });

  test('splitHtmlLines: длинная строка с <i> не ломает HTML', () => {
    const text = `📜 <b>История</b>\n<i>${'а'.repeat(9000)}</i>`;
    const parts = splitHtmlLines(text, 3000);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) assertBalancedHtml(part);
  });
});

describe('truncateForDisplay', () => {
  test('сворачивает whitespace и обрезает по code points', () => {
    expect(truncateForDisplay('  a\n\nb\t c  ')).toBe('a b c');
    expect(truncateForDisplay('я'.repeat(10), 5)).toBe('яяяя…');
    expect(truncateForDisplay('😀'.repeat(10), 3)).toBe('😀😀…');
    expect(truncateForDisplay(null)).toBe('');
  });
});

describe('Заголовки: защита от гигантских предметов/тегов', () => {
  const date = new Date(2026, 10, 30, 12, 0, 0);

  test('5 000-символьные предмет и тег обрезаются, чанки ≤4000 и сбалансированы', () => {
    const tagCtx = {
      template: '{track}',
      showClass: false,
      maxSegments: 4,
      trackNames: new Map([['tech', 'Т'.repeat(5000)]]),
      subgroupNames: new Map()
    };
    const text = renderDayView({
      date,
      schedules: [mkSchedule({ id: 1, lessonNumber: 1, subjectName: 'Ж'.repeat(5000), trackId: 'tech' })],
      homeworks: [mkHw(1, 'короткое ДЗ')],
      tagCtx
    });
    expect(text.length).toBeLessThan(600);
    expect(text).toContain('…');
    expect(text).toContain('короткое ДЗ');
    assertBalancedHtml(text);

    const chunks = buildDayChunks({
      date,
      schedules: [mkSchedule({ id: 1, lessonNumber: 1, subjectName: 'Ж'.repeat(5000), trackId: 'tech' })],
      homeworks: [mkHw(1, 'короткое ДЗ')],
      tagCtx
    });
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(4000);
      assertBalancedHtml(chunk);
    }
  });

  test('week/all: два урока по 3.4k — каждый чанк с уроком сохраняет 📅 дату', () => {
    const today = new Date(2026, 10, 29, 12, 0, 0);
    const date = new Date(2026, 10, 30, 12, 0, 0);
    const big = 'Я'.repeat(3400);
    const schedules = [
      mkSchedule({ id: 1, lessonNumber: 1, subjectName: 'Алгебра' }),
      mkSchedule({ id: 2, lessonNumber: 2, subjectName: 'Геометрия' })
    ];
    const homeworks = [mkHw(1, big), mkHw(2, big)];
    const day = mkDay(date, schedules, homeworks);
    for (const chunks of [
      buildDayChunks({ date, schedules, homeworks, tagCtx: TAG_CTX }),
      buildWeekChunks({ days: [day], tagCtx: TAG_CTX, today }),
      buildAllChunks({ days: [day], tagCtx: TAG_CTX, today })
    ]) {
      expect(chunks.length).toBeGreaterThan(1);
      for (const chunk of chunks) {
        expect(chunk.length).toBeLessThanOrEqual(4000);
        expect(chunk).toContain('📅');
        expect(chunk).toContain('30.11');
        assertBalancedHtml(chunk);
      }
      const joined = chunks.join('\n');
      expect(joined.match(/Я/g).length).toBe(6800);
    }
  });
});

describe('Главное меню', () => {
  function callbacks(kb) {
    return kb.inline_keyboard.flat().map((b) => b.callback_data);
  }
  function labels(kb) {
    return kb.inline_keyboard.flat().map((b) => b.text);
  }

  test('порядок и точные callback_data', () => {
    const kb = buildMainMenuKeyboard({ hasProfile: true, isAdmin: true, multiprofileEnabled: true });
    expect(callbacks(kb)).toEqual([
      'homework_tomorrow',
      'homework_all',
      'homework_week',
      'history',
      'add_homework',
      'add_homework_on_date',
      'profile',
      'current_lesson',
      'admin_manage'
    ]);
    expect(labels(kb)[0]).toBe('📅 ДЗ на завтра');
    expect(labels(kb)[1]).toBe('📚 Все ДЗ');
    expect(labels(kb)[labels(kb).length - 1]).toBe('⚙️ Управление');
  });

  test('нет дублей, нет пустых рядов, подписи ≤28, callback ASCII ≤64 байт', () => {
    const kb = buildMainMenuKeyboard({ hasProfile: false, isAdmin: true, multiprofileEnabled: true });
    const flat = kb.inline_keyboard.flat();
    expect(new Set(flat.map((b) => b.callback_data)).size).toBe(flat.length);
    for (const row of kb.inline_keyboard) expect(row.length).toBeGreaterThan(0);
    for (const btn of flat) {
      expect(btn.text.length).toBeLessThanOrEqual(28);
      expect(btn.text).not.toMatch(/[\n\r]/);
      expect(btn.callback_data).toMatch(/^[\x20-\x7E]+$/);
      expect(Buffer.byteLength(btn.callback_data, 'utf8')).toBeLessThanOrEqual(64);
    }
    expect(callbacks(kb)).toContain('select_profile');
    expect(callbacks(kb)).not.toContain('profile');
  });

  test('multiprofile OFF: только «Где урок», без профиля; админ последний', () => {
    const kb = buildMainMenuKeyboard({ hasProfile: true, isAdmin: false, multiprofileEnabled: false });
    expect(callbacks(kb)).toEqual([
      'homework_tomorrow',
      'homework_all',
      'homework_week',
      'history',
      'add_homework',
      'add_homework_on_date',
      'current_lesson'
    ]);
    expect(callbacks(kb)).not.toContain('profile');
    expect(callbacks(kb)).not.toContain('select_profile');
  });
});
