/**
 * The differences between the recorded address corpus (the 3.14.0 callers) and the live callers that are INTENDED. Each entry says, for the
 * cases it is about, what the NEW cells of the case must be as a function of the OLD cells: the whole case, not a field. A difference is
 * accepted only when the live cells equal that expectation exactly, so an entry cannot excuse an extra change next to the one it names
 * (a second auth header, a changed body, a request that should not have vanished), and it accepts nothing outside its predicate.
 *
 * Rules the address test enforces: a difference that no entry accepts fails; a difference that two entries accept fails; an entry that
 * accepts nothing fails; every provider and every (provider|path) pair an entry lists must really occur among the differences it accepts
 * (so a caller that still builds its headers by hand cannot hide behind another path of the same provider). addressAllowlist.test.ts
 * holds the negative controls, written WITH each entry: synthetic cases that must NOT be accepted, so a predicate cannot be widened
 * unnoticed (lesson of 3.3a T-1 and 3.3b R3b-4). Every provider and value a predicate names is written out here, not read from a template.
 *
 * Step 3.3e. Entries:
 *   4-no-stand-in-key      SCHEMA 21 #12 (spec E4)  `none` (Ollama) sends no auth header whatever key is stored; `bearer-optional` (custom) sends none
 *                          without a key; the literal key `ollama` that 3.x put into a Bearer header no longer exists
 *   5-zai-anthropic-bearer SCHEMA 21 #4  (spec E5)  Z.AI on its Anthropic protocol sends `Authorization: Bearer <key>` instead of `x-api-key: <key>`
 *   6-openrouter-attribution  SCHEMA 21 #18 proposed (spec E6)  the two OpenRouter attribution headers belong to the entry, so they ride on every
 *                          request of that protocol; the planner, the text-tool turn and the key check had none
 *   7-keyless-refused      spec E7  an entry that needs a key and has none is refused before the request (the agent turns and the key check sent
 *                          `Authorization: Bearer ` or an empty `x-api-key`)
 *   7-unsendable-refused   spec E7  a key the header builder cannot send (U+200B, a control character) is refused with the sentence chat() always
 *                          used, before the request (the agent turns and the planner sent it, a real fetch then threw on it)
 *   3-no-entry-no-headers  spec E3/H3  a target the provider cannot serve (unknown provider, a protocol it does not offer) has no headers: such a
 *                          request is refused for its address before any header is built; only the snapshot shows it
 *   8-none-no-refusal      spec K8 (the debt A-3 of the 3.3e review, step 3.3f)  chat() and the key check no longer refuse a stored/candidate key for an entry that sends no key
 *                          (`auth: none`, Ollama): the request goes without the auth header, like the planner's and the agent turns' always did. `bearer-optional`
 *                          (custom) sends a key when there is one and keeps refusing
 *   15-prototype-address   SCHEMA 21 #15 (spec E11)  a provider named like a member of Object.prototype is an UNKNOWN provider now: 3.14.0 threw
 *                          "Cannot read properties of undefined" in the address and header lookups
 */
import { canonicalJson, keyOf } from './address';
import type { CellDifference } from './address';

export type Cells = Record<string, unknown>;

export interface Allowance {
  id: string;
  /** SCHEMA 21 number, or a note when there is none. */
  schema: string;
  reason: string;
  accepts: (d: CellDifference, live: ReadonlyMap<string, Cells>) => boolean;
  /** Providers that must occur among the accepted differences. */
  mustHitProviders: readonly string[];
  /** `provider|path` pairs that must occur (the path of a `req` case is the first word of its scenario; `target` and `base` are their own paths). */
  mustHitPairs: readonly string[];
  /** The path of the case a difference belongs to. */
  pathOf: (d: CellDifference) => string;
}

export const pathOfCase = (d: CellDifference): string => (d.spec.kind === 'req' ? d.spec.scenario.split('|')[0] : d.spec.kind);

/** Every name an object has from Object.prototype. */
export const PROTOTYPE_NAMES: ReadonlySet<string> = new Set(Object.getOwnPropertyNames(Object.prototype));
export const UNKNOWN_PROVIDER = 'no-such-provider';

