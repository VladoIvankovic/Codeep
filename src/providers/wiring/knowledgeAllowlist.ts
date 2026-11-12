/**
 * The differences between the recorded knowledge corpus (the 3.14.0 callers) and the live callers that are INTENDED, each
 * with its reason and a predicate over one difference and the CASE it belongs to (the recorded cells, the live cells, and
 * the live cells of every other case, for the relations a predicate checks: "this equals what the plain scenario gave").
 *
 * Rules the corpus test enforces: a difference that no entry accepts fails; a difference that two entries accept fails; an
 * entry that accepts nothing fails; every provider and model an entry lists in `mustHit*` must really occur among the
 * differences it accepts (so dropping the code that makes the difference cannot go unnoticed). knowledgeAllowlist.test.ts holds
 * the negative controls: synthetic differences that must NOT be accepted, so a predicate cannot be widened unnoticed (the 3.3a
 * allowances and their controls are src/providers/wiring/allowlist.ts and allowlist.test.ts).
 *
 * The facts a predicate uses (which ids a provider owns, the retired map, the old price rows, the prototype names) are
 * written here or read from the OLD catalogue through the seam, never from a template or from the code under test: a
 * template that drifts cannot widen its own excuse. One exception: the orphan rows (ids the old tables price that no provider
 * lists) are parked on their home providers by the generator (`ORPHAN_ROWS`); a drift that REMOVES a home widens `1-not-own`
 * for that pair and is pinned by a control, one that ADDS a home narrows it and fails loudly.
 *
 * Steps 3.3b and 3.3c. Six entries (the first four are 3.3b's, the last two were added in 3.3c):
 *   1-not-own          SCHEMA 21 #1 and #12  price, cost, cache rates and the reports of an id the provider does not list
 *   15-prototype-names SCHEMA 21 #15         ids (or providers) named like a member of Object.prototype: 3.x answered a function,
 *                                            a NaN cost, a report that threw, a "replacement" that was Object itself
 *   15.4-negative-reported  (no number)      a negative amount reported by a provider is not taken; the cost is the priced one
 *   e4-pricing-per-provider  SCHEMA 21 #1    the table of `/usage --detail` lists the active provider's visible models
 *   15-persona-prototype-provider SCHEMA 21 #15 (added in 3.3c)  a bot pinned to `constructor/<model>`: isPersonalityModelPreferenceValid THREW
 *                            ("Cannot read properties of undefined (reading 'some')"), the provider is unknown now and the bot is just not valid
 *   13-rewind-unselectable-provider  (3.3e spec E13)  /rewind of a checkpoint whose provider cannot be selected keeps the active model and names the active provider
 *   15-rewind-prototype-provider SCHEMA 21 #15 (added in 3.3c)  /rewind of a checkpoint whose PROVIDER is named like a member of Object.prototype:
 *                            3.14.0's setProvider accepted it (this corpus' config spy let it write undefined; the real store throws
 *                            there), setProvider refuses it now and the checkpoint is restored on the active provider
 *   35b1-profile-unknown-provider  (3.5b1 O6(c))  applyProfile of a profile that names a provider the registry does not hold writes the first provider the CLI can use (z.ai) with its
 *                            default model; 3.14.0 wrote the profile as it stood and left the fallback to the next getCurrentProvider (a provider with the model of another)
 * #9 (price, replacement and Responses by the raw match) produces no difference at all: both sides are raw.
 * Also NOT here, on purpose: a last-digit difference of a printed money figure (the corpus compares those with a
 * tolerance of one unit, knowledge.ts putText) and a number that differs in the 12th digit (relative tolerance).
 */
import { ORPHAN_ROWS } from '../../config/legacyTemplates/generate';
import { formatTokenThreshold } from '../../utils/tokenTracker';
import { CAT, MIXES, TABLES } from './knowledge';
import type { CellDifference, Cells, KSpec } from './knowledge';

export interface Allowance {
  id: string;
  /** SCHEMA 21 number, or a note when there is none. */
  schema: string;
  reason: string;
  accepts: (d: CellDifference, live: ReadonlyMap<string, Cells>) => boolean;
  /** Providers that must occur among the accepted differences. */
  mustHitProviders: readonly string[];
  /** Models that must occur among the accepted differences. */
  mustHitModels?: readonly string[];
}

