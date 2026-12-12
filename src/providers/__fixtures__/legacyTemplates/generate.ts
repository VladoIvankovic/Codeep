/**
 * Generator of the 24 legacy provider templates (Codeep 4.0, phase 3, step 3.2).
 *
 * WHAT THIS IS
 *   The 3.14.0 catalogue (src/config/providers.ts, src/utils/tokenTracker.ts) written out as providers.json v1
 *   documents, one file per legacy provider id, in this directory. A template is a complete document
 *   (`{ "schemaVersion": 1, "providers": [ ... ] }`) that `parse` / `loadProvidersFile` read like any user file.
 *   The golden test (src/providers/golden) proves that src/providers, fed these files, answers like the old
 *   code. The files are frozen with 3.14.0, used by the migration of step 3.6 and deleted in 4.1.
 *   Since step 3.3a the generator also writes `bundle.ts`: the same texts as a module, which is what the compiled
 *   package carries and what src/config/providerRegistry.ts reads (the .json files are not compiled into `dist`).
 *
 * HOW TO RUN (package.json is untouched, so the command lives here):
 *     python3 <evidence>/iso.py -- ./node_modules/.bin/tsx scripts/generate-legacy-templates.ts          (write)
 *     python3 <evidence>/iso.py -- ./node_modules/.bin/tsx scripts/generate-legacy-templates.ts --check  (compare only)
 *   `iso.py` starts the child with HOME and XDG_* already pointing into a scratch directory; the script refuses to
 *   run when HOME is the real home. legacyTemplates.test.ts calls `generateLegacyTemplates()` and requires the
 *   stored bytes to be exactly its output, so a template cannot drift from the generator.
 *
 * WHERE EVERY VALUE COMES FROM (the rule of this step: derive, do not copy)
 *   - Facts the 3.x code stores as data come from the read-only seam (`legacyCatalogueForGolden`,
 *     `legacyTokenTablesForGolden`): names, descriptions, hints, addresses, auth, native-tools flags, quirks, model
 *     lists, the retired-model map, the sampling list and the rows of the context/price/cache tables.
 *   - Facts the 3.x code stores only as logic (floors, timeouts, tool restrictions, reasoning ladders and wire values,
 *     context window, cache ratios) are asked from the OLD FUNCTIONS: the generator calls `minResponseTokensFor`,
 *     `reasoningParamsFor`, `getModelContextWindow`, `cacheReadRateFor` and the rest on a representative id and
 *     writes down what they return. The DASH rules whose stems are model ids (floors, timeouts, `offWithTools`,
 *     `toolsOnChat`) are DISCOVERED by probing every id the catalogue knows, and their style (dash, prefix,
 *     exact) is detected from the old function's answers on `stem-zz`, `stemx` and `stem0`.
 *   - Only the stems of rules that are inline `startsWith` / regex gates inside `modelSupportsReasoningEffort` and
 *     `openRouterMaxEffort` are TRANSCRIBED (REASONING_STEMS below, with the providers.ts line), because a prefix
 *     like `gpt-5` shorter than any catalogue id cannot be discovered from the ids. The VALUES of those families
 *     (tiers, `maxSentAs`, `param`) are still derived from the old functions, and `selfCheck` refuses to write
 *     anything when the resulting template disagrees with the old code on the ids it is meant to cover.
 *   - HAND-CARRIED (nothing in the 3.x CLI code says it; each has its source here):
 *       model-level maxOutputTokens 128000 on claude-opus-5-5, claude-sonnet-5-5, claude-haiku-5-5   (SCHEMA 21 #2, examples/claude.json)
 *       supports.images true for anthropic, openai, openrouter, google                              (SCHEMA 20 Q14)
 *       the `gemini` protocol of google with preferredBy ["mac"]                                     (SCHEMA 19)
 *       preferredBy ["mac"] on the Anthropic wire of z.ai and z.ai-cn and on the openai-chat entry of minimax and minimax-cn (SCHEMA 19)
 *       the Z.AI Anthropic wire auth `bearer` for z.ai and z.ai-cn                                   (SCHEMA 21 #4, P8; the Mac code is shared by both)
 *       envKey ["ZAI_API_KEY","ZHIPUAI_API_KEY"] for z.ai                                            (config/index.ts:736, SCHEMA 2)
 *       the OpenRouter attribution headers                                                           (api/index.ts:482, SCHEMA 6)
 *       models.endpoint, kind, auth none / bearer-optional for ollama / custom                       (SCHEMA 8.3, 6, 3)
 *       keyUrl without its query string (referral and tracking parameters)                           (SCHEMA 20 Q11, 19.1)
 *     NOT carried: reasoning.default (comments only in 3.x, no consumer), the hosted tools (SCHEMA 17), mcpEndpoints,
 *     groupLabel, the display order of getProviderList().
 *
 * RECIPES FOR LATER STEPS
 *   3.3 (wire the callers, in six rounds: 3.3a DID the request values, 3.3b DID the knowledge about a model (below), 3.3c DID the
 *     identity of a provider (providerInfo / listProviders in src/config/providerRegistry.ts), 3.3d DID the wire and the meta
 *     (src/config/providerWire.ts, openaiWire.ts), 3.3e DID the addresses, the auth and the headers (src/config/providerRequest.ts) and
 *     3.3f DID the behaviour by kind instead of by id (providerKind, src/utils/kindRules.ts), the native system, the last moved types
 *     (src/config/reasoningTiers.ts) and the final guard; the keys are 3.4): a caller that asked `modelRejectsSamplingParams(model) || requiresDefaultTemperature(p)`
 *     asks `!resolveModel(provider, model).supports.temperature`; `minResponseTokensFor(model, tier)` is
 *     `outputFloor(resolved, tier)`; `getEffectiveMaxTokens(p, n)` is `applyOutputCaps(n, { providerMax: quirks.maxOutputTokens,
 *     modelMax: resolved.maxOutputTokens })`; the chat() limit is `outputLimit({ requested, protocol, tier, providerMax, model })`
 *     (this applies the cap, SCHEMA 21 #7); the Responses limit is the same call with protocol `openai-responses`;
 *     `reasoningParamsFor(p, m, tier, { tools, protocol })` is `reasoningFields(resolved, protocol, kind, tier, tools)`;
 *     `openAIWireApi(...)` is `selectAgentWire(...)` of src/config/providerWire.ts (3.3d): `selectProtocol(provider, resolved,
 *     'cli', { carriesTools: true, userChoice, noResponses, force })` over the candidates left after the 3.x rule of an EXACT
 *     address (the Responses entries only at the official address of the chain, H4), the switch `chat` being `noResponses` and
 *     `responses` being `force`.
 *     Two things 3.x does that nothing in the schema expresses: the setting `openaiWireApi: 'responses'` FORCES Responses for
 *     unlisted ids and proxies (3.3d gave `selectProtocol` the `force` input SCHEMA 5 allows a client to offer); and
 *     the planner (taskPlanner.ts) always sends `max_tokens`, also for openai and grok, so once `quirks.useMaxCompletionTokens`
 *     applies to every openai-chat request the planner changes (probably a fix, but a behaviour change nobody listed).
 *     `supportsNativeTools(p, protocol)` is `usesNativeTools(entry, resolved)` and is MODEL dependent (SCHEMA 21 #5).
 *     Pass the entry that `selectProtocol` returned, not the chat entry, or Astra will lose native tools on Responses. The stored
 *     protocol of the config is the old name (`openai`), the entry id is `openai-chat`: `storedProtocolId` maps it before it is
 *     used as a user choice, and a stored protocol the provider does not offer selects NO entry (H3), not another one.
 *   3.3b (price, cost, cache, context, flat fee, replacement; PHASE-3-SPEC numbers this part under 3.3, step 3.4 is the keys): DONE in
 *     src/utils/costReport.ts (cost, cache stats, session stats, report, the pricing table of the active provider) and in
 *     src/config/providerRegistry.ts (`contextWindowFor`, `isFlatFee`, `replacementFor`). Price and cache ratios live on RAW entries
 *     only (`findEntry` step 1); an id reached only canonically (`GLM-5.2`, `z-ai/glm-5.2`) has the context window of the entry but
 *     no price and no `replacedBy` (SCHEMA 9.2). Cache rates are stored as ratios (`cacheReadRatio`, `cacheWriteRatio`), copied from
 *     `cacheReadRateFor` / `cacheWriteRateFor` per provider so that the surface-specific Z.AI rows survive; the report prints the
 *     ratio (`effectiveRates().readRatio`), never the dollar rate. The old functions stay as the oracle until 3.7.
 *   3.6 (migration): the file order of `protocols` is the CLI default (old `defaultProtocol` first); `preferredBy`
 *     carries the Mac choice. Model entries are in the order: visible (old list order), retired (old map order),
 *     orphan rows. openrouter and modelscope carry EVERY row of the legacy tables as hidden entries in table
 *     declaration order, which keeps "first row wins" when two rows share a canonical id (gpt-5.5, openai/gpt-5.5).
 *     Generate the user's file from a template, then replace `baseUrl` by the effective address (SCHEMA 19.1). Four points the
 *     sentence does not say: (1) the openai template has TWO entries (openai-chat and openai-responses) at the same origin;
 *     3.x kept a proxy on chat completions, so only the openai-chat entry takes OPENAI_BASE_URL (an open SCHEMA question);
 *     (2) a key is stored under the effective origin it was used with (SCHEMA 16.1, 19.1), never under the template's;
 *     (3) 3.x stores `ollamaUrl` WITHOUT `/v1` (config/index.ts: configured ollamaUrl + /v1) and the template baseUrl has
 *     `/v1`; (4) OPENAI_BASE_URL applies to openai only in 3.x, although the `custom` hint (copied verbatim) says otherwise.
 *     The display order of getProviderList() is not in the templates. It is now written out in src/config/providerRegistry.ts
 *     as DISPLAY_ORDER, together with DECLARATION_ORDER (the fallback provider and the loop of `codeep account push` follow
 *     the declaration order); step 3.6 copies THOSE TWO literals into the migration, not the seam that step 3.7 deletes.
 *   3.7 (delete the scaffolding): the generator, the seam, golden/ and the byte-drift test go together. Replace them by a test
 *     that pins the sha256 of the 24 files, and keep `legacyTemplates.test.ts` "the hand-carried fields are pinned": after
 *     3.7 nothing else protects those fields.
 *
 * Nothing here writes a file; scripts/generate-legacy-templates.ts does.
 */
