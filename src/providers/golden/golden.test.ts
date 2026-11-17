/**
 * Golden test of step 3.2: src/providers fed with the 24 legacy templates must answer like the 3.14.0 code, for every
 * (provider, model) of the catalogue, every key of the context/price/cache tables, the retired ids and a probe set of
 * ids, except for the intended divergences of SCHEMA 21 (allowlist.ts). Stays in the repo until step 3.7, when a test
 * over the templates replaces it.
 *
 * The OLD side (legacy.ts) calls the real 3.14.0 functions, including the recording and cost code of tokenTracker (the
 * disk ledger is replaced by a no-op below; nothing else is mocked). The NEW side (modern.ts) reads the stored template
 * files through the real loader. The seam is used only to enumerate ids; a cross-check below proves that the seam
 * returns what the public functions return, so a seam that returned another table is caught.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The ledger appends a line to ~/.codeep for every recorded call; the cost cells record tens of thousands.
vi.mock('../../utils/usageLedger', () => ({ recordUsageInLedger: () => undefined }));

import {
  canonicalModelId,
  getProvider,
  legacyCatalogueForGolden,
  modelRejectsSamplingParams,
  replacementModelFor,
  retiredModelReplacements,
} from '../../config/providers';
import { cacheReadRateFor, cacheWriteRateFor, getModelContextWindow, getPricingTable, legacyTokenTablesForGolden } from '../../utils/tokenTracker';
import { LEGACY_PROVIDER_IDS, legacyRows, ORPHAN_ROWS, ownIdsOf } from '../../config/legacyTemplates/generate';
import { parse, resolveModel, samplingFields, validateDocument, correctionsFor } from '../index';
import type { ProviderConfig } from '../index';
import { ALLOWANCES, BASELINE_ID, canonPair, collidingOwnId, providersWithVendor, valuesEqual } from './allowlist';
import type { Diff } from './allowlist';
import { legacyPair, legacyProvider } from './legacy';
import { loadTemplate, modernPair, modernProvider, templateText } from './modern';

interface Probe {
  id: string;
  class: string;
}

const readText = (relative: string): string => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
const probes: Probe[] = (JSON.parse(readText('./probe-ids.json')) as { ids: Probe[] }).ids;

/** Every id the comparison runs on: probes, rows of the tables, the catalogue and the retired map. */
function enumeratedIds(): string[] {
  const cat = legacyCatalogueForGolden();
  const out = new Set<string>(probes.map((p) => p.id));
  for (const row of legacyRows()) out.add(row);
  for (const p of Object.values(cat.providers)) for (const m of p.models) out.add(m.id);
  for (const map of Object.values(cat.retired)) for (const [k, v] of Object.entries(map)) (out.add(k), out.add(v));
  for (const s of cat.samplingRejected) out.add(s);
  for (const pid of LEGACY_PROVIDER_IDS) for (const own of ownIdsOf(pid)) out.add(own);
  return [...out];
}

// ---------------------------------------------------------------- probe set (deliverable D)

