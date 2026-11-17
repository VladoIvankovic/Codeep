/**
 * The negative controls of keysAllowlist.ts, written WITH its entries (lessons of 3.3a T-1, 3.3b R3b-4 and 3.3e): synthetic live cases that the allowances must NOT accept, so a
 * predicate cannot be widened unnoticed. An allowance accepts a difference only when the WHOLE live case equals what the model predicts, so each control is a case that is nearly right:
 * the right change plus one extra changed cell, a value that differs from the prediction by one key, the right cells for another kind of case, a request that goes to the wrong
 * origin, carries another key or two auth headers. The real recordings (keys.json, keysDown.json) supply the OLD cells; the live cells are made up here.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALLOWANCES, causeOfCase, causeOfValue, classify, expectedCells, familyOf, noKeyText, setKeychain } from './keysAllowlist';
import { canonicalJson, differences, specOf } from './keys';
import type { CellDifference, Cells } from './keys';

const here = dirname(fileURLToPath(import.meta.url));
interface Corpus { shapes: Cells[]; cases: Record<string, number> }
const UP = JSON.parse(readFileSync(join(here, 'keys.json'), 'utf8')) as Corpus;
const DOWN = JSON.parse(readFileSync(join(here, 'keysDown.json'), 'utf8')) as Corpus;
const K = (kind: string, provider: string, state: string, env: string, over: string, extra = ''): string => JSON.stringify([kind, provider, state, env, over, extra]);
const oldOf = (corpus: Corpus, key: string): Cells => corpus.shapes[corpus.cases[key]];
const round = (cells: Cells): Cells => JSON.parse(canonicalJson(cells)) as Cells;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** The differences between the recorded cells of `key` and `live`, and the verdicts of classify for each (live in the map under the key). */
function verdicts(corpus: Corpus, key: string, live: Cells): { diffs: CellDifference[]; ids: (string | null)[] } {
  const diffs = differences(key, oldOf(corpus, key), round(live));
  const map = new Map<string, Cells>([[key, round(live)]]);
  return { diffs, ids: diffs.map((d) => classify(d, map)) };
}
/** What the model predicts for the case, given a candidate live (the branches that copy the live requests/auth need it). */
function predicted(corpus: Corpus, key: string, candidate: Cells = {}): Cells {
  const spec = specOf(key);
  const next = expectedCells({ spec, oldCells: oldOf(corpus, key), newCells: round(candidate) });
  if (next === null) throw new Error(`the model does not cover ${key}`);
  return round(next);
}

describe('the list', () => {
  it('has the six entries of step 3.4, once each, each with a reason and the providers and pairs it must hit', () => {
    expect(ALLOWANCES.map((a) => a.id)).toEqual(['10-env-not-approved', '10-env-first', '16-bound-to-origin', '1-no-address-no-key', '7-adoption-order', '6-bound-records']);
    for (const a of ALLOWANCES) {
      expect(a.reason.length, a.id).toBeGreaterThan(60);
      expect(a.mustHitProviders.length, a.id).toBeGreaterThan(0);
      expect(a.mustHitPairs.length, a.id).toBeGreaterThan(0);
    }
  });
});

