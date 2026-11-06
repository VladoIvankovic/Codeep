/**
 * The wire corpus (step 3.3d, W0): what the CLI decides about WHICH protocol a request uses, whether native tools go out,
 * whether a tools request may stream, which notes the user gets and which protocols a provider offers must stay what 3.14.0
 * decided, except for the differences SCHEMA 21 (#5, #15) names.
 *
 * wire.json was recorded from the code at HEAD 3bb0f01 (before any caller used the registry for the protocol). This test runs
 * the same cases against the code as it is now and compares cell by cell. A difference is an error unless an entry of
 * wireAllowlist.ts explains it; an entry that explains nothing is an error too. See wire.ts for the matrix and for what it
 * leaves out.
 *
 * RECORD MODE (only on the pre-3.3d code): CODEEP_RECORD_WIRE=<output path>. It refuses unless the caller files are byte for
 * byte the 3bb0f01 ones (git blob hashes below); the script that starts it is
 * snapshots/v4/phase3/step33d/evidence/record_wire.py, which extracts `git archive 3bb0f01` into a scratch tree, copies the
 * harness files there (with the PRE facade) and runs this file. After the callers moved the corpus must never be recorded again:
 * it would only record the new code against itself.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// What agentChat() asks before it sends: counted, always allowed (wire.ts reads the count).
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
// The key store: an invented key for everybody except Ollama (which has none, so 3.x sends the literal 'ollama').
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

import { canonicalJson, differences, enumerateCases, keyOf, runCase, setupHarness, specOf } from './wire';
import type { Cells, CellDifference } from './wire';
import { ALLOWANCES, classify } from './wireAllowlist';

const here = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(here, 'wire.json');
const REPO = join(here, '..', '..', '..');

/** git blob hashes of the callers at 3bb0f01. Recording is refused unless every file still has its hash. */
const PRE_33D_BLOBS: Record<string, string> = {
  'src/utils/agentChat.ts': '4cddbf75f13d91ec720cc4e73dad964f3ad09894',
  'src/utils/agent.ts': '7f9827862ddba5356d311a78aeb7f011959bd684',
  'src/renderer/commands.ts': '619ecd474217c669033657cbc931558c70066b42',
  'src/config/index.ts': 'f887d6e7a41ce118c7aa86bebc3f0de319462a23',
  'src/utils/personalities.ts': 'a25e34592a23521c5ae5d174d8838a901809f4a0',
  'src/api/index.ts': 'c65f071abeec6cd3addc1356c877a7963ce05375',
  'src/config/providerRegistry.ts': '477586594a5b2e260ac4f4cbe6e2dc615d0d4706',
  'src/providers/protocol.ts': '8f792ed6745bf19d29a933417413c02ec1284a5f',
  'src/providers/index.ts': '1c0f68f56d5227852e2c70a46afd1bc9ff258562',
  'src/renderer/loginFlow.ts': '8dc62ea2b54b13d161e152fd9e80781d26761286',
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

const RECORD_TO = process.env.CODEEP_RECORD_WIRE;

if (RECORD_TO) {
  describe('record the wire corpus (pre-3.3d code only)', () => {
    it('writes wire.json', async () => {
      const moved = Object.entries(PRE_33D_BLOBS).filter(([path, hash]) => gitBlobHash(path) !== hash).map(([path]) => path);
      if (moved.length > 0) {
        throw new Error(`refusing to record: ${moved.join(', ')} differ from 3bb0f01; the corpus is recorded from the pre-3.3d code only`);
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
        `  "recordedFrom": "3bb0f01",`,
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

  describe('wire corpus', () => {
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
      // WIRE_DUMP=<path> writes every difference (before any allowance is applied) for analysis
      if (process.env.WIRE_DUMP) {
        writeFileSync(process.env.WIRE_DUMP, JSON.stringify(found.map((d) => ({ key: d.key, field: d.field, old: d.old, new: d.new, allowance: classify(d, live) }))));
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
        const kinds = new Set(hits.map((d) => d.spec.kind));
        expect((allowance.mustHitKinds ?? []).filter((k) => !kinds.has(k)), `${allowance.id}: kinds never hit`).toEqual([]);
        if (allowance.expectLabels) {
          const labels = [...new Set(hits.map((d) => allowance.label!(d)))].sort();
          expect(labels, `${allowance.id}: the things it is about`).toEqual([...allowance.expectLabels].sort());
        }
      }
      expect(ALLOWANCES.map((a) => a.id)).toEqual([...new Set(ALLOWANCES.map((a) => a.id))]);
      // WIRE_REPORT=<path> writes the counts and examples per allowance (the numbers of the step report)
      if (process.env.WIRE_REPORT) {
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
        writeFileSync(process.env.WIRE_REPORT, JSON.stringify({ cases: keys.length, shapes: corpus.shapes.length, differences: found.length, allowances: report }, null, 1));
      }
    });

    it('the recorded corpus is the one the matrix describes', () => {
      expect(keys.length).toBeGreaterThan(1000);
      expect(new Set(keys).size).toBe(keys.length);
      for (const key of keys) expect(keyOf(specOf(key))).toBe(key);
      // the matrix of today still enumerates exactly the recorded cases (a changed matrix needs a new recording)
      expect(enumerateCases().map(keyOf)).toEqual(keys);
    });
  });
}
