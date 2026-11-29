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
  test('разрешает b/i/blockquote, <code>, <pre> и безопасную t.me-ссылку', () => {
    expect(assertBalancedHtml('<b>1. Алгебра</b> <i>[Тех]</i>\n<blockquote>текст</blockquote>')).toBe(true);
    expect(assertBalancedHtml('<pre>стр. 42</pre>')).toBe(true);
    expect(assertBalancedHtml('<code>§ 12, вопросы 1–3</code>')).toBe(true);
    expect(assertBalancedHtml('<a href="https://t.me/school_bot?start=hwadd_12_2026-11-30">+</a>')).toBe(true);
  });

  test('принимает точные v3-композиции: <i><a> и <b> <a> + <code>', () => {
    expect(assertBalancedHtml('<i>пусто <a href="https://t.me/school_bot?start=hwadd_5_2026-11-30">+</a></i>')).toBe(
      true
    );
    expect(
      assertBalancedHtml(
        '<b>6. Биология</b> <a href="https://t.me/school_bot?start=hwadd_6_2026-11-30">+</a>\n<code>§ 12</code>'
      )
    ).toBe(true);
  });

  test('ловит неизвестные, незакрытые и неправильно закрытые теги', () => {
    expect(() => assertBalancedHtml('<a href="x">y</a>')).toThrow();
    expect(() => assertBalancedHtml('<a href="https://evil.example/bot">y</a>')).toThrow();
    expect(() => assertBalancedHtml('<a href="https://t.me/school_bot" class="x">y</a>')).toThrow();
    expect(() => assertBalancedHtml('<code class="x">y</code>')).toThrow();
    expect(() => assertBalancedHtml('<pre><b>y</b></pre>')).toThrow();
    expect(() => assertBalancedHtml('<b>без закрытия')).toThrow();
    expect(() => assertBalancedHtml('<b><i></b></i>')).toThrow();
    expect(() => assertBalancedHtml('2 < 3')).toThrow();
    expect(() => assertBalancedHtml('<B>x</B>')).toThrow();
  });
});