describe('the exact prediction is accepted, by one entry per difference, and nothing near it is', () => {
  const KEY = K('load', 'z.ai', 'kc', 'zhipu', 'none');

  it('accepts the prediction (z.ai, keychain key, only ZHIPUAI_API_KEY set): the env value, the bound records', () => {
    const live = predicted(UP, KEY);
    const { ids } = verdicts(UP, KEY, live);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((id) => id !== null)).toBe(true);
    expect(new Set(ids)).toEqual(new Set(['10-env-first', '6-bound-records']));
    expect((live.cache as Record<string, string>)['z.ai']).toBe('env-ZHIPUAI_API_KEY');
  });

  it('refuses the prediction plus ONE extra changed cell: another provider\'s key, a stray index entry, the secured flag', () => {
    const base = predicted(UP, KEY);
    const extras: Cells[] = [
      { ...base, cache: { ...(base.cache as object), openai: 'env-OPENAI_API_KEY' } },
      { ...base, left: { ...(base.left as object), index: ['z.ai', 'openai'] } },
      { ...base, left: { ...(base.left as object), secured: false } },
      { ...base, ended: 'throw: x' },
    ];
    for (const live of extras) expect(verdicts(UP, KEY, live).ids.every((id) => id === null), JSON.stringify(live).slice(0, 80)).toBe(true);
  });

  it('refuses a value that differs from the prediction by one key: the wrong variable, the stored key instead of the environment, a bound record for another origin', () => {
    const base = predicted(UP, KEY);
    const cache = (v: string): Cells => ({ ...base, cache: { 'z.ai': v } });
    for (const live of [cache('env-ZAI_API_KEY'), cache('kc-z.ai'), cache(''), { ...base, left: { ...(base.left as object), indexBound: ['z.ai@https://elsewhere.example.test'] } }]) {
      expect(verdicts(UP, KEY, live).ids.every((id) => id === null), JSON.stringify(live).slice(0, 80)).toBe(true);
    }
  });

  it('refuses the right cells for the wrong kind of case: the same live cells under `one`, `list` or `stored`', () => {
    const live = predicted(UP, KEY);
    for (const kind of ['one', 'list', 'stored', 'clear']) {
      const other = K(kind, 'z.ai', 'kc', 'zhipu', 'none');
      const d = differences(other, oldOf(UP, other), round(live));
      const map = new Map<string, Cells>([[other, round(live)]]);
      expect(d.every((x) => classify(x, map) === null), kind).toBe(true);
    }
  });

  it('refuses the right cells for the wrong provider: z.ai\'s prediction handed to openai\'s case', () => {
    const other = K('load', 'openai', 'kc', 'zhipu', 'none');
    const live = predicted(UP, KEY);
    const d = differences(other, oldOf(UP, other), round(live));
    expect(d.length).toBeGreaterThan(0);
    const map = new Map<string, Cells>([[other, round(live)]]);
    expect(d.every((x) => classify(x, map) === null)).toBe(true);
  });

  it('a difference that is only a marker (an empty container becoming present) claims nothing when the rest of the case is not the prediction', () => {
    const key = K('load', 'openai', 'kc', 'none', 'none');
    const base = predicted(UP, key);
    const live = { ...base, cache: {}, left: base.left } as Cells; // the key vanished: not what the model says
    const { diffs, ids } = verdicts(UP, key, live);
    expect(diffs.some((d) => d.field === 'cache' || d.field.startsWith('cache'))).toBe(true);
    expect(ids.filter((id, i) => familyOf(diffs[i].field) === 'key' && id !== null)).toEqual([]);
    // and the cause reader does not turn an unrelated provider's case into an entry of its own
    expect(causeOfCase({ spec: specOf(key), oldCells: oldOf(UP, key), newCells: round(live) })).not.toBe('10-env-first');
  });
});

