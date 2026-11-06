/**
 * The address corpus (step 3.3e, V0): where a request goes, how it is signed and which key stands in for a provider that has none
 * must stay what 3.14.0 did, except for the differences addressAllowlist.ts names (SCHEMA 21 #4, #12, #15, #18 proposed, and the E7
 * consequences).
 *
 * address.json was recorded from the code at HEAD cf65fa3 (before any caller moved). This test runs the same cases against the code as
 * it is now and compares cell by cell. A difference is an error unless an entry of addressAllowlist.ts explains it; an entry that
 * explains nothing is an error too. See address.ts for the matrix and for what it leaves out.
 *
 * RECORD MODE (only on the pre-3.3e code): CODEEP_RECORD_ADDRESS=<output path>. It refuses unless the caller files are byte for byte the
 * cf65fa3 ones (git blob hashes below); the script that starts it is snapshots/v4/phase3/step33e/evidence/record_address.py, which extracts
 * `git archive cf65fa3` into a scratch tree, copies the harness files there (with the PRE facade) and runs this file. After the callers
 * moved the corpus must never be recorded again: it would only record the new code against itself.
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
vi.mock('../../utils/openrouterPrefs', () => ({ readOpenRouterPreferences: () => ({}) }));
vi.mock('../../utils/tokenTracker', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/tokenTracker')>()),
  recordTokenUsage: () => {},
}));
vi.mock('../../utils/codeepCloud', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/codeepCloud')>()),
  syncProgress: () => {},
}));
vi.mock('../../utils/usageLedger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/usageLedger')>()),
  recordUsageInLedger: () => {},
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
// The key store: the key the case names for the provider, '' for everybody else (keyState.map), nothing else.
vi.mock('../../config/index', async (importOriginal) => {
  const { keyState } = await import('./identityState');
  return {
    ...(await importOriginal<typeof import('../../config/index')>()),
    getApiKey: (id?: string) => (id !== undefined && Object.prototype.hasOwnProperty.call(keyState.map, id) ? keyState.map[id] : ''),
  };
});
vi.mock('node:http', async (importOriginal) => {
  const { fakeHttpRequest } = await import('./corpusMocks');
  const actual = await importOriginal<typeof import('node:http')>();
  const fake = { ...actual, request: fakeHttpRequest('http') };
  return { ...fake, default: fake };
});
vi.mock('node:https', async (importOriginal) => {
  const { fakeHttpRequest } = await import('./corpusMocks');
  const actual = await importOriginal<typeof import('node:https')>();
  const fake = { ...actual, request: fakeHttpRequest('https') };
  return { ...fake, default: fake };
});

import { canonicalJson, differences, enumerateCases, keyOf, runCase, setupHarness, specOf } from './address';
import type { Cells, CellDifference } from './address';
import { ALLOWANCES, classify } from './addressAllowlist';

const here = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(here, 'address.json');
const REPO = join(here, '..', '..', '..');

/** git blob hashes of the callers at cf65fa3. Recording is refused unless every file still has its hash. */
const PRE_33E_BLOBS: Record<string, string> = {
  'src/config/index.ts': '14425606a706ece962b5f178b3d8009a3da71b44',
  'src/api/requestTarget.ts': '63e0daedb4da3c391876dd910f086a0e0cbb51f4',
  'src/api/index.ts': '622442b9107504ced528dfa102590129e5850a26',
  'src/utils/agentChat.ts': 'd3b5576fff096a8d112d2fa056c0763fef354a59',
  'src/utils/taskPlanner.ts': '44c31376d340b00e1436061a1f4c8be671629b3c',
  'src/utils/agent.ts': '766420cdacea878d0803b6fdcff56616887f1431',
  'src/renderer/main.ts': 'b0515a00f858af9a1bf4952424a984effc7f19ea',
  'src/renderer/commands.ts': 'f728731e2ddb3cda5886202b1afbcb6bc5d3bc6e',
  'src/renderer/loginFlow.ts': '8dc62ea2b54b13d161e152fd9e80781d26761286',
  'src/utils/accountSync.ts': '99cd9e2b3fb37227e3584cd2b302f1fe7d81b93b',
  'src/config/providerRegistry.ts': '7efe54242cad3066abb418a58962af44f18e40c5',
};