// ---------------------------------------------------------------- independent knowledge of the old catalogue

const hasOwn = (object: object | undefined, key: string): boolean => object !== undefined && Object.prototype.hasOwnProperty.call(object, key);

/** SCHEMA 19.1: these two forward arbitrary ids and carry every row of the old global tables as hidden entries. */
export const GLOBAL_PROVIDERS: ReadonlySet<string> = new Set(['openrouter', 'modelscope']);
/** Every name an object has from Object.prototype (3.x tables were plain objects, so these names found a function). */
export const PROTOTYPE_NAMES: ReadonlySet<string> = new Set(Object.getOwnPropertyNames(Object.prototype));

const OWN = new Map<string, Set<string>>();
for (const [providerId, provider] of Object.entries(CAT.providers)) {
  const ids = new Set<string>(provider.models.map((m) => m.id));
  for (const key of Object.keys(CAT.retired[providerId] ?? {})) ids.add(key);
  for (const [row, homes] of Object.entries(ORPHAN_ROWS)) if (homes.includes(providerId)) ids.add(row);
  OWN.set(providerId, ids);
}

/** The id is listed by the provider in 3.14.0: its model list, its retired map, or a row the templates park on it. */
export function isOwnId(provider: string, model: string): boolean {
  return OWN.get(provider)?.has(model) === true;
}
/** A provider or a model named like a member of Object.prototype. */
export function isPrototypePair(provider: string, model: string): boolean {
  return PROTOTYPE_NAMES.has(provider) || PROTOTYPE_NAMES.has(model);
}
/** SCHEMA 21 #1/#12: the provider's own table does not carry this id (custom, ollama and unknown providers carry none). */
export function isNotOwn(provider: string, model: string): boolean {
  return !GLOBAL_PROVIDERS.has(provider) && !isOwnId(provider, model);
}

/** The old cells of a case show a 3.x defect of SCHEMA 21 #15: a NaN, a function or an object where a number or text belongs, or a throw. */
const DEFECT = /NaN|<function>|<object>|throw:/;
function oldHasDefect(d: CellDifference): boolean {
  return DEFECT.test(JSON.stringify(d.oldCells));
}

// ---------------------------------------------------------------- reading cells

const asRecord = (value: unknown): Record<string, unknown> => (value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {});
const rowsOf = (cells: Cells, name: string): unknown[][] => (Array.isArray(cells[name]) ? (cells[name] as unknown[][]) : []);
const sessionCost = (cells: Cells): unknown => asRecord(cells.session).cost;
const sessionBillable = (cells: Cells): unknown => asRecord(cells.session).billable;
const savingsOf = (cells: Cells): unknown => asRecord(cells.cache).savings;
const isNum = (value: unknown): value is number => typeof value === 'number';
const near = (a: unknown, b: unknown): boolean => isNum(a) && isNum(b) && Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b));

const BD_FIELD = /^bd(-?\d+)\[(\d+)\]\[(\d+)\]$/;
const COST_COLUMN = 6;
const TEXT_FIELD = /^(report|detail)(\.h|\$|\$\[\d+\])?$/;
const CASE_FIELDS = new Set(['command', 'messages', 'directIsReport', 'hasPricingHeader']);
const RATE_FIELD = /^cache\.(read|write)Rates(\[\d+\])?$/;

/** The text cell as a string when it is stored whole (a hash cannot be read). */
const textOf = (cells: Cells, name: string): string | null => (typeof cells[name] === 'string' ? (cells[name] as string) : null);

/** The key of the case of the same pair and another scenario, if it was run. */
function sibling(spec: KSpec, scenario: string): string {
  return JSON.stringify([spec.kind, spec.provider, spec.model, spec.cls, scenario, spec.full]);
}
function siblingCells(d: CellDifference, live: ReadonlyMap<string, Cells>, scenario: string): Cells | undefined {
  const exact = live.get(sibling(d.spec, scenario));
  if (exact) return exact;
  // `full` differs between scenarios of the same pair
  return live.get(JSON.stringify([d.spec.kind, d.spec.provider, d.spec.model, d.spec.cls, scenario, d.spec.full === 1 ? 0 : 1]));
}

