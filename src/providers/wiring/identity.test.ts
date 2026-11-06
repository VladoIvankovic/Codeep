/**
 * The identity corpus (step 3.3c, C0): what the CLI shows and decides about WHICH providers exist and what each one is must
 * stay what 3.14.0 showed and decided, except for the differences SCHEMA 21 and G4 of the 3.3c spec name.
 *
 * identity.json was recorded from the code at HEAD fc9f2a2 (before any caller used the registry for a name, a list, a default
 * model or a flag). This test runs the same cases against the code as it is now and compares cell by cell. A difference is an
 * error unless an entry of identityAllowlist.ts explains it; an entry that explains nothing is an error too. See identity.ts
 * for the matrix and for what it leaves out.
 *
 * RECORD MODE (only on the pre-3.3c code): CODEEP_RECORD_IDENTITY=<output path>. It refuses unless the twelve caller files are
 * byte for byte the fc9f2a2 ones (git blob hashes below); the script that starts it is
 * snapshots/v4/phase3/step33c/evidence/record_identity.py, which extracts `git archive fc9f2a2` into a scratch tree, copies the
 * harness files there and runs this file. After the callers moved the corpus must never be recorded again: it would only
 * record the new code against itself.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// What agentChat() asks before it sends: counted, always allowed (identity.ts reads the count).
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
// The key store: from a map the case sets, or an invented key for everybody except Ollama (which has none, so 3.x sends the literal 'ollama').
vi.mock('../../config/index', async (importOriginal) => {
  const { FAKE_KEY } = await import('./corpusMocks');
  const { keyState } = await import('./identityState');
  return {
    ...(await importOriginal<typeof import('../../config/index')>()),
    getApiKey: (id?: string) => (keyState.on ? (id !== undefined && Object.prototype.hasOwnProperty.call(keyState.map, id) ? keyState.map[id] : '') : (id === 'ollama' ? '' : FAKE_KEY)),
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

import { canonicalJson, differences, enumerateCases, keyOf, runCase, setupHarness, specOf } from './identity';
import type { Cells, CellDifference } from './identity';
import { ALLOWANCES, classify } from './identityAllowlist';

const here = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(here, 'identity.json');
const REPO = join(here, '..', '..', '..');

/** git blob hashes of the callers at fc9f2a2. Recording is refused unless every file still has its hash. */
const PRE_33C_BLOBS: Record<string, string> = {
  'src/renderer/commands.ts': 'f20eabf049cbbe1ec0c049317b89e0372a1c72bf',
  'src/renderer/main.ts': 'd2f29259d01f5713eaa8a6405248dd4ffd8f2d7c',
  'src/config/index.ts': '3e19ea46525fe7b6478676f6b30acf50ec4fd4ad',
  'src/utils/accountSync.ts': '97fb169b3fbc34b9d99fc71427f42f3f4333170c',
  'src/utils/usageReport.ts': 'a60d06498923d1220006c0a72420b3b3fd769c03',
  'src/renderer/omarchyAgents.ts': '3a75af8523eef5c80256728166e4ce817f98b999',
  'src/utils/personalities.ts': 'f951145c398e51d1603f40bfa1cc1611175df684',
  'src/utils/agentChat.ts': 'b0a25806e3ffbbbe1e90c943c486dd0d49570310',
  'src/api/requestTarget.ts': '5e12b3c033dcc18fba70d3ff5cd364f1e4bdf353',
  'src/renderer/commands/helpers.ts': 'a29dd529753380ae83853e78f5571eaa42778592',
  'src/utils/agent.ts': '5288849159495cba4dc9b6d82871eca8217e5696',
  'src/config/providerRegistry.ts': '7c024c0750f76721c70256572b076505fae761da',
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
beforeAll(() => { teardown = setupHarness(); });
afterAll(() => { teardown(); });

const RECORD_TO = process.env.CODEEP_RECORD_IDENTITY;

if (RECORD_TO) {
  describe('record the identity corpus (pre-3.3c code only)', () => {
    it('writes identity.json', async () => {
      const moved = Object.entries(PRE_33C_BLOBS).filter(([path, hash]) => gitBlobHash(path) !== hash).map(([path]) => path);
      if (moved.length > 0) {
        throw new Error(`refusing to record: ${moved.join(', ')} differ from fc9f2a2; the corpus is recorded from the pre-3.3c code only`);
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
        `  "recordedFrom": "fc9f2a2",`,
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

  describe('identity corpus', () => {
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
      }, 300_000);
    }

    it('every allowance names real differences (every provider and model it lists occurs), and every difference has exactly one allowance', () => {
      // IDENTITY_DUMP=<path> writes every difference (before any allowance is applied) for analysis
      if (process.env.IDENTITY_DUMP) {
        writeFileSync(process.env.IDENTITY_DUMP, JSON.stringify(found.map((d) => ({ key: d.key, field: d.field, old: d.old, new: d.new, allowance: classify(d, live) }))));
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
        const models = new Set(hits.map((d) => d.spec.model));
        expect(allowance.mustHitProviders.filter((p) => !providers.has(p)), `${allowance.id}: providers never hit`).toEqual([]);
        expect((allowance.mustHitModels ?? []).filter((m) => !models.has(m)), `${allowance.id}: models never hit`).toEqual([]);
        if (allowance.expectLabels) {
          const labels = [...new Set(hits.map((d) => allowance.label!(d)))].sort();
          expect(labels, `${allowance.id}: the things it is about`).toEqual([...allowance.expectLabels].sort());
        }
        const kinds = new Set(hits.map((d) => d.spec.kind));
        expect((allowance.mustHitKinds ?? []).filter((k) => !kinds.has(k)), `${allowance.id}: kinds never hit`).toEqual([]);
      }
      expect(ALLOWANCES.map((a) => a.id)).toEqual([...new Set(ALLOWANCES.map((a) => a.id))]);
      // IDENTITY_REPORT=<path> writes the counts and examples per allowance (the numbers of the step report)
      if (process.env.IDENTITY_REPORT) {
        const report = ALLOWANCES.map((a) => {
          const hits = used.get(a.id) ?? [];
          return {
            id: a.id, schema: a.schema, reason: a.reason, differences: hits.length,
            cases: new Set(hits.map((d) => d.key)).size,
            byKind: hits.reduce<Record<string, number>>((acc, d) => { acc[d.spec.kind] = (acc[d.spec.kind] ?? 0) + 1; return acc; }, {}),
            providers: [...new Set(hits.map((d) => d.spec.provider))].sort(),
            examples: hits.slice(0, 4).map((d) => ({ kind: d.spec.kind, provider: d.spec.provider, model: d.spec.model, scenario: d.spec.scenario, field: d.field, old: d.old, new: d.new })),
          };
        });
        writeFileSync(process.env.IDENTITY_REPORT, JSON.stringify({ cases: keys.length, shapes: corpus.shapes.length, differences: found.length, allowances: report }, null, 1));
      }
    });

    it('the recorded corpus is the one the matrix describes', () => {
      expect(keys.length).toBeGreaterThan(500);
      expect(new Set(keys).size).toBe(keys.length);
      for (const key of keys) expect(keyOf(specOf(key))).toBe(key);
      // the matrix of today still enumerates exactly the recorded cases (a changed matrix needs a new recording)
      expect(enumerateCases().map(keyOf)).toEqual(keys);
    });
  });
}
