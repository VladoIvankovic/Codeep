/**
 * Small helpers shared by the providers module. No I/O, no globals.
 *
 * Everything keyed by text from the file goes through hasOwn / setOwn / a
 * null-prototype object: the id pattern allows `constructor` and `tostring`,
 * header names allow `__proto__`, request.body may hold anything (SCHEMA 18).
 */

export type PlainObject = Record<string, unknown>;

const hasOwnProperty = Object.prototype.hasOwnProperty;

/** Own-property test that works for null-prototype objects and for keys like `constructor`. */
export function hasOwn(obj: object, key: string): boolean {
  return hasOwnProperty.call(obj, key);
}

/** SCHEMA 18: "object" is a non-null, non-array object. */
export function isPlainObject(value: unknown): value is PlainObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Own value of `key`, or undefined. Never reads the prototype chain. */
export function getOwn(obj: unknown, key: string): unknown {
  if (typeof obj !== 'object' || obj === null || !hasOwn(obj, key)) return undefined;
  return (obj as PlainObject)[key];
}

/** Writes an own data property, also for `__proto__` (plain assignment would set the prototype). */
export function setOwn(obj: object, key: string, value: unknown): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
}

/** A fresh object with no prototype: safe to key by user text. */
export function newObject(): PlainObject {
  return Object.create(null) as PlainObject;
}

/** Number of Unicode code points: JSON Schema counts characters, not UTF-16 units. */
export function codePointLength(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
    }
    count++;
  }
  return count;
}

/** A finite JSON number with no fractional part (JSON Schema "integer"). */
export function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value);
}

/** A finite JSON number (JSON.parse turns 1e999 into Infinity; that is not a usable price). */
export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Text from the file for use inside a message or on a terminal (names are shown
 * everywhere, SCHEMA 2, and in the import preview, 16.4): control, bidi
 * and line-separator characters become '?', and it is cut after `max` code
 * points (default 60, then '...'). Exported from the module as `safeText`; use
 * it for `ProviderConfig.name`, `description`, `hint` and model names, which the
 * loader keeps as written.
 */
export function safeText(value: string, max = 60): string {
  let out = '';
  let count = 0;
  for (const ch of value) {
    if (count >= max) {
      out += '...';
      break;
    }
    const c = ch.codePointAt(0) as number;
    // also the invisible or text-shaping characters that are not in the ranges above: the soft hyphen, the Arabic letter mark (a bidi control), the Mongolian vowel
    // separator, the deprecated format characters up to U+206F, the interlinear annotation characters and the tag characters (step 3.5b2 review A-4)
    const bad =
      c < 0x20 || (c >= 0x7f && c <= 0x9f) || (c >= 0x200b && c <= 0x200f) ||
      (c >= 0x2028 && c <= 0x202e) || (c >= 0x2060 && c <= 0x206f) || c === 0xfeff ||
      c === 0x00ad || c === 0x061c || c === 0x180e || (c >= 0xfff9 && c <= 0xfffb) || (c >= 0xe0000 && c <= 0xe007f);
    out += bad ? '?' : ch;
    count++;
  }
  return out;
}

/**
 * RFC 6901 pointer from path segments. Segments come from keys the user wrote,
 * and terminal clients print paths: control and bidi characters in a segment
 * become '?' and a segment is cut after 80 code points (the pointer then only
 * locates, it cannot be dereferenced for such a key).
 */
export function pointer(...segments: ReadonlyArray<string | number>): string {
  let out = '';
  for (const segment of segments) {
    out += '/' + safeText(String(segment), 80).replace(/~/g, '~0').replace(/\//g, '~1');
  }
  return out;
}

/** Edit distance, for "did you mean". Inputs are cut to 64 characters. */
export function editDistance(a: string, b: string): number {
  const x = a.slice(0, 64);
  const y = b.slice(0, 64);
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) {
      const cost = x.charCodeAt(i - 1) === y.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min((prev[j] as number) + 1, (cur[j - 1] as number) + 1, (prev[j - 1] as number) + cost);
    }
    prev = cur;
  }
  return prev[y.length] as number;
}

/**
 * The known key that `key` is most probably a misspelling of, or null.
 * Close = case-only difference, or at most 2 edits and at most a third of the longer name.
 */