describe('the probe set', () => {
  it('has at least 150 ids, each with a class, and no id twice', () => {
    expect(probes.length).toBeGreaterThanOrEqual(150);
    expect(new Set(probes.map((p) => p.id)).size).toBe(probes.length);
    for (const p of probes) {
      expect(typeof p.id).toBe('string');
      expect(p.class.length).toBeGreaterThan(0);
    }
  });

  it('names every id of the catalogue, every key of the tables, every retired key and every sampling entry', () => {
    const have = new Set(probes.map((p) => p.id));
    const cat = legacyCatalogueForGolden();
    const missing: string[] = [];
    for (const p of Object.values(cat.providers)) for (const m of p.models) if (!have.has(m.id)) missing.push(m.id);
    for (const row of legacyRows()) if (!have.has(row)) missing.push(row);
    for (const map of Object.values(cat.retired)) for (const k of Object.keys(map)) if (!have.has(k)) missing.push(k);
    for (const s of cat.samplingRejected) if (!have.has(s)) missing.push(s);
    expect(missing).toEqual([]);
  });

  it('contains every class the step asks for', () => {
    const classes = new Set(probes.map((p) => p.class));
    for (const needed of ['catalog', 'table-key', 'retired-key', 'dated', 'vendor-prefix', 'colon-suffix', 'upper-case', 'dot-dash', 'near-miss', 'degenerate', 'non-ascii']) {
      expect(classes.has(needed), needed).toBe(true);
    }
    const ids = new Set(probes.map((p) => p.id));
    for (const needed of ['', 'ÉCOLE-X', 'İSTANBUL', 'claude-opus-4-10', 'claude-opus-4-20250514', 'Kimi-k3', 'glm-5.3', 'glm-5-3', 'anthropic/claude-opus-5.5', 'x:free']) {
      if (needed !== 'x:free') expect(ids.has(needed), JSON.stringify(needed)).toBe(true);
    }
    expect([...ids].some((i) => i.endsWith(':free'))).toBe(true);
    expect([...ids].some((i) => i.endsWith(':thinking'))).toBe(true);
    expect([...ids].some((i) => /-latest$/.test(i))).toBe(true);
    expect([...ids].some((i) => /-2025\d{4}$/.test(i))).toBe(true);
  });
});

// ---------------------------------------------------------------- the seam returns what the public functions return

describe('the read-only seam', () => {
  const tab = legacyTokenTablesForGolden();
  const cat = legacyCatalogueForGolden();

  it('holds every row of the old tables: the sizes are pinned, because the ownership list of the allowlist and the generator are built from this same seam', () => {
    // counted independently from the source text of providers.ts and tokenTracker.ts (reviewer of step 3.2, TypeScript AST)
    expect(Object.keys(tab.contextWindows)).toHaveLength(64);
    expect(Object.keys(tab.prices)).toHaveLength(62);
    expect(Object.keys(tab.cacheReadByModel)).toHaveLength(14);
    expect(Object.keys(tab.cacheWriteByModel)).toHaveLength(4);
    expect(Object.keys(tab.cacheReadByProvider)).toHaveLength(9);
    expect(Object.keys(tab.cacheWriteByProvider)).toHaveLength(3);
    expect(Object.values(tab.cacheReadBySurface).flatMap((rates) => Object.keys(rates))).toHaveLength(10);
    expect(Object.values(cat.retired).flatMap((map) => Object.keys(map))).toHaveLength(54);
    expect(Object.keys(cat.retired)).toHaveLength(16);
    expect(cat.samplingRejected).toHaveLength(14);
    expect(Object.keys(cat.providers)).toHaveLength(24);
    const entries = Object.values(cat.providers).flatMap((p) => p.models.map((m) => m.id));
    expect(entries).toHaveLength(104);
    expect(new Set(entries).size).toBe(73);
  });

  it('context rows equal getModelContextWindow', () => {
    for (const [id, window] of Object.entries(tab.contextWindows)) expect(getModelContextWindow(id), id).toBe(window);
  });

  it('price rows equal getPricingTable', () => {
    const table = new Map(getPricingTable().map((r) => [r.model, r]));
    expect([...table.keys()]).toEqual(Object.keys(tab.prices));
    for (const [id, row] of Object.entries(tab.prices)) {
      const pub = table.get(id)!;
      expect([pub.inputPer1M, pub.outputPer1M, pub.longPrompt ?? null]).toEqual([row.inputPer1M, row.outputPer1M, row.longPrompt ?? null]);
    }
  });

  it('cache rows equal cacheReadRateFor and cacheWriteRateFor', () => {
    for (const [id, rate] of Object.entries(tab.cacheReadByModel)) expect(cacheReadRateFor(id, 'zzz-provider'), id).toBe(rate);
    for (const [surface, rates] of Object.entries(tab.cacheReadBySurface)) {
      for (const [id, rate] of Object.entries(rates)) expect(cacheReadRateFor(id, surface), `${surface}/${id}`).toBe(rate);
    }
    for (const [provider, rate] of Object.entries(tab.cacheReadByProvider)) expect(cacheReadRateFor('zzz-model', provider), provider).toBe(rate);
    for (const [id, rate] of Object.entries(tab.cacheWriteByModel)) expect(cacheWriteRateFor(id, 'zzz-provider'), id).toBe(rate);
    for (const [provider, rate] of Object.entries(tab.cacheWriteByProvider)) expect(cacheWriteRateFor('zzz-model', provider), provider).toBe(rate);
    expect(cacheReadRateFor('zzz-model', 'zzz-provider')).toBe(tab.defaultCacheReadRate);
    expect(cacheWriteRateFor('zzz-model', 'zzz-provider')).toBe(tab.defaultCacheWriteRate);
    expect(getModelContextWindow('zzz-model')).toBe(tab.defaultContextWindow);
  });

  it('the retired map equals replacementModelFor and retiredModelReplacements', () => {
    expect(cat.retired).toEqual(JSON.parse(JSON.stringify(retiredModelReplacements())));
    for (const [pid, map] of Object.entries(cat.retired)) for (const [k, v] of Object.entries(map)) expect(replacementModelFor(pid, k)).toBe(v);
  });

  it('the sampling list is what modelRejectsSamplingParams rejects, and the catalogue is PROVIDERS', () => {
    for (const s of cat.samplingRejected) expect(modelRejectsSamplingParams(s), s).toBe(true);
    // and nothing else: over every id of the comparison the old function agrees with a DASH match of the seam's list
    const stems = cat.samplingRejected.map((s) => canonicalModelId(s));
    for (const id of enumeratedIds()) {
      const c = canonicalModelId(id);
      const expected = stems.some((stem) => c === stem || c.startsWith(`${stem}-`));
      expect(modelRejectsSamplingParams(id), JSON.stringify(id)).toBe(expected);
    }
    for (const [pid, p] of Object.entries(cat.providers)) expect(getProvider(pid), pid).toEqual(p);
    expect(Object.keys(cat.providers)).toHaveLength(24);
  });
});

