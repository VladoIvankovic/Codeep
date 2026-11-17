/**
 * Step 3.6a V1: `migratedElements`, the one pure function that makes the elements of a new providers.json from a 3.x setup (config/providerMigration.ts, decisions O2, O3).
 * Nothing here touches a file, the configuration or a key store.
 */
import { describe, expect, it } from 'vitest';
import { parse, sameJson, serialize } from '../providers/index';
import { originOf } from './keyOrigin';
import {
  appliedParts, createdNotice, failureReason, isMigratedAddresses, loadsAlone, migratedElements, migrationApprovals, MIGRATED_IDS, recordedAddress, REJECTED, settingOf, unwrittenNotice, wouldApply,
} from './providerMigration';
import { adoptionOriginOf } from './adoptionOrigin';
import type { MigrationInputs } from './providerMigration';
import { DECLARATION_ORDER, DISPLAY_ORDER } from './providerRegistry';
import { templateElement } from './providerSeed';

const idOf = (element: unknown): string => (element as { id: string }).id;
type Entry = { protocol: string; baseUrl: string };
const entriesOf = (element: unknown): Entry[] => (element as { protocols: Entry[] }).protocols;
const elementOf = (inputs: MigrationInputs, id: string): unknown => migratedElements(inputs).elements.find((e) => idOf(e) === id);
const chatOf = (inputs: MigrationInputs, id: string): string => entriesOf(elementOf(inputs, id)).find((e) => e.protocol === 'openai-chat')!.baseUrl;

/** Every element except the ones named is exactly its template. */
function othersAreTemplates(inputs: MigrationInputs, changed: readonly string[]): void {
  for (const element of migratedElements(inputs).elements) {
    const id = idOf(element);
    if (changed.includes(id)) continue;
    expect(sameJson(element, templateElement(id)), id).toBe(true);
  }
}