// ---------------------------------------------------------------- the entries

/** Whether the OLD cells of a prototype-named case show the defect (a NaN, a function, a throw) and the NEW cells do not. */
function defectGone(d: CellDifference): boolean {
  return oldHasDefect(d) && !DEFECT.test(JSON.stringify(d.newCells));
}

/** The cost-like numeric cells: a row's cost, the totals, the savings. */
function isCostField(field: string): boolean {
  const bd = BD_FIELD.exec(field);
  return (bd !== null && Number(bd[3]) === COST_COLUMN) || field === 'session.cost' || field === 'session.billable' || field === 'cache.savings';
}

/** The live cells of the same provider and scenario for the id no provider lists (`zzz-no-such-model`), if that case was run. */
function unknownIdCells(d: CellDifference, live: ReadonlyMap<string, Cells>): Cells | undefined {
  const { kind, provider, scenario, full } = d.spec;
  return live.get(JSON.stringify([kind, provider, 'zzz-no-such-model', 'unknown', scenario, full]))
    ?? live.get(JSON.stringify([kind, provider, 'zzz-no-such-model', 'unknown', scenario, full === 1 ? 0 : 1]));
}

/** Whether the NEW cell(s) of the difference equal those of the unknown id: the same money figures, flags, command and (when stored whole) text. */
function sameAsUnknownId(d: CellDifference, live: ReadonlyMap<string, Cells>): boolean {
  const base = unknownIdCells(d, live);
  if (!base) return false;
  if (CASE_FIELDS.has(d.field)) return JSON.stringify(d.newCells[d.field]) === JSON.stringify(base[d.field]);
  const name = d.field.startsWith('report') ? 'report' : 'detail';
  if (JSON.stringify(d.newCells[`${name}$`]) !== JSON.stringify(base[`${name}$`])) return false;
  const now = textOf(d.newCells, name);
  const then = textOf(base, name);
  return now === null || then === null || now === then.split('zzz-no-such-model').join(d.spec.model);
}

function acceptsPrototype(d: CellDifference, live: ReadonlyMap<string, Cells>): boolean {
  const { provider, model, kind, scenario } = d.spec;
  if (!isPrototypePair(provider, model)) return false;
  switch (kind) {
    case 'context': {
      const baseline = live.get(JSON.stringify(['context', provider, 'zzz-no-such-model', 'unknown', '', 0]))?.ctx;
      return d.field === 'ctx' && (d.old === '<function>' || d.old === '<object>') && d.new === baseline && isNum(baseline);
    }
    case 'cost': {
      if (!defectGone(d)) return false;
      if (isCostField(d.field)) return d.new === 0;
      if (RATE_FIELD.test(d.field)) return d.new === '[]' || d.new === '<absent>';
      // a report, a detail, a command, a message count or a layout flag: only when the new cells are those of the UNKNOWN id of
      // the same provider in the same scenario (the model name aside), which is what #15 says a prototype-named id now is
      if (TEXT_FIELD.test(d.field) || CASE_FIELDS.has(d.field)) {
        return scenario !== '' && sameAsUnknownId(d, live) && (d.field !== 'command' || d.new === 'ok');
      }
      return false;
    }
    case 'profile':
    case 'rewind':
    case 'startup':
    case 'persona': {
      // the old code "replaced" an id that is no retired id: the lookup walked the prototype chain of a plain object
      if (hasOwn(CAT.retired, provider) && hasOwn(CAT.retired[provider], model)) return false;
      if (d.field === 'model') return d.new === model && d.old !== model;
      if (d.field === 'shown') return typeof d.new === 'string' && d.new.includes(`Model: \`${model}\``) && !d.new.includes('no longer offered');
      if (d.field === 'runtime[1]') return d.new === model && d.old !== model;
      if (kind === 'startup' && d.field === 'provider') return d.new === provider && d.old === '<absent>';
      if (kind === 'startup' && d.field === 'thrown') return typeof d.old === 'string' && d.old.startsWith('throw: Setting a value of type') && d.new === '<absent>';
      return false;
    }
    default:
      return false;
  }
}