// ---------------------------------------------------------------- the templates load

describe('the stored templates', () => {
  it('are 24 files for the 24 legacy providers, each loading without an error', () => {
    expect(LEGACY_PROVIDER_IDS).toHaveLength(24);
    for (const id of LEGACY_PROVIDER_IDS) {
      const result = parse(templateText(id), { client: 'cli' });
      expect(result.fileValid, id).toBe(true);
      expect(result.providers, id).toHaveLength(1);
      expect(result.providers[0]!.disabled, id).toBeNull();
      expect(result.diagnostics.filter((d) => d.level === 'error'), id).toEqual([]);
      expect(result.providers[0]!.config!.id).toBe(id);
    }
  });

  it('give every legacy provider a vendor in the allowance list (so none is forgotten)', () => {
    expect(providersWithVendor().sort()).toEqual([...LEGACY_PROVIDER_IDS].sort());
  });

  it('pin ORPHAN_ROWS to its documented value (the generator and this test both read it, so it is also written out here)', () => {
    expect(JSON.parse(JSON.stringify(ORPHAN_ROWS))).toEqual({ 'claude-sonnet-4-6': ['anthropic'], 'openai/gpt-5.5': [] });
  });

  it('keep ORPHAN_ROWS honest: every orphan row exists in the tables and is nobody\'s own id except where assigned', () => {
    const rows = new Set(legacyRows());
    const cat = legacyCatalogueForGolden();
    for (const [row, homes] of Object.entries(ORPHAN_ROWS)) {
      expect(rows.has(row), row).toBe(true);
      const catalogued = Object.entries(cat.providers).some(([pid, p]) => p.models.some((m) => m.id === row) || row in (cat.retired[pid] ?? {}));
      expect(catalogued, `${row} is in a catalogue`).toBe(false);
      for (const home of homes) expect(ownIdsOf(home)).toContain(row);
    }
  });
});

// ---------------------------------------------------------------- the comparison

interface Tally {
  count: number;
  examples: string[];
  providers: Set<string>;
  ids: Set<string>;
  fields: Set<string>;
}

