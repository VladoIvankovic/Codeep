/**
 * The usage corpus (step 3.3f, V0): token usage and cost records, the OpenRouter fields of a body, the Ollama transport and warnings, and the
 * Anthropic-protocol body of a plain chat must stay what 3.3e did, except for the differences usageAllowlist.ts names.
 *
 * usage.json was recorded from the code at HEAD 8c56370 (before any caller moved). This test runs the same cases against the code as it is
 * now and compares cell by cell. A difference is an error unless an entry of usageAllowlist.ts explains it; an entry that explains nothing is an
 * error too. See usage.ts for the matrix and for what it leaves out.
 *
 * RECORD MODE (only on the 3.3e code): CODEEP_RECORD_USAGE=<output path>. It refuses unless the caller files are byte for byte the 8c56370 ones
 * (git blob hashes below); the script that starts it is snapshots/v4/phase3/step33f/evidence/record_usage.py, which extracts `git archive
 * 8c56370` into a scratch tree, copies the harness files there and runs this file. After the callers moved the corpus must never be recorded
 * again: it would only record the new code against itself.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('../../utils/ratelimit', async () => {
  const { rateState } = await import('./identityState');
  return { checkApiRateLimit: () => { rateState.calls += 1; return { allowed: true }; } };
});
vi.mock('../../utils/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/logger')>()),
  logApiRequest: () => {},
  logApiResponse: () => {},
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}));
vi.mock('../../utils/openrouterPrefs', async (importOriginal) => {
  const { usageState } = await import('./usageState');
  return {
    ...(await importOriginal<typeof import('../../utils/openrouterPrefs')>()),
    readOpenRouterPreferences: () => { usageState.prefsAsked += 1; return usageState.prefs; },
  };
});
// The record of usage: the arguments of every call are kept, nothing is stored.
vi.mock('../../utils/tokenTracker', async (importOriginal) => {
  const { usageState } = await import('./usageState');
  return {
    ...(await importOriginal<typeof import('../../utils/tokenTracker')>()),
    recordTokenUsage: (...args: unknown[]) => { usageState.calls.push(args); },
  };
});
vi.mock('../../utils/codeepCloud', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/codeepCloud')>()),
  syncProgress: () => {},
}));
vi.mock('../../utils/usageLedger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/usageLedger')>()),
  recordUsageInLedger: () => {},
}));
vi.mock('../../utils/history', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/history')>()),
  startSession: () => 'session-1',
  endSession: () => {},
  recordWrite: () => null,
  recordEdit: () => null,
  recordDelete: () => null,
  recordMkdir: () => null,
  recordCommand: () => null,
}));
vi.mock('../../utils/tools', async (importOriginal) => {
  const { state } = await import('./corpusMocks');
  return {
    ...(await importOriginal<typeof import('../../utils/tools')>()),
    getOpenAITools: () => (state.toolsOn ? [{ type: 'function', function: { name: 'tool_a', description: 'd', parameters: { type: 'object' } } }] : []),
    getAnthropicTools: () => (state.toolsOn ? [{ name: 'tool_a', description: 'd', input_schema: { type: 'object' } }] : []),
    formatToolDefinitions: () => 'TOOLS',
  };
});
// A refused connection must not wait seconds between the three attempts of chat().
vi.mock('../../utils/retry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/retry')>();
  return { ...actual, withRetry: <T>(fn: () => Promise<T>, options: Record<string, unknown> = {}) => actual.withRetry(fn, { ...options, baseDelay: 0 }) };
});
// The key store: the key the case names for the provider, '' for everybody else (keyState.map), nothing else.
vi.mock('../../config/index', async (importOriginal) => {
  const { keyState } = await import('./identityState');
  return {
    ...(await importOriginal<typeof import('../../config/index')>()),
    getApiKey: (id?: string) => (id !== undefined && Object.prototype.hasOwnProperty.call(keyState.map, id) ? keyState.map[id] : ''),
  };
});
vi.mock('../../api/ollamaNative', async () => {
  const { fakeOllamaNative } = await import('./usageMocks');
  return fakeOllamaNative;
});
vi.mock('node:http', async (importOriginal) => {
  const { usageHttpRequest } = await import('./usageMocks');
  const actual = await importOriginal<typeof import('node:http')>();
  const fake = { ...actual, request: usageHttpRequest('http') };
  return { ...fake, default: fake };
});
vi.mock('node:https', async (importOriginal) => {
  const { usageHttpRequest } = await import('./usageMocks');
  const actual = await importOriginal<typeof import('node:https')>();
  const fake = { ...actual, request: usageHttpRequest('https') };
  return { ...fake, default: fake };
});

import { canonicalJson, differences, dropProject, enumerateCases, keyOf, makeProject, runCase, setupHarness, specOf } from './usage';
import type { Cells, CellDifference } from './usage';
import { ALLOWANCES, classify } from './usageAllowlist';

const here = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(here, 'usage.json');
const REPO = join(here, '..', '..', '..');

/** git blob hashes of the callers at 8c56370. Recording is refused unless every file still has its hash. */
const PRE_33F_BLOBS: Record<string, string> = {
  'src/api/index.ts': '06c798839b12f02f3c5fcb81c1f6fe413809b744',
  'src/api/requestTarget.ts': '2ae72c111a3cb8334978245d461df09852526e53',
  'src/utils/agentChat.ts': '7592fcf78cebd9d13a43cad5b2655b5d8339d13b',
  'src/utils/agentStream.ts': 'f5e0bcc81caf7889cce76b2f6d6ddb3bb90c8995',
  'src/utils/agent.ts': '766420cdacea878d0803b6fdcff56616887f1431',
  'src/renderer/main.ts': '5793fb21ddf0f109dcde7a26d180e30f6132cea6',
  'src/renderer/commands.ts': 'fc4394e644974398dded47adfe4a3f78cfb94ad8',
  'src/config/index.ts': '1f432b473b392638e40d9cbedcffc358ec59d4a3',
  'src/config/providerRegistry.ts': '0ee9279925e9b7cd14a31932dae67a1b7431a35f',
  'src/config/providerRequest.ts': '643a1df428b791c6db1d021c72bf765d2467b08a',
  'src/utils/taskPlanner.ts': 'ae02eff90d0a5d109cacd1d70c9f1bb6675746ec',
  'src/utils/sessionTitles.ts': '2806518ed9a000a801d901d08a37744389821fd9',
  'src/utils/openrouterPrefs.ts': '64ad484bdaa4137aac18fdfbd80d3ae41da9c482',
  'src/api/ollamaNative.ts': 'c6f4a9c4faa71290637ab64c81195e363f796936',
};

