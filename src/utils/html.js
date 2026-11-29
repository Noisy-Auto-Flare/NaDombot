/**
 * HTML-хелперы для Telegram parse_mode: 'HTML'.
 *
 * Правила проекта:
 * - экранируем ВСЕ пользовательские/БД-данные перед вставкой в HTML;
 * - собственные теги (<b>, <i>, <blockquote>, <pre>, <code>, t.me-<a>) не экранируем;
 * - произвольные теги/атрибуты/URL запрещены.
 *
 * <code> — inline-тег без атрибутов: тап по тексту копирует его.
 * <pre> — блочный тег без атрибутов: Telegram показывает кнопку копирования.
 * <a> разрешён только с одним href на t.me.
 */

/**
 * Лимит длины одного сообщения Telegram для чанкинга (P2: 4000, не 4096).
 */
const MESSAGE_CHUNK_LIMIT = 4000;

/** Разрешённые теги formatted-views. */
const ALLOWED_HTML_TAGS = new Set(['b', 'i', 'blockquote', 'pre', 'code', 'a']);
/** Единственный разрешённый вид ссылки: t.me/<username>[?start=...]. */
const SAFE_LINK_HREF_RE = /^\s+href="https:\/\/t\.me\/[A-Za-z0-9_]{5,32}(?:\?start=[A-Za-z0-9_.%~-]+)?"$/;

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
 * Дополнительно:
 * - <a> разрешён только с одним href на https://t.me/...;
 * - <code> — inline, без вложенных тегов;
 * - <pre> — только блочный (верхний уровень), без вложенных тегов;
 * - blockquote не вкладывается сам в себя.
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
      if (!open || open.name !== name) {
        throw new Error(`HTML: closing tag </${name}> does not match <${open ? open.name : 'none'}>`);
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
    const attrs = body.slice(rawName.length);
    if (name === 'a') {
      if (!SAFE_LINK_HREF_RE.test(attrs)) {
        throw new Error('HTML: <a> allows only a single href attribute to https://t.me/');
      }
      if (stack.some((tag) => tag.name === 'a')) {
        throw new Error('HTML: nested <a> is not allowed');
      }
    } else if (attrs.trim()) {
      throw new Error(`HTML: attributes are not allowed on <${name}>`);
    }
    if (stack.some((tag) => tag.name === 'pre')) {
      throw new Error('HTML: tags inside <pre> are not allowed');
    }
    if (name === 'pre' && stack.length > 0) {
      throw new Error('HTML: <pre> must be top-level');
    }
    if (name === 'blockquote' && stack.some((tag) => tag.name === 'blockquote')) {
      throw new Error('HTML: nested <blockquote> is not allowed');
    }
    stack.push({ name });
  }
  if (src.slice(lastIndex).includes('<')) {
    throw new Error('HTML: stray "<" after last tag');
  }
  if (stack.length) {
    throw new Error(`HTML: unclosed tag <${stack[stack.length - 1].name}>`);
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
const HTML_TAG_RE = /<\/?(?:b|i|blockquote|pre|code|a)>|<a\s[^<>]*>/g;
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
 * Ссылка <a href="...">...</a> переносится целиком, если влезает в чанк.
 * Границы: абзац → строка → слово → жёсткий разрез; сущности не рвутся.
 * @param {string} html - уже экранированный HTML (b/i/blockquote/pre/a)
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
    const body = raw.slice(closing ? 2 : 1, -1);
    const name = body.split(/\s/, 1)[0].trim().toLowerCase();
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
      .map((tag) => tag.close)
      .join('');
  const openers = () => stack.map((tag) => tag.open).join('');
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

  /**
   * Индекс закрывающего </a> для ссылки, открытой в startIndex (или -1).
   * @param {number} startIndex
   * @returns {number}
   */
  const findLinkClose = (startIndex) => {
    let depth = 0;
    for (let i = startIndex + 1; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.kind === 'open' && token.name === 'a') depth += 1;
      else if (token.kind === 'close' && token.name === 'a') {
        if (depth === 0) return i;
        depth -= 1;
      }
    }
    return -1;
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.kind === 'text') {
      pushText(token.value);
      continue;
    }
    if (token.kind === 'open' && token.name === 'a') {
      const closeIndex = findLinkClose(i);
      if (closeIndex !== -1) {
        const linkHtml = tokens
          .slice(i, closeIndex + 1)
          .map((part) => part.value)
          .join('');
        // Ссылку не рвём: переносим её целиком, если она влезает в пустой чанк.
        if (linkHtml.length + openers().length + closers().length <= max) {
          if (current.length + linkHtml.length + closers().length > max && current.length > openers().length) {
            pushPiece();
          }
          if (current.length + linkHtml.length + closers().length <= max) {
            current += linkHtml;
            i = closeIndex;
            continue;
          }
        }
      }
    }
    if (token.kind === 'open') {
      const close = `</${token.name}>`;
      const projected = current.length + token.value.length + closers().length + close.length;
      if (projected > max && current.length > openers().length) pushPiece();
      current += token.value;
      stack.push({ name: token.name, open: token.value, close });
      continue;
    }
    current += token.value;
    let pos = -1;
    for (let k = stack.length - 1; k >= 0; k--) {
      if (stack[k].name === token.name) {
        pos = k;
        break;
      }
    }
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