interface RunResult {
  cells: number;
  pairs: number;
  diffs: number;
  perProvider: Map<string, { cells: number; diffs: number }>;
  tallies: Map<string, Tally>;
  unexplained: string[];
  ambiguous: string[];
  providerCells: number;
  milliseconds: number;
}

const classOf = new Map<string, string>(probes.map((p) => [p.id, p.class]));

function runComparison(): RunResult {
  const started = Date.now();
  const ids = enumeratedIds();
  const tallies = new Map<string, Tally>(ALLOWANCES.map((a) => [a.key, { count: 0, examples: [], providers: new Set(), ids: new Set(), fields: new Set() }]));
  const perProvider = new Map<string, { cells: number; diffs: number }>();
  const unexplained: string[] = [];
  const ambiguous: string[] = [];
  let cells = 0;
  let diffs = 0;
  let providerCells = 0;

  const classify = (d: Diff): void => {
    diffs++;
    const hits = ALLOWANCES.filter((a) => a.applies(d));
    const text = `${d.provider} ${JSON.stringify(d.id)} [${d.idClass}] ${d.field}: old ${JSON.stringify(d.old) ?? String(d.old)} new ${JSON.stringify(d.new) ?? String(d.new)}`;
    if (hits.length === 0) {
      if (unexplained.length < 60) unexplained.push(text);
      return;
    }
    if (hits.length > 1) {
      if (ambiguous.length < 30) ambiguous.push(`${text} <- ${hits.map((h) => h.key).join(' + ')}`);
      return;
    }
    const tally = tallies.get(hits[0]!.key)!;
    tally.count++;
    tally.providers.add(d.provider);
    tally.ids.add(d.id);
    tally.fields.add(d.field.replace(/\.(low|medium|high|max|auto|MAX|true|false|\d+)/g, '.*'));
    if (tally.examples.length < 3) tally.examples.push(text);
  };

  for (const providerId of LEGACY_PROVIDER_IDS) {
    const config: ProviderConfig = loadTemplate(providerId);
    const stat = { cells: 0, diffs: 0 };
    perProvider.set(providerId, stat);
    const oldBaseline = legacyPair(providerId, BASELINE_ID);
    const newBaseline = modernPair(config, BASELINE_ID);
    // the two sides must answer the same cells, or a cell could be silently missing from one of them
    expect(Object.keys(newBaseline).sort(), `cell names of ${providerId}`).toEqual(Object.keys(oldBaseline).sort());

    // provider-level cells
    const oldProvider = legacyProvider(providerId);
    const newProvider = modernProvider(config);
    for (const field of Object.keys(oldProvider)) {
      cells++;
      providerCells++;
      stat.cells++;
      if (!valuesEqual(oldProvider[field], newProvider[field])) {
        stat.diffs++;
        classify({
          provider: providerId, id: '', idClass: 'provider', field, old: oldProvider[field], new: newProvider[field],
          oldBaseline: undefined, newBaseline: undefined, oldRecord: oldProvider, newRecord: newProvider, collidingOwnOld: null,
          oldCanon: '', newCanon: '', config, resolved: null,
        });
      }
    }
    for (const field of Object.keys(newProvider)) {
      if (!(field in oldProvider)) throw new Error(`${providerId}: the new side answers ${field} and the old one does not`);
    }

    // (provider, id) cells
    for (const id of ids) {
      const resolved = resolveModel(config, id);
      const o = legacyPair(providerId, id);
      const n = modernPair(config, id, resolved);
      const { oldCanon, newCanon } = canonPair(id);
      for (const field of Object.keys(o)) {
        cells++;
        stat.cells++;
        if (valuesEqual(o[field], n[field])) continue;
        stat.diffs++;
        const own = collidingOwnId(providerId, id);
        classify({
          provider: providerId, id, idClass: classOf.get(id) ?? 'derived', field, old: o[field], new: n[field],
          oldBaseline: oldBaseline[field], newBaseline: newBaseline[field], oldRecord: o, newRecord: n,
          collidingOwnOld: own === null ? null : legacyPair(providerId, own),
          oldCanon, newCanon, config, resolved,
        });
      }
    }
  }
  return {
    cells, pairs: ids.length * LEGACY_PROVIDER_IDS.length, diffs, perProvider, tallies, unexplained, ambiguous, providerCells,
    milliseconds: Date.now() - started,
  };
}

