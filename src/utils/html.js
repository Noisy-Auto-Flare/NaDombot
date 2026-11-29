/**
 * HTML-хелперы для Telegram parse_mode: 'HTML'.
 *
 * Правила проекта:
 * - экранируем ВСЕ пользовательские/БД-данные перед вставкой в HTML;
 * - собственные теги (<b>, <i>, <blockquote>) не экранируем;
 * - никаких ссылок/произвольных тегов — только три разрешённых.
 */

/**
 * Лимит длины одного сообщения Telegram для чанкинга (P2: 4000, не 4096).
 */
const MESSAGE_CHUNK_LIMIT = 4000;

/** Разрешённые теги formatted-views. */
const ALLOWED_HTML_TAGS = new Set(['b', 'i', 'blockquote']);

/**
 * Экранировать текст для HTML: `&` первым, затем `<`, `>`.
 * @param {unknown} value
 * @returns {string}
 */
function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Свернуть whitespace и обрезать подпись для показа (code-point safe).
 * Эмодзи/суррогатные пары не рвутся, при усечении добавляется «…».
 * @param {unknown} value
 * @param {number} [max=160]
 * @returns {string}
 */
function truncateForDisplay(value, max = 160) {
  const normalized = String(value == null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim();
  const raw = Number(max);
  const limit = Math.max(1, Number.isFinite(raw) ? Math.floor(raw) : 160);
  const chars = Array.from(normalized);
  if (chars.length <= limit) return normalized;
  return `${chars
    .slice(0, limit - 1)
    .join('')
    .trimEnd()}…`;
}

/**
 * Проверить, что HTML-фрагмент сбалансирован и использует только разрешённые теги.
 * Нужен тестам и диагностике: не пропускает незакрытые/вложенные неправильно теги.
 * @param {string} html
 * @returns {true}
 * @throws {Error} если тег неизвестен, не закрыт или закрыт не по порядку
 */
function assertBalancedHtml(html) {
  const src = String(html == null ? '' : html);
  const stack = [];
  const tagRe = /<[^>]*>/g;
  let lastIndex = 0;
  let match;
  while ((match = tagRe.exec(src)) !== null) {
    const between = src.slice(lastIndex, match.index);
    if (between.includes('<')) {
      throw new Error(`HTML: stray "<" before tag at index ${match.index}`);
    }
    lastIndex = tagRe.lastIndex;
    const raw = match[0];
    const body = raw.slice(1, -1);
    if (!body || body.startsWith('/')) {
      const name = body.slice(1).trim().toLowerCase();
      if (name !== body.slice(1).trim()) {
        throw new Error(`HTML: closing tag </${body.slice(1).trim()}> must be lowercase`);
      }
      if (!ALLOWED_HTML_TAGS.has(name)) {
        throw new Error(`HTML: closing tag </${name}> is not allowed`);
      }
      const open = stack.pop();
      if (open !== name) {
        throw new Error(`HTML: closing tag </${name}> does not match <${open || 'none'}>`);
      }
      continue;
    }
    if (body.endsWith('/')) {
      throw new Error('HTML: self-closing tags are not allowed');
    }
    const rawName = body.split(/\s/, 1)[0].trim();
    if (rawName !== rawName.toLowerCase()) {
      throw new Error(`HTML: tag <${rawName}> must be lowercase`);
    }
    const name = rawName.toLowerCase();
    if (!ALLOWED_HTML_TAGS.has(name)) {
      throw new Error(`HTML: tag <${name}> is not allowed`);
    }
    if (body.slice(name.length).trim()) {
      throw new Error(`HTML: attributes are not allowed on <${name}>`);
    }
    stack.push(name);
  }
  if (src.slice(lastIndex).includes('<')) {
    throw new Error('HTML: stray "<" after last tag');
  }
  if (stack.length) {
    throw new Error(`HTML: unclosed tag <${stack[stack.length - 1]}>`);
  }
  return true;
}

/**
 * Безопасный индекс разреза строки: не разрывает HTML-сущность (`&amp;`).
 * @param {string} src
 * @param {number} max
 * @returns {number}
 */
function safeHardCut(src, max) {
  let cut = Math.max(1, Math.min(max, src.length));
  const amp = src.lastIndexOf('&', cut - 1);
  if (amp !== -1) {
    const semi = src.indexOf(';', amp);
    if (semi === -1 || semi >= cut) cut = amp;
  }
  return cut > 0 ? cut : 1;
}

/**
 * Разрезать уже экранированный plain text на части ≤ maxLength.
 * Приоритет границ: абзац → строка → слово → жёсткий разрез.
 * Символы не теряются: parts.join('') === исходная строка.
 * @param {string} text
 * @param {number} maxLength
 * @returns {Array<string>}
 */
function splitEscapedText(text, maxLength) {
  const src = String(text == null ? '' : text);
  const limit = Math.max(1, Math.floor(maxLength));
  if (src.length <= limit) return [src];
  const parts = [];
  let rest = src;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n\n', limit - 2);
    if (cut > 0) {
      cut += 2;
    } else {
      cut = rest.lastIndexOf('\n', limit - 1);
      if (cut > 0) {
        cut += 1;
      } else {
        cut = rest.lastIndexOf(' ', limit - 1);
        if (cut > 0) {
          cut += 1;
        } else {
          cut = safeHardCut(rest, limit);
        }
      }
    }
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest.length) parts.push(rest);
  return parts.length ? parts : [''];
}