export function closestKey(key: string, known: readonly string[]): string | null {
  if (key.length > 64) return null;
  let best: string | null = null;
  let bestDistance = Infinity;
  for (const candidate of known) {
    const lower = key.toLowerCase() === candidate.toLowerCase();
    const distance = lower ? 0 : editDistance(key, candidate);
    const limit = Math.min(2, Math.floor(Math.max(key.length, candidate.length) / 3));
    if (distance <= limit && distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

/** Depth beyond which nested values are not copied (hostile input). */
export const MAX_DEPTH = 64;

/** Deep copy of a JSON value into fresh objects; null-prototype objects, so any key is safe. Too deep: undefined. */
export function cloneValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return undefined;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) out.push(cloneValue(item, depth + 1));
    return out;
  }
  if (isPlainObject(value)) {
    const out = newObject();
    for (const key of Object.keys(value)) {
      const copy = cloneValue(value[key], depth + 1);
      if (copy !== undefined || value[key] === undefined) setOwn(out, key, copy);
    }
    return out;
  }
  return value;
}

/**
 * Offset of the first character that makes `text` invalid strict JSON (RFC 8259),
 * or null if the scanner finds none. Iterative, so nesting depth is no problem.
 * Used only to say where a file went wrong; JSON.parse does the real parsing.
 */
export function jsonErrorOffset(text: string): number | null {
  const n = text.length;
  let i = 0;
  const stack: Array<'{' | '['> = [];
  const ws = (): void => {
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) i++;
      else break;
    }
  };
  const string = (): boolean => {
    i++; // opening quote
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 0x22) {
        i++;
        return true;
      }
      if (c < 0x20) return false;
      if (c === 0x5c) {
        const e = text[i + 1];
        if (e === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) return false;
          i += 6;
        } else if (e !== undefined && '"\\/bfnrt'.includes(e)) i += 2;
        else return false;
      } else i++;
    }
    return false;
  };
  const scalar = (): boolean => {
    const rest = text.slice(i, i + 5);
    for (const word of ['true', 'false', 'null']) {
      if (rest.startsWith(word)) {
        i += word.length;
        return true;
      }
    }
    const m = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(i, i + 400));
    if (!m) return false;
    i += m[0].length;
    return true;
  };
  // expect: a value is due; after: a value just ended
  let state: 'value' | 'after' | 'key' | 'colon' | 'first-value' | 'first-key' = 'value';
  for (;;) {
    ws();
    if (state === 'value' || state === 'first-value') {
      if (i >= n) return i;
      const ch = text[i];
      if (ch === '{') {
        stack.push('{');
        i++;
        state = 'first-key';
      } else if (ch === '[') {
        stack.push('[');
        i++;
        state = 'first-value';
      } else if (ch === ']' && state === 'first-value' && stack[stack.length - 1] === '[') {
        stack.pop();
        i++;
        state = 'after';
      } else if (ch === '"') {
        if (!string()) return i;
        state = 'after';
      } else {
        const start = i;
        if (!scalar()) return start;
        state = 'after';
      }
    } else if (state === 'key' || state === 'first-key') {
      if (i >= n) return i;
      if (text[i] === '}' && state === 'first-key') {
        stack.pop();
        i++;
        state = 'after';
      } else if (text[i] === '"') {
        if (!string()) return i;
        state = 'colon';
      } else return i;
    } else if (state === 'colon') {
      if (text[i] !== ':') return i;
      i++;
      state = 'value';
    } else {
      // after a value
      if (stack.length === 0) return i >= n ? null : i;
      if (i >= n) return i;
      const top = stack[stack.length - 1];
      const ch = text[i];
      if (ch === ',') {
        i++;
        state = top === '{' ? 'key' : 'value';
      } else if ((ch === '}' && top === '{') || (ch === ']' && top === '[')) {
        stack.pop();
        i++;
      } else return i;
    }
  }
}

/** Whether a JSON value nests deeper than `limit` levels. Iterative: a hostile 100,000-level document is no problem. */
export function exceedsDepth(value: unknown, limit: number): boolean {
  const stack: Array<[unknown, number]> = [[value, 0]];
  while (stack.length > 0) {
    const [current, depth] = stack.pop() as [unknown, number];
    if (typeof current !== 'object' || current === null) continue;
    if (depth >= limit) return true;
    const children = Array.isArray(current) ? current : Object.values(current);
    for (const child of children) stack.push([child, depth + 1]);
  }
  return false;
}
