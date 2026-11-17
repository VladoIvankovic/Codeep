/**
 * The request corpus (step 3.3a, A0): the callers' requests must stay what the 3.14.0 code sent.
 *
 * corpus.json was recorded from the code at HEAD b4bca62 (before any caller used src/providers). This test runs the
 * same cases against the code as it is now and compares field by field. A difference is an error unless an entry of
 * allowlist.ts names it (SCHEMA 21 number, provider, model, field, old, new); an entry that matches nothing is an
 * error too. See corpus.ts for the matrix and for what it leaves out.
 *
 * RECORD MODE (only on the pre-3.3 code): CODEEP_RECORD_CORPUS=<output path>. The test refuses unless the five caller
 * files are byte for byte the b4bca62 ones (git blob hashes below); the script that starts it is
 * snapshots/v4/phase3/step33a/evidence/record_corpus.py. After the rewiring the corpus must never be recorded again:
 * it would only record the new code against itself.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('../../utils/ratelimit', () => ({ checkApiRateLimit: () => ({ allowed: true }) }));
vi.mock('../../utils/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/logger')>()),
  logApiRequest: () => {},
  logApiResponse: () => {},
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}));
vi.mock('../../utils/openrouterPrefs', () => ({ readOpenRouterPreferences: () => ({ order: ['fake-upstream'] }) }));
vi.mock('../../utils/tokenTracker', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/tokenTracker')>()),
  recordTokenUsage: () => {},
}));
vi.mock('../../utils/codeepCloud', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/codeepCloud')>()),
  syncProgress: () => {},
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
// The key store has no key in a test; an invented one stands in, except for Ollama, which has none (3.x then sends the literal 'ollama').
vi.mock('../../config/index', async (importOriginal) => {
  const { FAKE_KEY } = await import('./corpusMocks');
  return {
    ...(await importOriginal<typeof import('../../config/index')>()),
    getApiKey: (id?: string) => (id === 'ollama' ? '' : FAKE_KEY),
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

import { canonicalJson, differences, enumerateCases, keyOf, runCase, setupHarness, specOf } from './corpus';
import type { FieldDifference, Shape } from './corpus';
import { ALLOWANCES, classify } from './allowlist';

const here = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(here, 'corpus.json');
const REPO = join(here, '..', '..', '..');

/** git blob hashes of the callers at b4bca62. Recording is refused unless every file still has its hash. */
const PRE_33_BLOBS: Record<string, string> = {
  'src/api/index.ts': 'd879f7c3bdf65f13252497081f1e0c01d0176451',
  'src/utils/agentChat.ts': 'effdd8e695e63f55594f312fe1346e5ece70aa0f',
  'src/utils/taskPlanner.ts': 'ce0214eb67b27c111821165b12a9f5f3b747aaa7',
  'src/renderer/commands.ts': 'db4834363b65b8488ab5f40d932dfb57ea485ad5',
  'src/renderer/main.ts': '233de43bbd477514765590549f03e4dd11a9e416',
};

function gitBlobHash(path: string): string {
  const body = readFileSync(join(REPO, path));
  return createHash('sha1').update(`blob ${body.length}\0`).update(body).digest('hex');
}

interface CorpusFile {
  recordedFrom: string;
  shapes: Shape[];
  cases: Record<string, number>;
}

let teardown: () => void;
beforeAll(() => { teardown = setupHarness(); });
afterAll(() => { teardown(); });

const RECORD_TO = process.env.CODEEP_RECORD_CORPUS;