describe('migratedElements without an override', () => {
  it('is the 24 templates in DISPLAY_ORDER (the order of the 3.x menus), each exactly as JSON.parse reads it; nothing applied', () => {
    for (const inputs of [{}, { ollamaUrl: 'http://localhost:11434' }, { ollamaUrl: 'http://localhost:11434/' }, { ollamaUrl: '' }, { customBaseUrl: '' }, { openaiBaseUrl: '' }, { openaiBaseUrl: '   ' }, { customBaseUrl: '  ' }] as MigrationInputs[]) {
      const { elements, applied } = migratedElements(inputs);
      expect(elements.map(idOf), JSON.stringify(inputs)).toEqual([...DISPLAY_ORDER]);
      expect(elements.map(idOf)).not.toEqual([...DECLARATION_ORDER]);
      for (const element of elements) expect(sameJson(element, templateElement(idOf(element))), idOf(element)).toBe(true);
      expect(applied, JSON.stringify(inputs)).toEqual({});
    }
  });

  it('a value equal to the template address (after the 3.x trimming) changes nothing and is not listed as applied', () => {
    expect(migratedElements({ openaiBaseUrl: 'https://api.openai.com/v1/' }).applied).toEqual({});
    expect(migratedElements({ openaiBaseUrl: '  https://api.openai.com/v1  ' }).applied).toEqual({});
    expect(migratedElements({ customBaseUrl: 'http://localhost:8000/v1//' }).applied).toEqual({});
  });

  it('a value that is not a string counts as not set (a damaged configuration)', () => {
    for (const bad of [42, null, true, { url: 'x' }, ['http://h:1']]) {
      expect(migratedElements({ openaiBaseUrl: bad, customBaseUrl: bad, ollamaUrl: bad }).applied, String(bad)).toEqual({});
    }
  });

  it('gives fresh objects on every call and does not change its input', () => {
    const inputs = Object.freeze({ openaiBaseUrl: 'https://proxy.example/v1', customBaseUrl: 'http://h:8000/v1', ollamaUrl: 'http://h:1' });
    const a = migratedElements(inputs);
    const b = migratedElements(inputs);
    expect(a.elements).not.toBe(b.elements);
    for (let i = 0; i < a.elements.length; i++) expect(a.elements[i]).not.toBe(b.elements[i]);
    (a.elements[0] as Record<string, unknown>).name = 'changed';
    expect((migratedElements(inputs).elements[0] as Record<string, unknown>).name).not.toBe('changed');
    expect(templateElement('openai')).toEqual(templateElement('openai'));
  });

  it('every element loads alone (the dry run) and the whole set is a file with 24 usable providers and no error', () => {
    const { elements } = migratedElements({ openaiBaseUrl: 'https://proxy.example/v1', customBaseUrl: 'http://h:8000/v1', ollamaUrl: 'http://h:1' });
    for (const element of elements) expect(loadsAlone(element), idOf(element)).toBe(true);
    const result = parse(serialize({ schemaVersion: 1, providers: elements }), { client: 'cli' });
    expect(result.fileValid).toBe(true);
    expect(result.providers.filter((p) => p.disabled === null)).toHaveLength(24);
    expect(result.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
  });
});

describe('each override changes its own entry only, exactly as 3.x resolveBaseUrl did', () => {
  it('OPENAI_BASE_URL: trimmed, trailing slashes removed, the openai-chat entry of openai ONLY (openai-responses keeps api.openai.com, SCHEMA 19.1)', () => {
    const inputs = { openaiBaseUrl: '  https://proxy.example/v1///  ' };
    const entries = entriesOf(elementOf(inputs, 'openai'));
    expect(entries.find((e) => e.protocol === 'openai-chat')!.baseUrl).toBe('https://proxy.example/v1');
    expect(entries.find((e) => e.protocol === 'openai-responses')!.baseUrl).toBe('https://api.openai.com/v1');
    expect(migratedElements(inputs).applied).toEqual({ openai: 'https://proxy.example/v1' });
    othersAreTemplates(inputs, ['openai']);
    // everything else of the element is the template's
    const migrated = elementOf(inputs, 'openai') as Record<string, unknown>;
    const template = templateElement('openai') as Record<string, unknown>;
    expect(Object.keys(migrated)).toEqual(Object.keys(template));
    expect(sameJson({ ...migrated, protocols: null }, { ...template, protocols: null })).toBe(true);
  });

  it('customBaseUrl: trimmed, trailing slashes removed, the entry of custom only', () => {
    const inputs = { customBaseUrl: '  http://gpu.example:8000/v1/ ' };
    expect(chatOf(inputs, 'custom')).toBe('http://gpu.example:8000/v1');
    expect(migratedElements(inputs).applied).toEqual({ custom: 'http://gpu.example:8000/v1' });
    othersAreTemplates(inputs, ['custom']);
  });

  it('ollamaUrl: trailing slashes removed and /v1 appended (3.x stored it without /v1); never trimmed; empty is the default', () => {
    expect(chatOf({ ollamaUrl: 'http://gpu.example:11434' }, 'ollama')).toBe('http://gpu.example:11434/v1');
    expect(chatOf({ ollamaUrl: 'http://gpu.example:11434///' }, 'ollama')).toBe('http://gpu.example:11434/v1');
    // 3.x appended /v1 to a value that already had it: the same address, on purpose (the corpus cell `ollama-v1` pins it)
    expect(chatOf({ ollamaUrl: 'http://h:1/v1' }, 'ollama')).toBe('http://h:1/v1/v1');
    expect(chatOf({ ollamaUrl: '' }, 'ollama')).toBe('http://localhost:11434/v1');
    expect(migratedElements({ ollamaUrl: 'http://gpu.example:11434' }).applied).toEqual({ ollama: 'http://gpu.example:11434/v1' });
    othersAreTemplates({ ollamaUrl: 'http://gpu.example:11434' }, ['ollama']);
  });

  it('all three at once: three entries change, 21 elements are their templates', () => {
    const inputs = { openaiBaseUrl: 'https://proxy.example/v1', customBaseUrl: 'http://c.example:8000/v1', ollamaUrl: 'http://o.example:11434' };
    expect(migratedElements(inputs).applied).toEqual({ openai: 'https://proxy.example/v1', custom: 'http://c.example:8000/v1', ollama: 'http://o.example:11434/v1' });
    othersAreTemplates(inputs, ['openai', 'custom', 'ollama']);
  });
});

describe('a value the 4.0 loader refuses is not written: the template stays and the outcome says rejected', () => {
  const refusedOpenai = ['proxy.example/v1', 'http://user:secret@proxy.example/v1', 'https://proxy.example/v1?team=1', 'https://proxy.example/v1#x', 'ftp://proxy.example/v1', 'not a url', 'HTTPS://PROXY.EXAMPLE/v1', 'https://proxy example/v1'];
  for (const value of refusedOpenai) {
    it(`OPENAI_BASE_URL ${JSON.stringify(value)}`, () => {
      const { applied } = migratedElements({ openaiBaseUrl: value });
      expect(applied).toEqual({ openai: REJECTED });
      expect(chatOf({ openaiBaseUrl: value }, 'openai')).toBe('https://api.openai.com/v1');
      othersAreTemplates({ openaiBaseUrl: value }, []);
    });
  }
  it('customBaseUrl and ollamaUrl (an ollamaUrl with a space around it: 3.x never trimmed it)', () => {
    expect(migratedElements({ customBaseUrl: 'host:8000/v1' }).applied).toEqual({ custom: REJECTED });
    expect(chatOf({ customBaseUrl: 'host:8000/v1' }, 'custom')).toBe('http://localhost:8000/v1');
    expect(migratedElements({ ollamaUrl: ' http://h:1' }).applied).toEqual({ ollama: REJECTED });
    expect(migratedElements({ ollamaUrl: 'http://u:p@h:1' }).applied).toEqual({ ollama: REJECTED });
    expect(migratedElements({ ollamaUrl: ' ' }).applied).toEqual({ ollama: REJECTED });
    expect(chatOf({ ollamaUrl: ' http://h:1' }, 'ollama')).toBe('http://localhost:11434/v1');
    othersAreTemplates({ customBaseUrl: 'host:8000/v1', ollamaUrl: ' http://h:1' }, []);
  });
  it('the notice names the setting and the address the id keeps, never the refused value', () => {
    const secret = 'http://user:hunter2-secret@proxy.example/v1';
    const { applied } = migratedElements({ openaiBaseUrl: secret, customBaseUrl: 'gpu-box:8000', ollamaUrl: 'http://o.example:11434' });
    const text = createdNotice('/home/u/.codeep/providers.json', 24, applied);
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('gpu-box');
    // openai has two entries: the command names the one the migration moves (review I-1); custom has one
    expect(text).toContain('OPENAI_BASE_URL is not an address Codeep 4 accepts: openai keeps https://api.openai.com/v1; set it with codeep provider set-url openai --protocol openai-chat "<address>" and store its key with /login.');
    expect(text).toContain('customBaseUrl is not an address Codeep 4 accepts: custom keeps http://localhost:8000/v1; set it with codeep provider set-url custom "<address>" and store its key with /login.');
    expect(text.split('\n')[0]).toBe('Codeep 4 created /home/u/.codeep/providers.json with the 24 built-in providers; from your Codeep 3 settings: ollamaUrl \u2192 ollama (http://o.example:11434).');
  });
});

describe('the notices (Q1 proposals)', () => {
  // review I-4 (R18): the notices go to the terminal raw (main.ts); safeText inside shownOrigin is the only guard for an address with no origin
  const ESC_PATH = '/v1\u001b]52;c;QUFB\u0007\u001b[2J';
  // eslint-disable-next-line no-control-regex
  const RAW_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
  it('an applied address with no origin (a control character in its path) reaches neither notice raw: the guard of shownOrigin', () => {
    const applied = { custom: `http://h.test:8000${ESC_PATH}` };
    for (const text of [createdNotice('/home/u/.codeep/providers.json', 24, applied), unwrittenNotice('/ro/providers.json', 'could not create the folder (EACCES)', applied)]) {
      expect(text).not.toMatch(RAW_CONTROL);
      expect(text).toContain('?]52;c;QUFB??[2J');
    }
  });
  it('such a value is not applied at all: each of the three settings is refused (review I-3), and the sentence does not carry it', () => {
    for (const [inputs, id] of [[{ customBaseUrl: `http://h.test:8000${ESC_PATH}` }, 'custom'], [{ openaiBaseUrl: `https://proxy.example.test${ESC_PATH}` }, 'openai'], [{ ollamaUrl: `http://gpu.test:11434${ESC_PATH}` }, 'ollama']] as const) {
      const { applied } = migratedElements(inputs);
      expect(applied, id).toEqual({ [id]: REJECTED });
      const text = createdNotice('/p/providers.json', 24, applied);
      for (const line of text.split('\n')) expect(line).not.toMatch(RAW_CONTROL);
      expect(text).not.toContain('52;c;QUFB');
    }
  });
  it('created, nothing applied: one sentence', () => {
    expect(createdNotice('/p/providers.json', 24, {})).toBe('Codeep 4 created /p/providers.json with the 24 built-in providers.');
  });
  it('created, every setting applied: the origin of each, in the order openai, custom, ollama', () => {
    expect(createdNotice('/p/providers.json', 24, { ollama: 'http://o.example:11434/v1', openai: 'https://proxy.example:8443/v1', custom: 'http://c.example:8000/v1' }))
      .toBe(`Codeep 4 created /p/providers.json with the 24 built-in providers; from your Codeep 3 settings: OPENAI_BASE_URL \u2192 openai (https://proxy.example:8443), customBaseUrl \u2192 custom (http://c.example:8000), ollamaUrl \u2192 ollama (http://o.example:11434).`);
  });
  it('unwritten: says the file was not created, why, and that this session uses the providers it would hold', () => {
    expect(unwrittenNotice('/ro/providers.json', 'could not create the folder (EACCES)', { openai: 'https://proxy.example/v1' }))
      .toBe(`Codeep could not create /ro/providers.json (could not create the folder (EACCES)); this session uses the providers it would hold (OPENAI_BASE_URL \u2192 openai (https://proxy.example)).`);
  });
  it('a path with control or bidi characters is shown through safeText', () => {
    const text = createdNotice('/p/\u001b]52;c;AAAA\u0007\u202eproviders.json', 24, {});
    expect(text).not.toMatch(/[\u0000-\u001f\u007f\u202e]/);
  });
  it('failureReason: the step and the system code of the library message, never more than one clause', () => {
    expect(failureReason({ ok: false, code: 'io', message: 'Could not create the folder (EACCES); nothing was changed in the file.' })).toBe('could not create the folder (EACCES)');
    expect(failureReason({ ok: false, code: 'exclusive-unsupported', message: 'This file system cannot create the providers file safely (hard links are not supported: EPERM); nothing was written.' }))
      .toBe('this file system cannot create the providers file safely (hard links are not supported: EPERM)');
    expect(failureReason({ ok: false, code: 'io', message: '' })).toBe('io');
  });
  it('appliedParts names each setting with its own id', () => {
    for (const id of MIGRATED_IDS) {
      const { parts } = appliedParts({ [id]: 'http://x.example:1/v1' });
      expect(parts).toEqual([`${settingOf(id)} \u2192 ${id} (http://x.example:1)`]);
    }
  });
});

describe('migrationApprovals (decision O5)', () => {
  it('approves OPENAI_API_KEY for the origin of an applied OPENAI_BASE_URL that is not the template origin, and nothing else', () => {
    expect(migrationApprovals({ openai: 'https://proxy.example:8443/v1' })).toEqual([{ id: 'openai', origin: 'https://proxy.example:8443', variable: 'OPENAI_API_KEY' }]);
    expect(migrationApprovals({ openai: 'https://api.openai.com/v2' })).toEqual([]);
    expect(migrationApprovals({ openai: REJECTED })).toEqual([]);
    expect(migrationApprovals({ custom: 'http://c.example:8000/v1', ollama: 'http://o.example:11434/v1' })).toEqual([]);
    expect(migrationApprovals({})).toEqual([]);
  });
  it('the origin is the origin of the address the file holds (the key and the variable go where the request goes)', () => {
    const { applied } = migratedElements({ openaiBaseUrl: 'http://LocalHost:4000/v1/' });
    const [triple] = migrationApprovals(applied);
    expect(triple.origin).toBe(originOf(chatOf({ openaiBaseUrl: 'http://LocalHost:4000/v1/' }, 'openai')));
  });
});

describe('the record (migratedAddresses)', () => {
  it('isMigratedAddresses wants an object with `at`; recordedAddress reads strings only', () => {
    expect(isMigratedAddresses({ at: '2026-11-12T00:00:00.000Z' })).toBe(true);
    expect(isMigratedAddresses({ openai: 'https://p.example/v1' })).toBe(false);
    expect(isMigratedAddresses(null)).toBe(false);
    expect(isMigratedAddresses('x')).toBe(false);
    expect(isMigratedAddresses([])).toBe(false);
    const record = { at: 'x', openai: 'https://p.example/v1', custom: REJECTED, ollama: 42 } as unknown as Parameters<typeof recordedAddress>[0];
    expect(recordedAddress(record, 'openai')).toBe('https://p.example/v1');
    expect(recordedAddress(record, 'custom')).toBe(REJECTED);
    expect(recordedAddress(record, 'ollama')).toBeUndefined();
  });
});

// ---------------------------------------------------------------- wouldApply (the no-record adoption of 3.6a F4) is the migration's own rule (verification VA-1)
type Id = 'openai' | 'custom' | 'ollama';
const IDS: Id[] = ['openai', 'custom', 'ollama'];
// ---------------------------------------------------------------- generator (deterministic xorshift)
let seed = 0x2545f491;
function rnd(): number { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed / 4294967296; }
const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)];
const SCHEMES = ['http://', 'https://', 'https://', 'http://', 'HTTP://', 'HTTPS://', 'Https://', 'ftp://', '', 'http:/', 'https:///', 'http:', '//', 'javascript:'];
const USERINFO = ['', '', '', '', 'user@', 'user:pw@', '@', 'api.openai.com@', ':@'];
const HOSTS = ['api.openai.com', 'proxy.example', 'PROXY.Example', 'localhost', '127.0.0.1', '[::1]', '[2001:DB8::1]', '10.0.0.5', 'xn--pi-uka.example', '\u00c4PI.example',
  'evil.example', 'api.openai.com.', 'under_score.example', 'a', '', '0x7f.1', '127.1', 'localhost:11434', 'gpu box.example', 'pro\nxy.example', 'pro\txy.example', 'h\u0000.example'];
