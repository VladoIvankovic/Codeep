/**
 * The rules of step 3.4 written out a second time, from the SPEC and not from src/config/keyStore.ts: which key a (provider, address) gets, and
 * what the stores hold afterwards. It is the oracle of keysAllowlist.ts: a difference between the 3.14.0 recording and the live callers is
 * accepted only when the LIVE cell equals what this model says, so an allowance can never excuse a result the rules do not predict.
 *
 * Everything the model needs of a provider is WRITTEN OUT here (the 24 templates' origins and variable names), not read from a template or the
 * registry: a template that changed would otherwise move the model with it.
 *
 *   ORDER (L4)      environment first (the first SET, NON-EMPTY name of the provider's variables, only when the triple is approved), then the stored key.
 *   APPROVAL (L5a)  a built-in provider, at the origin of its OWN template, a name of its own variables. A proxy address, a custom endpoint: not approved,
 *                   EXCEPT (step 3.6a O5) the one triple the migration approves when it carried OPENAI_BASE_URL: (openai, the origin of the proxy, OPENAI_API_KEY). The corpus
 *                   migrates a cell under its override label (`migrated`: the label of the cell, or the FIRST label of a `switch` cell: the approval does not follow the
 *                   address when the file changes later).
 *   BINDING (L7)    an old record is adopted once, for a provider with no slot yet, at the origin the provider sends to when the load happens.
 *                   Its order: keychain account, plaintext map, legacy array, legacy single field (z.ai). A key is read only at the origin it is bound to.
 *   ADDRESS (L1)    a provider with no address (unknown, a name like `constructor`, other capitals) has no origin: no slot, no key, nothing stored.
 */
import { CATALOGUE } from './addressAllowlist';
import { envFor } from './keys';

/** The origin of each template, written out (the first protocol's address). */
export const ORIGIN: Readonly<Record<string, string>> = {
  'z.ai': 'https://api.z.ai', 'z.ai-api': 'https://api.z.ai', 'z.ai-cn': 'https://open.bigmodel.cn', 'z.ai-cn-api': 'https://open.bigmodel.cn',
  minimax: 'https://api.minimax.io', 'minimax-api': 'https://api.minimax.io', 'minimax-cn': 'https://api.minimaxi.com', deepseek: 'https://api.deepseek.com',
  kimi: 'https://api.kimi.com', 'kimi-api': 'https://api.moonshot.ai', 'kimi-cn': 'https://api.moonshot.cn', grok: 'https://api.x.ai',
  qwen: 'https://coding-intl.dashscope.aliyuncs.com', 'qwen-api': 'https://dashscope-intl.aliyuncs.com',
  'qwen-token-plan': 'https://token-plan.ap-southeast-1.maas.aliyuncs.com', 'qwen-cn': 'https://coding.dashscope.aliyuncs.com',
  'qwen-cn-api': 'https://dashscope.aliyuncs.com', modelscope: 'https://api-inference.modelscope.cn', openai: 'https://api.openai.com',
  anthropic: 'https://api.anthropic.com', google: 'https://generativelanguage.googleapis.com', openrouter: 'https://openrouter.ai',
  ollama: 'http://localhost:11434', custom: 'http://localhost:8000',
};

/** The variables of each template in order of precedence (z.ai: SCHEMA 2 `["ZAI_API_KEY","ZHIPUAI_API_KEY"]`), written out. */
export const NAMES: Readonly<Record<string, readonly string[]>> = {
  'z.ai': ['ZAI_API_KEY', 'ZHIPUAI_API_KEY'], 'z.ai-api': ['ZAI_API_KEY'], 'z.ai-cn': ['ZAI_CN_API_KEY'], 'z.ai-cn-api': ['ZAI_CN_API_KEY'],
  minimax: ['MINIMAX_API_KEY'], 'minimax-api': ['MINIMAX_API_KEY'], 'minimax-cn': ['MINIMAX_CN_API_KEY'], deepseek: ['DEEPSEEK_API_KEY'],
  kimi: ['KIMI_CODE_API_KEY'], 'kimi-api': ['MOONSHOT_API_KEY'], 'kimi-cn': ['MOONSHOT_CN_API_KEY'], grok: ['XAI_API_KEY'],
  qwen: ['BAILIAN_CODING_PLAN_API_KEY'], 'qwen-api': ['DASHSCOPE_API_KEY'], 'qwen-token-plan': ['BAILIAN_TOKEN_PLAN_API_KEY'],
  'qwen-cn': ['BAILIAN_CODING_PLAN_CN_API_KEY'], 'qwen-cn-api': ['DASHSCOPE_CN_API_KEY'], modelscope: ['MODELSCOPE_API_KEY'],
  openai: ['OPENAI_API_KEY'], anthropic: ['ANTHROPIC_API_KEY'], google: ['GOOGLE_API_KEY'], openrouter: ['OPENROUTER_API_KEY'], ollama: [], custom: [],
};

/** The addresses the corpus sets (keys.ts OVERS), as origins. */
const OVERRIDDEN: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  none: {},
  oai: { openai: 'http://proxy.example.test' },
  custom: { custom: 'http://custom.example.test:8000' },
  ollama: { ollama: 'http://ollama.example.test:11434' },
};

const known = (id: string): boolean => CATALOGUE.includes(id);

/** The origin a provider sends to under an override label, or null for a provider with no address. */
export function originFor(id: string, over: string): string | null {
  if (!known(id)) return null;
  return OVERRIDDEN[over]?.[id] ?? ORIGIN[id];
}

/** The environment the corpus gives a label, as a plain record (the provider is the subject of the case). */
export function envOf(label: string, subject: string): Record<string, string> {
  return envFor(label, subject);
}

