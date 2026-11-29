/**
 * UI-overhaul: подписи inline-кнопок (sanitizeButtonText) и quick-pick.
 * Чистые синхронные тесты, БД не нужна.
 */
const { buildMainMenuKeyboard, sanitizeButtonText } = require('../../src/utils/keyboards');
const { buildQuickPickLabel } = require('../../src/utils/recentLessons');

const TAG_CTX = {
  template: '{track} · {subgroup}',
  showClass: false,
  maxSegments: 4,
  trackNames: new Map([
    ['tech', 'Технологический'],
    ['soc', 'Социально-экономический']
  ]),
  subgroupNames: new Map([
    ['belova', { name: 'Белова', teacher: 'Белова Ирина Николаевна' }],
    ['firfarova', { name: 'Фирфарова', teacher: 'Фирфарова Валерия Михайловна' }]
  ])
};

function row(over) {
  return {
    id: 1,
    classId: '10А',
    dayOfWeek: 2,
    lessonNumber: 2,
    subjectName: 'Алгебра',
    room: null,
    trackId: null,
    subgroupId: null,
    ...over
  };
}

function callbacks(kb) {
  return kb.inline_keyboard.flat().map((b) => b.callback_data);
}

describe('sanitizeButtonText', () => {
  test('граница 28/29: 28 не меняется, 29 → 27+…', () => {
    const exact = 'я'.repeat(28);
    expect(sanitizeButtonText(exact)).toBe(exact);
    const longer = 'я'.repeat(29);
    const result = sanitizeButtonText(longer);
    expect(result).toBe(`${'я'.repeat(27)}…`);
    expect(Array.from(result)).toHaveLength(28);
  });

  test('кастомный maxLength: 40', () => {
    expect(sanitizeButtonText('x'.repeat(40), 40)).toBe('x'.repeat(40));
    const result = sanitizeButtonText('x'.repeat(41), 40);
    expect(Array.from(result)).toHaveLength(40);
    expect(result).toBe(`${'x'.repeat(39)}…`);
  });

  test('переводы строк и повторный whitespace схлопываются', () => {
    expect(sanitizeButtonText(' a\n\nb\t c ')).toBe('a b c');
    expect(sanitizeButtonText('строка1\r\nстрока2')).toBe('строка1 строка2');
  });

  test('пустые значения → пустая строка', () => {
    expect(sanitizeButtonText(null)).toBe('');
    expect(sanitizeButtonText(undefined)).toBe('');
    expect(sanitizeButtonText('')).toBe('');
    expect(sanitizeButtonText('   ')).toBe('');
  });

  test('эмодзи не рвутся по суррогатной паре', () => {
    const result = sanitizeButtonText('😀'.repeat(20), 5);
    expect(result).toBe(`😀😀😀😀…`);
    expect(Array.from(result)).toHaveLength(5);
    // Ни одного одиночного суррогата
    expect(result).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(result).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });
});

describe('buildQuickPickLabel', () => {
  test('номер урока виден до тега: «2 ур.»', () => {
    const label = buildQuickPickLabel(row({ lessonNumber: 2 }), TAG_CTX);
    expect(label).toBe('📚 Алгебра · 2 ур.');
    expect(sanitizeButtonText(label, 40)).toContain('2 ур.');
  });

  test('варианты одной подгруппы различаются тегом и сохраняют номер урока', () => {
    const belova = row({ lessonNumber: 3, subjectName: 'Английский', subgroupId: 'belova' });
    const firfarova = row({ id: 2, lessonNumber: 3, subjectName: 'Английский', subgroupId: 'firfarova' });
    const labels = [belova, firfarova].map((r) => sanitizeButtonText(buildQuickPickLabel(r, TAG_CTX), 40));
    expect(labels[0]).toBe('📚 Английский · 3 ур. [Белова]');
    expect(labels[1]).toBe('📚 Английский · 3 ур. [Фирфарова]');
    expect(labels[0]).not.toBe(labels[1]);
    for (const label of labels) expect(label).toContain('3 ур.');
  });

  test('общий урок без тега', () => {
    expect(buildQuickPickLabel(row({ lessonNumber: 7 }), TAG_CTX)).toBe('📚 Алгебра · 7 ур.');
  });
});

describe('buildMainMenuKeyboard: все четыре состояния', () => {
  test('мультипрофиль ON + профиль: «Профиль» и «Где урок»', () => {
    const kb = buildMainMenuKeyboard({ hasProfile: true, isAdmin: false, multiprofileEnabled: true });
    const cbs = callbacks(kb);
    expect(cbs).toContain('profile');
    expect(cbs).toContain('current_lesson');
    expect(cbs).not.toContain('select_profile');
  });

  test('мультипрофиль ON без профиля: «Выбрать профиль» и «Где урок»', () => {
    const kb = buildMainMenuKeyboard({ hasProfile: false, isAdmin: false, multiprofileEnabled: true });
    const cbs = callbacks(kb);
    expect(cbs).toContain('select_profile');
    expect(cbs).toContain('current_lesson');
    expect(cbs).not.toContain('profile');
  });

  test('мультипрофиль OFF + профиль: только «Где урок»', () => {
    const kb = buildMainMenuKeyboard({ hasProfile: true, isAdmin: false, multiprofileEnabled: false });
    const cbs = callbacks(kb);
    expect(cbs).toContain('current_lesson');
    expect(cbs).not.toContain('profile');
    expect(cbs).not.toContain('select_profile');
  });

  test('мультипрофиль OFF без профиля: только «Где урок»', () => {
    const kb = buildMainMenuKeyboard({ hasProfile: false, isAdmin: false, multiprofileEnabled: false });
    const cbs = callbacks(kb);
    expect(cbs).toEqual([
      'homework_tomorrow',
      'homework_all',
      'homework_week',
      'history',
      'add_homework',
      'add_homework_on_date',
      'current_lesson'
    ]);
    expect(cbs).not.toContain('profile');
    expect(cbs).not.toContain('select_profile');
  });

  test('все подписи ≤28, без переводов строк, callback_data ASCII ≤64 байт', () => {
    for (const hasProfile of [true, false]) {
      for (const multiprofileEnabled of [true, false]) {
        for (const isAdmin of [true, false]) {
          const kb = buildMainMenuKeyboard({ hasProfile, isAdmin, multiprofileEnabled });
          for (const btn of kb.inline_keyboard.flat()) {
            expect(Array.from(btn.text).length).toBeLessThanOrEqual(28);
            expect(btn.text).not.toMatch(/[\n\r]/);
            expect(btn.callback_data).toMatch(/^[\x20-\x7E]+$/);
            expect(Buffer.byteLength(btn.callback_data, 'utf8')).toBeLessThanOrEqual(64);
          }
        }
      }
    }
  });
});