if (RECORD_TO) {
  describe('record the request corpus (pre-3.3 code only)', () => {
    it('writes corpus.json', async () => {
      const moved = Object.entries(PRE_33_BLOBS).filter(([path, hash]) => gitBlobHash(path) !== hash).map(([path]) => path);
      if (moved.length > 0) {
        throw new Error(`refusing to record: ${moved.join(', ')} differ from b4bca62; the corpus is recorded from the pre-3.3 code only`);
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
        `  "recordedFrom": "b4bca62",`,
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
    }, 600_000);
  });
} else {
  const corpus = JSON.parse(readFileSync(CORPUS_PATH, 'utf8')) as CorpusFile;
  const keys = Object.keys(corpus.cases);
  const byPath = new Map<string, string[]>();
  for (const key of keys) {
    const path = specOf(key).path;
    byPath.set(path, [...(byPath.get(path) ?? []), key]);
  }

  describe('request corpus', () => {
    const found: FieldDifference[] = [];

    for (const [path, group] of byPath) {
      it(`${path}: ${group.length} cases`, async () => {
        const unexplained: string[] = [];
        for (const key of group) {
          const recorded = corpus.shapes[corpus.cases[key]];
          const live = await runCase(specOf(key));
          if (canonicalJson(live) === canonicalJson(recorded)) continue;
          for (const d of differences(key, recorded, live)) {
            found.push(d);
            if (classify(d) === null) unexplained.push(`${d.key}\n    ${d.field}: ${d.old} -> ${d.new}`);
          }
        }
        expect(unexplained.slice(0, 12), `${unexplained.length} unexplained differences`).toEqual([]);
      }, 120_000);
    }

    it('every allowance names real differences (every provider and model it lists occurs), and every difference has exactly one allowance', () => {
      // CORPUS_DUMP=<path> writes every difference (before any allowance is applied) for analysis
      if (process.env.CORPUS_DUMP) {
        writeFileSync(process.env.CORPUS_DUMP, JSON.stringify(found.map((d) => ({ key: d.key, field: d.field, old: d.old, new: d.new, allowance: classify(d) }))));
      }
      const used = new Map<string, FieldDifference[]>();
      for (const d of found) {
        const id = classify(d);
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
        const pairs = new Set(hits.map((d) => `${d.spec.provider}|${d.spec.path}`));
        expect((allowance.mustHitPairs ?? []).filter((p) => !pairs.has(p)), `${allowance.id}: (provider|path) never hit`).toEqual([]);
        // step 3.6b: a variant (Ollama's own API, the xAI Responses dialect) is a place of its own
        const cells = new Set(hits.map((d) => `${d.spec.provider}|${d.spec.path}|${d.spec.variant}`));
        expect((allowance.mustHitCells ?? []).filter((c) => !cells.has(c)), `${allowance.id}: (provider|path|variant) never hit`).toEqual([]);
      }
      expect(ALLOWANCES.map((a) => a.id)).toEqual([...new Set(ALLOWANCES.map((a) => a.id))]);
      // CORPUS_REPORT=<path> writes the counts and examples per allowance (the numbers of the step report)
      if (process.env.CORPUS_REPORT) {
        const report = ALLOWANCES.map((a) => {
          const hits = used.get(a.id) ?? [];
          return {
            id: a.id, schema: a.schema, reason: a.reason, differences: hits.length,
            cases: new Set(hits.map((d) => d.key)).size,
            byPath: hits.reduce<Record<string, number>>((acc, d) => { acc[d.spec.path] = (acc[d.spec.path] ?? 0) + 1; return acc; }, {}),
            providers: [...new Set(hits.map((d) => d.spec.provider))].sort(),
            models: [...new Set(hits.map((d) => d.spec.model))].sort().slice(0, 12),
            examples: hits.slice(0, 4).map((d) => ({ path: d.spec.path, provider: d.spec.provider, model: d.spec.model, tier: d.spec.tier, maxTokens: d.spec.maxTokens, field: d.field, old: d.old, new: d.new })),
          };
        });
        writeFileSync(process.env.CORPUS_REPORT, JSON.stringify({ cases: keys.length, shapes: corpus.shapes.length, differences: found.length, allowances: report }, null, 1));
      }
    });

    it('the recorded corpus is the one the matrix describes', () => {
      expect(keys.length).toBeGreaterThan(3000);
      expect(new Set(keys).size).toBe(keys.length);
      for (const key of keys) expect(keyOf(specOf(key))).toBe(key);
    });
  });
}