import {
  availableReasoningTiers,
  canonicalModelId,
  chatCompletionsCannotCallTools,
  getEffectiveMaxTokens,
  legacyCatalogueForGolden,
  minRequestTimeoutMsFor,
  minResponseTokensFor,
  modelRejectsSamplingParams,
  modelSupportsReasoningEffort,
  reasoningParamsFor,
  replacementModelFor,
  requiresDefaultTemperature,
  toolsForceReasoningOff,
} from '../legacyCatalogue';
import type { ProviderConfig as LegacyProvider, ReasoningTier } from '../legacyCatalogue';
import { cacheReadRateFor, cacheWriteRateFor, getModelContextWindow, legacyTokenTablesForGolden } from '../../../utils/tokenTracker';
import type { ModelPrice } from '../../../utils/tokenTracker';
import { availableTiers, canon, parse, reasoningFields, resolveModel, selectableTiers } from '../../index';
import type { ProtocolId, ProviderConfig, Tier } from '../../index';

// ---------------------------------------------------------------- public result types

export interface GeneratedFile {
  /** File name inside src/config/legacyTemplates, `<legacy id>.json`. */
  name: string;
  /** Exact bytes: 2-space JSON and one trailing newline. */
  text: string;
}

export interface TemplateStats {
  id: string;
  /** Entries in models.list. */
  models: number;
  /** Entries a picker shows (not hidden, no replacedBy). */
  visible: number;
  families: number;
  /** All patterns of all families. */
  patterns: number;
  /** The largest `match` array. */
  maxPatternsInFamily: number;
}

export interface Approximation {
  rule: string;
  where: string;
  how: string;
  /** The class of ids on which the template may differ from the old rule. */
  differsOn: string;
}

export interface GeneratorResult {
  files: GeneratedFile[];
  /** `bundle.ts`: the same 24 texts as a TypeScript module, so the compiled package carries them (the .json files are not compiled). */
  bundle: GeneratedFile;
  stats: TemplateStats[];
  approximations: Approximation[];
}

// ---------------------------------------------------------------- explicit tables (each with its reason)

/**
 * Rows of the legacy tables that are the own id of NO catalogue provider (not in a model list, not in the retired map).
 * Value: the ordinary providers that carry the row as a hidden entry so that old sessions keep their window and price.
 * `openai/gpt-5.5` is the OpenRouter-specific context row (LEDGER E03): only the dynamic templates carry it.
 * A row that is neither an own id nor listed here makes the generator stop: a new row needs a decision.
 */
