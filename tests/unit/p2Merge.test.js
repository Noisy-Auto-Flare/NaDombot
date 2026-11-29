/**
 * P2 item 1 — merge-рендер: склейка дублей/вариантов, теги, HTML, чанкинг 4000.
 * Чистые синхронные тесты, БД не нужна.
 */
const {
  formatHomework,
  formatHomeworkMerged,
  mergeHomeworkBySchedule,
  splitMessageChunks,
  MESSAGE_CHUNK_LIMIT
} = require('../../src/utils/scheduleUtils');
const { buildDayChunks } = require('../../src/utils/homeworkView');
const { buildAudienceTag, shortTrackLabel, shortSubgroupLabel } = require('../../src/utils/audience');
const { assertBalancedHtml } = require('../../src/utils/html');

const TAG_CTX = {
  template: '{track} · {subgroup}',
  showClass: false,
  maxSegments: 4,
  trackNames: new Map([
    ['tech', 'Технологический'],
    ['soc', 'Социально-экономический']
  ]),
  subgroupNames: new Map([
    ['belova', { name: 'Белова', teacher: 'Белова И.В.' }],
    ['firfarova', { name: 'Фирфарова', teacher: 'Фирфарова Валерия Михайловна' }]
  ])
};

function mkSchedule(over) {
  return {
    id: 1,
    lessonNumber: 1,
    subjectName: 'Биология',
    room: null,
    classId: '10А',
    trackId: null,
    subgroupId: null,
    ...over
  };
}

function mkHw(scheduleId, content, updatedAt = '2026-10-05T10:00:00.000Z') {
  return { scheduleId, content, updatedAt: new Date(updatedAt) };
}

describe('P2 merge-рендер', () => {
  test('дубли одного scheduleId: уникальные тексты через \\n\\n, без audience-тегов', () => {
    const data = {
      date: new Date(2026, 9, 5, 12, 0, 0),
      schedules: [mkSchedule({ id: 7, lessonNumber: 6, subjectName: 'Биология', room: '3026' })],
      homeworks: [
        mkHw(7, 'стр. 42 упр. 5', '2026-10-04T10:00:00.000Z'),
        mkHw(7, 'стр. 42 упр. 5', '2026-10-04T11:00:00.000Z'),
        mkHw(7, 'повторить §12', '2026-10-04T12:00:00.000Z')
      ]
    };
    const text = formatHomeworkMerged(data, TAG_CTX);
    // дедуп: повтор встречается один раз
    expect(text.match(/стр\. 42 упр\. 5/g).length).toBe(1);
    expect(text).toContain('повторить §12');
    // один blockquote, тексты разделены пустой строкой
    expect(text).toContain('<blockquote>стр. 42 упр. 5\n\nповторить §12</blockquote>');
    // общий урок без фасетов — тега нет
    expect(text).not.toContain('[');
    expect(text).toContain('<b>6. Биология</b>');
    // кабинет в списке ДЗ не показываем
    expect(text).not.toContain('3026');
    expect(text).not.toContain('📝');
    assertBalancedHtml(text);
  });

  test('варианты аудиторий: соседние блоки, каждая с обязательным тегом', () => {
    const data = {
      date: new Date(2026, 9, 5, 12, 0, 0),
      schedules: [
        mkSchedule({ id: 11, lessonNumber: 2, subjectName: 'Информатика', room: '1058', trackId: 'tech' }),
        mkSchedule({ id: 12, lessonNumber: 2, subjectName: 'Обществознание', room: '3021', trackId: 'soc' })
      ],
      homeworks: [
        mkHw(11, 'сделать прогу', '2026-10-04T10:00:00.000Z'),
        mkHw(12, 'читать §3', '2026-10-04T11:00:00.000Z')
      ]
    };
    const text = formatHomeworkMerged(data, TAG_CTX);
    expect(text).toContain('<b>2. Информатика</b> <i>[Тех]</i>');
    expect(text).toContain('<b>2. Обществознание</b> <i>[Соц.-эконом.]</i>');
    expect(text).toContain('<blockquote>сделать прогу</blockquote>');
    expect(text).toContain('<blockquote>читать §3</blockquote>');
    assertBalancedHtml(text);
  });

  test('английские подгруппы: теги Белова/Фирфарова', () => {
    const data = {
      date: new Date(2026, 9, 7, 12, 0, 0),
      schedules: [
        mkSchedule({ id: 21, lessonNumber: 3, subjectName: 'Английский', room: '4005', subgroupId: 'belova' }),
        mkSchedule({ id: 22, lessonNumber: 3, subjectName: 'Английский', room: 'библ', subgroupId: 'firfarova' })
      ],
      homeworks: [mkHw(21, 'текст Беловой'), mkHw(22, 'текст Фирфаровой')]
    };
    const text = formatHomeworkMerged(data, TAG_CTX);
    expect(text).toContain('<b>3. Английский</b> <i>[Белова]</i>');
    expect(text).toContain('<b>3. Английский</b> <i>[Фирфарова]</i>');
    assertBalancedHtml(text);
  });

  test('formatHomework — тот же merged-рендер (поведение OFF)', () => {
    const data = {
      date: new Date(2026, 9, 5, 12, 0, 0),
      schedules: [mkSchedule({ id: 11, lessonNumber: 2, subjectName: 'Информатика', room: '1058', trackId: 'tech' })],
      homeworks: [mkHw(11, 'текст')]
    };
    expect(formatHomework(data, TAG_CTX)).toBe(formatHomeworkMerged(data, TAG_CTX));
    expect(formatHomework(data, TAG_CTX)).toContain('<i>[Тех]</i>');
  });

  test('mergeHomeworkBySchedule: порядок по updatedAt', () => {
    const merged = mergeHomeworkBySchedule([
      mkHw(1, 'второе', '2026-10-04T12:00:00.000Z'),
      mkHw(1, 'первое', '2026-10-04T10:00:00.000Z')
    ]);
    expect(merged.get(1)).toEqual(['первое', 'второе']);
  });
});

