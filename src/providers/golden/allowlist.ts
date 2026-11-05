/**
 * The allowance list of the golden test (step 3.2): every difference between the old code and src/providers that is
 * allowed to exist, and nothing else.
 *
 * An allowance is a SCHEMA 21 number plus a predicate over one difference. golden.test.ts enforces three things:
 *   1. every difference matches EXACTLY ONE allowance (none: unexplained; two: the predicates overlap);
 *   2. every allowance matches AT LEAST ONE real difference (an unused allowance would hide a future bug);
 *   3. the "baseline rule": for a foreign id (one that belongs to another provider or vendor) the new answer must equal
 *      what the same provider answers for an id no rule names. A bug cannot hide behind "foreign".
 *
 * What is NOT here: #6, #8, #10, #11 and #14 have no compared function behind them (golden.test.ts has a witness for
 * #6, #8 and #14; #10 needs the keychain and #11 is the Mac); #9 produces no difference at all, because the
 * templates keep price, replacedBy and responses on raw entries exactly like 3.x (its witnesses assert equality).
 *
 * Own ids and vendors are derived here from the OLD catalogue (the seam) and from two small explicit tables, not from
 * the output of the generator.
 */
import { canonicalModelId, legacyCatalogueForGolden } from '../../config/providers';
import { legacyTokenTablesForGolden } from '../../utils/tokenTracker';
import { ORPHAN_ROWS } from '../../config/legacyTemplates/generate';
import { canon } from '../index';
import type { ProviderConfig, ResolvedModel } from '../index';

/** SCHEMA 21 #2 names the value: model-level maxOutputTokens 128000. A template that says anything else is not this divergence. */
const MODEL_LEVEL_CAP = 128000;

/** An id that no rule and no table names. */
export const BASELINE_ID = 'zzz-no-such-model';

export type FieldClass = 'table' | 'rule' | 'provider';

export interface Diff {
  provider: string;
  /** Empty for a provider-level cell. */
  id: string;
  idClass: string;
  field: string;
  old: unknown;
  new: unknown;
  /** The old code's answer for the baseline id on the same provider, and the new one's. */
  oldBaseline: unknown;
  newBaseline: unknown;
  oldRecord: Record<string, unknown>;
  newRecord: Record<string, unknown>;
  /** The old code's record for an OWN id of the provider that has the same canonical form as this id (and is not this id), or null. */
  collidingOwnOld: Record<string, unknown> | null;
  oldCanon: string;
  newCanon: string;
  config: ProviderConfig;
  resolved: ResolvedModel | null;
}

export interface Allowance {
  /** Stable name used in the report and by the mutation script. */
  key: string;
  /** SCHEMA 21 number, or a label: 'old-defect' is SCHEMA 21 #15 (revision C), 'unexpressed' a difference nothing names. */
  number: number | 'unexpressed' | 'old-defect';
  title: string;
  applies(d: Diff): boolean;
  /** Providers that must each be hit at least once: a template that drops the divergence for one of them must fail. */
  mustHitProviders?: readonly string[];
  /** Ids that must each be hit at least once (the examples the divergence is named by). */
  mustHitIds?: readonly string[];
}

// ---------------------------------------------------------------- independent knowledge of the old catalogue

const CAT = legacyCatalogueForGolden();
const TAB = legacyTokenTablesForGolden();

const OWN = new Map<string, Set<string>>();
for (const [pid, p] of Object.entries(CAT.providers)) {
  const set = new Set<string>(p.models.map((m) => m.id));
  for (const key of Object.keys(CAT.retired[pid] ?? {})) set.add(key);
  for (const [row, homes] of Object.entries(ORPHAN_ROWS)) if (homes.includes(pid)) set.add(row);
  OWN.set(pid, set);
}

const ROWS = new Set<string>([
  ...Object.keys(TAB.contextWindows),
  ...Object.keys(TAB.prices),
  ...Object.keys(TAB.cacheReadByModel),
  ...Object.values(TAB.cacheReadBySurface).flatMap((s) => Object.keys(s)),
  ...Object.keys(TAB.cacheWriteByModel),
]);