export const ORPHAN_ROWS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'claude-sonnet-4-6': ['anthropic'], // examples/claude.json: hidden entry "old sessions still size and price correctly"
  'openai/gpt-5.5': [],
});

/** SCHEMA 19.1: these two forward arbitrary ids and carry every row of the four global tables. */
export const GLOBAL_TABLE_PROVIDERS: readonly string[] = ['openrouter', 'modelscope'];

/** SCHEMA 19.1 and 21 #12: these two lose the global tables and have no models. */
export const NO_RULE_PROVIDERS: readonly string[] = ['custom', 'ollama'];

/** An id no rule names. */
const BASELINE_ID = 'zzz-no-such-model';

const NEW_PROTOCOL: Readonly<Record<'openai' | 'anthropic', ProtocolId>> = { openai: 'openai-chat', anthropic: 'anthropic' };

/** Hand-carried models.endpoint per provider with `dynamicModels` (api config/index.ts:992-1071, SCHEMA 8.3). */
const ENDPOINT: Readonly<Record<string, string>> = {
  modelscope: '/models',
  openrouter: '/models',
  custom: '/models',
  ollama: '/api/tags',
};

const KIND: Readonly<Record<string, 'openrouter' | 'ollama' | 'google'>> = {
  google: 'google', // tokenTracker.ts:568 (usage gap rule)
  openrouter: 'openrouter',
  ollama: 'ollama',
};

/** SCHEMA 20 Q14. */
const IMAGE_PROVIDERS: readonly string[] = ['anthropic', 'openai', 'openrouter', 'google'];

/** SCHEMA 21 #2, examples/claude.json. */
const MODEL_LEVEL_MAX_OUTPUT: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  anthropic: { 'claude-opus-5-5': 128000, 'claude-sonnet-5-5': 128000, 'claude-haiku-5-5': 128000 },
};

// ---------------------------------------------------------------- stems

/** dash: `x` and `x-*`; pfx: `x*` (raw prefix); exact: `x`; substr: `*x*`; all: `*`. */
type StemStyle = 'dash' | 'pfx' | 'exact' | 'substr' | 'all';

interface Stem {
  style: StemStyle;
  /** Canonical text (lowercase ASCII, dots as dashes). */
  text: string;
}

const dash = (text: string): Stem => ({ style: 'dash', text });
const pfx = (text: string): Stem => ({ style: 'pfx', text });
const exact = (text: string): Stem => ({ style: 'exact', text });
const substr = (text: string): Stem => ({ style: 'substr', text });
const ALL: Stem = { style: 'all', text: '*' };

/** The `match` patterns of a stem list (SCHEMA 9.3): DASH is `["x","x-*"]`, a raw prefix is `x*`. */
function patternsOf(stems: readonly Stem[]): string[] {
  const out: string[] = [];
  for (const s of stems) {
    if (s.style === 'dash') out.push(s.text, `${s.text}-*`);
    else if (s.style === 'pfx') out.push(`${s.text}*`);
    else if (s.style === 'substr') out.push(`*${s.text}*`);
    else if (s.style === 'all') out.push('*');
    else out.push(s.text);
  }
  return out;
}

/** An id the stem must cover (used to derive values and to check consistency). */
function representative(stem: Stem): string {
  if (stem.style === 'all') return BASELINE_ID;
  return stem.style === 'pfx' ? `${stem.text}x` : stem.text;
}

/** Ids that all share the old answer of the stem when the style is right. */
function coveredIds(stem: Stem): string[] {
  if (stem.style === 'all') return [BASELINE_ID, 'a', '', 'x/y.z'];
  if (stem.style === 'substr') return [`a${stem.text}b`, stem.text];
  if (stem.style === 'dash') return [stem.text, `${stem.text}-zz`, `${stem.text}-20261001`];
  if (stem.style === 'pfx') return [`${stem.text}x`, `${stem.text}0`, `${stem.text}xyz`]; // not `stem-zz`: a DASH override may sit there (gpt-5-6)
  return [stem.text];
}

interface ReasoningGroup {
  /** Stems that share one derived reasoning object. */
  stems: readonly Stem[];
  /** `null` family: removes the reasoning that a broader family gave. */
  exclude?: boolean;
  /** Where the old code says it (providers.ts line), kept in the generator's own notes. */
  source: string;
}

/**
 * The inline gates of `modelSupportsReasoningEffort` / `openRouterMaxEffort` / `grokHasXhigh` / `reasoningParamsFor`,
 * transcribed as stems. The old rule is the oracle for the values; `selfCheck` and the golden test are the oracle for
 * the stems. All text is canonical (what `canonicalModelId` produces), so `kimi-k2.7-code` would be `kimi-k2-7-code`.
 */