/** Every money figure the new report printed is zero: nothing was priced. */
function noMoneyLeft(cells: Cells, name: string): boolean {
  const figures = cells[`${name}$`];
  return Array.isArray(figures) && figures.every((f) => f === 0);
}

/** The old price of an id exists and the new answer is "no price": the cost fields go to zero, the reports show no money. */
function acceptsNotOwnSingle(d: CellDifference): boolean {
  const { provider, model } = d.spec;
  if (!isNotOwn(provider, model) || oldHasDefect(d)) return false;
  const movedToUnpriced = (isNum(sessionCost(d.oldCells)) && (sessionCost(d.oldCells) as number) > 0 && sessionCost(d.newCells) === 0)
    || (isNum(savingsOf(d.oldCells)) && (savingsOf(d.oldCells) as number) > 0 && savingsOf(d.newCells) === 0);
  if (isCostField(d.field)) return isNum(d.old) && d.old > 0 && d.new === 0;
  if (RATE_FIELD.test(d.field)) return movedToUnpriced && (d.new === '[]' || d.new === '<absent>');
  if (TEXT_FIELD.test(d.field)) {
    if (!movedToUnpriced) return false;
    const name = d.field.startsWith('report') ? 'report' : 'detail';
    // nothing is priced any more: no positive money figure is left in the new text (the old one had them)
    return noMoneyLeft(d.newCells, name);
  }
  return false;
}

/** A mixed scope: the records of a provider that does not list the model are priced 0 now; the totals fall by exactly their old cost. */
function acceptsNotOwnMixed(d: CellDifference): boolean {
  const records = MIXES[d.spec.scenario] ?? [];
  const foreign = new Set(records.filter((r) => isNotOwn(r.provider, r.model)).map((r) => `${r.provider}/${r.model}`));
  if (foreign.size === 0) return false;
  const bd = BD_FIELD.exec(d.field);
  const oldRows = (name: string) => rowsOf(d.oldCells, name);
  const foreignOldCost = (flatToo: boolean) => oldRows('bd0')
    .filter((row) => foreign.has(`${row[0]}/${row[1]}`) && (flatToo || !isFlatProvider(String(row[0]))))
    .reduce((sum, row) => sum + (isNum(row[COST_COLUMN]) ? (row[COST_COLUMN] as number) : 0), 0);
  if (bd) {
    const row = oldRows(`bd${bd[1]}`)[Number(bd[2])];
    return Number(bd[3]) === COST_COLUMN && row !== undefined && foreign.has(`${row[0]}/${row[1]}`) && isNum(d.old) && d.old > 0 && d.new === 0;
  }
  if (d.field === 'session.cost') return near(d.new, (d.old as number) - foreignOldCost(true));
  if (d.field === 'session.billable') return near(d.new, (d.old as number) - foreignOldCost(false));
  if (TEXT_FIELD.test(d.field)) {
    const name = d.field.startsWith('report') ? 'report' : 'detail';
    const whole = textOf(d.newCells, name);
    return whole === null || whole.includes(name === 'report' ? 'have no pricing entry' : '(no pricing data)');
  }
  return false;
}

/** Whether a provider id is a flat-fee provider in 3.14.0 (the old catalogue). */
function isFlatProvider(provider: string): boolean {
  return hasOwn(CAT.providers, provider) && CAT.providers[provider].flatFee === true;
}

function acceptsNotOwn(d: CellDifference): boolean {
  if (d.spec.kind === 'cost') return acceptsNotOwnSingle(d);
  if (d.spec.kind === 'mixed') return acceptsNotOwnMixed(d);
  return false;
}

function acceptsNotOwnContext(d: CellDifference, live: ReadonlyMap<string, Cells>): boolean {
  const { provider, model } = d.spec;
  if (d.spec.kind !== 'context' || !isNotOwn(provider, model) || d.field !== 'ctx') return false;
  const baseline = live.get(JSON.stringify(['context', provider, 'zzz-no-such-model', 'unknown', '', 0]))?.ctx;
  // the old global row (a number) gives way to what the provider answers for an id it knows nothing about
  return isNum(d.old) && isNum(baseline) && d.new === baseline && d.old !== baseline;
}