describe('P2 теги audience', () => {
  test('дефолт [Тех · Белова] по шаблону {track} · {subgroup}', () => {
    const tag = buildAudienceTag({ classId: '10А', trackId: 'tech', subgroupId: 'belova' }, TAG_CTX, TAG_CTX);
    expect(tag).toBe('[Тех · Белова]');
  });

  test('пустые фасеты выпадают; общий урок — без тега', () => {
    expect(buildAudienceTag({ classId: '10А', trackId: null, subgroupId: null }, TAG_CTX, TAG_CTX)).toBe('');
    expect(buildAudienceTag({ classId: '10А', trackId: 'tech', subgroupId: null }, TAG_CTX, TAG_CTX)).toBe('[Тех]');
  });

  test('кастомный tags.template respected, showClass добавляет класс', () => {
    const custom = { ...TAG_CTX, template: '{subgroup}' };
    expect(buildAudienceTag({ classId: '10А', trackId: 'tech', subgroupId: 'belova' }, custom, custom)).toBe(
      '[Белова]'
    );
    const withClass = { ...TAG_CTX, template: '{class} · {track}', showClass: true };
    expect(buildAudienceTag({ classId: '10А', trackId: 'tech', subgroupId: null }, withClass, withClass)).toBe(
      '[10А · Тех]'
    );
  });

  test('fallback по голым id без lookups', () => {
    expect(buildAudienceTag({ trackId: 'tech', subgroupId: null }, {}, {})).toBe('[Тех]');
    expect(shortTrackLabel('unknown-track', null)).toBe('unknown-track');
    expect(shortSubgroupLabel('x', null, 'Сидорова А.А.')).toBe('Сидорова');
  });
});

describe('P2 чанкинг 4000', () => {
  test('лимит зафиксирован 4000 (не 4096)', () => {
    expect(MESSAGE_CHUNK_LIMIT).toBe(4000);
  });

  test('длинный HTML-вид режется на чанки ≤4000, теги сбалансированы, контент цел', () => {
    const big = 'домашка '.repeat(700);
    const data = {
      date: new Date(2026, 9, 5, 12, 0, 0),
      schedules: [
        mkSchedule({ id: 11, lessonNumber: 2, subjectName: 'Информатика', room: '1058', trackId: 'tech' }),
        mkSchedule({ id: 12, lessonNumber: 2, subjectName: 'Обществознание', room: '3021', trackId: 'soc' })
      ],
      homeworks: [mkHw(11, big), mkHw(12, big)]
    };
    const chunks = buildDayChunks({ ...data, tagCtx: TAG_CTX });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(4000);
      assertBalancedHtml(chunk);
    }
    const joined = chunks.join('\n');
    expect(joined.match(/домашка/g).length).toBe(1400);
  });

  test('splitMessageChunks (plain text) не тронут', () => {
    const text = 'строка\n'.repeat(2000);
    const parts = splitMessageChunks(text);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(4000);
  });

  test('короткий текст — один чанк', () => {
    expect(splitMessageChunks('привет')).toEqual(['привет']);
  });
});
