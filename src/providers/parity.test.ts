/**
 * Parity with today's behaviour (step 3.1, main evidence).
 *
 * The same 623 values check_examples.py compares: for 17 (provider, model)
 * pairs, what the CURRENT CLI functions return (current-values.json, produced
 * by dump_current.ts) against what the new resolver gives for claude.json and
 * zai.json. SCHEMA 21 item 2 names the three intended differences (model-level
 * maxOutputTokens 128000 on Opus 5.5, Sonnet 5.5, Haiku 5.5).
 *
 * The label of every value is the one the Python script prints; the list is
 * stored in __fixtures__/python-labels.json and must match exactly.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import {
  applyOutputCaps,
  availableTiers,
  displayTier,
  effectiveRates,
  computeCost,
  outputFloor,
  outputLimit,
  parse,
  reasoningFields,
  resolveModel,
  selectableTiers,
  usesNativeTools,
  minRequestTimeoutMs,
} from './index';
import type { ProtocolId, ProviderConfig, ResolvedModel, TierRequest } from './index';

const fixture = (name: string): string => readFileSync(fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url)), 'utf8');
const readJson = (name: string): any => JSON.parse(fixture(name));
const claudeText = fixture('claude.json');
const zaiText = fixture('zai.json');
const current: { rows: any[] } = readJson('current-values.json');
const pythonLabels: { count: number; labels: string[]; intendedDifferences: string[] } = readJson('python-labels.json');

const PROTO_MAP: Record<string, ProtocolId> = { openai: 'openai-chat', anthropic: 'anthropic' };
const TIER_REQUESTS: TierRequest[] = ['auto', 'low', 'medium', 'high', 'max'];
const SCENARIOS: Record<string, [number, number, number, number]> = {
  plain: [50000, 2000, 0, 0],
  cached: [120000, 5000, 80000, 10000],
  'at-threshold': [100000, 1000, 0, 0],
  'over-threshold': [100001, 1000, 0, 0],
};

interface Compared {
  label: string;
  got: unknown;
  want: unknown;
}

type Source = (id: 'anthropic' | 'z.ai') => ProviderConfig;

/** Everything check_examples.py compares, in the same order and with the same labels. */
function compareAll(source: Source): { values: Compared[]; entryMatches: Array<[string, ResolvedModel['entryMatch']]> } {
  const values: Compared[] = [];
  const entryMatches: Array<[string, ResolvedModel['entryMatch']]> = [];
  const chk = (label: string, got: unknown, want: unknown): void => {
    values.push({ label, got, want });
  };
  for (const row of current.rows) {
    if (row.provider !== 'anthropic' && row.provider !== 'z.ai') continue;
    const provider = source(row.provider);
    const kind = provider.kind;
    const m = resolveModel(provider, row.model);
    const L = `${row.provider}/${row.model}`;
    entryMatches.push([L, m.entryMatch]);
    chk(`${L} contextWindow`, m.contextWindow, row.contextWindow);
    chk(`${L} floor(auto)`, outputFloor(m, 'auto'), row.minResponseTokens.auto);
    chk(`${L} floor(high)`, outputFloor(m, 'high'), row.minResponseTokens.high);
    chk(`${L} floor(max)`, outputFloor(m, 'max'), row.minResponseTokens.max);
    chk(`${L} requestTimeoutMs`, minRequestTimeoutMs(m), row.minRequestTimeoutMs);
    chk(`${L} temperature rejected`, !m.supports.temperature, row.rejectsSampling);
    chk(`${L} reasoning supported`, availableTiers(m).length > 0, row.supportsReasoning);
    chk(`${L} tiers`, selectableTiers(m), row.availableTiers);
    for (const t of TIER_REQUESTS) chk(`${L} displayTier(${t})`, displayTier(m, t), row.resolvedTier[t]);
    for (const [op, np] of Object.entries(PROTO_MAP)) {
      if (!(op in row.reasoningParams)) continue;
      for (const t of TIER_REQUESTS) {
        chk(`${L} reasoning[${np}][${t}]`, reasoningFields(m, np, kind, t, true), row.reasoningParams[op][t]);
      }
    }
    chk(`${L} toolsForceReasoningOff`, m.reasoning?.offWithTools === true, row.toolsForceReasoningOff);
    chk(`${L} chatCannotCallTools`, !m.supports.toolsOnChat, row.chatCannotCallTools);
    const caps = { providerMax: provider.quirks.maxOutputTokens, modelMax: m.maxOutputTokens };
    chk(`${L} cap(32768)`, applyOutputCaps(32768, caps), row.effectiveMaxTokens_32768);
    chk(`${L} cap(200000)`, applyOutputCaps(200000, caps), row.effectiveMaxTokens_200000);
    const r0 = effectiveRates(m.price, 0);
    chk(`${L} price.in/out`, r0 === null ? null : [r0.inRate, r0.outRate], row.price === null ? null : [row.price.in, row.price.out]);
    const lp = m.price?.longPrompt;
    chk(
      `${L} longPrompt`,
      lp ? [lp.over, lp.in, lp.out] : null,
      !row.price || !row.price.longPrompt ? null : [row.price.longPrompt.overTokens, row.price.longPrompt.inputPer1M, row.price.longPrompt.outputPer1M],
    );
    if (r0) {
      chk(`${L} cacheReadRatio`, r0.readRatio, row.cacheReadRate);
      chk(`${L} cacheWriteRatio`, r0.writeRatio, row.cacheWriteRate);
    }
    for (const [name, [prompt, completion, cacheRead, cacheWrite]] of Object.entries(SCENARIOS)) {
      const cost = computeCost(m.price, { promptTokens: prompt, completionTokens: completion, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite });
      chk(`${L} cost[${name}]`, cost === null ? 0 : cost, Number(row.cost[name] ?? 0));
    }
    chk(`${L} flatFee`, provider.flatFee, row.flatFee);
    chk(`${L} replacedBy`, m.replacedBy ?? null, row.replacement);
    for (const [op, np] of Object.entries(PROTO_MAP)) {
      if (!(op in row.nativeTools)) continue;
      const entry = provider.protocols.find((p) => p.protocol === np)!;
      chk(`${L} nativeTools[${np}]`, usesNativeTools(entry, m), row.nativeTools[op]);
    }
    chk(`${L} useMaxCompletionTokens`, provider.quirks.useMaxCompletionTokens === true, row.usesMaxCompletionTokens);
    chk(`${L} noStreamWithTools`, provider.quirks.noStreamWithTools === true, row.noStreamWithTools);
  }
  return { values, entryMatches };
}