function gitBlobHash(path: string): string {
  const body = readFileSync(join(REPO, path));
  return createHash('sha1').update(`blob ${body.length}\0`).update(body).digest('hex');
}

interface CorpusFile {
  recordedFrom: string;
  shapes: Cells[];
  cases: Record<string, number>;
}

let teardown: () => void;
beforeAll(() => { teardown = setupHarness(); makeProject(); });
afterAll(() => { teardown(); dropProject(); });

const RECORD_TO = process.env.CODEEP_RECORD_USAGE;

if (RECORD_TO) {
  describe('record the usage corpus (3.3e code only)', () => {
    it('writes usage.json', async () => {
      const moved = Object.entries(PRE_33F_BLOBS).filter(([path, hash]) => gitBlobHash(path) !== hash).map(([path]) => path);
      if (moved.length > 0) {
        throw new Error(`refusing to record: ${moved.join(', ')} differ from 8c56370; the corpus is recorded from the 3.3e code only`);
      }
      const started = Date.now();
      const cases = enumerateCases();
      const shapes: string[] = [];
      const index = new Map<string, number>();
      const table: Record<string, number> = {};
      for (const spec of cases) {
        const text = canonicalJson(await runCase(spec));
        let at = index.get(text);
        if (at === undefined) { at = shapes.length; shapes.push(text); index.set(text, at); }
        table[keyOf(spec)] = at;
      }
      const lines = [
        '{',
        `  "recordedFrom": "8c56370",`,
        '  "shapes": [',
        shapes.map((s) => `    ${s}`).join(',\n'),
        '  ],',
        '  "cases": {',
        Object.entries(table).map(([k, v]) => `    ${JSON.stringify(k)}: ${v}`).join(',\n'),
        '  }',
        '}',
        '',
      ];
      writeFileSync(RECORD_TO, lines.join('\n'), 'utf8');
      if (process.env.CODEEP_RECORD_STATS) writeFileSync(process.env.CODEEP_RECORD_STATS, JSON.stringify({ cases: cases.length, shapes: shapes.length, ms: Date.now() - started }));
    }, 900_000);
  });
} else {
  const corpus = JSON.parse(readFileSync(CORPUS_PATH, 'utf8')) as CorpusFile;
  const keys = Object.keys(corpus.cases);
  const byKind = new Map<string, string[]>();
  for (const key of keys) {
    const kind = specOf(key).kind;
    byKind.set(kind, [...(byKind.get(kind) ?? []), key]);
  }

  describe('usage corpus', () => {
    const found: CellDifference[] = [];
    const live = new Map<string, Cells>();

    for (const [kind, group] of byKind) {
      it(`${kind}: ${group.length} cases`, async () => {
        const unexplained: string[] = [];
        const here: CellDifference[] = [];
        for (const key of group) {
          const recorded = corpus.shapes[corpus.cases[key]];
          const now = JSON.parse(canonicalJson(await runCase(specOf(key)))) as Cells;
          live.set(key, now);
          for (const d of differences(key, recorded, now)) { found.push(d); here.push(d); }
        }
        // classified once the whole group has run: an allowance may compare with another case of the group (its baseline)
        for (const d of here) {
          if (classify(d, live) === null) unexplained.push(`${d.key}\n    ${d.field}: ${JSON.stringify(d.old)} -> ${JSON.stringify(d.new)}`);
        }
        expect(unexplained.slice(0, 12), `${unexplained.length} unexplained differences`).toEqual([]);
      }, 600_000);
    }

    it('every allowance names real differences (every provider and path it lists occurs), and every difference has exactly one allowance', () => {
      // USAGE_DUMP=<path> writes every difference (before any allowance is applied) for analysis
      if (process.env.USAGE_DUMP) {
        writeFileSync(process.env.USAGE_DUMP, JSON.stringify(found.map((d) => ({ key: d.key, field: d.field, old: d.old, new: d.new, allowance: classify(d, live) }))));
      }
      const used = new Map<string, CellDifference[]>();
      for (const d of found) {
        const id = classify(d, live);
        expect(id, `${d.key} ${d.field}`).not.toBeNull();
        used.set(id!, [...(used.get(id!) ?? []), d]);
      }
      for (const allowance of ALLOWANCES) {
        const hits = used.get(allowance.id) ?? [];
        expect(hits.length, `${allowance.id} accepts nothing`).toBeGreaterThan(0);
        const providers = new Set(hits.map((d) => d.spec.provider));
        expect(allowance.mustHitProviders.filter((p) => !providers.has(p)), `${allowance.id}: providers never hit`).toEqual([]);
        const pairs = new Set(hits.map((d) => `${d.spec.provider}|${allowance.pathOf(d)}`));
        expect(allowance.mustHitPairs.filter((p) => !pairs.has(p)), `${allowance.id}: (provider|path) never hit`).toEqual([]);
      }
      expect(ALLOWANCES.map((a) => a.id)).toEqual([...new Set(ALLOWANCES.map((a) => a.id))]);
      // USAGE_REPORT=<path> writes the counts and examples per allowance (the numbers of the step report)
      if (process.env.USAGE_REPORT) {
        const report = ALLOWANCES.map((a) => {
          const hits = used.get(a.id) ?? [];
          return {
            id: a.id, schema: a.schema, reason: a.reason, differences: hits.length,
            cases: new Set(hits.map((d) => d.key)).size,
            byPath: hits.reduce<Record<string, number>>((acc, d) => { const p = a.pathOf(d); acc[p] = (acc[p] ?? 0) + 1; return acc; }, {}),
            providers: [...new Set(hits.map((d) => d.spec.provider))].sort(),
            examples: hits.slice(0, 4).map((d) => ({ kind: d.spec.kind, provider: d.spec.provider, scenario: d.spec.scenario, field: d.field, old: d.old, new: d.new })),
            // the whole case before and after, for the report: one case per provider and path
            wholeCases: [...new Map(hits.map((d) => [`${d.spec.provider}|${a.pathOf(d)}`, d])).values()].slice(0, 40).map((d) => ({ key: d.key, old: d.oldCells, new: d.newCells })),
          };
        });
        writeFileSync(process.env.USAGE_REPORT, JSON.stringify({ cases: keys.length, shapes: corpus.shapes.length, differences: found.length, allowances: report }, null, 1));
      }
    });

    it('the recorded corpus is the one the matrix describes', () => {
      expect(keys.length).toBeGreaterThan(2000);
      expect(new Set(keys).size).toBe(keys.length);
      for (const key of keys) expect(keyOf(specOf(key))).toBe(key);
      // the matrix of today still enumerates exactly the recorded cases (a changed matrix needs a new recording)
      expect(enumerateCases().map(keyOf)).toEqual(keys);
    });
  });
}