/** The 24 providers, written out. */
export const CATALOGUE: readonly string[] = [
  'z.ai', 'z.ai-api', 'z.ai-cn', 'z.ai-cn-api', 'minimax', 'minimax-api', 'minimax-cn', 'deepseek', 'kimi', 'kimi-api', 'kimi-cn', 'grok',
  'qwen', 'qwen-api', 'qwen-token-plan', 'qwen-cn', 'qwen-cn-api', 'modelscope', 'openai', 'anthropic', 'google', 'openrouter', 'ollama', 'custom',
];
/** The providers with an entry for the stored protocol `anthropic` (the others have a chat entry only, and `anthropic` has no chat entry), written out. */
export const OFFERS_ANTHROPIC: readonly string[] = ['anthropic', 'deepseek', 'minimax', 'minimax-cn', 'z.ai', 'z.ai-cn'];
/** Whether the provider has an entry for the stored protocol (the CLI implements the chat and the Anthropic protocols only). */
export function hasEntry(provider: string, stored: string): boolean {
  if (!CATALOGUE.includes(provider)) return false;
  if (stored === 'anthropic') return OFFERS_ANTHROPIC.includes(provider);
  if (stored === 'openai') return provider !== 'anthropic';
  return false;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const same = (a: unknown, b: unknown): boolean => canonicalJson(a as Cells) === canonicalJson(b as Cells);

interface Parts { path: string; stored: string; key: string }
export function partsOf(d: Pick<CellDifference, 'spec'>): Parts | null {
  const { kind, scenario } = d.spec;
  const at = scenario.split('|');
  if (kind === 'req') return { path: at[0], stored: at[1], key: at[2] };
  if (kind === 'target') return { path: 'target', stored: at[0], key: at[1] };
  return null;
}

/** The providers whose file starts on the Anthropic protocol (their first entry), written out: the key check goes over the protocol a provider starts on. */
const STARTS_ON_ANTHROPIC: readonly string[] = ['anthropic', 'minimax', 'minimax-cn'];
/** The stored protocol a case really runs on: the key check ignores the stored one and takes the start protocol of the provider. */
function storedOf(d: Pick<CellDifference, 'spec'>, p: Parts): string {
  return p.path === 'validate' ? (STARTS_ON_ANTHROPIC.includes(d.spec.provider) ? 'anthropic' : 'openai') : p.stored;
}

const SENDABLE_KEYS = ['keyed', 'latin', 'nbsp'];
const REFUSED_KEYS = ['zwsp', 'ctrl'];
/** The sentence of a key the header builder had to leave out (requestTarget.ts assertAuthHeaderSent). */
export const UNSENDABLE_TEXT = 'This API key cannot be used: it holds a character that cannot be sent in an HTTP header. Re-copy it and run /login to set it again.';

/** A copy of the cells with `edit` applied to every header map: the requests' headers of a `req` case, the `auth` projection of a `target` case. */
function onHeaders(cells: Cells, kind: string, edit: (headers: Record<string, string>) => void): Cells {
  const next = clone(cells);
  if (kind === 'target') {
    if (isRecord(next.ret) && isRecord(next.ret.auth)) edit(next.ret.auth as Record<string, string>);
  } else if (Array.isArray(next.requests)) {
    for (const r of next.requests) if (isRecord(r) && isRecord(r.headers)) edit(r.headers as Record<string, string>);
  }
  return next;
}
const requestCount = (cells: Cells): number => (Array.isArray(cells.requests) ? cells.requests.length : 0);
const hasAuth = (cells: Cells, kind: string): boolean => {
  if (kind === 'target') return isRecord(cells.ret) && isRecord(cells.ret.auth) && Object.keys(cells.ret.auth).length > 0;
  return Array.isArray(cells.requests) && cells.requests.some((r) => isRecord(r) && isRecord(r.headers) && ('authorization' in r.headers || 'x-api-key' in r.headers));
};

// ---- the expectations: new cells as a function of the old cells (null: the entry does not apply to this case)

export function expectNoStandInKey(d: CellDifference): Cells | null {
  const p = partsOf(d);
  if (p === null || PROTOTYPE_NAMES.has(d.spec.provider) || !hasEntry(d.spec.provider, storedOf(d, p))) return null;
  const applies = d.spec.provider === 'ollama' || (d.spec.provider === 'custom' && p.key === 'none');
  if (!applies || !hasAuth(d.oldCells, d.spec.kind)) return null;
  const next = onHeaders(d.oldCells, d.spec.kind, (h) => { delete h.authorization; });
  // the literal that stood in for the key is gone from the snapshot; a stored key stays on it (it is only not SENT to `none`)
  if (d.spec.kind === 'target' && isRecord(next.ret) && next.ret.key === 'ollama') next.ret.key = '<empty>';
  return next;
}

export function expectZaiAnthropicBearer(d: CellDifference): Cells | null {
  const p = partsOf(d);
  if (p === null || !['z.ai', 'z.ai-cn'].includes(d.spec.provider) || storedOf(d, p) !== 'anthropic' || !SENDABLE_KEYS.includes(p.key)) return null;
  let touched = false;
  const next = onHeaders(d.oldCells, d.spec.kind, (h) => {
    const value = h['x-api-key'];
    if (typeof value === 'string') { touched = true; delete h['x-api-key']; h.authorization = `Bearer ${value}`; }
  });
  return touched ? next : null;
}

export function expectOpenRouterAttribution(d: CellDifference): Cells | null {
  const p = partsOf(d);
  if (p === null || d.spec.provider !== 'openrouter' || storedOf(d, p) !== 'openai' || !SENDABLE_KEYS.includes(p.key)) return null;
  if (!['planner', 'fallback', 'validate'].includes(p.path) || requestCount(d.oldCells) === 0) return null;
  let touched = false;
  const next = onHeaders(d.oldCells, 'req', (h) => {
    if (!('http-referer' in h) && !('x-title' in h)) touched = true;
    h['http-referer'] = 'https://codeep.dev';
    h['x-title'] = 'Codeep';
  });
  return touched ? next : null;
}

export function expectKeylessRefused(d: CellDifference): Cells | null {
  const p = partsOf(d);
  if (p === null || p.key !== 'none' || PROTOTYPE_NAMES.has(d.spec.provider) || ['ollama', 'custom'].includes(d.spec.provider)) return null;
  if (!hasEntry(d.spec.provider, storedOf(d, p))) return null; // no entry: 3-no-entry-no-headers
  if (p.path === 'target') return hasAuth(d.oldCells, 'target') ? onHeaders(d.oldCells, 'target', (h) => { delete h.authorization; delete h['x-api-key']; }) : null;
  if (!['agent', 'fallback', 'validate'].includes(p.path) || requestCount(d.oldCells) === 0) return null;
  const next = clone(d.oldCells);
  next.requests = [];
  if (p.path === 'validate') next.ret = { valid: false, error: 'API key not configured' };
  else next.ended = 'throw: API key not configured';
  return next;
}

export function expectUnsendableRefused(d: CellDifference): Cells | null {
  const p = partsOf(d);
  if (p === null || !REFUSED_KEYS.includes(p.key) || PROTOTYPE_NAMES.has(d.spec.provider) || d.spec.provider === 'ollama') return null;
  if (!hasEntry(d.spec.provider, storedOf(d, p))) return null;
  if (p.path === 'target') return hasAuth(d.oldCells, 'target') ? onHeaders(d.oldCells, 'target', (h) => { delete h.authorization; delete h['x-api-key']; }) : null;
  if (requestCount(d.oldCells) === 0) return null;
  const next = clone(d.oldCells);
  next.requests = [];
  switch (p.path) {
    case 'agent':
    case 'fallback': next.ended = `throw: ${UNSENDABLE_TEXT}`; return next;
    case 'planner': return next; // the planner turns every error into a one-task plan
    case 'chat':
    case 'validate':
      // U+200B is refused by describeUnsendableKey with its own sentence in 3.14.0 and now: those cases do not differ; the control character was sent
      if (p.key !== 'ctrl') return null;
      next.ended = `throw: ${UNSENDABLE_TEXT}`;
      if (p.path === 'validate') next.ret = '<none>'; // validateApiKey threw: nothing was returned
      return next;
    default: return null;
  }
}

export function expectNoEntryNoHeaders(d: CellDifference): Cells | null {
  const p = partsOf(d);
  if (p === null || d.spec.kind !== 'target' || PROTOTYPE_NAMES.has(d.spec.provider) || hasEntry(d.spec.provider, storedOf(d, p))) return null;
  if (!hasAuth(d.oldCells, 'target')) return null;
  const next = onHeaders(d.oldCells, 'target', (h) => { delete h.authorization; delete h['x-api-key']; });
  if (isRecord(next.ret) && next.ret.key === 'ollama') next.ret.key = '<empty>';
  return next;
}

/** The cells the unknown provider has in the same situation (the case with the same kind, scenario and model, for UNKNOWN_PROVIDER). */
function unknownBaseline(d: CellDifference, live: ReadonlyMap<string, Cells>): Cells | undefined {
  return live.get(JSON.stringify([d.spec.kind, UNKNOWN_PROVIDER, d.spec.model, 'unknown', d.spec.scenario]));
}

export function acceptsPrototype(d: CellDifference, live: ReadonlyMap<string, Cells>): boolean {
  if (!PROTOTYPE_NAMES.has(d.spec.provider)) return false;
  const threw = Object.values(d.oldCells).some((v) => typeof v === 'string' && v.startsWith('throw: Cannot read properties of undefined'));
  if (!threw) return false;
  const baseline = unknownBaseline(d, live);
  if (!baseline) return false;
  return JSON.stringify(baseline).split(UNKNOWN_PROVIDER).join(d.spec.provider) === JSON.stringify(d.newCells);
}

const exact = (expect: (d: CellDifference) => Cells | null) => (d: CellDifference): boolean => {
  const expected = expect(d);
  return expected !== null && same(expected, d.newCells);
};

// ---- 3.3f K8: no refusal of a key that is not sent

/** The key states `describeUnsendableKey` names (chat() and the key check refuse them first); `ctrl` is a header-builder matter that chat() never refused. */
const NAMED_UNSENDABLE_KEYS = ['zwsp', 'nbsp'];
const REFUSAL_PREFIX = 'throw: This API key cannot be used';

/**
 * Ollama (`auth: none`) with a key that has a character `describeUnsendableKey` names, on the two paths that refused it first (chat, the key check): the old
 * cell is the refusal with no request on the wire, the new cell equals that of the same case with NO key (the request goes without an auth header). The
 * baseline is the live cell of that sibling, so the entry can excuse nothing but "behaves as if there were no key".
 */
export function acceptsNoneNoRefusal(d: CellDifference, live: ReadonlyMap<string, Cells>): boolean {
  if (d.spec.kind !== 'req' || d.spec.provider !== 'ollama') return false;
  const [path, stored, key, override] = d.spec.scenario.split('|');
  if (!['chat', 'validate'].includes(path) || !NAMED_UNSENDABLE_KEYS.includes(key)) return false;
  const refused = Object.values(d.oldCells).some((v) => typeof v === 'string' && v.startsWith(REFUSAL_PREFIX)) && requestCount(d.oldCells) === 0;
  if (!refused) return false;
  const baseline = live.get(keyOf({ ...d.spec, scenario: [path, stored, 'none', override].join('|') }));
  return baseline !== undefined && same(baseline, d.newCells) && requestCount(d.newCells) > 0;
}

export const ALLOWANCES: readonly Allowance[] = [
  {
    id: '4-no-stand-in-key',
    schema: '21 #12 (spec E4)',
    reason: 'A provider that needs no key sends none: `none` (Ollama) has no auth header at all, also when a key is stored; `bearer-optional` (custom) sends Authorization only when a key exists. 3.x put the literal key `ollama` (or the empty candidate of a key check) into `Authorization: Bearer ...` so that a header was valid',
    accepts: exact(expectNoStandInKey),
    mustHitProviders: ['ollama', 'custom'],
    mustHitPairs: ['ollama|chat', 'ollama|agent', 'ollama|fallback', 'ollama|planner', 'ollama|validate', 'ollama|target', 'custom|chat', 'custom|agent', 'custom|fallback', 'custom|planner', 'custom|validate', 'custom|target'],
    pathOf: pathOfCase,
  },
  {
    id: '5-zai-anthropic-bearer',
    schema: '21 #4 (spec E5)',
    reason: 'The Z.AI templates say `auth: bearer` on their Anthropic protocol (SCHEMA 21 #4); 3.x sent `x-api-key`. On every path: the request carries `Authorization: Bearer <key>` and no `x-api-key` (the live check of P8 is the owner\'s, step 3.8; if it shows otherwise the fix is one line of the template)',
    accepts: exact(expectZaiAnthropicBearer),
    mustHitProviders: ['z.ai', 'z.ai-cn'],
    mustHitPairs: ['z.ai|chat', 'z.ai|agent', 'z.ai|fallback', 'z.ai|planner', 'z.ai|target', 'z.ai-cn|chat', 'z.ai-cn|agent', 'z.ai-cn|fallback', 'z.ai-cn|planner', 'z.ai-cn|target'],
    pathOf: pathOfCase,
  },
  {
    id: '6-openrouter-attribution',
    schema: '21 #18 proposed (spec E6)',
    reason: 'OpenRouter\'s `HTTP-Referer: https://codeep.dev` and `X-Title: Codeep` are `headers` of the entry (SCHEMA 6: not a behaviour of the provider kind), so they go on every request of that protocol. 3.14.0 added them in chat() and in the native agent turn only: the planner, the text-tool turn and the key check now carry them too',
    accepts: exact(expectOpenRouterAttribution),
    mustHitProviders: ['openrouter'],
    mustHitPairs: ['openrouter|planner', 'openrouter|fallback', 'openrouter|validate'],
    pathOf: pathOfCase,
  },
  {
    id: '7-keyless-refused',
    schema: 'spec E7',
    reason: 'No request leaves without the auth header its entry asks for. An entry that needs a key and has none used to be sent as `Authorization: Bearer ` (agent turns, key check); it is refused now with the sentence chat() has always used. chat() and the planner already refused',
    accepts: exact(expectKeylessRefused),
    mustHitProviders: ['z.ai', 'minimax', 'anthropic', 'openrouter'],
    mustHitPairs: ['z.ai|agent', 'z.ai|fallback', 'z.ai|validate', 'z.ai|target', 'minimax|agent', 'anthropic|agent', 'anthropic|target', 'openrouter|validate'],
    pathOf: pathOfCase,
  },
  {
    id: '7-unsendable-refused',
    schema: 'spec E7',
    reason: 'A key the header builder must leave out (U+200B above U+00FF, a control character) is refused before the request, with the sentence chat() always used for such a key. The agent turns and the planner sent it and a real fetch then threw on it; chat() and the key check let a control character through to fetch as well',
    accepts: exact(expectUnsendableRefused),
    mustHitProviders: ['z.ai', 'minimax', 'anthropic', 'custom'],
    mustHitPairs: ['z.ai|agent', 'z.ai|fallback', 'z.ai|planner', 'z.ai|chat', 'z.ai|validate', 'z.ai|target', 'minimax|agent', 'anthropic|agent', 'custom|agent'],
    pathOf: pathOfCase,
  },
  {
    id: '3-no-entry-no-headers',
    schema: 'spec E3/H3',
    reason: 'A target the provider cannot serve (an unknown provider, or a protocol the provider does not offer) has no entry, so no headers; the request is refused for its address before any header is built, so only the snapshot shows it',
    accepts: exact(expectNoEntryNoHeaders),
    mustHitProviders: [UNKNOWN_PROVIDER, 'anthropic', 'ollama'],
    mustHitPairs: [`${UNKNOWN_PROVIDER}|target`, 'anthropic|target', 'ollama|target', 'openai|target', 'z.ai-api|target'],
    pathOf: pathOfCase,
  },
  {
    id: '8-none-no-refusal',
    schema: 'K8 (debt A-3 of 3.3e)',
    reason: 'chat() and the key check refused a stored (or candidate) key with a character that cannot be sent even for Ollama, whose entry says `auth: none` and sends no key at all; the planner and the agent turns never did. The refusal is for a key that would be sent: Ollama now answers like it does with no key (no auth header), `bearer-optional` and the others keep refusing',
    accepts: acceptsNoneNoRefusal,
    mustHitProviders: ['ollama'],
    mustHitPairs: ['ollama|chat', 'ollama|validate'],
    pathOf: pathOfCase,
  },
  {
    id: '15-prototype-address',
    schema: '21 #15 (spec E11)',
    reason: 'A provider named like a member of Object.prototype (constructor, __proto__, toString, ...) found a function in the 3.x plain-object catalogue and was treated as a provider: the address and header lookups threw "Cannot read properties of undefined". It is an unknown provider now, and every cell equals that of an unknown one',
    accepts: acceptsPrototype,
    mustHitProviders: ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'],
    mustHitPairs: ['constructor|base', 'constructor|target', 'constructor|chat', 'constructor|agent', 'constructor|fallback', '__proto__|base', 'toString|agent', 'valueOf|target', 'hasOwnProperty|chat'],
    pathOf: pathOfCase,
  },
];

/** The id of the one allowance that accepts the difference, or null (none, or more than one). */
export function classify(d: CellDifference, live: ReadonlyMap<string, Cells>, allowances: readonly Allowance[] = ALLOWANCES): string | null {
  const hits = allowances.filter((a) => a.accepts(d, live));
  return hits.length === 1 ? hits[0].id : null;
}