/** The triples the migration of a cell under this override label approves (step 3.6a O5), as `approvedEnvKeys` holds them; written out. */
export const MIGRATION_APPROVALS: Readonly<Record<string, readonly { id: string; origin: string; variable: string }[]>> = {
  oai: [{ id: 'openai', origin: 'http://proxy.example.test', variable: 'OPENAI_API_KEY' }],
};

/** Whether the triple (id, origin, variable) is approved: a built-in template, at its own origin, one of its variables; or the migration's triple of the label `migrated`. */
export function approved(id: string, origin: string | null, variable: string, migrated = 'none'): boolean {
  if (known(id) && origin !== null && origin === ORIGIN[id] && NAMES[id].includes(variable)) return true;
  return (MIGRATION_APPROVALS[migrated] ?? []).some((t) => t.id === id && t.origin === origin && t.variable === variable);
}

/**
 * The first variable of the provider (in order of precedence) that is set, not empty and NOT approved at `origin` ('' when there is none, or no origin): the one the
 * sentence "X is set but is not approved for Y" names (step 3.5a N4). Written from the spec, not from keyStore.ts `unapprovedVariable`.
 */
export function unapprovedName(id: string, origin: string | null, env: Record<string, string>, migrated = 'none'): string {
  if (!known(id) || origin === null) return '';
  for (const name of NAMES[id]) {
    const value = env[name];
    if (value !== undefined && value !== '' && !approved(id, origin, name, migrated)) return name;
  }
  return '';
}

/** The key the ENVIRONMENT gives (id, origin): the first set, non-empty variable of the provider's names, when approved; '' otherwise. */
export function envKey(id: string, origin: string | null, env: Record<string, string>, migrated = 'none'): string {
  if (!known(id) || origin === null) return '';
  for (const name of NAMES[id]) {
    const value = env[name];
    if (value !== undefined && value !== '' && approved(id, origin, name, migrated)) return value;
  }
  return '';
}

export interface StoredWorld {
  /** Which old records the case installed, for which provider. */
  subject: string;
  /** The label's parts. */
  parts: readonly string[];
}

/** The parts of a state label, as keys.ts installs them. */
export function partsOf(state: string): string[] {
  return state === 'all4' ? ['kc', 'map', 'array', 'single'] : state === 'kc+map' ? ['kc', 'map'] : state === 'array+kc' ? ['array', 'kc'] : state === 'map+array' ? ['map', 'array'] : [state];
}

/** The provider that holds the `other` record of the state label. */
export const otherOf = (subject: string): string => (subject === 'openrouter' ? 'deepseek' : 'openrouter');

/** What the old records say for `id` in a state: the key of each old source, as keys.ts installs it. */
export function oldRecords(id: string, subject: string, state: string): { kc?: string; map?: string; array?: string; single?: string; indexed: boolean; mapKeyed: boolean } {
  const parts = partsOf(state);
  const out: { kc?: string; map?: string; array?: string; single?: string; indexed: boolean; mapKeyed: boolean } = { indexed: false, mapKeyed: false };
  if (id === subject) {
    if (parts.includes('kc')) { out.kc = `kc-${id}`; out.indexed = true; }
    if (parts.includes('kc-noindex')) out.kc = `kc-${id}`;
    if (parts.includes('map')) { out.map = `map-${id}`; out.mapKeyed = true; }
    if (parts.includes('map-index')) { out.map = `map-${id}`; out.mapKeyed = true; out.indexed = true; }
    if (parts.includes('array')) out.array = `arr-${id}`;
  }
  if (id === otherOf(subject) && parts.includes('other')) { out.kc = `kc-${id}`; out.indexed = true; }
  if (id === 'z.ai' && parts.includes('single')) out.single = 'single-zai';
  return out;
}

/** The old record 3.4 adopts for `id` (keychain account, plaintext map, legacy array, legacy single field: the first that holds one), or ''. */
export function adoptable(id: string, subject: string, state: string): string {
  const r = oldRecords(id, subject, state);
  return r.kc ?? r.map ?? r.array ?? r.single ?? '';
}

/** Whether `loadAllApiKeys` looks at the provider at all: the old stores NAME it (the old index, the old map, the array, the single field). */
export function namedByOldStores(id: string, subject: string, state: string): boolean {
  const r = oldRecords(id, subject, state);
  return r.indexed || r.mapKeyed || r.array !== undefined || r.single !== undefined;
}

/**
 * The key (id) has after `loadAllApiKeys` under override `over`, and the environment `envLabel`: environment first, then the adopted key bound to the
 * origin the provider sends to at load time. `at` is the origin the key is asked for (the load origin by default).
 */
export function loadedKey(id: string, subject: string, state: string, envLabel: string, over: string, at: string | null = originFor(id, over), boundTo: string | null = originFor(id, over)): string {
  const env = envKey(id, at, envOf(envLabel, subject));
  if (env) return env;
  if (boundTo === null || at !== boundTo) return '';
  return namedByOldStores(id, subject, state) ? adoptable(id, subject, state) : '';
}

/** The key after `loadApiKey(id)` ALONE (a fresh cache): the provider is adopted whether or not an index names it. */
export function oneKey(id: string, subject: string, state: string, envLabel: string, over: string): string {
  const origin = originFor(id, over);
  const env = envKey(id, origin, envOf(envLabel, subject));
  if (env) return env;
  return origin === null ? '' : adoptable(id, subject, state);
}

/** What a stored-only read gives for `id` (loadStoredApiKey: no environment). */
export const storedKey = (id: string, subject: string, state: string, over: string): string => (originFor(id, over) === null ? '' : adoptable(id, subject, state));

export { CATALOGUE };