const REASONING_STEMS: Readonly<Record<string, readonly ReasoningGroup[]>> = {
  // providers.ts:1481-1482 regex ^claude-(opus-5|opus-4-([5-9]|\d\d)|sonnet-(4-6|5)|fable-5|haiku-5): a RAW prefix.
  // The \d\d branch (opus-4-10 and later, and the date of opus-4-20250514) is unbounded: omitted, SCHEMA 21 #3 / 20 Q15.
  anthropic: [{
    source: 'providers.ts:1482',
    stems: [
      pfx('claude-opus-5'), pfx('claude-opus-4-5'), pfx('claude-opus-4-6'), pfx('claude-opus-4-7'), pfx('claude-opus-4-8'),
      pfx('claude-opus-4-9'), pfx('claude-sonnet-4-6'), pfx('claude-sonnet-5'), pfx('claude-fable-5'), pfx('claude-haiku-5'),
    ],
  }],
  // providers.ts:1488 startsWith gpt-5 / gpt-6; max is `max` for idMatches gpt-5-6 and gpt-6 (1582), else xhigh.
  openai: [
    { source: 'providers.ts:1488', stems: [pfx('gpt-5'), pfx('gpt-6')] },
    { source: 'providers.ts:1582', stems: [dash('gpt-5-6'), dash('gpt-6')] },
  ],
  // providers.ts:1494 startsWith gemini-3 or idMatches gemini-4-argon.
  google: [
    { source: 'providers.ts:1494', stems: [pfx('gemini-3')] },
    { source: 'providers.ts:1494', stems: [dash('gemini-4-argon')] },
  ],
  // providers.ts:1499 startsWith deepseek-v4 or idMatches deepseek-flash.
  deepseek: [
    { source: 'providers.ts:1499', stems: [pfx('deepseek-v4')] },
    { source: 'providers.ts:1499', stems: [dash('deepseek-flash')] },
  ],
  // providers.ts:1503 idMatches glm-5-2 / glm-5-3 (ladders 1675-1677).
  'z.ai': [
    { source: 'providers.ts:1503', stems: [dash('glm-5-2')] },
    { source: 'providers.ts:1503', stems: [dash('glm-5-3')] },
  ],
  // providers.ts:1509 idMatches k3 or EXACTLY kimi-for-coding.
  kimi: [{ source: 'providers.ts:1509', stems: [dash('k3'), exact('kimi-for-coding')] }],
  // providers.ts:1511 idMatches kimi-k3.
  'kimi-api': [{ source: 'providers.ts:1511', stems: [dash('kimi-k3')] }],
  // providers.ts:1519-1520 startsWith grok, minus startsWith grok-build / grok-code and includes non-reasoning;
  // grokHasXhigh (1460-1463) idMatches grok-4-6 / grok-4-7 raises the ceiling.
  grok: [
    { source: 'providers.ts:1520', stems: [pfx('grok')] },
    { source: 'providers.ts:1519', stems: [pfx('grok-build'), pfx('grok-code')], exclude: true },
    { source: 'providers.ts:1520', stems: [substr('non-reasoning')], exclude: true },
    { source: 'providers.ts:1460', stems: [dash('grok-4-6'), dash('grok-4-7')] },
  ],
  // providers.ts:1531 idMatches minimax-m3-1-flash.
  minimax: [{ source: 'providers.ts:1531', stems: [dash('minimax-m3-1-flash')] }],
  // providers.ts:1523 every model; the max ladders of openRouterMaxEffort (1445-1448), all DASH.
  openrouter: [
    { source: 'providers.ts:1523', stems: [ALL] },
    {
      source: 'providers.ts:1445',
      stems: [
        'gpt-5-6', 'gpt-6', 'claude-opus-5', 'claude-fable-5', 'claude-sonnet-5', 'claude-haiku-5', 'claude-opus-4-7',
        'claude-opus-4-8', 'deepseek-v4-1-flash', 'deepseek-v4-pro-0813', 'kimi-k3',
      ].map(dash),
    },
    { source: 'providers.ts:1448', stems: ['gpt-5-5', 'gpt-5-4', 'grok-4-6', 'grok-4-7', 'qwen3-8-max'].map(dash) },
  ],
};

/** The same stems serve every provider of a vendor (z.ai x4, kimi x3, minimax x3). */
const REASONING_ALIAS: Readonly<Record<string, string>> = {
  'z.ai-api': 'z.ai',
  'z.ai-cn': 'z.ai',
  'z.ai-cn-api': 'z.ai',
  'kimi-cn': 'kimi-api',
  'minimax-api': 'minimax',
  'minimax-cn': 'minimax',
};

function reasoningGroups(providerId: string): readonly ReasoningGroup[] {
  const key = REASONING_ALIAS[providerId] ?? providerId;
  return REASONING_STEMS[key] ?? [];
}

// ---------------------------------------------------------------- legacy data (read once)

const CAT = legacyCatalogueForGolden();
const TAB = legacyTokenTablesForGolden();

export const LEGACY_PROVIDER_IDS: readonly string[] = Object.keys(CAT.providers);

/** Every key of the legacy tables, in order of first appearance (context, price, cache read, surface, cache write). */
export function legacyRows(): string[] {
  const rows: string[] = [];
  const add = (key: string): void => {
    if (!rows.includes(key)) rows.push(key);
  };
  Object.keys(TAB.contextWindows).forEach(add);
  Object.keys(TAB.prices).forEach(add);
  Object.keys(TAB.cacheReadByModel).forEach(add);
  for (const surface of Object.values(TAB.cacheReadBySurface)) Object.keys(surface).forEach(add);
  Object.keys(TAB.cacheWriteByModel).forEach(add);
  return rows;
}

/** The own ids of a provider, from the OLD catalogue only: model list, retired keys, orphan rows assigned to it. */
export function ownIdsOf(providerId: string): string[] {
  const out: string[] = [];
  const add = (id: string): void => {
    if (!out.includes(id)) out.push(id);
  };
  for (const m of CAT.providers[providerId]?.models ?? []) add(m.id);
  for (const key of Object.keys(CAT.retired[providerId] ?? {})) add(key);
  for (const [row, homes] of Object.entries(ORPHAN_ROWS)) if (homes.includes(providerId)) add(row);
  return out;
}

/** The vendor of a canonical id: its leading letters (`claude`, `gpt`, `glm`, `qwen` ...); `k3` is Kimi's. */
export function vendorOf(canonicalId: string): string {
  const letters = /^[a-z]+/.exec(canonicalId)?.[0] ?? '';
  return letters === 'k' ? 'kimi' : letters;
}

/** The vendors a provider serves: those of its own ids. Dynamic providers serve all (see isGlobalProvider). */
export function vendorsOf(providerId: string): Set<string> {
  const out = new Set<string>();
  for (const id of ownIdsOf(providerId)) out.add(vendorOf(canonicalModelId(id)));
  return out;
}

// ---------------------------------------------------------------- old-function probes

const ALL_TIERS: readonly ReasoningTier[] = ['auto', 'low', 'medium', 'high', 'max'];

/** Canonical ids of everything the catalogue names, sorted: the universe the discovery looks through. */
let universeCache: string[] | null = null;
function universe(): string[] {
  if (universeCache) return universeCache;
  const set = new Set<string>();
  for (const p of Object.values(CAT.providers)) for (const m of p.models) set.add(canonicalModelId(m.id));
  for (const map of Object.values(CAT.retired)) {
    for (const [k, v] of Object.entries(map)) {
      set.add(canonicalModelId(k));
      set.add(canonicalModelId(v));
    }
  }
  for (const row of legacyRows()) set.add(canonicalModelId(row));
  for (const s of CAT.samplingRejected) set.add(canonicalModelId(s));
  universeCache = [...set].sort();
  return universeCache;
}

/**
 * Finds the DASH / prefix / exact stems of a rule that is a function of the id alone. `profile` is a string that
 * captures everything the rule says about an id; ids with the baseline profile are not covered by the rule.
 */