/**
 * A negative amount reported by the provider is not taken (SCHEMA 15.4 and costOfCall accept 0 and up): the record is
 * priced from the resolved price like a record with no reported amount. Proof: the scenario `rep-neg` writes the very
 * usage of `plain`, so the live cells must equal those of `plain` for the same pair.
 */
function acceptsNegativeReported(d: CellDifference, live: ReadonlyMap<string, Cells>): boolean {
  const { scenario, kind } = d.spec;
  if (kind !== 'cost' || scenario !== 'rep-neg' || oldHasDefect(d)) return false;
  const plain = siblingCells(d, live, 'plain');
  if (!plain) return false;
  const bd = BD_FIELD.exec(d.field);
  if (bd && Number(bd[3]) === COST_COLUMN) {
    return d.old === -0.5 && near(d.new, rowsOf(plain, `bd${bd[1]}`)[Number(bd[2])]?.[COST_COLUMN]);
  }
  if (d.field === 'session.cost') return d.old === -0.5 && near(d.new, sessionCost(plain));
  if (d.field === 'session.billable') return sessionCost(d.oldCells) === -0.5 && near(d.new, sessionBillable(plain));
  if (TEXT_FIELD.test(d.field)) {
    // the report is the one `plain` gives; the old one still carried the negative figure
    const name = d.field.startsWith('report') ? 'report' : 'detail';
    return d.oldCells.session !== undefined && sessionCost(d.oldCells) === -0.5 && JSON.stringify(d.newCells[name]) === JSON.stringify(plain[name]) && JSON.stringify(d.newCells[`${name}$`]) === JSON.stringify(plain[`${name}$`]);
  }
  return false;
}

const HEADER = ['| Model | Input | Output |', '|---|---|---|'];

/** The rows of the pricing table 3.14.0 would give the provider's VISIBLE models (old list order, old price rows): what E4 says the new table shows. */
export function expectedPricingLines(provider: string): string[] {
  const out = [...HEADER];
  const models = hasOwn(CAT.providers, provider) ? CAT.providers[provider].models : [];
  for (const m of models) {
    if (!hasOwn(TABLES.prices, m.id)) continue;
    const row = TABLES.prices[m.id];
    out.push(`| ${m.id} | $${row.inputPer1M.toFixed(3)} | $${row.outputPer1M.toFixed(3)} |`);
    if (row.longPrompt) {
      out.push(`| ${m.id} · prompt over ${formatTokenThreshold(row.longPrompt.overTokens)} tokens | $${row.longPrompt.inputPer1M.toFixed(3)} | $${row.longPrompt.outputPer1M.toFixed(3)} |`);
    }
  }
  return out;
}

function acceptsPricingTable(d: CellDifference): boolean {
  if (d.spec.kind !== 'pricing' || !d.field.startsWith('pricing')) return false;
  const old = d.oldCells.pricing;
  const now = d.newCells.pricing;
  // the old table is every row of every provider; the new one is exactly this provider's visible priced models
  return Array.isArray(old) && old.length > 40 && JSON.stringify(now) === JSON.stringify(expectedPricingLines(d.spec.provider)) && d.newCells.command === 'ok';
}

/**
 * A checkpoint of a provider named like a member of Object.prototype, restored while another provider is active: every live
 * cell is the one of the UNKNOWN provider's checkpoint in the same situation (the provider's own id aside, where the text names
 * it). Only the `switch` scenario calls setProvider; `same` cannot occur for a provider that is not in the catalogue.
 */
function acceptsRewindPrototypeProvider(d: CellDifference, live: ReadonlyMap<string, Cells>): boolean {
  const { kind, provider, model, cls, scenario, full } = d.spec;
  if (kind !== 'rewind' || scenario !== 'switch' || !PROTOTYPE_NAMES.has(provider)) return false;
  // a model that is a prototype name too ('constructor', 'name', 'length') has its own entry for the model and the text
  // (15-prototype-names); this one takes what that entry does not, so that no difference has two
  if (acceptsPrototype(d, live)) return false;
  const baseline = live.get(JSON.stringify(['rewind', 'no-such-provider', model, cls, 'switch', full]));
  if (!baseline) return false;
  // the baseline names the unknown provider where a text names the provider; put the case's own id there (the other way round would also rewrite a model called like the provider)
  return JSON.stringify(baseline).split('no-such-provider').join(provider) === JSON.stringify(d.newCells);
}

