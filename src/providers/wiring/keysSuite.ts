/**
 * The suite of the keys corpus (step 3.4, V0), shared by keys.test.ts (a working keychain) and keysDown.test.ts (a keychain that is DOWN: the
 * plaintext map is the only store, as on an Omarchy box without libsecret). Each test file does its own vi.mock of the keychain and the network, then calls
 * defineKeysSuite. See keys.ts for the matrix and what it leaves out, keys.test.ts for the record mode.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, differences, enumerateCases, keyOf, runCase, setupHarness, specOf } from './keys';
import type { Cells, CellDifference, Mode } from './keys';
import { keyring } from './keysMocks';
import { ALLOWANCES, classify, expectedCells, setKeychain } from './keysAllowlist';

const here = dirname(fileURLToPath(import.meta.url));
const REPO = join(here, '..', '..', '..');
export interface SuiteOptions { mode: Mode; corpusFile: string; recordEnv: string; minimumCases: number }

/** git blob hashes of the callers at 4a6c153. Recording is refused unless every file still has its hash. */
const PRE_34_BLOBS: Record<string, string> = {
  'src/config/index.ts': '1f432b473b392638e40d9cbedcffc358ec59d4a3',
  'src/api/requestTarget.ts': '8a6bb4e2f0ce641c0d7bd4f9fbf075756d6a8adc',
  'src/api/index.ts': '13d69d6ac25fdf0f5a31e16a4d942ad0c5f8a64c',
  'src/utils/agentChat.ts': '747f122f9ce16c3220be2cbeed2ea3f63beb2414',
  'src/utils/taskPlanner.ts': 'ae02eff90d0a5d109cacd1d70c9f1bb6675746ec',
  'src/utils/agent.ts': 'a54e359052459e2df6a823a3eab5b16b9c5c5adc',
  'src/renderer/main.ts': '20581e47e1a35381a367c600e34731993314cb87',
  'src/renderer/commands.ts': '81c43589b07ffba611cbc5ddc6868f193f3542b9',
  'src/renderer/loginFlow.ts': '8b431c33433cbdb4bb2cd5c48a9972f4cc3486c2',
  'src/utils/accountSync.ts': '312f2ec20cee653e2b0fb120748dcd804f5bef4a',
  'src/config/providerRegistry.ts': '2670098b2ef8983fba42891b3ed58da59cace470',
  'src/config/providerRequest.ts': '643a1df428b791c6db1d021c72bf765d2467b08a',
  'src/utils/keychain.ts': 'ec14787d3f762392125ace296a995d607fe3fa86',
  'src/utils/mcpIntegration.ts': '74a6cc8bd1865d7610ee059fe17f2c0ab99a257d',
  'src/utils/headlessReview.ts': '5a1cb9a98412beb3697386c22fd6db5aa7ceec28',
  'src/config/configStore.ts': '3d1f359590ecc837a5da6cd3b4f93e2db86f2310',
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

export function defineKeysSuite(opts: SuiteOptions): void {
setKeychain(opts.mode);
let teardown: () => void;
beforeAll(() => { teardown = setupHarness(); });
afterAll(() => { teardown(); });

const RECORD_TO = process.env[opts.recordEnv];
const CORPUS_PATH = join(here, opts.corpusFile);

if (RECORD_TO) {
  describe('record the keys corpus (pre-3.4 code only)', () => {
    it('writes keys.json', async () => {
      const moved = Object.entries(PRE_34_BLOBS).filter(([path, hash]) => gitBlobHash(path) !== hash).map(([path]) => path);
      if (moved.length > 0) {
        throw new Error(`refusing to record: ${moved.join(', ')} differ from 4a6c153; the corpus is recorded from the pre-3.4 code only`);
      }
      const cases = enumerateCases(opts.mode);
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
        `  "recordedFrom": "4a6c153",`,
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

  describe('keys corpus', () => {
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
        for (const d of here) {
          if (classify(d, live) === null) unexplained.push(`${d.key}\n    ${d.field}: ${JSON.stringify(d.old)} -> ${JSON.stringify(d.new)}`);
        }
        expect(unexplained.slice(0, 12), `${unexplained.length} unexplained differences`).toEqual([]);
      }, 600_000);
    }

    it('no case reached anything but the fake keychain, and every account asked for is service codeep', () => {
      if (opts.mode === 'up') expect(keyring.asked.length).toBeGreaterThan(0);
      else expect(keyring.asked, 'a keychain that is down is never asked').toEqual([]);
      expect(keyring.asked.filter((a) => !a.startsWith('codeep::'))).toEqual([]);
    });

    it('every allowance names real differences (every provider and path it lists occurs), and every difference has exactly one allowance', () => {
      // KEYS_DUMP=<path> writes every difference (before any allowance is applied) for analysis
      if (process.env.KEYS_DUMP) {
        writeFileSync(`${process.env.KEYS_DUMP}.${opts.mode}`, JSON.stringify(found.map((d) => ({ key: d.key, field: d.field, old: d.old, new: d.new, allowance: classify(d, live), live: live.get(d.key), expected: expectedCells(d) }))));
      }
      const used = new Map<string, CellDifference[]>();
      for (const d of found) {
        const id = classify(d, live);
        expect(id, `${d.key} ${d.field}`).not.toBeNull();
        used.set(id!, [...(used.get(id!) ?? []), d]);
      }
      for (const allowance of opts.mode === 'up' ? ALLOWANCES : []) {
        const hits = used.get(allowance.id) ?? [];
        expect(hits.length, `${allowance.id} accepts nothing`).toBeGreaterThan(0);
        const providers = new Set(hits.map((d) => d.spec.provider));
        expect(allowance.mustHitProviders.filter((p) => !providers.has(p)), `${allowance.id}: providers never hit`).toEqual([]);
        const pairs = new Set(hits.map((d) => `${d.spec.provider}|${allowance.pathOf(d)}`));
        expect(allowance.mustHitPairs.filter((p) => !pairs.has(p)), `${allowance.id}: (provider|path) never hit`).toEqual([]);
      }
      expect(ALLOWANCES.map((a) => a.id)).toEqual([...new Set(ALLOWANCES.map((a) => a.id))]);
      // KEYS_REPORT=<path> writes the counts and examples per allowance (the numbers of the step report)
      if (process.env.KEYS_REPORT) {
        const report = ALLOWANCES.map((a) => {
          const hits = used.get(a.id) ?? [];
          return {
            id: a.id, schema: a.schema, reason: a.reason, differences: hits.length,
            cases: new Set(hits.map((d) => d.key)).size,
            byPath: hits.reduce<Record<string, number>>((acc, d) => { const p = a.pathOf(d); acc[p] = (acc[p] ?? 0) + 1; return acc; }, {}),
            providers: [...new Set(hits.map((d) => d.spec.provider))].sort(),
            examples: hits.slice(0, 4).map((d) => ({ key: d.key, field: d.field, old: d.old, new: d.new })),
            wholeCases: [...new Map(hits.map((d) => [`${d.spec.provider}|${a.pathOf(d)}`, d])).values()].slice(0, 40).map((d) => ({ key: d.key, old: d.oldCells, new: d.newCells })),
          };
        });
        writeFileSync(`${process.env.KEYS_REPORT}.${opts.mode}`, JSON.stringify({ cases: keys.length, shapes: corpus.shapes.length, differences: found.length, allowances: report }, null, 1));
      }
    }, 120_000);

    it('the recorded corpus is the one the matrix describes', () => {
      expect(keys.length).toBeGreaterThan(opts.minimumCases);
      expect(new Set(keys).size).toBe(keys.length);
      for (const key of keys) expect(keyOf(specOf(key))).toBe(key);
      expect(enumerateCases(opts.mode).map(keyOf)).toEqual(keys);
    });
  });
}
}