function discoverStems(profile: (id: string) => string): Stem[] {
  const baseline = profile(BASELINE_ID);
  const hits = universe().filter((id) => profile(id) !== baseline);
  const hitSet = new Set(hits);
  const stems: Stem[] = [];
  for (const id of hits) {
    const mine = profile(id);
    let covered = false;
    for (let i = id.indexOf('-'); i !== -1 && !covered; i = id.indexOf('-', i + 1)) {
      const parent = id.slice(0, i);
      if (hitSet.has(parent) && profile(parent) === mine) covered = true;
    }
    if (covered) continue;
    const style: StemStyle =
      profile(`${id}x`) === mine && profile(`${id}0`) === mine ? 'pfx' : profile(`${id}-zz`) === mine ? 'dash' : 'exact';
    // The style must also hold for the covered children of this stem.
    for (const other of hits) {
      if (other !== id && other.startsWith(id) && profile(other) !== mine && (style === 'pfx' || other.startsWith(`${id}-`))) {
        throw new Error(`rule is not uniform under stem ${id}: ${other} differs`);
      }
    }
    stems.push({ style, text: id });
  }
  return stems;
}

const floorProfile = (id: string): string => JSON.stringify(ALL_TIERS.map((t) => minResponseTokensFor(id, t)));
const timeoutProfile = (id: string): string => String(minRequestTimeoutMsFor(id));

function shapeOf(params: Record<string, unknown>): { shape: string; value: string } | null {
  const oc = params.output_config as { effort?: unknown } | undefined;
  if (oc && typeof oc.effort === 'string') return { shape: 'output_config.effort', value: oc.effort };
  if (typeof params.reasoning_effort === 'string') return { shape: 'reasoning_effort', value: params.reasoning_effort };
  const r = params.reasoning as { effort?: unknown } | undefined;
  if (r && typeof r.effort === 'string') return { shape: 'reasoning.effort', value: r.effort };
  return null;
}

function defaultShapeName(protocol: ProtocolId, kind: string): string {
  if (protocol === 'anthropic') return 'output_config.effort';
  if (protocol === 'openai-chat') return kind === 'openrouter' ? 'reasoning.effort' : 'reasoning_effort';
  return 'reasoning.effort';
}

interface DerivedReasoning {
  tiers: Tier[];
  maxSentAs?: 'max' | 'xhigh' | 'high';
  param?: Record<string, string>;
}

/** What the old code does for one id: the reasoning object a template needs, or null when the id has no control. */
function deriveReasoning(providerId: string, id: string): DerivedReasoning | null {
  if (!modelSupportsReasoningEffort(providerId, id)) return null;
  const tiers = availableReasoningTiers(providerId, id).filter((t): t is Tier => t !== 'auto');
  if (tiers.length === 0) return null;
  const legacy = CAT.providers[providerId] as LegacyProvider;
  const kind = KIND[providerId] ?? 'generic';
  const out: DerivedReasoning = { tiers };
  const protocols = Object.keys(legacy.protocols) as Array<'openai' | 'anthropic'>;
  let maxValue: string | null = null;
  for (const proto of protocols) {
    const newProto = NEW_PROTOCOL[proto];
    let shape: string | null = null;
    for (const t of tiers) {
      const s = shapeOf(reasoningParamsFor(providerId, id, t, { protocol: proto, tools: false }));
      if (!s) throw new Error(`no reasoning params for ${providerId}/${id} ${proto} ${t}`);
      if (shape !== null && shape !== s.shape) throw new Error(`shape changes with the tier for ${providerId}/${id}`);
      shape = s.shape;
      if (t === 'max') {
        if (maxValue !== null && maxValue !== s.value) throw new Error(`max value differs between protocols for ${providerId}/${id}`);
        maxValue = s.value;
      }
    }
    if (shape !== null && shape !== defaultShapeName(newProto, kind)) {
      out.param = { ...(out.param ?? {}), [newProto]: shape };
    }
  }
  if (tiers.includes('max')) {
    if (maxValue !== 'max' && maxValue !== 'xhigh' && maxValue !== 'high') throw new Error(`max is sent as ${String(maxValue)} for ${providerId}/${id}`);
    out.maxSentAs = maxValue;
  }
  return out;
}

// ---------------------------------------------------------------- family collection

type Json = Record<string, unknown>;

interface FamilyDraft {
  patterns: string[];
  fields: Json;
}

class Families {
  private readonly drafts = new Map<string, FamilyDraft>();

  add(patterns: readonly string[], field: string, value: unknown): void {
    const key = patterns.join('\u0000');
    const draft = this.drafts.get(key) ?? { patterns: [...patterns], fields: {} };
    if (field in draft.fields) {
      // two rules naming the same patterns and the same top-level field: they must be mergeable by hand
      if (field === 'supports') draft.fields[field] = { ...(draft.fields[field] as Json), ...(value as Json) };
      else if (JSON.stringify(draft.fields[field]) !== JSON.stringify(value)) throw new Error(`conflicting ${field} for ${key}`);
    } else {
      draft.fields[field] = value;
    }
    this.drafts.set(key, draft);
  }

  toArray(): Json[] {
    const literal = (pattern: string): number => [...canon(pattern)].filter((c) => c !== '*').length;
    const best = (d: FamilyDraft): number => Math.max(...d.patterns.map(literal));
    return [...this.drafts.values()]
      .map((d, index) => ({ d, index }))
      .sort((a, b) => best(a.d) - best(b.d) || a.index - b.index)
      .map(({ d }) => ({ match: d.patterns.length === 1 ? (d.patterns[0] as string) : d.patterns, ...d.fields }));
  }
}

// ---------------------------------------------------------------- models

function priceOf(providerId: string, id: string): Json | undefined {
  const row: ModelPrice | undefined = TAB.prices[id];
  if (!row) return undefined;
  const price: Json = { in: row.inputPer1M, out: row.outputPer1M };
  const read = cacheReadRateFor(id, providerId);
  if (read !== TAB.defaultCacheReadRate) price.cacheReadRatio = read;
  const write = cacheWriteRateFor(id, providerId);
  if (write !== TAB.defaultCacheWriteRate) price.cacheWriteRatio = write;
  if (row.longPrompt) price.longPrompt = { over: row.longPrompt.overTokens, in: row.longPrompt.inputPer1M, out: row.longPrompt.outputPer1M };
  return price;
}

function addTableFields(providerId: string, id: string, entry: Json): void {
  const window = getModelContextWindow(id);
  if (window !== TAB.defaultContextWindow) entry.contextWindow = window;
  const cap = MODEL_LEVEL_MAX_OUTPUT[providerId]?.[id];
  if (cap !== undefined) entry.maxOutputTokens = cap;
  const price = priceOf(providerId, id);
  if (price) entry.price = price;
}