/**
 * /rewind to a checkpoint of an UNKNOWN provider (step 3.3e, E13): the provider stays (z.ai, the active one in these cases) and so does ITS model; the
 * checkpoint's model is not written onto it, and the message names the active provider and model. 3.14.0 wrote the checkpoint's model (after a replacement
 * lookup on the provider that stayed) and printed the checkpoint's provider. The start state of the case is written out here: provider z.ai, model `before`.
 */
export function acceptsRewindUnselectable(d: CellDifference): boolean {
  const { kind, provider, scenario } = d.spec;
  if (kind !== 'rewind' || provider !== 'no-such-provider' || (scenario !== 'switch' && scenario !== 'unknown')) return false;
  const old = d.oldCells;
  const now = d.newCells;
  return old.provider === 'z.ai' && now.provider === 'z.ai' && now.model === 'before' && now.shown === 'Provider: `z.ai` · Model: `before`' &&
    Object.keys(now).sort().join(',') === 'model,provider,shown';
}

/**
 * A bot whose model preference names a provider that is a member of Object.prototype: 3.x took the function for a provider and
 * threw on its (missing) model list; now every cell is the unknown provider's (not valid, no runtime). The old cells must show
 * the throw: that is the defect.
 */
function acceptsPersonaPrototypeProvider(d: CellDifference, live: ReadonlyMap<string, Cells>): boolean {
  const { kind, provider, model, cls, scenario, full } = d.spec;
  if (kind !== 'persona' || !PROTOTYPE_NAMES.has(provider)) return false;
  if (typeof d.oldCells.thrown !== 'string' || !d.oldCells.thrown.startsWith('throw: Cannot read properties of undefined')) return false;
  const baseline = live.get(JSON.stringify(['persona', 'no-such-provider', model, cls, scenario, full]));
  if (!baseline) return false;
  return JSON.stringify(baseline).split('no-such-provider').join(provider) === JSON.stringify(d.newCells);
}

const PROVIDER_LIST: readonly string[] = Object.keys(CAT.providers);
const NON_GLOBAL: readonly string[] = PROVIDER_LIST.filter((p) => !GLOBAL_PROVIDERS.has(p));

// ---- step 3.5b1 O6(c): applyProfile checks the pair before it writes it

/**
 * `applyProfile` (kind `profile`) of a profile whose provider the registry does not hold: the profile used to be written as it stood (the unknown provider and ITS model), and the next
 * getCurrentProvider() fell back to the first provider and left the model of the other one beside it. Since step 3.5b1 the pair is put right before it is written: the first provider the
 * CLI can use, `z.ai` (WRITTEN OUT, the first one declared), with its default model `glm-5.3` (WRITTEN OUT, from 3.14.0's catalogue). Both fields move together and nothing else is in the cells.
 * The profiles of the 24 providers are unchanged in this corpus (a wrong protocol for one is repaired too, but the cells do not show the protocol).
 */
function acceptsProfileUnknownProvider(d: CellDifference): boolean {
  if (d.spec.kind !== 'profile' || hasOwn(CAT.providers, d.spec.provider)) return false;
  if (d.field !== 'provider' && d.field !== 'model') return false;
  if (JSON.stringify(Object.keys(d.newCells).sort()) !== '["model","provider"]') return false;
  if (d.newCells.provider !== 'z.ai' || d.newCells.model !== 'glm-5.3') return false;
  // 3.14.0 wrote the provider of the profile as it was
  return d.oldCells.provider === d.spec.provider;
}