function gitBlobHash(path: string): string {
  const body = readFileSync(join(REPO, path));
  return createHash('sha1').update(`blob ${body.length}\0`).update(body).digest('hex');
}

/** Report only: 0 for the ordinary key states (keyed), 1 for none, 2 for the odd ones. The report keeps the LAST case per (provider, path), so it sorts the ordinary ones last. */
const cleanFirst = (key: string): number => {
  const spec = specOf(key);
  const state = spec.scenario.split('|')[spec.kind === 'req' ? 2 : 1];
  return state === 'keyed' ? 0 : state === 'none' ? 1 : 2;
};

interface CorpusFile {
  recordedFrom: string;
  shapes: Cells[];
  cases: Record<string, number>;
}

let teardown: () => void;
beforeAll(() => { teardown = setupHarness(); });
afterAll(() => { teardown(); });

const RECORD_TO = process.env.CODEEP_RECORD_ADDRESS;

if (RECORD_TO) {
  describe('record the address corpus (pre-3.3e code only)', () => {
    it('writes address.json', async () => {
      const moved = Object.entries(PRE_33E_BLOBS).filter(([path, hash]) => gitBlobHash(path) !== hash).map(([path]) => path);
      if (moved.length > 0) {
        throw new Error(`refusing to record: ${moved.join(', ')} differ from cf65fa3; the corpus is recorded from the pre-3.3e code only`);
      }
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
        `  "recordedFrom": "cf65fa3",`,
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

  describe('address corpus', () => {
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
      // ADDRESS_DUMP=<path> writes every difference (before any allowance is applied) for analysis
      if (process.env.ADDRESS_DUMP) {
        writeFileSync(process.env.ADDRESS_DUMP, JSON.stringify(found.map((d) => ({ key: d.key, field: d.field, old: d.old, new: d.new, allowance: classify(d, live) }))));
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
        // must-hit per (provider, path): a caller that still builds its headers by hand cannot hide behind another path of the same provider
        const pairs = new Set(hits.map((d) => `${d.spec.provider}|${allowance.pathOf(d)}`));
        expect(allowance.mustHitPairs.filter((p) => !pairs.has(p)), `${allowance.id}: (provider|path) never hit`).toEqual([]);
      }
      expect(ALLOWANCES.map((a) => a.id)).toEqual([...new Set(ALLOWANCES.map((a) => a.id))]);
      // ADDRESS_REPORT=<path> writes the counts and examples per allowance (the numbers of the step report)
      if (process.env.ADDRESS_REPORT) {
        const report = ALLOWANCES.map((a) => {
          const hits = used.get(a.id) ?? [];
          return {
            id: a.id, schema: a.schema, reason: a.reason, differences: hits.length,
            cases: new Set(hits.map((d) => d.key)).size,
            byPath: hits.reduce<Record<string, number>>((acc, d) => { const p = a.pathOf(d); acc[p] = (acc[p] ?? 0) + 1; return acc; }, {}),
            providers: [...new Set(hits.map((d) => d.spec.provider))].sort(),
            examples: hits.slice(0, 4).map((d) => ({ kind: d.spec.kind, provider: d.spec.provider, scenario: d.spec.scenario, field: d.field, old: d.old, new: d.new })),
            // the whole case before and after, for the report: one request per allowance and path
            wholeCases: [...new Map([...hits].sort((x, y) => cleanFirst(y.key) - cleanFirst(x.key)).map((d) => [`${d.spec.provider}|${a.pathOf(d)}`, d])).values()].slice(0, 40).map((d) => ({ key: d.key, old: d.oldCells, new: d.newCells })),
          };
        });
        writeFileSync(process.env.ADDRESS_REPORT, JSON.stringify({ cases: keys.length, shapes: corpus.shapes.length, differences: found.length, allowances: report }, null, 1));
      }
    });

    it('the recorded corpus is the one the matrix describes', () => {
      expect(keys.length).toBeGreaterThan(3000);
      expect(new Set(keys).size).toBe(keys.length);
      for (const key of keys) expect(keyOf(specOf(key))).toBe(key);
      // the matrix of today still enumerates exactly the recorded cases (a changed matrix needs a new recording)
      expect(enumerateCases().map(keyOf)).toEqual(keys);
    });
  });
}