function buildModels(providerId: string, legacy: LegacyProvider): Json[] {
  if (NO_RULE_PROVIDERS.includes(providerId)) return []; // SCHEMA 21 #12 and the step text: no models
  const entries: Json[] = [];
  const present = new Set<string>();
  const retired = CAT.retired[providerId] ?? {};
  for (const m of legacy.models) {
    const entry: Json = { id: m.id, name: m.name, description: m.description };
    addTableFields(providerId, m.id, entry);
    if (providerId === 'openai') entry.supports = { responses: true }; // D03: the 7 listed ids only
    entries.push(entry);
    present.add(m.id);
  }
  for (const [key, target] of Object.entries(retired)) {
    if (present.has(key)) throw new Error(`${providerId}: retired key ${key} is also listed`);
    if (!legacy.models.some((m) => m.id === target)) throw new Error(`${providerId}: replacement ${target} of ${key} is not listed`);
    const entry: Json = { id: key, replacedBy: target };
    addTableFields(providerId, key, entry);
    entries.push(entry);
    present.add(key);
  }
  const rows = legacyRows();
  const carried = GLOBAL_TABLE_PROVIDERS.includes(providerId)
    ? rows
    : Object.entries(ORPHAN_ROWS).filter(([, homes]) => homes.includes(providerId)).map(([row]) => row);
  for (const row of carried) {
    if (present.has(row)) continue;
    const entry: Json = { id: row, hidden: true };
    addTableFields(providerId, row, entry);
    entries.push(entry);
    present.add(row);
  }
  return entries;
}

// ---------------------------------------------------------------- families of a provider

function isGlobal(providerId: string): boolean {
  return GLOBAL_TABLE_PROVIDERS.includes(providerId);
}

function buildFamilies(providerId: string, notes: Approximation[]): Json[] {
  if (NO_RULE_PROVIDERS.includes(providerId)) return [];
  const fam = new Families();
  const vendors = vendorsOf(providerId);
  const inScope = (canonicalStem: string): boolean => isGlobal(providerId) || vendors.has(vendorOf(canonicalStem));

  // supports.* of the whole provider
  const base: Json = {};
  if (requiresDefaultTemperature(providerId)) base.temperature = false; // openai (providers.ts:624)
  if (providerId === 'openai') base.responses = false; // D03: unlisted ids stay on chat completions
  if (IMAGE_PROVIDERS.includes(providerId)) base.images = true;
  if (Object.keys(base).length > 0) fam.add(['*'], 'supports', base);

  // temperature, top_p, top_k: the list in providers.ts:1100 (read through the seam), DASH, canonical (1112-1115)
  if (!requiresDefaultTemperature(providerId)) {
    const stems = CAT.samplingRejected.map((s) => dash(canonicalModelId(s))).filter((s) => inScope(s.text));
    for (const s of stems) {
      for (const id of coveredIds(s)) {
        if (!modelRejectsSamplingParams(id)) throw new Error(`sampling stem ${s.text}: old rule accepts ${id}`);
      }
    }
    if (stems.length > 0) fam.add(patternsOf(stems), 'supports', { temperature: false });
  }

  // output floors and the request timeout: functions of the id alone, discovered; stems with the same value share a family
  const floorGroups = new Map<string, { floor: Json; stems: Stem[] }>();
  for (const stem of discoverStems(floorProfile).filter((s) => inScope(s.text))) {
    const rep = representative(stem);
    const def = minResponseTokensFor(rep, 'auto');
    const max = minResponseTokensFor(rep, 'max');
    for (const t of ['low', 'medium', 'high'] as const) {
      if (minResponseTokensFor(rep, t) !== def) throw new Error(`floor of ${rep} differs for ${t}`);
    }
    const floor: Json = { default: def };
    if (max !== def) floor.max = max;
    const key = JSON.stringify(floor);
    const group = floorGroups.get(key) ?? { floor, stems: [] };
    group.stems.push(stem);
    floorGroups.set(key, group);
  }
  for (const group of floorGroups.values()) fam.add(patternsOf(group.stems), 'outputFloor', group.floor);
  const timeoutGroups = new Map<number, Stem[]>();
  for (const stem of discoverStems(timeoutProfile).filter((s) => inScope(s.text))) {
    const ms = minRequestTimeoutMsFor(representative(stem));
    timeoutGroups.set(ms, [...(timeoutGroups.get(ms) ?? []), stem]);
  }
  for (const [ms, stems] of timeoutGroups) fam.add(patternsOf(stems), 'requestTimeoutMs', ms);

  // tools: functions of (provider, id), discovered per provider (only `openai` answers true)
  const offStems = discoverStems((id) => String(toolsForceReasoningOff(providerId, id, 'chat')));
  const chatStems = discoverStems((id) => String(chatCompletionsCannotCallTools(providerId, id, 'chat')));

  // reasoning
  for (const group of reasoningGroups(providerId)) {
    const patterns = patternsOf(group.stems);
    if (group.exclude) {
      fam.add(patterns, 'reasoning', null);
      continue;
    }
    // every stem of the group must derive the same object, and so must the ids the stem is meant to cover
    let derived: DerivedReasoning | null = null;
    let first = '';
    for (const stem of group.stems) {
      const d = deriveReasoning(providerId, representative(stem));
      if (!d) throw new Error(`${providerId}: reasoning stem ${stem.text} has no control in the old code (${group.source})`);
      if (derived && JSON.stringify(d) !== JSON.stringify(derived)) {
        throw new Error(`${providerId}: stems ${first} and ${stem.text} derive different reasoning (${group.source})`);
      }
      if (!derived) {
        derived = d;
        first = stem.text;
      }
      for (const id of coveredIds(stem)) {
        if (JSON.stringify(deriveReasoning(providerId, id)) !== JSON.stringify(d)) {
          throw new Error(`${providerId}: stem ${stem.text} has the wrong style at ${id} (${group.source})`);
        }
      }
    }
    const d = derived as DerivedReasoning;
    const reasoning: Json = { tiers: d.tiers };
    if (d.maxSentAs) reasoning.maxSentAs = d.maxSentAs;
    if (d.param) reasoning.param = d.param;
    fam.add(patterns, 'reasoning', reasoning);
  }
  if (providerId === 'openai') {
    // the gpt-6-sol / luna "none with tools" rule: merged into the reasoning of the gpt-6* family
    if (offStems.length > 0) fam.add(patternsOf(offStems), 'reasoning', { offWithTools: true });
    if (chatStems.length > 0) fam.add(patternsOf(chatStems), 'supports', { toolsOnChat: false });
  } else if (offStems.length > 0 || chatStems.length > 0) {
    throw new Error(`${providerId}: unexpected tool restrictions found`);
  }

  if (providerId === 'anthropic') {
    notes.push({
      rule: 'Opus 4.x effort control for a two-digit or longer numeric minor',
      where: 'anthropic.families reasoning (providers.ts:1482 `opus-4-([5-9]|\\d\\d)`)',
      how: 'claude-opus-4-5* to claude-opus-4-9* as raw prefixes; the \\d\\d branch of 3.x also takes the two-digit minors 00 to 49 and the date 4-20250514 (4-50 to 4-99 are already covered by the prefixes); those are left out, as in the example family and SCHEMA 20 Q15',
      differsOn: 'claude-opus-4-DD... : DD two digits 00 to 49 (4-05, 4-10, 4-49) and the date id 4-20250514; also with a vendor prefix or other case. 4-50 to 4-99 do NOT differ',
    });
  }
  return fam.toArray();
}