/** Which vendor a canonical id belongs to. Written out here on purpose; the generator has its own rule. */
const VENDOR_PREFIXES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^claude-/, 'anthropic'],
  [/^gpt-/, 'openai'],
  [/^gemini-/, 'google'],
  [/^glm-/, 'zai'],
  [/^minimax-/, 'minimax'],
  [/^deepseek-/, 'deepseek'],
  [/^(kimi-|k3)/, 'kimi'],
  [/^grok/, 'xai'],
  [/^qwen/, 'qwen'],
];

export function vendorOfCanonical(canonical: string): string {
  for (const [pattern, vendor] of VENDOR_PREFIXES) if (pattern.test(canonical)) return vendor;
  return 'none';
}

/** The vendor each provider serves; `*` = forwards any id (SCHEMA 19.1); `` = serves none (SCHEMA 21 #12). */
const PROVIDER_VENDOR: Readonly<Record<string, string>> = {
  'z.ai': 'zai', 'z.ai-api': 'zai', 'z.ai-cn': 'zai', 'z.ai-cn-api': 'zai',
  minimax: 'minimax', 'minimax-api': 'minimax', 'minimax-cn': 'minimax',
  deepseek: 'deepseek',
  kimi: 'kimi', 'kimi-api': 'kimi', 'kimi-cn': 'kimi',
  grok: 'xai',
  qwen: 'qwen', 'qwen-api': 'qwen', 'qwen-token-plan': 'qwen', 'qwen-cn': 'qwen', 'qwen-cn-api': 'qwen',
  openai: 'openai', anthropic: 'anthropic', google: 'google',
  modelscope: '*', openrouter: '*',
  ollama: '', custom: '',
};

export const GLOBAL_PROVIDERS: ReadonlySet<string> = new Set(Object.keys(PROVIDER_VENDOR).filter((p) => PROVIDER_VENDOR[p] === '*'));
export const NO_RULE_PROVIDERS: ReadonlySet<string> = new Set(Object.keys(PROVIDER_VENDOR).filter((p) => PROVIDER_VENDOR[p] === ''));

export function providerVendor(providerId: string): string {
  const v = PROVIDER_VENDOR[providerId];
  if (v === undefined) throw new Error(`no vendor for provider ${providerId}`);
  return v;
}

/** Coverage check used by the test: every legacy provider has a vendor entry. */
export function providersWithVendor(): string[] {
  return Object.keys(PROVIDER_VENDOR);
}

/** Whether the id is an own id of the provider (or a table row, for the two that carry every row). */
export function isOwnId(providerId: string, id: string): boolean {
  if (OWN.get(providerId)?.has(id)) return true;
  return GLOBAL_PROVIDERS.has(providerId) && ROWS.has(id);
}

/**
 * An own id of the provider whose old canonical form equals that of `id`, when `id` itself is not an own id: the one
 * case where a global raw row (`openai/gpt-5.5`, 1,050,000) meets a per-provider entry of the same canonical id
 * (`gpt-5.5` at OpenAI, 1,200,000). LEDGER E03.
 */
export function collidingOwnId(providerId: string, id: string): string | null {
  if (isOwnId(providerId, id)) return null;
  const wanted = canonicalModelId(id);
  for (const own of OWN.get(providerId) ?? []) if (canonicalModelId(own) === wanted) return own;
  return null;
}

/** Whether the vendor of the id is one the provider serves (rule fields). */
export function isVendorHome(providerId: string, canonicalId: string): boolean {
  const v = providerVendor(providerId);
  if (v === '*') return true;
  return v !== '' && v === vendorOfCanonical(canonicalId);
}

// ---------------------------------------------------------------- field classes

export function fieldClass(field: string): FieldClass {
  if (field === 'contextWindow' || field.startsWith('price.') || field.startsWith('cache.') || field.startsWith('cost.')) return 'table';
  if (field === 'replacedBy') return 'table';
  return 'rule';
}

const same = (a: unknown, b: unknown): boolean => {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a));
  return JSON.stringify(a) === JSON.stringify(b);
};