describe('Пустые состояния', () => {
  const date = new Date(2026, 10, 30, 12, 0, 0); // Пн 30.11.2026

  test('день с расписанием без ДЗ: каждый урок + <i>пусто</i>, без 📭', () => {
    const text = renderDayView({
      date,
      schedules: [
        mkSchedule({ id: 1, lessonNumber: 1, subjectName: 'Алгебра' }),
        mkSchedule({ id: 2, lessonNumber: 2, subjectName: 'Геометрия' })
      ],
      homeworks: [],
      tagCtx: TAG_CTX
    });
    expect(text).toBe(
      '📅 <b>Понедельник, 30.11.2026</b>\n' +
        '<b>1. Алгебра</b> 🫥\n<i>пусто</i>\n' +
        '<b>2. Геометрия</b> 🫥\n<i>пусто</i>'
    );
    expect(text).not.toContain(EMPTY_STATE);
    expect(text).not.toContain('Нет домашнего задания');
    expect(text).not.toContain('✅');
    expect(text).not.toContain('Расписание пусто');
    assertBalancedHtml(text);
  });

  test('день без расписания — заголовок + 📭 пусто', () => {
    const text = renderDayView({ date, schedules: [], homeworks: [], tagCtx: null });
    expect(text).toBe('📅 <b>Понедельник, 30.11.2026</b>\n📭 <i>пусто</i>');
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
    expect(text).toContain('<code>№ 245–248, стр. 112</code>');
    expect(text).toContain('<b>2. Геометрия</b> 🫥\n<i>пусто</i>');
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

  test('заголовок, bold-урок, italic-тег, <code>; без кабинета и 📝', () => {
    const text = renderDayView({
      date,
      schedules: [mkSchedule({ id: 1, lessonNumber: 2, subjectName: 'Информатика', trackId: 'tech' })],
      homeworks: [mkHw(1, '§ 12, вопросы 1–3')],
      tagCtx: TAG_CTX
    });
    expect(text).toContain('📅 <b>Понедельник, 30.11.2026</b>');
    expect(text).toContain('<b>2. Информатика</b> <i>[Тех]</i> ✅');
    expect(text).toContain('<code>§ 12, вопросы 1–3</code>');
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
    expect(text).toContain('<code>&lt;/blockquote&gt;&lt;b&gt;hack&lt;/b&gt; &amp; 5 &gt; 2</code>');
    expect(text).not.toContain('<b>hack</b>');
    assertBalancedHtml(text);
  });

  test('несколько текстов одного урока — один <code> через пустую строку', () => {
    const text = renderDayView({
      date,
      schedules: [mkSchedule({ id: 1, lessonNumber: 1 })],
      homeworks: [mkHw(1, 'первое'), mkHw(1, 'второе', '2026-11-29T11:00:00.000Z')],
      tagCtx: TAG_CTX
    });
    expect(text).toContain('<code>первое\n\nвторое</code>');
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

  test('week: все дни и все уроки, подписи Сегодня/Завтра, пустые слоты не пропадают', () => {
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
    expect(text).toContain('📅 <b>Завтра, 30.11</b>');
    expect(text).toContain('📅 <b>Завтра, 30.11</b>\n📭 <i>пусто</i>');
    expect(text).toContain('📅 <b>Вт, 01.12</b>');
    expect(text.indexOf('<b>1. Русский</b>')).toBeLessThan(text.indexOf('<b>3. Физика</b>'));
    // Пустой урок внутри дня — <i>пусто</i>, а не пропуск.
    expect(text).toContain('<b>4. География</b> 🫥\n<i>пусто</i>');
    // Компактно: без пустых строк между уроками/датами.
    expect(text).not.toContain('\n\n');
    expect(text).not.toMatch(/<\/code>\n\n/);
    assertBalancedHtml(text);
  });

  test('week: 7 дней, каждый урок каждого дня, варианты/теги, ни один день не пропущен', () => {
    const days = Array.from({ length: 7 }, (_, i) =>
      mkDay(
        new Date(2026, 10, 29 + i, 12),
        [
          mkSchedule({ id: 100 + i * 2, lessonNumber: 1, subjectName: 'Алгебра' }),
          mkSchedule({
            id: 101 + i * 2,
            lessonNumber: 2,
            subjectName: 'Информатика',
            trackId: i % 2 === 0 ? 'tech' : 'soc'
          })
        ],
        i % 2 === 0 ? [mkHw(100 + i * 2, `ДЗ-${i}`)] : []
      )
    );
    const chunks = buildWeekChunks({ days, tagCtx: TAG_CTX, today });
    const text = chunks.join('\n');
    for (let i = 0; i < 7; i++) {
      const dd = String(29 + i).padStart(2, '0');
      const dayLabel = i === 0 ? `Сегодня, ${dd}.11` : i === 1 ? `Завтра, ${dd}.11` : null;
      if (dayLabel) expect(text).toContain(dayLabel);
      expect(text).toContain(`<b>1. Алгебра</b>`);
    }
    expect(text.match(/<b>1\. Алгебра<\/b>/g)).toHaveLength(7);
    expect(text.match(/<b>2\. Информатика<\/b>/g)).toHaveLength(7);
    expect(text.match(/📅 <b>/g)).toHaveLength(7);
    expect(text).toContain('<i>[Тех]</i>');
    expect(text).toContain('<i>[Соц.-эконом.]</i>');
    expect(text).toContain('<i>пусто</i>');
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(4000);
      assertBalancedHtml(chunk);
    }
  });

  test('all: пустые дни и слоты пропущены, без ссылок даже с botUsername', () => {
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
    const chunks = buildAllChunks({ days, tagCtx: TAG_CTX, today, botUsername: 'diary_bot' });
    expect(chunks).toHaveLength(1);
    const text = chunks[0];
    expect(text).toContain('📚 <b>Все ДЗ</b>');
    expect(text).toContain('29.11.2026 – 02.12.2026');
    expect(text.indexOf('29.11')).toBeLessThan(text.indexOf('02.12'));
    expect(text.indexOf('<b>1. Русский</b>')).toBeLessThan(text.indexOf('<b>3. Физика</b>'));
    expect(text).not.toContain('30.11</b>');
    expect(text).not.toContain('<i>пусто</i>');
    expect(text).not.toContain('<a ');
    expect(text).not.toContain('? — добавить');
    expect(text).not.toContain('добавить');
    expect(text).not.toContain('<pre>');
    expect(text).not.toContain('<blockquote>');
    expect(text).toContain('<b>1. Алгебра</b> ✅\n<code>a</code>');
    expect(text).toContain('<b>1. Русский</b> ✅\n<code>c</code>');
    assertBalancedHtml(text);
  });
});

describe('маркеры: «+», ✅/🫥 и <code>', () => {
  const date = new Date(2026, 10, 30, 12, 0, 0); // Пн 30.11.2026
  const today = new Date(2026, 10, 29, 12, 0, 0);

  test('пустой урок: «+» справа от «пусто», на заголовке ссылки нет', () => {
    const text = renderDayView({
      date,
      schedules: [mkSchedule({ id: 5, lessonNumber: 5, subjectName: 'Химия' })],
      homeworks: [],
      tagCtx: TAG_CTX,
      botUsername: 'school_bot'
    });
    expect(text).toBe(
      '📅 <b>Понедельник, 30.11.2026</b>\n' +
        '<b>5. Химия</b> 🫥\n' +
        '<i>пусто <a href="https://t.me/school_bot?start=hwadd_5_2026-11-30">+</a></i>'
    );
    expect(text).not.toContain('<b>5. Химия</b> <a');
    assertBalancedHtml(text);
  });

  test('урок с ДЗ: bold-заголовок + «+», тело в inline <code>, без <pre>/blockquote', () => {
    const text = renderDayView({
      date,
      schedules: [mkSchedule({ id: 6, lessonNumber: 6, subjectName: 'Биология' })],
      homeworks: [mkHw(6, '§ 12, вопросы 1–3')],
      tagCtx: TAG_CTX,
      botUsername: 'school_bot'
    });
    expect(text).toBe(
      '📅 <b>Понедельник, 30.11.2026</b>\n' +
        '<b>6. Биология</b> ✅ <a href="https://t.me/school_bot?start=hwadd_6_2026-11-30">+</a>\n' +
        '<code>§ 12, вопросы 1–3</code>'
    );
    expect(text).not.toContain('<pre>');
    expect(text).not.toContain('<blockquote>');
    assertBalancedHtml(text);
  });

  test('all: только уроки с ДЗ, без ссылок и пустых слотов, bold + <code>', () => {
    const days = [
      mkDay(
        date,
        [
          mkSchedule({ id: 5, lessonNumber: 5, subjectName: 'Химия' }),
          mkSchedule({ id: 6, lessonNumber: 6, subjectName: 'Биология' })
        ],
        [mkHw(6, '§ 12')]
      )
    ];
    const chunks = buildAllChunks({ days, tagCtx: TAG_CTX, today: date });
    expect(chunks).toEqual([
      '📚 <b>Все ДЗ</b>\n' +
        '<i>30.11.2026 – 30.11.2026</i>\n' +
        '📅 <b>Сегодня, 30.11</b>\n' +
        '<b>6. Биология</b> ✅\n' +
        '<code>§ 12</code>'
    ]);
    const text = chunks.join('\n');
    expect(text).not.toContain('<a ');
    expect(text).not.toContain('пусто');
    expect(text).not.toContain('Химия');
    expect(text).not.toContain('<pre>');
    expect(text).not.toContain('<blockquote>');
    assertBalancedHtml(text);
  });

  test('day/week/all: нет legacy «? — добавить»/«добавить»/<pre>/<blockquote>', () => {
    const days = [
      mkDay(
        date,
        [
          mkSchedule({ id: 1, lessonNumber: 1, subjectName: 'Алгебра' }),
          mkSchedule({ id: 2, lessonNumber: 2, subjectName: 'Геометрия' })
        ],
        [mkHw(1, 'a')]
      ),
      mkDay(new Date(2026, 10, 31, 12), [], [])
    ];
    const generated = [
      buildDayChunks({
        date,
        schedules: days[0].schedules,
        homeworks: days[0].homeworks,
        tagCtx: TAG_CTX,
        botUsername: 'school_bot'
      }),
      buildWeekChunks({ days, tagCtx: TAG_CTX, today, botUsername: 'school_bot' }),
      buildAllChunks({ days, tagCtx: TAG_CTX, today })
    ];
    for (const chunks of generated) {
      const text = chunks.join('\n');
      expect(text).not.toContain('? — добавить');
      expect(text).not.toContain('добавить');
      expect(text).not.toContain('<pre>');
      expect(text).not.toContain('</pre>');
      expect(text).not.toContain('<blockquote>');
      expect(text).not.toContain('</blockquote>');
      for (const chunk of chunks) {
        expect(chunk.length).toBeLessThanOrEqual(4000);
        assertBalancedHtml(chunk);
      }
    }
    expect(generated[0].join('\n')).toContain('<code>a</code>');
    expect(generated[1].join('\n')).toContain('<code>a</code>');
    expect(generated[2].join('\n')).toContain('<code>a</code>');
  });
});

describe('Deep links «+» и копируемое тело', () => {
  const date = new Date(2026, 10, 30, 12, 0, 0); // Пн 30.11.2026
  const today = new Date(2026, 10, 29, 12, 0, 0);

  test('day: ссылка на каждом уроке, точный href hwadd_<id>_<ISO>, пустой урок тоже', () => {
    const text = renderDayView({
      date,
      schedules: [
        mkSchedule({ id: 7, lessonNumber: 2, subjectName: 'Информатика', trackId: 'tech' }),
        mkSchedule({ id: 8, lessonNumber: 3, subjectName: 'История' })
      ],
      homeworks: [mkHw(7, '§ 12')],
      tagCtx: TAG_CTX,
      botUsername: 'school_bot'
    });
    expect(text).toContain(
      '<b>2. Информатика</b> <i>[Тех]</i> ✅ ' +
        '<a href="https://t.me/school_bot?start=hwadd_7_2026-11-30">+</a>\n<code>§ 12</code>'
    );
    expect(text).toContain(
      '<b>3. История</b> 🫥\n<i>пусто <a href="https://t.me/school_bot?start=hwadd_8_2026-11-30">+</a></i>'
    );
    assertBalancedHtml(text);
  });

  test('day: число ссылок = числу уроков, «+» — единственный текст ссылки', () => {
    const text = renderDayView({
      date,
      schedules: [
        mkSchedule({ id: 21, lessonNumber: 1, subjectName: 'Алгебра' }),
        mkSchedule({ id: 22, lessonNumber: 2, subjectName: 'Геометрия' }),
        mkSchedule({ id: 23, lessonNumber: 3, subjectName: 'История' })
      ],
      homeworks: [mkHw(21, 'a'), mkHw(23, 'c')],
      tagCtx: TAG_CTX,
      botUsername: 'school_bot'
    });
    const anchors = text.match(/<a [^>]*>[^<]*<\/a>/g) || [];
    expect(anchors).toHaveLength(3);
    for (const anchor of anchors) expect(anchor.endsWith('>+</a>')).toBe(true);
    expect(text.match(/>\+<\/a>/g)).toHaveLength(3);
    expect(text).toContain('https://t.me/school_bot?start=hwadd_21_2026-11-30');
    expect(text).toContain('https://t.me/school_bot?start=hwadd_22_2026-11-30');
    expect(text).toContain('https://t.me/school_bot?start=hwadd_23_2026-11-30');
    assertBalancedHtml(text);
  });

  test('day: без username или с невалидным username ссылок нет', () => {
    const base = {
      date,
      schedules: [mkSchedule({ id: 7, lessonNumber: 2, subjectName: 'Информатика' })],
      homeworks: [mkHw(7, '§ 12')],
      tagCtx: TAG_CTX
    };
    for (const botUsername of [null, undefined, 'bot', 'bad-name', 'school bot']) {
      const text = renderDayView({ ...base, botUsername });
      expect(text).not.toContain('<a ');
      expect(text).not.toContain('? — добавить');
      expect(text).not.toContain('добавить');
    }
  });

  test('week: дата ссылки — дата своей секции, у каждого дня свой payload', () => {
    const days = [
      mkDay(
        new Date(2026, 10, 29, 12),
        [mkSchedule({ id: 11, lessonNumber: 1, subjectName: 'Алгебра' })],
        [mkHw(11, 'a')]
      ),
      mkDay(new Date(2026, 10, 30, 12), [mkSchedule({ id: 12, lessonNumber: 2, subjectName: 'Физика' })], [])
    ];
    const chunks = buildWeekChunks({ days, tagCtx: TAG_CTX, today, botUsername: 'school_bot' });
    const text = chunks.join('\n');
    expect(text).toContain('https://t.me/school_bot?start=hwadd_11_2026-11-29');
    expect(text).toContain('https://t.me/school_bot?start=hwadd_12_2026-11-30');
    expect(text.match(/>\+<\/a>/g)).toHaveLength(2);
    expect(text).not.toContain('? — добавить');
    for (const chunk of chunks) assertBalancedHtml(chunk);
  });

  test('тело — <code>, внутри только экранированный текст, без вложенных тегов', () => {
    const text = renderDayView({
      date,
      schedules: [mkSchedule({ id: 1, lessonNumber: 1, subjectName: 'Алгебра' })],
      homeworks: [mkHw(1, '<b>не тег</b> & 5 > 2')],
      tagCtx: TAG_CTX,
      botUsername: 'school_bot'
    });
    expect(text).toContain('<code>&lt;b&gt;не тег&lt;/b&gt; &amp; 5 &gt; 2</code>');
    expect(text).not.toContain('<code><');
    expect(text).not.toContain('<pre>');
    assertBalancedHtml(text);
  });

  test('компактно: нет пустой строки между уроками и после <i>пусто</i>', () => {
    const text = renderDayView({
      date,
      schedules: [
        mkSchedule({ id: 1, lessonNumber: 1, subjectName: 'Алгебра' }),
        mkSchedule({ id: 2, lessonNumber: 2, subjectName: 'Геометрия' }),
        mkSchedule({ id: 3, lessonNumber: 3, subjectName: 'История' })
      ],
      homeworks: [mkHw(1, 'a')],
      tagCtx: TAG_CTX
    });
    expect(text).not.toContain('\n\n');
    expect(text).toContain('</code>\n<b>2. Геометрия</b>');
    expect(text).toContain('<i>пусто</i>\n<b>3. История</b>');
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

  test('splitHtmlSafe: <pre> закрывается/переоткрывается, ссылка не рвётся', () => {
    const link = '<a href="https://t.me/school_bot?start=hwadd_1_2026-11-30">+</a>';
    const html = `${link}\n<pre>${'текст '.repeat(1500)}</pre>`;
    const parts = splitHtmlSafe(html, 900);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(900);
      assertBalancedHtml(part);
      expect((part.match(/<a /g) || []).length).toBe((part.match(/<\/a>/g) || []).length);
      expect((part.match(/<pre>/g) || []).length).toBe((part.match(/<\/pre>/g) || []).length);
    }
    // Ссылка целиком ровно в одном чанке.
    const linkChunks = parts.filter((part) => part.includes('<a '));
    expect(linkChunks).toHaveLength(1);
    expect(linkChunks[0]).toContain(link);
  });

  test('splitHtmlSafe: <code> закрывается/переоткрывается, контент не теряется', () => {
    const body = 'строка текста '.repeat(1000);
    const html = `<code>${body}</code>`;
    const parts = splitHtmlSafe(html, 700);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(700);
      expect(part.startsWith('<code>')).toBe(true);
      expect(part.endsWith('</code>')).toBe(true);
      expect((part.match(/<code>/g) || []).length).toBe((part.match(/<\/code>/g) || []).length);
      assertBalancedHtml(part);
    }
    expect(parts.join('').match(/строка текста /g)).toHaveLength(1000);
  });

  test('day chunks с длинным телом: ≤4000, code/a сбалансированы, код закрыт/переоткрыт', () => {
    const body = 'Д'.repeat(9000);
    const date = new Date(2026, 10, 30, 12, 0, 0);
    const chunks = buildDayChunks({
      date,
      schedules: [
        mkSchedule({ id: 1, lessonNumber: 1, subjectName: 'Алгебра' }),
        mkSchedule({ id: 2, lessonNumber: 2, subjectName: 'Геометрия' })
      ],
      homeworks: [mkHw(1, body)],
      tagCtx: TAG_CTX,
      botUsername: 'school_bot'
    });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(4000);
      assertBalancedHtml(chunk);
      expect((chunk.match(/<code>/g) || []).length).toBe((chunk.match(/<\/code>/g) || []).length);
      expect((chunk.match(/<a /g) || []).length).toBe((chunk.match(/<\/a>/g) || []).length);
      expect(chunk).not.toContain('<pre>');
      expect(chunk).not.toContain('<blockquote>');
    }
    expect(chunks.join('').match(/Д/g)).toHaveLength(9000);
    const codeChunks = chunks.filter((chunk) => chunk.includes('<code>'));
    expect(codeChunks.length).toBeGreaterThan(1);
    expect(chunks.some((chunk) => chunk.includes('<code>') && chunk.includes('продолжение'))).toBe(true);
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