// ---------------------------------------------------------------- protocols and provider

function authOf(providerId: string, proto: 'openai' | 'anthropic', legacy: LegacyProvider): string {
  if (legacy.noApiKey) return providerId === 'ollama' ? 'none' : 'bearer-optional';
  if (proto === 'anthropic' && (providerId === 'z.ai' || providerId === 'z.ai-cn')) return 'bearer'; // SCHEMA 21 #4
  return legacy.protocols[proto]?.authHeader === 'x-api-key' ? 'x-api-key' : 'bearer';
}

function buildProtocols(providerId: string, legacy: LegacyProvider): Json[] {
  const out: Json[] = [];
  const order: Array<'openai' | 'anthropic'> =
    legacy.defaultProtocol === 'anthropic' ? ['anthropic', 'openai'] : ['openai', 'anthropic'];
  for (const proto of order) {
    const cfg = legacy.protocols[proto];
    if (!cfg) continue;
    const entry: Json = {
      protocol: NEW_PROTOCOL[proto],
      baseUrl: cfg.baseUrl,
      auth: authOf(providerId, proto, legacy),
      nativeTools: cfg.supportsNativeTools ?? false,
    };
    if (providerId === 'openrouter' && proto === 'openai') entry.headers = { 'HTTP-Referer': 'https://codeep.dev', 'X-Title': 'Codeep' };
    const mac =
      ((providerId === 'z.ai' || providerId === 'z.ai-cn') && proto === 'anthropic') ||
      ((providerId === 'minimax' || providerId === 'minimax-cn') && proto === 'openai');
    if (mac) entry.preferredBy = ['mac'];
    out.push(entry);
    const declared = proto === 'openai' ? legacy.protocols.openai?.responses : undefined;
    if (declared) {
      const responses: Json = { protocol: 'openai-responses', baseUrl: cfg.baseUrl, auth: 'bearer', nativeTools: true };
      if (declared.dialect !== 'openai') responses.responsesDialect = declared.dialect;
      out.push(responses);
    }
  }
  if (providerId === 'google') {
    out.push({
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      auth: 'x-goog-api-key',
      nativeTools: true,
      preferredBy: ['mac'],
    });
  }
  return out;
}

function stripQuery(url: string): string {
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}

function buildProvider(providerId: string, notes: Approximation[]): Json {
  const legacy = CAT.providers[providerId] as LegacyProvider;
  const out: Json = {
    id: providerId,
    name: legacy.name,
    kind: KIND[providerId] ?? 'generic',
    description: legacy.description,
  };
  if (legacy.hint) out.hint = legacy.hint;
  if (legacy.subscribeUrl) out.keyUrl = stripQuery(legacy.subscribeUrl);
  if (legacy.envKey) out.envKey = providerId === 'z.ai' ? [legacy.envKey, 'ZHIPUAI_API_KEY'] : legacy.envKey;
  out.flatFee = legacy.flatFee === true;
  out.protocols = buildProtocols(providerId, legacy);
  const quirks: Json = {};
  if (legacy.noStreamWithTools) quirks.noStreamWithTools = true;
  if (legacy.useMaxCompletionTokens) quirks.useMaxCompletionTokens = true;
  if (legacy.maxOutputTokens !== undefined) quirks.maxOutputTokens = legacy.maxOutputTokens;
  out.quirks = quirks;
  if (legacy.defaultModel) out.defaultModel = legacy.defaultModel;
  const endpoint = ENDPOINT[providerId] ?? null;
  if ((endpoint !== null) !== (legacy.dynamicModels === true)) throw new Error(`${providerId}: dynamicModels and ENDPOINT disagree`);
  out.models = { list: buildModels(providerId, legacy), endpoint };
  out.families = buildFamilies(providerId, notes);
  return out;
}

// ---------------------------------------------------------------- the self-check

function variantsOfId(id: string): string[] {
  const out = new Set<string>([id, id.toUpperCase(), `vendor/${id}`, `${id}-20261001`, `${id}x`, id.replace(/\./g, '-'), id.replace(/-/g, '.')]);
  return [...out];
}

/**
 * The generator refuses to write a template that disagrees with the old code on the ids it is meant to cover:
 * the own ids of the provider (every table field), the ids of its vendors that the rules name (every rule field), and
 * their usual variants. This is NOT the proof of step 3.2 (the golden test is, with a probe set the generator never
 * reads); it keeps a broken stem from ever reaching a file.
 */