const PORTS = ['', '', '', ':80', ':443', ':8080', ':8000', ':11434', ':0', ':65535', ':65536', ':abc', ':', ':08080'];
const PATHS = ['', '', '/', '/v1', '/v1/', '/v1//', '//', '/v1?x=1', '/v1#f', '?q', '#', '/a b', '/v1;id', '/\u001b[2J', '/\u0007', '/%20', '/v1\\@evil.example', '\\v1',
  '/v1/chat/completions', '/openai/deployments/x', '/v1/../v2', '/./v1', '/v1%2F..', '/\u00e9', '/v1\u0085', '/v1\u2028'];
const WRAP = ['', '', '', '', ' ', '  ', '\t', '\n', '\r\n', '\u00a0', '\u200b', '\u3000'];
const genUrl = (): string => pick(WRAP) + pick(SCHEMES) + pick(USERINFO) + pick(HOSTS) + pick(PORTS) + pick(PATHS) + pick(WRAP);
const SPECIAL_STRINGS: string[] = ['', ' ', '   ', '/', '//', 'not an address', 'x'.repeat(5000), `https://${'a'.repeat(4080)}.example/v1`, `https://${'a'.repeat(5000)}.example/v1`,
  'https://api.openai.com/v1', 'https://api.openai.com/v1/', 'https://api.openai.com/v1///', ' https://api.openai.com/v1 ', 'https://api.openai.com', 'https://api.openai.com:443/v1',
  'http://localhost:8000/v1', 'http://localhost:8000/v1/', 'http://localhost:8000', 'http://localhost:11434', 'http://localhost:11434/', 'http://localhost:11434/v1', 'http://localhost:11434/v1/',
  'HTTPS://api.openai.com/v1', 'https://API.OPENAI.COM/v1', 'https://p.example/v1?api-version=1', 'https://p.example/v1#x', 'https://u:p@p.example/v1', 'https://[::1]:8443/v1',
  'http://127.0.0.1:9000/v1', 'HTTP://127.0.0.1:9000/v1', 'https://p.example/v1\u001b]52;c;QUFB\u0007', 'https://p.example/v1\u0000', 'https://p.example/v1 ', 'https://p.example\\v1'];
