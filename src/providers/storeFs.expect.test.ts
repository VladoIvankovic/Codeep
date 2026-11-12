/**
 * What step 3.5b2 adds to the file half of the writer (storeFs.ts):
 *   - `expect` (O4c, review C-CV9 of 3.5b1): a caller that showed the file to a human and then writes passes what the human SAW. Five places refuse with "the file changed while you
 *     were deciding": other bytes at the first read, other bytes at the compare before the rename (no re-application), a file although the user saw none, EEXIST at the link of the
 *     create path (no re-application on their file), no file although the user saw one. Without `expect` the 3.5b1 behaviour stays (pinned here as the control of each case);
 *   - a batch through the writer: one write, ONE .bak (the state before the whole batch), a failure injected at every file system call leaves the old file or the new one, another
 *     writer in the middle: an unrelated change gets the WHOLE batch re-applied, a change of any touched provider is a conflict for all of it;
 *   - `remove-at` through the writer: a position another writer shifted is a conflict, never the removal of another element;
 *   - `loadProvidersFileWithDigest`: the loader's door with the sha256 of the bytes it read (equal answers to `loadProvidersFile` for every shape of file), which is also the
 *     digest in `ProviderFileState`.
 * Every test works in a folder it makes under os.tmpdir() and removes.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { loadProvidersFile, parse } from './loader';
import { serialize } from './store';
import type { Operation } from './store';
import { loadProvidersFileWithDigest, realFs, updateProvidersFile } from './storeFs';
import type { FsOps, StoreResult } from './storeFs';
import { selectProviderSource } from '../config/providerFile';

const provider = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  name: id.toUpperCase(),
  protocols: [{ protocol: 'openai-chat', baseUrl: `https://${id}.example/v1` }],
  ...extra,
});
const doc = (...providers: unknown[]): string => serialize({ schemaVersion: 1, providers });
const ids = (text: string): Array<string | null> => parse(text, { client: 'cli' }).providers.map((p) => p.id);
const sha = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');
const SEED = [provider('s1'), provider('s2')];

const roots: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'codeep-storefs-expect-'));
  roots.push(dir);
  return dir;
}
afterAll(() => { for (const dir of roots) rmSync(dir, { recursive: true, force: true }); });

let dir: string;
let file: string;
beforeEach(() => {
  dir = tempDir();
  file = join(dir, 'providers.json');
});

const leftovers = (folder: string): string[] => readdirSync(folder).filter((name) => name.includes('.tmp.'));
const read = (p: string): string => readFileSync(p, 'utf8');
const ADD_C: Operation = { kind: 'add', element: provider('c') };

interface Plan {
  fail?: { op: keyof FsOps; nth: number; code: string };
  before: Array<{ op: keyof FsOps; nth: number; run: () => void }>;
}
/** The real calls, counted; something can run before the n-th call of a kind, or the n-th call can fail with an error code. */
function instrument(): { ops: FsOps; counts: Record<string, number>; plan: Plan } {
  const counts: Record<string, number> = {};
  const plan: Plan = { before: [] };
  const ops = {} as Record<string, unknown>;
  for (const key of Object.keys(realFs) as Array<keyof FsOps>) {
    ops[key] = (...args: unknown[]) => {
      counts[key] = (counts[key] ?? 0) + 1;
      const n = counts[key];
      for (const hook of plan.before) if (hook.op === key && hook.nth === n) hook.run();
      if (plan.fail && plan.fail.op === key && plan.fail.nth === n) throw Object.assign(new Error('injected'), { code: plan.fail.code });
      return (realFs[key] as (...a: unknown[]) => unknown)(...args);
    };
  }
  return { ops: ops as unknown as FsOps, counts, plan };
}
const must = (result: StoreResult): Extract<StoreResult, { ok: true }> => {
  if (!result.ok) throw new Error(`expected success, got ${result.code}: ${result.message}`);
  return result;
};
const mustFail = (result: StoreResult): Extract<StoreResult, { ok: false }> => {
  if (result.ok) throw new Error('expected a failure');
  return result;
};
const DECIDING = /the file changed while you were deciding; run the command again/;