let run: RunResult | null = null;
const result = (): RunResult => (run ??= runComparison());

describe('golden comparison: old 3.14.0 code against src/providers over the legacy templates', () => {
  it('runs a large number of cells over the whole catalogue and the probe set', () => {
    const r = result();
    expect(r.pairs).toBeGreaterThan(8000);
    expect(r.cells).toBeGreaterThan(600000);
    expect(r.perProvider.size).toBe(24);
    // the first test to ask computes the whole comparison (about 5 s alone, more under load: it failed twice in the 3.3b review
    // with the default 5 s), so it gets room
  }, 60_000);

  it('has no difference outside the allowance list', () => {
    expect(result().unexplained).toEqual([]);
  });

  it('has no difference that two allowances claim', () => {
    expect(result().ambiguous).toEqual([]);
  });

  it('exercises every allowance: an unused allowance would hide a future error', () => {
    const unused = [...result().tallies].filter(([, t]) => t.count === 0).map(([key]) => key);
    expect(unused).toEqual([]);
  });

  it('hits every provider and every example id an allowance is documented for (a template cannot drop a divergence for one provider unnoticed)', () => {
    const missing: string[] = [];
    for (const a of ALLOWANCES) {
      const t = result().tallies.get(a.key)!;
      for (const p of a.mustHitProviders ?? []) if (!t.providers.has(p)) missing.push(`${a.key}: provider ${p}`);
      for (const id of a.mustHitIds ?? []) if (!t.ids.has(id)) missing.push(`${a.key}: id ${JSON.stringify(id)}`);
    }
    expect(missing).toEqual([]);
  });

  it('keeps the allowance keys unique and every SCHEMA 21 number it names within 1 to 14', () => {
    expect(new Set(ALLOWANCES.map((a) => a.key)).size).toBe(ALLOWANCES.length);
    for (const a of ALLOWANCES) if (typeof a.number === 'number') expect(a.number >= 1 && a.number <= 14).toBe(true);
  });

  it('reports the cell and difference counts per SCHEMA 21 number (as a test annotation, so a passing run shows them), and writes them to GOLDEN_REPORT when it is set', async ({ annotate }) => {
    const r = result();
    const byNumber = new Map<string, number>();
    for (const a of ALLOWANCES) byNumber.set(String(a.number), (byNumber.get(String(a.number)) ?? 0) + r.tallies.get(a.key)!.count);
    const lines = [
      `golden: ${r.cells} cells (${r.providerCells} provider-level) over ${r.pairs} (provider, id) pairs, ${r.diffs} differences, all explained, ${r.milliseconds} ms`,
      ...[...byNumber].map(([n, c]) => `  SCHEMA 21 #${n}: ${c} cells`),
      ...ALLOWANCES.map((a) => {
        const t = r.tallies.get(a.key)!;
        return `  ${a.key}: ${t.count} cells, ${t.providers.size} providers, fields ${[...t.fields].slice(0, 6).join(', ')}\n    e.g. ${t.examples[0] ?? '-'}`;
      }),
    ];
    await annotate(lines.join('\n'), 'notice');
    console.log(lines.join('\n'));
    expect(r.diffs).toBe([...r.tallies.values()].reduce((s, t) => s + t.count, 0));
    const target = process.env.GOLDEN_REPORT;
    if (target) {
      const json = {
        cells: r.cells,
        providerCells: r.providerCells,
        pairs: r.pairs,
        ids: enumeratedIds().length,
        differences: r.diffs,
        milliseconds: r.milliseconds,
        perProvider: Object.fromEntries(r.perProvider),
        allowances: ALLOWANCES.map((a) => ({
          key: a.key,
          number: a.number,
          title: a.title,
          count: r.tallies.get(a.key)!.count,
          providers: [...r.tallies.get(a.key)!.providers],
          fields: [...r.tallies.get(a.key)!.fields],
          examples: r.tallies.get(a.key)!.examples,
        })),
        byNumber: Object.fromEntries(byNumber),
      };
      writeFileSync(target, `${JSON.stringify(json, null, 2)}\n`);
    }
  });
});