function selfCheck(providerId: string, config: ProviderConfig): void {
  const legacy = CAT.providers[providerId] as LegacyProvider;
  const ids = new Set<string>();
  for (const own of ownIdsOf(providerId)) for (const v of variantsOfId(own)) ids.add(v);
  if (!NO_RULE_PROVIDERS.includes(providerId)) {
    const vendors = vendorsOf(providerId);
    for (const id of universe()) if (isGlobal(providerId) || vendors.has(vendorOf(id))) for (const v of variantsOfId(id)) ids.add(v);
    for (const group of reasoningGroups(providerId)) {
      for (const stem of group.stems) {
        if (stem.text.startsWith('*')) continue;
        for (const id of coveredIds(stem)) ids.add(id);
      }
    }
  }
  // Table fields (context, price, replacedBy) are checked on the own ids and on their variants, except a variant that is
  // itself another row of the tables (`glm-5.3-flash` + `x` is the row `glm-5.3-flashx`, which z.ai does not carry).
  const ownIds = ownIdsOf(providerId);
  const foreignRows = new Set(legacyRows().filter((r) => !ownIds.includes(r)).map((r) => canonicalModelId(r)));
  const ownVariants = new Set<string>();
  for (const o of ownIds) {
    for (const v of variantsOfId(o)) if (v === o || !foreignRows.has(canonicalModelId(v))) ownVariants.add(v);
  }
  const protocols = Object.keys(legacy.protocols) as Array<'openai' | 'anthropic'>;
  const problems: string[] = [];
  for (const id of ids) {
    const m = resolveModel(config, id);
    const check = (what: string, oldValue: unknown, newValue: unknown): void => {
      if (JSON.stringify(oldValue) !== JSON.stringify(newValue)) problems.push(`${providerId} ${JSON.stringify(id)} ${what}: old ${JSON.stringify(oldValue)} new ${JSON.stringify(newValue)}`);
    };
    check('temperature rejected', requiresDefaultTemperature(providerId) || modelRejectsSamplingParams(id), !m.supports.temperature);
    for (const t of ALL_TIERS) check(`floor ${t}`, minResponseTokensFor(id, t), m.outputFloor ? (t === 'max' ? m.outputFloor.max ?? m.outputFloor.default ?? 0 : m.outputFloor.default ?? 0) : 0);
    check('timeout', minRequestTimeoutMsFor(id), m.requestTimeoutMs);
    check('reasoning gate', modelSupportsReasoningEffort(providerId, id), availableTiers(m).length > 0);
    check('tiers', availableReasoningTiers(providerId, id), selectableTiers(m));
    for (const proto of protocols) {
      for (const t of ALL_TIERS) {
        for (const tools of [false, true]) {
          check(`reasoning ${proto} ${t} tools=${tools}`, reasoningParamsFor(providerId, id, t, { protocol: proto, tools }), reasoningFields(m, NEW_PROTOCOL[proto], config.kind, t, tools));
        }
      }
    }
    check('offWithTools', toolsForceReasoningOff(providerId, id, 'chat'), m.reasoning?.offWithTools === true);
    check('toolsOnChat', chatCompletionsCannotCallTools(providerId, id, 'chat'), !m.supports.toolsOnChat);
    if (ownVariants.has(id)) {
      check('context', getModelContextWindow(id), m.contextWindow);
      check('replacedBy', replacementModelFor(providerId, id) ?? null, m.replacedBy ?? null);
      check('price', TAB.prices[id] ? [TAB.prices[id]?.inputPer1M, TAB.prices[id]?.outputPer1M] : null, m.price ? [m.price.in, m.price.out] : null);
      check('cap', getEffectiveMaxTokens(providerId, 200000), Math.min(200000, config.quirks.maxOutputTokens ?? Infinity));
    }
  }
  if (problems.length > 0) {
    throw new Error(`template ${providerId} disagrees with the old code:\n${problems.slice(0, 30).join('\n')}${problems.length > 30 ? `\n... ${problems.length - 30} more` : ''}`);
  }
}

// ---------------------------------------------------------------- bundle.ts (step 3.3a, A1)

/**
 * The bytes of `bundle.ts`: every template's exact text as a string constant, keyed by provider id. The runtime reads
 * the providers from here (src/config/providerRegistry.ts) because `tsc` compiles .ts files only: the .json files never
 * reach `dist`, and the package ships `dist/**` alone. The module imports nothing. Each text is written with
 * JSON.stringify (the line and paragraph separators, legal in JSON but not in every JS reader, are escaped too).
 */
function buildBundle(files: GeneratedFile[]): GeneratedFile {
  const lines = [
    '/**',
    ' * GENERATED by scripts/generate-legacy-templates.ts from src/config/legacyTemplates/generate.ts. DO NOT EDIT.',
    ' *',
    ' * The exact text of the 24 legacy provider templates (providers.json v1 documents, one provider each), as the compiled',
    ' * package carries them. legacyTemplates.test.ts requires every text here to equal the .json file of the same id byte for',
    ' * byte and this file to equal what the generator writes. Deleted with the templates in 4.1.',
    ' */',
    '',
    'export const LEGACY_TEMPLATE_TEXTS: Readonly<Record<string, string>> = Object.freeze({',
  ];
  for (const file of files) {
    const id = file.name.replace(/\.json$/, '');
    const literal = JSON.stringify(file.text).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    lines.push(`  ${JSON.stringify(id)}: ${literal},`);
  }
  lines.push('});', '');
  return { name: 'bundle.ts', text: lines.join('\n') };
}

// ---------------------------------------------------------------- entry point

/** Generates all templates in memory. Deterministic: the same 3.14.0 code gives the same bytes. */
export function generateLegacyTemplates(): GeneratorResult {
  const approximations: Approximation[] = [];
  const files: GeneratedFile[] = [];
  const stats: TemplateStats[] = [];

  // every row must have a decision
  const owned = new Set<string>();
  for (const id of LEGACY_PROVIDER_IDS) for (const own of ownIdsOf(id)) owned.add(own);
  for (const row of legacyRows()) {
    if (!owned.has(row) && !(row in ORPHAN_ROWS)) throw new Error(`table row ${row} is nobody's own id and not in ORPHAN_ROWS`);
  }
  for (const [row, homes] of Object.entries(ORPHAN_ROWS)) {
    if (!legacyRows().includes(row)) throw new Error(`ORPHAN_ROWS names ${row}, which is not a row`);
    for (const home of homes) if (!(home in CAT.providers)) throw new Error(`ORPHAN_ROWS: unknown provider ${home}`);
  }

  for (const id of LEGACY_PROVIDER_IDS) {
    const provider = buildProvider(id, approximations);
    const doc = { schemaVersion: 1, providers: [provider] };
    const text = `${JSON.stringify(doc, null, 2)}\n`;
    const loaded = parse(text, { client: 'cli' });
    const loadedProvider = loaded.providers[0];
    if (!loaded.fileValid || !loadedProvider?.config || loadedProvider.disabled) {
      throw new Error(`template ${id} does not load: ${JSON.stringify(loaded.diagnostics.slice(0, 5))}`);
    }
    selfCheck(id, loadedProvider.config);
    files.push({ name: `${id}.json`, text });
    const models = (provider.models as { list: Json[] }).list;
    const families = provider.families as Json[];
    const sizes = families.map((f) => (Array.isArray(f.match) ? (f.match as string[]).length : 1));
    stats.push({
      id,
      models: models.length,
      visible: models.filter((m) => m.hidden !== true && m.replacedBy === undefined).length,
      families: families.length,
      patterns: sizes.reduce((a, b) => a + b, 0),
      maxPatternsInFamily: sizes.length ? Math.max(...sizes) : 0,
    });
  }
  return { files, bundle: buildBundle(files), stats, approximations };
}