const NON_STRINGS: unknown[] = [undefined, null, 0, 1, -1, true, false, {}, [], ['https://evil.example/v1'], { url: 'https://evil.example/v1' }, NaN];

function genValue(nonStrings: boolean): unknown {
  const r = rnd();
  if (r < 0.12) return pick(SPECIAL_STRINGS);
  if (nonStrings && r < 0.2) return pick(NON_STRINGS);
  if (r < 0.25) return undefined;
  return genUrl();
}

// ---------------------------------------------------------------- the v3.14.0 oracle (resolveBaseUrl, c383ec6 src/config/index.ts:1083-1099, verbatim in substance)
const templateChat = (id: Id): string => {
  const el = templateElement(id) as { protocols: Array<{ protocol: string; baseUrl: string }> };
  return el.protocols.find((p) => p.protocol === 'openai-chat')!.baseUrl;
};
/** What 3.x resolved, or 'throws' (a truthy non-string setting: `.trim`/`.replace` is not a function, every request failed). */
function v3Base(id: Id, inputs: MigrationInputs): string | 'throws' {
  const fallback = templateChat(id);
  try {
    if (id === 'ollama') {
      const u = ((inputs.ollamaUrl as string) || 'http://localhost:11434').replace(/\/+$/, '');
      return `${u}/v1`;
    }
    if (id === 'custom') {
      const u = ((inputs.customBaseUrl as string) || '').trim().replace(/\/+$/, '');
      return u || fallback;
    }
    const env = ((inputs.openaiBaseUrl as string) || '').trim().replace(/\/+$/, '');
    return env || fallback;
  } catch {
    return 'throws';
  }
}
/** The origin the 3.x request went to: fetch(`${base}/chat/completions`) (undici: WHATWG URL, credentials refused, http(s) only). */
function v3SentOrigin(base: string | 'throws'): string | null {
  if (base === 'throws') return null;
  try {
    const u = new URL(`${base}/chat/completions`);
    if (u.username !== '' || u.password !== '') return null;
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** The no-record branch of adoptionOverrides, as config/index.ts computes it (without the configuration). */
function ruleOrigin(id: Id, inputs: MigrationInputs): string | null {
  const now = wouldApply(id, inputs);
  if (now === REJECTED) return null;
  return adoptionOriginOf(id, { chatAddress: now });
}


describe('wouldApply is migratedElements(..).applied for one id, and never adopts where 3.x did not send (verification VA-1, generated inputs)', () => {
  it('1,500 generated input triples + the specials crossed, for the three ids', () => {
    const cases: MigrationInputs[] = [];
    for (let i = 0; i < 1500; i++) {
      cases.push({ openaiBaseUrl: rnd() < 0.15 ? undefined : (genValue(false) as string | undefined), customBaseUrl: genValue(true), ollamaUrl: genValue(true) });
    }
    for (const v of [...SPECIAL_STRINGS, ...NON_STRINGS]) cases.push({ openaiBaseUrl: typeof v === 'string' || v === undefined ? v : undefined, customBaseUrl: v, ollamaUrl: v });
    const parity: string[] = [];
    const elsewhere: string[] = [];
    let checked = 0;
    for (const inputs of cases) {
      const all = migratedElements(inputs);
      for (const id of IDS) {
        checked++;
        const w = wouldApply(id, inputs);
        if (w !== all.applied[id]) parity.push(`${id} ${JSON.stringify(inputs)}: wouldApply=${String(w)} migrated=${String(all.applied[id])}`);
        const adopted = ruleOrigin(id, inputs);
        const base3 = v3Base(id, inputs);
        // a truthy non-string setting made 3.x throw on every request (VA-N1, accepted: the template on the user's own machine); otherwise never another origin than 3.x's
        if (adopted !== null && base3 !== 'throws' && adopted !== v3SentOrigin(base3)) elsewhere.push(`${id} ${JSON.stringify(inputs)}: adopted ${adopted}, 3.x sent to ${String(v3SentOrigin(base3))}`);
      }
    }
    expect(checked).toBeGreaterThan(4500);
    expect(parity.slice(0, 5)).toEqual([]);
    expect(elsewhere.slice(0, 5)).toEqual([]);
  }, 120_000);
});