describe('the refusal of a request with no key says which variable is set and not approved (step 3.5a N4)', () => {
  // written out, NOT computed: the corpus keeps the first 160 characters of the message after `throw: `
  const SENTENCE = 'throw: OPENAI_API_KEY is set but is not approved for http://proxy.example.test. Approve it with `codeep keys approve openai http://proxy.example.test OPENAI_API_KEY`, ';
  const KEY = K('req', 'openai', 'none', 'own', 'oai', 'chat|openai');
  const withEnded = (text: string): Cells => ({ ...predicted(UP, KEY), ended: text });

  // Re-pinned in step 3.6a O5: this case (openai, OPENAI_API_KEY set, no stored key, OPENAI_BASE_URL at a proxy) is MIGRATED, and the migration approves the variable for the proxy,
  // so the request goes out with it exactly as 3.14.0 sent it: no sentence. The sentence stays for the same address when nothing approved it (a file changed later).
  it('the model predicts what 3.14.0 did for exactly this case (migrated: the variable is approved at the proxy), and the sentence only without that approval', () => {
    expect(predicted(UP, KEY)).toEqual(round(oldOf(UP, KEY)));
    expect(noKeyText('openai', 'http://proxy.example.test', { OPENAI_API_KEY: 'x' })).toBe(SENTENCE);
    expect(noKeyText('openai', 'http://proxy.example.test', { OPENAI_API_KEY: 'x' }, 'oai')).toBe('throw: API key not configured');
  });

  it('the live case equal to the recording has no difference at all; the sentence of 3.4 is refused for it now', () => {
    expect(verdicts(UP, KEY, oldOf(UP, KEY)).diffs).toEqual([]);
    const { ids } = verdicts(UP, KEY, withEnded(SENTENCE));
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.some((id) => id === null)).toBe(true);
  });

  it('refuses the same sentence for another variable, another address, another provider, another command, or cut shorter', () => {
    const wrong = [
      SENTENCE.replace(/OPENAI_API_KEY/g, 'ANTHROPIC_API_KEY'),
      SENTENCE.replace(/proxy\.example\.test/g, 'other.example.test'),
      SENTENCE.replace(/openai/g, 'deepseek'),
      SENTENCE.replace('codeep keys approve', 'codeep keys revoke'),
      SENTENCE.replace('is set but is not approved', 'is not set'),
      SENTENCE.slice(0, 120),
      `${SENTENCE}x`,
      'throw: A key is stored for openai at https://api.openai.com, not for http://proxy.example.test. Run /login to store one for this address.',
    ];
    for (const text of wrong) expect(verdicts(UP, KEY, withEnded(text)).ids.some((id) => id === null), text.slice(0, 70)).toBe(true);
  });

  it('a case with no variable set keeps the plain sentence, and the new sentence is refused there', () => {
    // (such a case does not differ from the recording at all, so the model is asked directly)
    expect(noKeyText('openai', 'http://proxy.example.test', {})).toBe('throw: API key not configured');
    // a variable of ANOTHER provider (foreign) names nothing for openai at its own address: the key is found there, no refusal at all
    expect(noKeyText('openai', 'http://proxy.example.test', { ANTHROPIC_API_KEY: 'x' })).toBe('throw: API key not configured');
    expect(noKeyText('openai', 'http://proxy.example.test', { OPENAI_API_KEY: '' })).toBe('throw: API key not configured');
    expect(noKeyText('openai', null, { OPENAI_API_KEY: 'x' })).toBe('throw: API key not configured');
    // the approved case is not an "unapproved" one: openai at its own address
    expect(noKeyText('openai', 'https://api.openai.com', { OPENAI_API_KEY: 'x' })).toBe('throw: API key not configured');
  });
});

describe('causeOfValue and familyOf read the values, not the entry', () => {
  const spec = { provider: 'openai' };
  it('tells an environment value that went away from one that arrived, and a stored key that changed from one that vanished', () => {
    expect(causeOfValue(spec, 'env-OPENAI_API_KEY', '<absent>')).toBe('10-env-not-approved');
    expect(causeOfValue(spec, 'Bearer env-OPENAI_API_KEY', '<absent>')).toBe('10-env-not-approved');
    expect(causeOfValue(spec, 'kc-openai', 'env-OPENAI_API_KEY')).toBe('10-env-first');
    expect(causeOfValue(spec, 'map-openai', 'kc-openai')).toBe('7-adoption-order');
    expect(causeOfValue(spec, 'kc-openai', '')).toBe('16-bound-to-origin');
    expect(causeOfValue({ provider: 'constructor' }, 'kc-constructor', '<absent>')).toBe('1-no-address-no-key');
    expect(causeOfValue(spec, '{}', '<absent>')).toBeNull();
    expect(causeOfValue(spec, 'ok', 'throw: x')).toBeNull();
  });
  it('puts a field in the family the allowances judge it by', () => {
    for (const f of ['cache.openai', 'others.z.ai', 'get', 'ret', 'restarted.key', 'before.auth.authorization', 'requests[0].auth.authorization', 'ended', 'is', 'isAsync']) expect(familyOf(f), f).toBe('key');
    for (const f of ['left.indexBound[0]', 'left.secured']) expect(familyOf(f), f).toBe('left');
    expect(familyOf('configured[0]')).toBe('configured');
    expect(familyOf('mystery.field')).toBe('other');
  });
});

