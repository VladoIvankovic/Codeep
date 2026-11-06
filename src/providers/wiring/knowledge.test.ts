/**
 * The knowledge corpus (step 3.3b, B0): what the CLI shows and decides about a model must stay what 3.14.0 showed and
 * decided, except for the differences SCHEMA 21 names.
 *
 * knowledge.json was recorded from the code at HEAD 1b48926 (before any caller used the resolver for price, cost, context,
 * flat fee or replacement). This test runs the same cases against the code as it is now and compares cell by cell. A
 * difference is an error unless an entry of knowledgeAllowlist.ts explains it; an entry that explains nothing is an
 * error too. See knowledge.ts for the matrix and for what it leaves out.
 *
 * RECORD MODE (only on the pre-3.3b code): CODEEP_RECORD_KNOWLEDGE=<output path>. It refuses unless the seven caller files
 * are byte for byte the 1b48926 ones (git blob hashes below); the script that starts it is
 * snapshots/v4/phase3/step33b/evidence/record_knowledge.py, which extracts `git archive 1b48926` into a scratch tree, copies
 * the PRE facade over knowledgeFacade.ts and runs this file there. After the callers moved the corpus must never be
 * recorded again: it would only record the new code against itself.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The ledger on disk is not part of what is compared; recording tens of thousands of calls there is not wanted.
vi.mock('../../utils/usageLedger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/usageLedger')>()),
  recordUsageInLedger: () => {},
}));
vi.mock('../../utils/checkpoints', async (importOriginal) => {
  const { checkpointState } = await import('./knowledge');
  return {
    ...(await importOriginal<typeof import('../../utils/checkpoints')>()),
    loadCheckpoint: () => checkpointState.checkpoint,
    buildRewindGitHint: () => 'HINT',
  };
});
vi.mock('../../config/index', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../config/index')>()),
  saveSession: () => true,
}));

import { canonicalJson, differences, enumerateCases, keyOf, runCase, setupHarness, specOf } from './knowledge';
import type { Cells, CellDifference } from './knowledge';
import { ALLOWANCES, classify } from './knowledgeAllowlist';

const here = dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = join(here, 'knowledge.json');
const REPO = join(here, '..', '..', '..');

/** git blob hashes of the callers at 1b48926. Recording is refused unless every file still has its hash. */
const PRE_33B_BLOBS: Record<string, string> = {
  'src/utils/agent.ts': '8a0efc0124deccd176cb31c78cfc1437d3e0b593',
  'src/renderer/main.ts': 'e5f6cc6bf40fe64a6e9ed5373773066a9bdd572b',
  'src/renderer/commands.ts': 'b714e86039884c1a5c55a38e5127783731c33e61',
  'src/renderer/agentExecution.ts': 'd5fa7d7275d486faf2a7a9c2189e078cdcf71da1',
  'src/renderer/commands/helpers.ts': '4740a8622cc4c0a3b78c3b30aae51ccfa46e97ee',
  'src/config/index.ts': '3e3b10aa48ba28854c8476efdd29ed2d99efbcc0',
  'src/utils/personalities.ts': 'c0964fc9b72d78fe9ae0f86b8bfeaf3893b48707',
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

const RECORD_TO = process.env.CODEEP_RECORD_KNOWLEDGE;

if (RECORD_TO) {
  describe('record the knowledge corpus (pre-3.3b code only)', () => {
    it('writes knowledge.json', async () => {
      const moved = Object.entries(PRE_33B_BLOBS).filter(([path, hash]) => gitBlobHash(path) !== hash).map(([path]) => path);
      if (moved.length > 0) {
        throw new Error(`refusing to record: ${moved.join(', ')} differ from 1b48926; the corpus is recorded from the pre-3.3b code only`);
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
        `  "recordedFrom": "1b48926",`,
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
  // The startup cases load config/index.ts afresh and reset the module registry: they run after everything else.
  const order = [...byKind.keys()].sort((a, b) => Number(a === 'startup') - Number(b === 'startup'));

  describe('knowledge corpus', () => {
    const found: CellDifference[] = [];
    const live = new Map<string, Cells>();

    for (const kind of order) {
      const group = byKind.get(kind) ?? [];
      it(`${kind}: ${group.length} cases`, async () => {
        const unexplained: string[] = [];
        const here: CellDifference[] = [];
        for (const key of group) {
          const recorded = corpus.shapes[corpus.cases[key]];
          const now = await runCase(specOf(key));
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
      // KNOWLEDGE_DUMP=<path> writes every difference (before any allowance is applied) for analysis
      if (process.env.KNOWLEDGE_DUMP) {
        writeFileSync(process.env.KNOWLEDGE_DUMP, JSON.stringify(found.map((d) => ({ key: d.key, field: d.field, old: d.old, new: d.new, allowance: classify(d, live) }))));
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
      }
      expect(ALLOWANCES.map((a) => a.id)).toEqual([...new Set(ALLOWANCES.map((a) => a.id))]);
      // KNOWLEDGE_REPORT=<path> writes the counts and examples per allowance (the numbers of the step report)
      if (process.env.KNOWLEDGE_REPORT) {
        const report = ALLOWANCES.map((a) => {
          const hits = used.get(a.id) ?? [];
          return {
            id: a.id, schema: a.schema, reason: a.reason, differences: hits.length,
            cases: new Set(hits.map((d) => d.key)).size,
            byKind: hits.reduce<Record<string, number>>((acc, d) => { acc[d.spec.kind] = (acc[d.spec.kind] ?? 0) + 1; return acc; }, {}),
            providers: [...new Set(hits.map((d) => d.spec.provider))].sort(),
            models: [...new Set(hits.map((d) => d.spec.model))].sort().slice(0, 12),
            examples: hits.slice(0, 4).map((d) => ({ kind: d.spec.kind, provider: d.spec.provider, model: d.spec.model, scenario: d.spec.scenario, field: d.field, old: d.old, new: d.new })),
          };
        });
        writeFileSync(process.env.KNOWLEDGE_REPORT, JSON.stringify({ cases: keys.length, shapes: corpus.shapes.length, differences: found.length, allowances: report }, null, 1));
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