/** Разрешённые теги как отдельные токены (для splitHtmlSafe). */
const HTML_TAG_RE = /<\/?(?:b|i|blockquote)>/g;
/** HTML-сущность в начале строки (&amp;, &#39;, …). */
const ENTITY_AT_START_RE = /^&[a-zA-Z#0-9]+;/;

/**
 * Не разрезать суррогатную пару пополам.
 * @param {string} text
 * @param {number} cut
 * @returns {number}
 */
function adjustCut(text, cut) {
  let next = cut;
  if (next <= 0) return 1;
  if (next >= text.length) return text.length;
  const code = text.charCodeAt(next - 1);
  if (code >= 0xd800 && code <= 0xdbff) next -= 1;
  return next > 0 ? next : 1;
}

/**
 * Граница реза внутри текста: абзац → строка → слово → жёсткий разрез.
 * Сущность не рвётся (кроме случая, когда она физически не влезает).
 * @param {string} text
 * @param {number} available
 * @returns {number}
 */
function findTextCut(text, available) {
  let cut = -1;
  for (const separator of ['\n\n', '\n', ' ']) {
    const pos = text.lastIndexOf(separator, available);
    if (pos <= 0) continue;
    const end = pos + separator.length;
    cut = end <= available ? end : pos;
    if (cut > 0) break;
  }
  if (cut <= 0) cut = safeHardCut(text, available);
  return adjustCut(text, cut);
}

/**
 * Разрезать HTML на части ≤ limit, не ломая разрешённые теги:
 * на разрезе открытые теги закрываются, в следующей части — открываются снова.
 * Границы: абзац → строка → слово → жёсткий разрез; сущности не рвутся.
 * @param {string} html - уже экранированный HTML (b/i/blockquote)
 * @param {number} [limit]
 * @returns {Array<string>}
 */
function splitHtmlSafe(html, limit = MESSAGE_CHUNK_LIMIT) {
  const src = String(html == null ? '' : html);
  const rawLimit = Number(limit);
  const max = Math.max(32, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : MESSAGE_CHUNK_LIMIT);
  if (src.length <= max) return [src];

  const tokens = [];
  HTML_TAG_RE.lastIndex = 0;
  let index = 0;
  let match;
  while ((match = HTML_TAG_RE.exec(src)) !== null) {
    if (match.index > index) tokens.push({ kind: 'text', value: src.slice(index, match.index) });
    const raw = match[0];
    const closing = raw[1] === '/';
    const name = raw.slice(closing ? 2 : 1, -1);
    tokens.push({ kind: closing ? 'close' : 'open', name, value: raw });
    index = HTML_TAG_RE.lastIndex;
  }
  if (index < src.length) tokens.push({ kind: 'text', value: src.slice(index) });

  const pieces = [];
  const stack = [];
  let current = '';

  const closers = () =>
    stack
      .slice()
      .reverse()
      .map((name) => `</${name}>`)
      .join('');
  const openers = () => stack.map((name) => `<${name}>`).join('');
  const pushPiece = () => {
    pieces.push(`${current}${closers()}`);
    current = openers();
  };

  const pushText = (text) => {
    let rest = text;
    while (rest.length > 0) {
      const available = max - current.length - closers().length;
      if (available <= 0) {
        if (current.length > openers().length) {
          pushPiece();
          continue;
        }
        // Патология: сам стек тегов не влезает — гарантируем прогресс.
        const char = String.fromCodePoint(rest.codePointAt(0));
        current += char;
        rest = rest.slice(char.length);
        continue;
      }
      if (rest.length <= available) {
        current += rest;
        return;
      }
      const entity = ENTITY_AT_START_RE.exec(rest);
      if (entity && entity[0].length > available && current.length > openers().length) {
        // Сущность не влезает в остаток — перенести её в следующий чанк целиком.
        pushPiece();
        continue;
      }
      const cut = findTextCut(rest, available);
      current += rest.slice(0, cut);
      rest = rest.slice(cut);
      pushPiece();
    }
  };

  for (const token of tokens) {
    if (token.kind === 'text') {
      pushText(token.value);
      continue;
    }
    if (token.kind === 'open') {
      const projected = current.length + token.value.length + closers().length + `</${token.name}>`.length;
      if (projected > max && current.length > openers().length) pushPiece();
      current += token.value;
      stack.push(token.name);
      continue;
    }
    current += token.value;
    const pos = stack.lastIndexOf(token.name);
    if (pos !== -1) stack.splice(pos, 1);
  }

  if (current.length > 0) pieces.push(`${current}${closers()}`);
  const out = pieces.filter((piece) => piece.length > 0);
  return out.length ? out : [''];
}

/**
 * Разбить HTML-текст на чанки по границам строк (для плоских списков истории).
 * Длинная строка режется tag-aware (splitHtmlSafe), теги не ломаются.
 * @param {string} text
 * @param {number} [limit]
 * @returns {Array<string>}
 */
function splitHtmlLines(text, limit = MESSAGE_CHUNK_LIMIT) {
  const src = String(text == null ? '' : text);
  const rawLimit = Number(limit);
  const max = Math.max(32, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : MESSAGE_CHUNK_LIMIT);
  if (src.length <= max) return [src];
  const chunks = [];
  let current = '';
  for (const line of src.split('\n')) {
    if (line.length > max) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      for (const part of splitHtmlSafe(line, max)) chunks.push(part);
      continue;
    }
    const candidate = current ? current + '\n' + line : line;
    if (candidate.length > max && current) {
      chunks.push(current);
      current = line;
    } else {
      current = candidate;
    }
  }
  if (current || chunks.length === 0) chunks.push(current);
  return chunks;
}

module.exports = {
  MESSAGE_CHUNK_LIMIT,
  ALLOWED_HTML_TAGS,
  escapeHtml,
  truncateForDisplay,
  assertBalancedHtml,
  splitEscapedText,
  splitHtmlSafe,
  splitHtmlLines
};