describe('expect { sha256 }: the bytes the user saw', () => {
  it('the same bytes: written as usual', () => {
    writeFileSync(file, doc(provider('a')));
    const seen = loadProvidersFileWithDigest(file, { client: 'cli' });
    expect(seen.sha256).toBe(sha(readFileSync(file)));
    const result = must(updateProvidersFile(file, ADD_C, { expect: { sha256: seen.sha256 as string } }));
    expect(result).toMatchObject({ created: false, reapplied: false, touchedId: 'c', touchedIds: ['c'] });
    expect(ids(read(file))).toEqual(['a', 'c']);
  });

  it('(1) other bytes at the FIRST read (the file changed while the user read the preview): a conflict, nothing written, no .bak, no temporary file', () => {
    writeFileSync(file, doc(provider('a')));
    const seen = loadProvidersFileWithDigest(file, { client: 'cli' });
    const theirs = doc(provider('a'), provider('mac'));
    writeFileSync(file, theirs);
    const result = mustFail(updateProvidersFile(file, ADD_C, { expect: { sha256: seen.sha256 as string } }));
    expect(result.code).toBe('conflict');
    expect(result.message).toMatch(DECIDING);
    expect(read(file)).toBe(theirs);
    expect(existsSync(`${file}.bak`)).toBe(false);
    expect(leftovers(dir)).toEqual([]);
    // control: without expect the same call is applied to their file (3.5b1)
    expect(ids(read(file))).toEqual(['a', 'mac']);
    must(updateProvidersFile(file, ADD_C));
    expect(ids(read(file))).toEqual(['a', 'mac', 'c']);
  });

  it('a change of the same SIZE and the same mtime is caught too (the digest, not the stat, decides)', () => {
    writeFileSync(file, doc(provider('a')));
    const seen = loadProvidersFileWithDigest(file, { client: 'cli' });
    writeFileSync(file, doc(provider('b'))); // same length
    expect(readFileSync(file).length).toBe(Buffer.byteLength(doc(provider('a'))));
    expect(mustFail(updateProvidersFile(file, ADD_C, { expect: { sha256: seen.sha256 as string } })).message).toMatch(DECIDING);
  });

  it('(2) other bytes at the compare BEFORE THE RENAME: no re-application (the conflict), their content stays, no rename', () => {
    writeFileSync(file, doc(provider('a')));
    const seen = loadProvidersFileWithDigest(file, { client: 'cli' });
    const theirs = doc(provider('a'), provider('mac'));
    const { ops, counts, plan } = instrument();
    plan.before.push({ op: 'readFile', nth: 2, run: () => writeFileSync(file, theirs) });
    const result = mustFail(updateProvidersFile(file, ADD_C, { fs: ops, expect: { sha256: seen.sha256 as string } }));
    expect(result.message).toMatch(DECIDING);
    expect(read(file)).toBe(theirs);
    expect(counts.rename ?? 0).toBe(0);
    expect(leftovers(dir)).toEqual([]);
    // control: without expect the writer re-applies the change to their content (3.5b1 O3.6)
    writeFileSync(file, doc(provider('a')));
    const again = instrument();
    again.plan.before.push({ op: 'readFile', nth: 2, run: () => writeFileSync(file, theirs) });
    expect(must(updateProvidersFile(file, ADD_C, { fs: again.ops })).reapplied).toBe(true);
    expect(ids(read(file))).toEqual(['a', 'mac', 'c']);
  });

  it('(3) the file the user saw is gone: a conflict, nothing created (also with a seed)', () => {
    writeFileSync(file, doc(provider('a')));
    const seen = loadProvidersFileWithDigest(file, { client: 'cli' });
    rmSync(file);
    const result = mustFail(updateProvidersFile(file, ADD_C, { seed: SEED, expect: { sha256: seen.sha256 as string } }));
    expect(result.message).toMatch(DECIDING);
    expect(existsSync(file)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('a digest that is not the digest of the file (a startup state, an empty string) is a conflict, never a write', () => {
    writeFileSync(file, doc(provider('a')));
    for (const digest of ['', sha('something else'), sha(doc(provider('a'))).toUpperCase()]) {
      expect(mustFail(updateProvidersFile(file, ADD_C, { expect: { sha256: digest } })).message).toMatch(DECIDING);
    }
    expect(ids(read(file))).toEqual(['a']);
  });
});

describe('expect { missing: true }: the user saw that there was no file', () => {
  it('still no file: created from the seed, as usual', () => {
    const result = must(updateProvidersFile(file, ADD_C, { seed: SEED, expect: { missing: true } }));
    expect(result).toMatchObject({ created: true, touchedIds: ['c'] });
    expect(ids(read(file))).toEqual(['s1', 's2', 'c']);
  });

  it('(4) a file exists at the start: a conflict, it is not touched', () => {
    const theirs = doc(provider('mac'));
    writeFileSync(file, theirs);
    expect(mustFail(updateProvidersFile(file, ADD_C, { seed: SEED, expect: { missing: true } })).message).toMatch(DECIDING);
    expect(read(file)).toBe(theirs);
    expect(existsSync(`${file}.bak`)).toBe(false);
  });

  it('(5) EEXIST at the link (another writer created it in the meantime): a conflict, NOT a re-application on their file', () => {
    const theirs = doc(provider('mac1'));
    const { ops, plan } = instrument();
    plan.before.push({ op: 'link', nth: 1, run: () => writeFileSync(file, theirs) });
    const result = mustFail(updateProvidersFile(file, ADD_C, { fs: ops, seed: SEED, expect: { missing: true } }));
    expect(result.message).toMatch(DECIDING);
    expect(read(file)).toBe(theirs);
    expect(existsSync(`${file}.bak`)).toBe(false);
    expect(leftovers(dir)).toEqual([]);
    // control (3.5b1): without expect the change is applied to their file
    rmSync(file);
    const again = instrument();
    again.plan.before.push({ op: 'link', nth: 1, run: () => writeFileSync(file, theirs) });
    expect(must(updateProvidersFile(file, ADD_C, { fs: again.ops, seed: SEED }))).toMatchObject({ created: false, reapplied: true });
    expect(ids(read(file))).toEqual(['mac1', 'c']);
  });

  it('an `expect` that is neither form is no expectation (the 3.5b1 behaviour)', () => {
    writeFileSync(file, doc(provider('a')));
    must(updateProvidersFile(file, ADD_C, { expect: {} as never }));
    expect(ids(read(file))).toEqual(['a', 'c']);
  });
});

describe('a batch through the writer: one write, one .bak, all or nothing', () => {
  const old = doc(provider('a'), provider('b'));
  const BATCH: Operation = { kind: 'batch', operations: [{ kind: 'add', element: provider('x') }, { kind: 'add', element: provider('y') }, { kind: 'remove', id: 'a' }] };

  it('writes the whole batch once: the .bak is the file before the batch, touchedIds in order', () => {
    writeFileSync(file, old);
    const { ops, counts } = instrument();
    const result = must(updateProvidersFile(file, BATCH, { fs: ops }));
    expect(result.touchedIds).toEqual(['x', 'y', 'a']);
    expect(result.touchedId).toBe('x');
    expect(ids(read(file))).toEqual(['b', 'x', 'y']);
    expect(read(`${file}.bak`)).toBe(old);
    expect(counts.rename).toBe(1);
    expect(leftovers(dir)).toEqual([]);
  });

  it('a refused step writes nothing at all', () => {
    writeFileSync(file, old);
    const bad: Operation = { kind: 'batch', operations: [{ kind: 'add', element: provider('x') }, { kind: 'add', element: provider('y', { token: 'sk-test-0002' }) }] };
    const result = mustFail(updateProvidersFile(file, bad));
    expect(result).toMatchObject({ code: 'refused', refusal: 'invalid-result' });
    expect(read(file)).toBe(old);
    expect(existsSync(`${file}.bak`)).toBe(false);
    expect(result.message).not.toContain('sk-test-0002');
  });

  const discovered = (() => {
    const probe = join(tempDir(), 'providers.json');
    writeFileSync(probe, old);
    const { ops, counts } = instrument();
    updateProvidersFile(probe, BATCH, { fs: ops, pid: 91 });
    return counts;
  })();
  for (const op of ['realpath', 'stat', 'readFile', 'open', 'write', 'fsync', 'rename'] as Array<keyof FsOps>) {
    for (let nth = 1; nth <= (discovered[op] ?? 1); nth++) {
      it(`${op} #${nth} fails during a batch: the target is the old file, never half the batch; no temporary file`, () => {
        writeFileSync(file, old);
        rmSync(`${file}.bak`, { force: true });
        const { ops, plan } = instrument();
        plan.fail = { op, nth, code: 'EIO' };
        const result = updateProvidersFile(file, BATCH, { fs: ops, pid: 91 });
        expect(result.ok).toBe(false);
        expect(read(file)).toBe(old);
        expect(leftovers(dir)).toEqual([]);
        if (existsSync(`${file}.bak`)) expect(read(`${file}.bak`)).toBe(old);
      });
    }
  }

  it('another writer in the middle, unrelated: the WHOLE batch is applied to their content (once), their change survives', () => {
    writeFileSync(file, old);
    const theirs = doc(provider('a'), provider('b'), provider('mac'));
    const { ops, plan } = instrument();
    plan.before.push({ op: 'readFile', nth: 2, run: () => writeFileSync(file, theirs) });
    const result = must(updateProvidersFile(file, BATCH, { fs: ops }));
    expect(result.reapplied).toBe(true);
    expect(ids(read(file))).toEqual(['b', 'mac', 'x', 'y']);
    expect(read(`${file}.bak`)).toBe(theirs);
  });

  it('another writer changes ANY provider the batch touches (the third step\'s, or adds an id the batch adds): a conflict for the whole batch', () => {
    for (const theirs of [doc(provider('a', { description: 'mac' }), provider('b')), doc(provider('a'), provider('b'), provider('y'))]) {
      writeFileSync(file, old);
      const { ops, plan } = instrument();
      plan.before.push({ op: 'readFile', nth: 2, run: () => writeFileSync(file, theirs) });
      const result = mustFail(updateProvidersFile(file, BATCH, { fs: ops }));
      expect(result.code).toBe('conflict');
      expect(read(file)).toBe(theirs);
    }
  });

  it('a batch creates a missing file from the seed in one write', () => {
    const result = must(updateProvidersFile(file, BATCH, { seed: [provider('a'), provider('s')], expect: { missing: true } }));
    expect(result.created).toBe(true);
    expect(ids(read(file))).toEqual(['s', 'x', 'y']);
  });
});

describe('remove-at through the writer: a shifted position is never the removal of another element', () => {
  const twins = (): string => doc(provider('a'), provider('twin'), provider('twin', { name: 'Shadow' }));
  const SHADOW: Operation = { kind: 'remove-at', index: 2, id: 'twin' };

  it('removes the shadowed duplicate', () => {
    writeFileSync(file, twins());
    must(updateProvidersFile(file, SHADOW));
    expect(JSON.parse(read(file)).providers.map((p: { name: string }) => p.name)).toEqual(['A', 'TWIN']);
  });

  it('another writer inserts an element BEFORE the position (no expect): a conflict, not the removal of what is there now', () => {
    writeFileSync(file, twins());
    const theirs = doc(provider('new'), provider('a'), provider('twin'), provider('twin', { name: 'Shadow' }));
    const { ops, plan } = instrument();
    plan.before.push({ op: 'readFile', nth: 2, run: () => writeFileSync(file, theirs) });
    expect(mustFail(updateProvidersFile(file, SHADOW, { fs: ops })).code).toBe('conflict');
    expect(read(file)).toBe(theirs);
  });

  it('another writer appends AFTER it: the removal is applied again to their content, at the same place', () => {
    writeFileSync(file, twins());
    const theirs = doc(provider('a'), provider('twin'), provider('twin', { name: 'Shadow' }), provider('late'));
    const { ops, plan } = instrument();
    plan.before.push({ op: 'readFile', nth: 2, run: () => writeFileSync(file, theirs) });
    expect(must(updateProvidersFile(file, SHADOW, { fs: ops })).reapplied).toBe(true);
    expect(JSON.parse(read(file)).providers.map((p: { name: string }) => p.name)).toEqual(['A', 'TWIN', 'LATE']);
  });
});

describe('loadProvidersFileWithDigest: the loader\'s door, plus the digest of the bytes it read', () => {
  const strip = (load: Record<string, unknown>): Record<string, unknown> => {
    const { sha256: _sha, ...rest } = load;
    return rest;
  };

  it('gives the same answer as loadProvidersFile for every shape of path, and a digest only for a loaded file', () => {
    const shapes: Array<[string, () => string]> = [
      ['missing', () => join(dir, 'none.json')],
      ['valid', () => { const p = join(dir, 'valid.json'); writeFileSync(p, doc(provider('a'), { id: 'x', name: 'X', protocols: [] })); return p; }],
      ['with a BOM', () => { const p = join(dir, 'bom.json'); writeFileSync(p, `\ufeff${doc(provider('a'))}`); return p; }],
      ['invalid JSON', () => { const p = join(dir, 'bad.json'); writeFileSync(p, '{ "schemaVersion": 1, '); return p; }],
      ['a newer schema', () => { const p = join(dir, 'v2.json'); writeFileSync(p, JSON.stringify({ schemaVersion: 2, providers: [provider('a')] })); return p; }],
      ['not UTF-8', () => { const p = join(dir, 'latin.json'); writeFileSync(p, Buffer.from([0x7b, 0xff, 0xfe, 0x7d])); return p; }],
      ['over 1 MiB', () => { const p = join(dir, 'big.json'); writeFileSync(p, ' '.repeat(1024 * 1024 + 1)); return p; }],
      ['a folder', () => { const p = join(dir, 'folder'); mkdirSync(p); return p; }],
      ['a link to nothing', () => { const p = join(dir, 'dangling.json'); symlinkSync(join(dir, 'nowhere.json'), p); return p; }],
      ['a link to a file', () => { const t = join(dir, 'target.json'); writeFileSync(t, doc(provider('t'))); const p = join(dir, 'link.json'); symlinkSync(t, p); return p; }],
      // more shapes the review asked for (H-1): the second door must not drift from the loader's
      ['a loop of links', () => { const a = join(dir, 'loopA.json'); const b = join(dir, 'loopB.json'); symlinkSync(b, a); symlinkSync(a, b); return a; }],
      ['a path through a file (ENOTDIR)', () => { const f = join(dir, 'plain.txt'); writeFileSync(f, 'x'); return join(f, 'providers.json'); }],
      ['a trailing slash', () => { const p = join(dir, 'slash.json'); writeFileSync(p, doc(provider('a'))); return `${p}/`; }],
      ['two byte order marks', () => { const p = join(dir, 'bom2.json'); writeFileSync(p, `\ufeff\ufeff${doc(provider('a'))}`); return p; }],
      ['an overlong UTF-8 sequence', () => { const p = join(dir, 'overlong.json'); writeFileSync(p, Buffer.concat([Buffer.from('{"schemaVersion":1,"providers":[],"x":"'), Buffer.from([0xc0, 0xaf]), Buffer.from('"}')])); return p; }],
      ['a lone surrogate (CESU bytes)', () => { const p = join(dir, 'surrogate.json'); writeFileSync(p, Buffer.concat([Buffer.from('{"schemaVersion":1,"providers":[],"x":"'), Buffer.from([0xed, 0xa0, 0x80]), Buffer.from('"}')])); return p; }],
      ['exactly 1 MiB with a BOM', () => { const p = join(dir, 'mib-bom.json'); const head = '\ufeff{"schemaVersion":1,"providers":[],"pad":"'; const tail = '"}'; const pad = 1024 * 1024 - Buffer.byteLength(head) - Buffer.byteLength(tail); writeFileSync(p, `${head}${'x'.repeat(pad)}${tail}`); return p; }],
      ['an empty file', () => { const p = join(dir, 'empty.json'); writeFileSync(p, ''); return p; }],
      ['whitespace only', () => { const p = join(dir, 'ws.json'); writeFileSync(p, '  \n\t '); return p; }],
    ];
    try {
      const fifo = join(dir, 'fifo');
      execFileSync('mkfifo', [fifo]);
      shapes.push(['a FIFO', () => fifo]);
    } catch { /* no mkfifo on this system: the folder covers "not a regular file" */ }
    for (const [name, make] of shapes) {
      const p = make();
      const mine = loadProvidersFileWithDigest(p, { client: 'cli' });
      const theirs = loadProvidersFile(p, { client: 'cli' });
      expect(strip(mine as unknown as Record<string, unknown>), name).toEqual(theirs);
      if (mine.status === 'loaded') expect(mine.sha256, name).toBe(sha(readFileSync(p)));
      else expect(mine.sha256, name).toBeNull();
    }
  });

  it('the digest is of the RAW bytes, a byte order mark included (the writer compares the same digest)', () => {
    const text = doc(provider('a'));
    writeFileSync(file, `\ufeff${text}`);
    const load = loadProvidersFileWithDigest(file);
    expect(load.sha256).toBe(sha(readFileSync(file)));
    expect(load.sha256).not.toBe(sha(text));
    // and a write with that digest is accepted (it is what the writer itself reads)
    must(updateProvidersFile(file, ADD_C, { expect: { sha256: load.sha256 as string } }));
  });

  it('reads the file ONCE (the digest and the parse come from the same bytes)', () => {
    writeFileSync(file, doc(provider('a')));
    const { ops, counts } = instrument();
    loadProvidersFileWithDigest(file, { fs: ops, client: 'cli' });
    expect(counts.readFile).toBe(1);
  });

  it('ProviderFileState.sha256 is that digest; null with no file and with a file nobody can read', () => {
    writeFileSync(file, doc(provider('a')));
    expect(selectProviderSource(file).state.sha256).toBe(sha(readFileSync(file)));
    expect(selectProviderSource(join(dir, 'none.json')).state.sha256).toBeNull();
    const broken = join(dir, 'broken.json');
    writeFileSync(broken, 'not json');
    expect(selectProviderSource(broken).state).toMatchObject({ kind: 'unreadable', sha256: sha(readFileSync(broken)) });
    const notUtf8 = join(dir, 'latin.json');
    writeFileSync(notUtf8, Buffer.from([0xff]));
    expect(selectProviderSource(notUtf8).state).toMatchObject({ kind: 'unreadable', sha256: null });
    // a reader without a digest (a test's own) leaves it null
    expect(selectProviderSource(file, (p) => loadProvidersFile(p, { client: 'cli' })).state.sha256).toBeNull();
  });
});