function same(got: unknown, want: unknown): boolean {
  if (typeof got === 'number' && typeof want === 'number') return Math.abs(got - want) < 1e-9;
  return JSON.stringify(got) === JSON.stringify(want);
}

const viaLoader: Source = (id) => {
  const result = parse(id === 'anthropic' ? claudeText : zaiText);
  expect(result.diagnostics).toEqual([]);
  return result.providers[0]!.config!;
};

/** The unvalidated JSON straight into the resolver: the loader must not be what makes the numbers right. */
const viaRawJson: Source = (id) => {
  const doc = JSON.parse(id === 'anthropic' ? claudeText : zaiText);
  const raw = doc.providers[0];
  return { ...raw, envKey: [], quirks: raw.quirks ?? {}, request: {}, flatFee: Boolean(raw.flatFee) } as ProviderConfig;
};

describe.each([
  ['through the loader (parse, sanitize, resolve)', viaLoader],
  ['on the raw example JSON (resolver only)', viaRawJson],
])('623-value comparison with current CLI behaviour, %s', (_name, source) => {
  let values: Compared[] = [];
  let entryMatches: Array<[string, ResolvedModel['entryMatch']]> = [];
  let differences: Compared[] = [];
  // computed here, not at collection time: a regression is then a named failing test, not a suite that failed to load
  beforeAll(() => {
    ({ values, entryMatches } = compareAll(source));
    differences = values.filter((v) => !same(v.got, v.want));
  });

  it('compares exactly 623 values over 17 pairs', () => {
    expect(values).toHaveLength(623);
    expect(pythonLabels.count).toBe(623);
    expect(new Set(entryMatches.map(([label]) => label)).size).toBe(17);
  });

  it('uses the same labels, in the same order, as check_examples.py', () => {
    expect(values.map((v) => v.label)).toEqual(pythonLabels.labels);
  });

  it('differs in exactly the three intended values (SCHEMA 21 item 2)', () => {
    expect(differences.map((d) => d.label).sort()).toEqual([...pythonLabels.intendedDifferences].sort());
    for (const d of differences) {
      expect(d.got).toBe(128000);
      expect(d.want).toBe(200000);
    }
  });

  it('every compared pair is a raw entry hit or has no entry (so the raw-only rules of 9.2 cannot be hiding a difference)', () => {
    for (const [label, match] of entryMatches) expect(match === 'raw' || match === null, label).toBe(true);
  });
});

describe('the intended difference is the model-level cap and nothing else', () => {
  it('without the model-level maxOutputTokens the three values equal today', () => {
    const provider = viaLoader('anthropic');
    for (const id of ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']) {
      const m = resolveModel(provider, id);
      expect(m.maxOutputTokens).toBe(128000);
      expect(applyOutputCaps(200000, { providerMax: provider.quirks.maxOutputTokens })).toBe(200000);
    }
  });

  it('the full output-limit function agrees with the cap-only comparison where floors cannot matter', () => {
    for (const row of current.rows) {
      if (row.provider !== 'anthropic' && row.provider !== 'z.ai') continue;
      const provider = viaLoader(row.provider);
      const m = resolveModel(provider, row.model);
      const protocol: ProtocolId = row.provider === 'z.ai' ? 'openai-chat' : 'anthropic';
      for (const requested of [32768, 200000]) {
        const full = outputLimit({ requested, protocol, tier: 'auto', providerMax: provider.quirks.maxOutputTokens, model: m });
        expect(full, `${row.provider}/${row.model} ${requested}`).toBe(applyOutputCaps(Math.max(requested, outputFloor(m, 'auto')), { providerMax: provider.quirks.maxOutputTokens, modelMax: m.maxOutputTokens }));
      }
    }
  });
});