export const valuesEqual = same;

const startsWithAny = (field: string, prefixes: readonly string[]): boolean => prefixes.some((p) => field.startsWith(p));
const PROTOTYPE_NAMES: ReadonlySet<string> = new Set(Object.getOwnPropertyNames(Object.prototype));

/**
 * The provider cap binds on a plain-chat limit that 3.x left uncapped (SCHEMA 21 #7). Such a cell is #7's whatever else
 * differs: the cap would change it even for an id no rule names.
 */
function chatCapBinds(d: Diff): boolean {
  const cap = d.config.quirks.maxOutputTokens;
  return typeof cap === 'number' && d.field.startsWith('limit.chat.') && d.new === cap && typeof d.old === 'number' && d.old > cap;
}

/** The old and new answers agree with the baseline rule: the old code used a table or rule, the new one had none. */
function foreignShape(d: Diff): boolean {
  return !same(d.old, d.oldBaseline) && same(d.new, d.newBaseline);
}

// ---------------------------------------------------------------- the allowances

export const ALLOWANCES: readonly Allowance[] = [
  {
    key: '1-tables',
    number: 1,
    title: 'Resolution is per provider: context window, price, cache rates and costs of the global 3.x tables are not carried for an id that is not the provider\'s own',
    applies: (d) =>
      d.id !== '' &&
      !NO_RULE_PROVIDERS.has(d.provider) &&
      d.oldCanon === d.newCanon &&
      fieldClass(d.field) === 'table' &&
      d.field !== 'replacedBy' &&
      !PROTOTYPE_NAMES.has(d.id) &&
      !isOwnId(d.provider, d.id) &&
      d.collidingOwnOld === null &&
      foreignShape(d),
  },
  {
    key: '1-tables-collision',
    mustHitIds: ['openai/gpt-5.5'],
    number: 1,
    title: 'Resolution is per provider: the global raw row `openai/gpt-5.5` (1,050,000, the OpenRouter window) meets OpenAI\'s own `gpt-5.5` (1,200,000) through the canonical id; the provider answers with its own entry (LEDGER E03)',
    applies: (d) =>
      d.id !== '' &&
      !NO_RULE_PROVIDERS.has(d.provider) &&
      d.field === 'contextWindow' &&
      !isOwnId(d.provider, d.id) &&
      d.collidingOwnOld !== null &&
      same(d.new, d.collidingOwnOld[d.field]) &&
      !same(d.old, d.new),
  },
  {
    key: '1-rules',
    number: 1,
    title: 'Resolution is per provider: sampling, floors, timeouts, reasoning gates, tool restrictions and the limits derived from floors of the global 3.x rules are carried only for the vendors a provider serves (SCHEMA 19.1)',
    applies: (d) =>
      d.id !== '' &&
      !NO_RULE_PROVIDERS.has(d.provider) &&
      d.oldCanon === d.newCanon &&
      fieldClass(d.field) === 'rule' &&
      !isVendorHome(d.provider, d.oldCanon) &&
      !chatCapBinds(d) &&
      foreignShape(d),
  },
  {
    key: '2-model-cap',
    mustHitProviders: ['anthropic'],
    mustHitIds: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
    number: 2,
    title: 'Model-level maxOutputTokens 128000 on Opus 5.5, Sonnet 5.5 and Haiku 5.5 caps every request',
    applies: (d) =>
      d.resolved !== null &&
      d.resolved.maxOutputTokens === MODEL_LEVEL_CAP &&
      startsWithAny(d.field, ['limit.agent.', 'limit.chat.', 'cap.']) &&
      d.new === d.resolved.maxOutputTokens &&
      typeof d.old === 'number' &&
      d.old > d.resolved.maxOutputTokens,
  },
  {
    key: '3-opus-minor',
    mustHitProviders: ['anthropic'],
    mustHitIds: ['claude-opus-4-05', 'claude-opus-4-10', 'claude-opus-4-20250514', 'claude-opus-4-49'],
    number: 3,
    title: 'claude-opus-4 with a two-digit minor 00 to 49 or the date of 4-20250514 no longer gets an effort control (4-50 to 4-99 are covered by the raw prefixes 4-5* to 4-9* and do not differ)',
    applies: (d) =>
      d.provider === 'anthropic' &&
      d.field.startsWith('reasoning.') &&
      /^claude-opus-4-[0-4]\d/.test(d.oldCanon) &&
      d.oldCanon === d.newCanon &&
      foreignShape(d),
  },
  {
    key: '4-zai-auth',
    mustHitProviders: ['z.ai', 'z.ai-cn'],
    number: 4,
    title: 'Z.AI Anthropic gateway: auth bearer (what the Mac observes), where the CLI sent x-api-key',
    applies: (d) =>
      d.id === '' &&
      (d.provider === 'z.ai' || d.provider === 'z.ai-cn') &&
      d.field === 'authScheme.anthropic' &&
      d.old === 'x-api-key' &&
      d.new === 'bearer',
  },
  {
    key: '5-tools-on-chat',
    mustHitProviders: ['openai'],
    mustHitIds: ['gpt-6-astra', 'gpt-6.1-sol'],
    number: 5,
    title: 'Astra and 6.1 Sol on chat completions skip native tools up front (toolsOnChat false); the CLI sent them and fell back after the 400',
    applies: (d) =>
      d.provider === 'openai' &&
      d.field === 'nativeTools.openai' &&
      d.old === true &&
      d.new === false &&
      d.oldRecord.cannotCallToolsOnChat === true,
  },
  {
    key: '7-uncapped-chat',
    mustHitProviders: ['z.ai', 'z.ai-api', 'z.ai-cn', 'z.ai-cn-api', 'deepseek', 'kimi', 'kimi-api', 'kimi-cn', 'qwen', 'qwen-api', 'qwen-token-plan', 'qwen-cn', 'qwen-cn-api', 'modelscope'],
    number: 7,
    title: 'The provider output cap applies to every request, plain chat included (3.x applied it to agent turns and Responses only)',
    applies: (d) => d.resolved !== null && d.resolved.maxOutputTokens === undefined && chatCapBinds(d),
  },
  {
    key: '12-custom-ollama',
    mustHitProviders: ['custom', 'ollama'],
    number: 12,
    title: 'custom and ollama lose the provider-independent global tables (SCHEMA 19.1)',
    applies: (d) =>
      d.id !== '' &&
      NO_RULE_PROVIDERS.has(d.provider) &&
      d.oldCanon === d.newCanon &&
      !PROTOTYPE_NAMES.has(d.id) &&
      foreignShape(d),
  },
  {
    key: '12-ollama-placeholder',
    mustHitProviders: ['ollama'],
    number: 12,
    title: 'ollama has no model list: the step text says "template without models", so the llama3.2 placeholder of the 3.x list is dropped',
    applies: (d) => d.id === '' && d.provider === 'ollama' && d.field === 'models.list',
  },
  {
    key: '13-ascii-canon',
    mustHitIds: ['\u212Aimi-k3', '\u212A3'],
    number: 13,
    title: 'canon lowercases ASCII letters only: an id whose old canonical form differs (the Kelvin sign U+212A became `k`) matches case-sensitively now',
    applies: (d) => d.id !== '' && d.oldCanon !== d.newCanon && foreignShape(d),
  },
  {
    key: 'x1-prototype-names',
    number: 'old-defect',
    title: 'DEFECT OF 3.x, not a SCHEMA 21 number: the old tables are plain objects, so the id `constructor` (and every other Object.prototype name) returns a function, `__proto__` returns an object and a cost becomes NaN',
    applies: (d) =>
      d.id !== '' &&
      PROTOTYPE_NAMES.has(d.id) &&
      fieldClass(d.field) === 'table' &&
      same(d.new, d.newBaseline),
  },
];

/** `canon` of the new side and `canonicalModelId` of the old one, for the Diff context. */
export function canonPair(id: string): { oldCanon: string; newCanon: string } {
  return { oldCanon: canonicalModelId(id), newCanon: canon(id) };
}