// ---------------------------------------------------------------- SCHEMA 21 divergences that are not (only) cells

describe('SCHEMA 21 divergences without a cell of their own', () => {
  const zai = (): ProviderConfig => loadTemplate('z.ai');

  // Source-text witnesses (#6 and #8 below) read the 3.x files and go red in step 3.3 BY DESIGN, when the line they witness
  // is replaced. Delete or update each one in 3.3 together with that change; do not "repair" the code to turn them green.
  // #6 was updated in step 3.3f; #8 in step 3.6b (the default temperature).
  it('#6 native system with cache_control on every Anthropic-wire request: 3.x gave it to the provider `anthropic` only; since step 3.3f chat() sends it to all six', () => {
    // Updated in step 3.3f (K6): the 3.x line `const useNativeSystem = providerId === 'anthropic'` is gone, `system` is always present and no made-up turns are built.
    const chat = readText('../../api/index.ts');
    expect(chat).not.toContain('useNativeSystem');
    expect(chat).not.toContain("'Understood.'");
    expect(chat).toContain("cache_control: { type: 'ephemeral' as const }");
    const cat = legacyCatalogueForGolden();
    const withAnthropicWire = Object.entries(cat.providers).filter(([, p]) => p.protocols.anthropic).map(([id]) => id);
    const changed = withAnthropicWire.filter((id) => id !== 'anthropic');
    expect(changed.sort()).toEqual(['deepseek', 'minimax', 'minimax-cn', 'z.ai', 'z.ai-cn']);
    for (const id of changed) {
      expect(loadTemplate(id).protocols.some((p) => p.protocol === 'anthropic'), id).toBe(true);
    }
  });

  it('#8 no temperature unless the user set one: 3.x always sent its configured default; since step 3.6b the default is Default (null) and a 3.x 0.7 is migrated to it once', () => {
    // source-text witness, see the note above #6: updated in step 3.6b (the 3.x default `temperature: 0.7,` is gone, the migration of config/temperature.ts is there)
    const index = readText('../../config/index.ts');
    expect(index).not.toContain('temperature: 0.7,');
    expect(index).toContain('temperature: null,');
    expect(index).toContain('migratedTemperature(stored)');
    const m = resolveModel(zai(), 'glm-5.3');
    expect(m.supports.temperature).toBe(true);
    expect(samplingFields({ model: m, protocol: 'openai-chat' })).toEqual({});
    expect(samplingFields({ model: m, protocol: 'openai-chat', temperature: 0.2 })).toEqual({ temperature: 0.2 });
    const rejected = resolveModel(loadTemplate('anthropic'), 'claude-opus-5-5');
    expect(samplingFields({ model: rejected, protocol: 'anthropic', temperature: 0.2 })).toEqual({});
  });

  it('#8 one retry on a named 400: the correction a rejected request asks for', () => {
    const corrections = correctionsFor('Unsupported parameter: temperature is deprecated for this model', {
      status: 400, protocol: 'openai-chat', carriesTools: false, streaming: false,
    });
    expect(corrections).toEqual([{ kind: 'omit-param', param: 'temperature' }]);
  });

  it('#9 price, replacedBy and responses are decided by the raw entry; context and rules use the canonical fallback', () => {
    // each pair is equal in the old and the new code (these are cells of the comparison above, shown here by name)
    const pairs: Array<[string, string]> = [
      ['z.ai', 'GLM-5.2'], ['z.ai', 'z-ai/glm-5.2'], ['openai', 'GPT-6.1-SOL'], ['openai', 'openai/gpt-6.1-sol'], ['openrouter', 'OpenAI/gpt-5.5'],
      ['openrouter', 'openai/gpt-5.5'], ['openrouter', 'gpt-5.5'], ['anthropic', 'Claude-Opus-5.5'], ['google', 'google/gemini-4-argon'],
    ];
    for (const [provider, id] of pairs) {
      const o = legacyPair(provider, id);
      const config = loadTemplate(provider);
      const n = modernPair(config, id);
      for (const field of ['replacedBy', 'price.base', 'wire.auto', 'contextWindow']) {
        expect(valuesEqual(o[field], n[field]), `${provider} ${id} ${field}: ${JSON.stringify(o[field])} / ${JSON.stringify(n[field])}`).toBe(true);
      }
    }
    // and the raw-only rule is real: a canonical hit has the window but no price and no replacement
    const canonicalHit = resolveModel(zai(), 'GLM-5.2');
    expect(canonicalHit.entryMatch).toBe('canonical');
    expect(canonicalHit.contextWindow).toBe(1000000);
    expect(canonicalHit.price).toBeUndefined();
    expect(canonicalHit.replacedBy).toBeUndefined();
    expect(resolveModel(zai(), 'glm-5.2').replacedBy).toBe('glm-5.3');
  });

  it('#14 a header value with CR, LF or NUL, a baseUrl the URL parser rejects and a match of 51 patterns are invalid', () => {
    const doc = (): any => JSON.parse(templateText('z.ai'));
    for (const bad of ['a\nb', 'a\rb', 'a\u0000b']) {
      const d = doc();
      d.providers[0].protocols[0].headers = { 'X-Note': bad };
      expect(validateDocument(d).valid, JSON.stringify(bad)).toBe(false);
      const loaded = parse(JSON.stringify(d));
      expect(loaded.providers[0]!.config!.protocols.length, 'the protocol entry is skipped').toBe(1);
      expect(loaded.diagnostics.some((x) => x.code === 'invalid-header-value')).toBe(true);
    }
    const url = doc();
    url.providers[0].protocols[0].baseUrl = 'https://x:99999';
    const urlLoaded = parse(JSON.stringify(url));
    expect(urlLoaded.providers[0]!.config!.protocols.length).toBe(1);
    expect(urlLoaded.diagnostics.some((x) => x.level === 'error' && x.path.includes('/protocols/0'))).toBe(true);
    const many = doc();
    many.providers[0].families = [{ match: Array.from({ length: 51 }, (_, i) => `model-${i}`), contextWindow: 1 }];
    expect(validateDocument(many).valid).toBe(false);
    expect(parse(JSON.stringify(many)).providers[0]!.config!.families).toHaveLength(0);
  });

  // Not observable through pure functions, so there is nothing to assert in this step. #10 (key lookup order) needs the keychain;
  // #11 (unknown remembered model ids are kept, not replaced by the default) is the Mac's. Both are covered in phase 4 and step 3.8.
  it.todo('#10 key lookup order (needs the keychain) and #11 unknown remembered model ids are kept (Mac)');

  it('#3 the Opus 4.x boundary: two-digit minors 00 to 49 and the date id lose the effort control, 4-5 to 4-9 and 4-50 to 4-99 keep it', () => {
    // The one rule of 3.x that a template can only approximate (providers.ts `opus-4-([5-9]|\\d\\d)`). The allowance 3-opus-minor
    // must be exactly this range: a wider one would hide a template that lost the raw prefixes claude-opus-4-5* to 4-9*.
    const config = loadTemplate('anthropic');
    const differs = (id: string): boolean => {
      const o = legacyPair('anthropic', id);
      const n = modernPair(config, id);
      return Object.keys(o).filter((k) => k.startsWith('reasoning.')).some((k) => !valuesEqual(o[k], n[k]));
    };
    for (const id of ['claude-opus-4-05', 'claude-opus-4-10', 'claude-opus-4-49', 'claude-opus-4-20250514', 'anthropic/claude-opus-4-10']) {
      expect(differs(id), id).toBe(true);
    }
    for (const id of ['claude-opus-4-5', 'claude-opus-4-9', 'claude-opus-4-50', 'claude-opus-4-59', 'claude-opus-4-99', 'Claude-Opus-4-50']) {
      expect(differs(id), id).toBe(false);
    }
  });
});