export const ALLOWANCES: readonly Allowance[] = [
  {
    id: '1-not-own',
    schema: '1, 12',
    reason: 'Price, cost, cache rates, the reports and the context window are per provider: an id the provider does not list (another vendor\'s id, an unknown provider, custom and ollama) has no price and the default window; 3.x read one global table',
    accepts: (d, live) => acceptsNotOwn(d) || acceptsNotOwnContext(d, live),
    mustHitProviders: [...NON_GLOBAL, 'no-such-provider', 'Z.AI-API', 'anthropic '],
    mustHitModels: ['claude-opus-5-5', 'gpt-5.5', 'glm-5.3', 'kimi-k3'],
  },
  {
    id: '15-prototype-names',
    schema: '15',
    reason: 'An id (or provider) that names a member of Object.prototype found a function or an object in the 3.x plain-object tables: a NaN cost, a report that threw, a replacement that was Object itself; the new tables answer as for any unknown id',
    accepts: acceptsPrototype,
    // `toString` as a PROVIDER was hit only by the `profile` cases ("the model `constructor` of the provider `toString` was a function"); since step 3.5b1 those cases end on z.ai and
    // belong to 35b1-profile-unknown-provider, so the name is no longer a must-hit PROVIDER here (it stays a must-hit MODEL)
    mustHitProviders: ['constructor', '__proto__', 'z.ai', 'modelscope'],
    mustHitModels: ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'name'],
  },
  {
    id: '15.4-negative-reported',
    schema: '15.4 (costOfCall); no number in 21',
    reason: 'A negative amount reported by the provider is not taken (3.x added it to the cost); the record is priced from the resolved price, like one with no reported amount',
    accepts: acceptsNegativeReported,
    mustHitProviders: ['anthropic', 'z.ai', 'openai', 'deepseek', 'kimi'],
    mustHitModels: ['claude-opus-5-5', 'zzz-no-such-model'],
  },
  {
    id: '15-persona-prototype-provider',
    schema: '15 (3.3c spec G4)',
    reason: 'A bot pinned to a provider named like a member of Object.prototype made isPersonalityModelPreferenceValid throw (the function has no model list); the provider is unknown now, the bot is not valid and has no runtime, like one pinned to any unknown provider',
    accepts: acceptsPersonaPrototypeProvider,
    mustHitProviders: ['constructor', '__proto__', 'toString'],
  },
  {
    id: '15-rewind-prototype-provider',
    schema: '15 (3.3c spec G4)',
    reason: 'A checkpoint of a provider named like a member of Object.prototype: 3.x setProvider took it for a provider (and, in the real store, threw on the model); it is an unknown provider now, setProvider changes nothing and the checkpoint is restored on the active provider like one of any unknown provider',
    accepts: acceptsRewindPrototypeProvider,
    mustHitProviders: ['constructor', '__proto__', 'toString'],
  },
  {
    id: '13-rewind-unselectable-provider',
    schema: '3.3e spec E13',
    reason: 'A checkpoint of a provider that cannot be selected (here: one the registry does not know) leaves the active provider in place AND its model alone: the checkpoint\'s model belongs to the provider that could not be selected. The message names the active provider and model. 3.14.0 wrote the checkpoint\'s model onto the provider that stayed and printed the checkpoint\'s provider',
    accepts: (d) => acceptsRewindUnselectable(d),
    mustHitProviders: ['no-such-provider'],
  },
  {
    id: '35b1-profile-unknown-provider',
    schema: '3.5b1 O6(c)',
    reason: 'A profile that names a provider the registry does not hold used to be written as it stood and left the fallback to the next getCurrentProvider, which kept the model of the vanished provider beside the new one; applyProfile now writes the first provider the CLI can use (z.ai) with its own default model, so the three settings belong together',
    accepts: acceptsProfileUnknownProvider,
    mustHitProviders: ['no-such-provider', 'constructor', '__proto__', 'toString'],
    mustHitModels: ['glm-5.2', 'gpt-5.5', 'zzz-no-such-model'],
  },
  {
    id: 'e4-pricing-per-provider',
    schema: '1 (E4)',
    reason: 'The pricing table of `/usage --detail` shows the prices of the models of the ACTIVE provider (its visible models, in the order of its list), not every row of every provider',
    accepts: (d) => acceptsPricingTable(d),
    mustHitProviders: [...PROVIDER_LIST, 'no-such-provider', 'constructor'],
  },
];

/** The id of the one allowance that accepts the difference, or null (none, or more than one). */
export function classify(d: CellDifference, live: ReadonlyMap<string, Cells>, allowances: readonly Allowance[] = ALLOWANCES): string | null {
  const hits = allowances.filter((a) => a.accepts(d, live));
  return hits.length === 1 ? hits[0].id : null;
}