describe('the branches that copy the live request or header (keychain down): the least constrained predicates', () => {
  beforeAll(() => setKeychain('down'));
  afterAll(() => setKeychain('up'));
  const REQ = K('req', 'z.ai', 'map', 'none', 'none', 'chat|openai');
  const URL_OK = 'https://api.z.ai/api/coding/paas/v4/chat/completions';
  const request = (over: Record<string, unknown> = {}) => ({ via: 'fetch', url: URL_OK, auth: { authorization: 'Bearer map-z.ai' }, ...over });
  const live = (requests: unknown[], extra: Cells = {}): Cells => ({ ended: 'ok', rate: 1, requests, ret: '<none>', ...extra });
  const accepted = (cells: Cells): boolean => verdicts(DOWN, REQ, cells).ids.length > 0 && verdicts(DOWN, REQ, cells).ids.every((id) => id !== null);
  const refused = (cells: Cells): boolean => verdicts(DOWN, REQ, cells).ids.every((id) => id === null);

  it('a key the old code did not find is now sent: to the entry\'s own origin, with exactly that key in one auth header', () => {
    expect(oldOf(DOWN, REQ).ended).toBe('throw: API key not configured');
    expect(accepted(live([request()]))).toBe(true);
  });

  it('refuses a request to the wrong origin, with another key, with two auth headers, with an extra header field, or a second request that is wrong', () => {
    expect(refused(live([request({ url: 'https://evil.example/v1/chat/completions' })]))).toBe(true);
    expect(refused(live([request({ url: 'https://api.z.ai.evil.example/api/chat/completions' })]))).toBe(true);
    expect(refused(live([request({ auth: { authorization: 'Bearer map-other' } })]))).toBe(true);
    expect(refused(live([request({ auth: { authorization: 'Bearer map-z.ai', 'x-api-key': 'map-z.ai' } })]))).toBe(true);
    expect(refused(live([request({ auth: { cookie: 'map-z.ai' } })]))).toBe(true);
    expect(refused(live([request({ auth: {} })]))).toBe(true);
    expect(refused(live([request(), request({ auth: { authorization: 'Bearer map-other' } })]))).toBe(true);
    expect(refused(live([]))).toBe(true);
    expect(refused(live([request()], { ended: 'throw: boom' }))).toBe(true);
    expect(refused(live([request()], { rate: 2 }))).toBe(true);
  });

  it('the snapshot of a key the old code did not find: Bearer or bare key in one header; nothing else, except Ollama which sends none', () => {
    const target = K('target', 'z.ai', 'map', 'none', 'none', 'openai');
    const ret = (key: string, auth: Record<string, string>): Cells => ({ ret: { key, auth } });
    const ok = (cells: Cells): boolean => { const v = verdicts(DOWN, target, cells); return v.ids.length > 0 && v.ids.every((id) => id !== null); };
    const no = (cells: Cells): boolean => verdicts(DOWN, target, cells).ids.every((id) => id === null);
    expect(ok(ret('map-z.ai', { authorization: 'Bearer map-z.ai' }))).toBe(true);
    expect(no(ret('map-z.ai', {}))).toBe(true); // z.ai sends a header; Ollama is the one that does not
    expect(no(ret('map-z.ai', { authorization: 'Bearer map-other' }))).toBe(true);
    expect(no(ret('map-z.ai', { authorization: 'Bearer map-z.ai', 'x-api-key': 'map-z.ai' }))).toBe(true);
    expect(no(ret('map-other', { authorization: 'Bearer map-other' }))).toBe(true);
    const ollama = K('target', 'ollama', 'map', 'none', 'none', 'openai');
    const v = verdicts(DOWN, ollama, ret('map-ollama', {}));
    expect(v.ids.length).toBeGreaterThan(0);
    expect(v.ids.every((id) => id !== null)).toBe(true);
    const bad = verdicts(DOWN, ollama, ret('map-ollama', { authorization: 'Bearer map-ollama' }));
    expect(bad.ids.every((id) => id === null)).toBe(true);
  });

  it('a switch whose key appears where the old code had none: the header must carry exactly that key', () => {
    const key = K('switch', 'openai', 'map', 'none', 'none', 'none>oai');
    const base = predicted(DOWN, key, { before: { key: 'map-openai', auth: { authorization: 'Bearer map-openai' } } });
    const bad = clone(base);
    (bad.before as { auth: Record<string, string> }).auth = { authorization: 'Bearer map-other' };
    expect(verdicts(DOWN, key, base).ids.every((id) => id !== null)).toBe(true);
    expect(verdicts(DOWN, key, bad).ids.every((id) => id === null)).toBe(true);
  });
});
