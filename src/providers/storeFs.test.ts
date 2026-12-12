/**
 * The file half of the writer (step 3.5b1 V2, V3): atomic replace with a failure injected at every file system call, realpath, a dangling link, mode 0600, the comparison of
 * mtime, size AND sha256, one re-application and no loop, the refusals of O3.8, and the exclusive creation of a file that does not exist (O4).
 * Every test works in a folder it makes under os.tmpdir() and removes.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { parse } from './loader';
import { serialize } from './store';
import type { Operation } from './store';
import { realFs, updateProvidersFile } from './storeFs';
import type { FsOps, StoreResult } from './storeFs';

const provider = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  name: id.toUpperCase(),
  protocols: [{ protocol: 'openai-chat', baseUrl: `https://${id}.example/v1` }],
  ...extra,
});
const doc = (...providers: unknown[]): string => serialize({ schemaVersion: 1, providers });
const ids = (text: string): Array<string | null> => parse(text, { client: 'cli' }).providers.map((p) => p.id);

const roots: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'codeep-storefs-'));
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
afterEach(() => { chmodSync(dir, 0o700); });

const leftovers = (folder: string): string[] => readdirSync(folder).filter((name) => name.includes('.tmp.'));
const modeOf = (p: string): number => statSync(p).mode & 0o777;
const read = (p: string): string => readFileSync(p, 'utf8');
const ADD_C: Operation = { kind: 'add', element: provider('c') };

interface Plan {
  fail?: { op: keyof FsOps; nth: number; code: string };
  before: Array<{ op: keyof FsOps; nth: number; run: () => void }>;
  after: Array<{ op: keyof FsOps; nth: number; run: () => void }>;
  failAlways?: { op: keyof FsOps; code: string; from: number };
  override?: Partial<FsOps>;
}
/** The real calls, counted, with hooks: something can run before or after the n-th call of a kind, or the n-th call can fail with an error code. */
function instrument(): { ops: FsOps; counts: Record<string, number>; plan: Plan; trace: string[] } {
  const counts: Record<string, number> = {};
  const trace: string[] = [];
  const plan: Plan = { before: [], after: [] };
  const ops = {} as Record<string, unknown>;
  for (const key of Object.keys(realFs) as Array<keyof FsOps>) {
    ops[key] = (...args: unknown[]) => {
      trace.push(key);
      counts[key] = (counts[key] ?? 0) + 1;
      const n = counts[key];
      for (const hook of plan.before) if (hook.op === key && hook.nth === n) hook.run();
      if (plan.fail && plan.fail.op === key && plan.fail.nth === n) throw Object.assign(new Error('injected'), { code: plan.fail.code });
      if (plan.failAlways && plan.failAlways.op === key && n >= plan.failAlways.from) throw Object.assign(new Error('injected'), { code: plan.failAlways.code });
      const impl = (plan.override?.[key] ?? realFs[key]) as (...a: unknown[]) => unknown;
      const out = impl(...args);
      for (const hook of plan.after) if (hook.op === key && hook.nth === n) hook.run();
      return out;
    };
  }
  return { ops: ops as unknown as FsOps, counts, plan, trace };
}

const must = (result: StoreResult): Extract<StoreResult, { ok: true }> => {
  if (!result.ok) throw new Error(`expected success, got ${result.code}: ${result.message}`);
  return result;
};
const mustFail = (result: StoreResult): Extract<StoreResult, { ok: false }> => {
  if (result.ok) throw new Error('expected a failure');
  return result;
};

describe('replacing an existing file (SCHEMA 1 "Writing")', () => {
  it('writes the new content, keeps the old bytes in .bak, mode 0600, no temporary file, 2-space JSON with a trailing newline', () => {
    const old = doc(provider('a'), provider('b'));
    writeFileSync(file, old, { mode: 0o644 });
    const result = must(updateProvidersFile(file, ADD_C));
    expect(result).toMatchObject({ created: false, reapplied: false, touchedId: 'c' });
    expect(ids(read(file))).toEqual(['a', 'b', 'c']);
    expect(read(file).endsWith('}\n')).toBe(true);
    expect(read(file)).toContain('\n  "providers": [');
    expect(read(`${file}.bak`)).toBe(old);
    expect(result.backupPath).toBe(`${realpathSync(file)}.bak`); // the store reports the real path (macOS: /var is /private/var)
    expect(modeOf(file)).toBe(0o600);
    expect(modeOf(`${file}.bak`)).toBe(0o600);
    expect(leftovers(dir)).toEqual([]);
    expect(result.bytes).toBe(Buffer.byteLength(read(file)));
  });

  it('the .bak is replaced on every write (it is the state before THIS write)', () => {
    writeFileSync(file, doc(provider('a')));
    must(updateProvidersFile(file, { kind: 'add', element: provider('b') }));
    const afterFirst = read(file);
    must(updateProvidersFile(file, { kind: 'add', element: provider('c') }));
    expect(read(`${file}.bak`)).toBe(afterFirst);
    expect(ids(read(file))).toEqual(['a', 'b', 'c']);
  });

  it('a .bak with a looser mode, or an old one that is a link, ends as a fresh 0600 file', () => {
    writeFileSync(file, doc(provider('a')));
    const elsewhere = join(dir, 'elsewhere.txt');
    writeFileSync(elsewhere, 'untouched');
    symlinkSync(elsewhere, `${file}.bak`);
    must(updateProvidersFile(file, ADD_C));
    expect(lstatSync(`${file}.bak`).isSymbolicLink()).toBe(false);
    expect(modeOf(`${file}.bak`)).toBe(0o600);
    expect(read(elsewhere)).toBe('untouched');
  });

  it('the temporary file is created with mode 0600 and in the folder of the file', () => {
    writeFileSync(file, doc(provider('a')));
    const { ops, plan } = instrument();
    const seen: Array<{ name: string; mode: number }> = [];
    plan.before.push({ op: 'rename', nth: 1, run: () => {
      for (const name of readdirSync(dir).filter((n) => n.includes('.tmp.'))) seen.push({ name, mode: modeOf(join(dir, name)) });
    } });
    must(updateProvidersFile(file, ADD_C, { fs: ops, pid: 4242 }));
    expect(seen).toEqual([{ name: 'providers.json.tmp.4242', mode: 0o600 }]);
  });

  it('a stale temporary file of this pid is replaced, one of another pid is left alone and is not read as a source', () => {
    writeFileSync(file, doc(provider('a')));
    writeFileSync(`${file}.tmp.4242`, 'half a file from a crash');
    const other = join(dir, 'providers.json.tmp.99');
    writeFileSync(other, doc(provider('evil')));
    must(updateProvidersFile(file, ADD_C, { pid: 4242 }));
    expect(ids(read(file))).toEqual(['a', 'c']);
    expect(existsSync(`${file}.tmp.4242`)).toBe(false);
    expect(read(other)).toBe(doc(provider('evil')));
  });

  it('refuses a change the check does not accept, and leaves everything exactly as it was (no .bak, no temporary file)', () => {
    const old = doc(provider('a'));
    writeFileSync(file, old);
    const result = mustFail(updateProvidersFile(file, { kind: 'add', element: provider('k', { apiKey: 'sk-test-0001' }) }));
    expect(result).toMatchObject({ code: 'refused', refusal: 'invalid-result' });
    expect(JSON.stringify(result)).not.toContain('sk-test-0001');
    expect(read(file)).toBe(old);
    expect(readdirSync(dir)).toEqual(['providers.json']);
  });
});

describe('a failure at every call (atomic: the target is the old file or the new one, never half; no .tmp.<pid>)', () => {
  const old = doc(provider('a'), provider('b'));
  const run = (inject?: (plan: Plan) => void): { result: StoreResult; counts: Record<string, number> } => {
    writeFileSync(file, old);
    rmSync(`${file}.bak`, { force: true });
    const { ops, counts, plan } = instrument();
    inject?.(plan);
    return { result: updateProvidersFile(file, ADD_C, { fs: ops, pid: 77 }), counts };
  };
  const discovered = (() => {
    const probeDir = tempDir();
    const probeFile = join(probeDir, 'providers.json');
    writeFileSync(probeFile, old);
    const { ops, counts } = instrument();
    updateProvidersFile(probeFile, ADD_C, { fs: ops, pid: 77 });
    return counts;
  })();

  it('discovery: a successful write makes these calls', () => {
    expect(Object.keys(discovered).sort()).toEqual(['close', 'fsync', 'open', 'readFile', 'realpath', 'rename', 'stat', 'unlink', 'write']);
    // 2 files are created (temporary, backup), 3 reads (first load, compare, read back), exactly one rename
    expect(discovered.open).toBe(2);
    expect(discovered.readFile).toBe(3);
    expect(discovered.rename).toBe(1);
  });

  const CODES = ['EIO', 'ENOSPC', 'EACCES'];
  for (const op of ['realpath', 'stat', 'readFile', 'open', 'write', 'fsync', 'rename'] as Array<keyof FsOps>) {
    for (let nth = 1; nth <= (discovered[op] ?? 1); nth++) {
      it(`${op} #${nth} fails: the call reports it, the target is old or new, nothing is left over`, () => {
        const code = CODES[nth % CODES.length];
        const { result } = run((plan) => { plan.fail = { op, nth, code }; });
        expect(result.ok, `${op} #${nth}`).toBe(false);
        const after = read(file);
        // the read-back failure is the one place where the NEW content had been renamed in: it must have been put back
        expect([old].includes(after), `${op} #${nth}: target is the old content`).toBe(true);
        expect(leftovers(dir)).toEqual([]);
        if (!result.ok && result.code === 'io') expect(result.message).toContain(code);
        if (existsSync(`${file}.bak`)) expect(read(`${file}.bak`)).toBe(old);
      });
    }
  }

  it('the read back failing (the third read) restores the old content and says so', () => {
    const { result } = run((plan) => { plan.fail = { op: 'readFile', nth: 3, code: 'EIO' }; });
    expect(mustFail(result)).toMatchObject({ code: 'readback-failed', restored: true });
    expect(read(file)).toBe(old);
    expect(read(`${file}.bak`)).toBe(old);
    expect(leftovers(dir)).toEqual([]);
  });

  it('a read back that returns other bytes than were written restores the old content', () => {
    const { result } = run((plan) => {
      plan.after.push({ op: 'rename', nth: 1, run: () => writeFileSync(file, '{"schemaVersion":1,"providers":[]} // not what was written\n') });
    });
    expect(mustFail(result)).toMatchObject({ code: 'readback-failed', restored: true });
    expect(read(file)).toBe(old);
    expect(leftovers(dir)).toEqual([]);
  });

  it('when the old content cannot be put back either, the failure says so and names the .bak', () => {
    const { result } = run((plan) => {
      plan.after.push({ op: 'rename', nth: 1, run: () => writeFileSync(file, 'garbage') });
      plan.failAlways = { op: 'rename', code: 'EIO', from: 2 };
    });
    const failure = mustFail(result);
    expect(failure).toMatchObject({ code: 'readback-failed', restored: false });
    expect(failure.message).toContain('providers.json.bak');
    expect(read(`${file}.bak`)).toBe(old);
    expect(leftovers(dir)).toEqual([]);
  });

  it('close and unlink failing change nothing important (the data was flushed; a file that cannot be removed is not an error)', () => {
    const closing = run((plan) => { plan.failAlways = { op: 'close', code: 'EIO', from: 1 }; });
    expect(closing.result.ok).toBe(true);
    expect(ids(read(file))).toEqual(['a', 'b', 'c']);
    const unlinking = run((plan) => { plan.failAlways = { op: 'unlink', code: 'EPERM', from: 1 }; });
    expect(unlinking.result.ok).toBe(true);
    expect(ids(read(file))).toEqual(['a', 'b', 'c']);
  });

  it('a full disk while the temporary file is written leaves the target alone and removes the partial temporary file', () => {
    const { result } = run((plan) => { plan.fail = { op: 'write', nth: 1, code: 'ENOSPC' }; });
    expect(mustFail(result)).toMatchObject({ code: 'io' });
    expect(read(file)).toBe(old);
    expect(leftovers(dir)).toEqual([]);
    expect(existsSync(`${file}.bak`)).toBe(false);
  });

  it('a backup that cannot be written stops the replacement before the rename, and no partial .bak is left', () => {
    const { result, counts } = run((plan) => { plan.fail = { op: 'write', nth: 2, code: 'EIO' }; });
    expect(mustFail(result)).toMatchObject({ code: 'io' });
    expect(read(file)).toBe(old);
    expect(counts.rename ?? 0).toBe(0);
    expect(existsSync(`${file}.bak`)).toBe(false);
    expect(leftovers(dir)).toEqual([]);
  });
});

describe('the path is resolved first (realpath), a link to nothing is not "no file"', () => {
  it('a symlinked providers.json stays a symlink; the temporary file and the .bak lie next to the REAL file', () => {
    const dotfiles = tempDir();
    const real = join(dotfiles, 'codeep-providers.json');
    const old = doc(provider('a'));
    writeFileSync(real, old);
    symlinkSync(real, file);
    const { ops, plan } = instrument();
    const tmpSeen: string[] = [];
    plan.before.push({ op: 'rename', nth: 1, run: () => { for (const name of readdirSync(dotfiles)) if (name.includes('.tmp.')) tmpSeen.push(name); } });
    const result = must(updateProvidersFile(file, ADD_C, { fs: ops, pid: 5 }));
    expect(lstatSync(file).isSymbolicLink()).toBe(true);
    expect(ids(read(real))).toEqual(['a', 'c']);
    expect(tmpSeen).toEqual(['codeep-providers.json.tmp.5']);
    expect(read(`${real}.bak`)).toBe(old);
    expect(result.path).toBe(realpathSync(real));
    expect(readdirSync(dir)).toEqual(['providers.json']); // nothing was put next to the link
    expect(leftovers(dotfiles)).toEqual([]);
  });

  it('a link whose target does not exist: nothing is written, nothing is created, the link stays', () => {
    const gone = join(tempDir(), 'not-mounted', 'providers.json');
    symlinkSync(gone, file);
    const result = mustFail(updateProvidersFile(file, ADD_C, { seed: [provider('a')] }));
    expect(result.code).toBe('dangling-link');
    expect(lstatSync(file).isSymbolicLink()).toBe(true);
    expect(existsSync(join(gone, '..'))).toBe(false);
    expect(readdirSync(dir)).toEqual(['providers.json']);
  });

  it('a path that is a folder is not a file; nothing is written', () => {
    mkdirSync(file);
    expect(mustFail(updateProvidersFile(file, ADD_C))).toMatchObject({ code: 'not-regular-file' });
    expect(readdirSync(file)).toEqual([]);
    expect(leftovers(dir)).toEqual([]);
  });
});

describe('what is never written (O3.8)', () => {
  it('a file from a newer version (schemaVersion 2) is read only: refused, untouched, no .bak', () => {
    const text = JSON.stringify({ schemaVersion: 2, providers: [provider('a')], newField: true });
    writeFileSync(file, text);
    expect(mustFail(updateProvidersFile(file, ADD_C))).toMatchObject({ code: 'read-only' });
    expect(read(file)).toBe(text);
    expect(readdirSync(dir)).toEqual(['providers.json']);
  });

  it('an unreadable file (broken JSON, a root that is not an object, not UTF-8) is never overwritten', () => {
    for (const bytes of [Buffer.from('{ "schemaVersion": 1, "providers": [ '), Buffer.from('[1,2]'), Buffer.from('{"schemaVersion":"1","providers":[]}'), Buffer.from([0x7b, 0xff, 0xfe, 0x7d]), Buffer.from('')]) {
      writeFileSync(file, bytes);
      const result = mustFail(updateProvidersFile(file, ADD_C, { seed: [provider('seed')] }));
      expect(result.code).toBe('unreadable');
      expect(readFileSync(file).equals(bytes)).toBe(true);
      expect(readdirSync(dir)).toEqual(['providers.json']);
    }
  });

  it('a file with 100 providers takes a change but not an 101st; a result over 1 MiB is refused', () => {
    const hundred = Array.from({ length: 100 }, (_, i) => provider(`p${i}`));
    writeFileSync(file, doc(...hundred));
    expect(mustFail(updateProvidersFile(file, ADD_C))).toMatchObject({ code: 'refused', refusal: 'too-many-providers' });
    expect(must(updateProvidersFile(file, { kind: 'remove', id: 'p3' })).touchedId).toBe('p3');
    expect(must(updateProvidersFile(file, ADD_C)).touchedId).toBe('c');
    // 101 in the file already: "too many providers" is the loader's file error, so the file is unreadable and untouched
    const over = doc(...Array.from({ length: 101 }, (_, i) => provider(`q${i}`)));
    writeFileSync(file, over);
    expect(mustFail(updateProvidersFile(file, { kind: 'remove', id: 'q1' })).code).toBe('unreadable');
    expect(read(file)).toBe(over);
  });

  it('a file of exactly 1 MiB loads; one byte more is refused; an edit that would pass 1 MiB is refused', () => {
    const exact = (target: number): string => {
      const skeleton = doc(provider('a', { filler: '' }));
      const pad = target - Buffer.byteLength(skeleton);
      return doc(provider('a', { filler: 'x'.repeat(pad) }));
    };
    const atLimit = exact(1024 * 1024);
    expect(Buffer.byteLength(atLimit)).toBe(1024 * 1024);
    writeFileSync(file, atLimit);
    // loads (the document is valid) but any added provider passes the limit
    expect(mustFail(updateProvidersFile(file, ADD_C))).toMatchObject({ code: 'refused', refusal: 'too-large' });
    expect(read(file)).toBe(atLimit);
    // a change that keeps the size works
    expect(must(updateProvidersFile(file, { kind: 'set-base-url', id: 'a', protocolIndex: 0, url: 'https://a.example/v1' })).bytes).toBe(1024 * 1024);
    const over = exact(1024 * 1024 + 1);
    writeFileSync(file, over);
    expect(mustFail(updateProvidersFile(file, ADD_C)).code).toBe('too-large');
    expect(read(file)).toBe(over);
    expect(readdirSync(dir).filter((name) => name !== 'providers.json.bak')).toEqual(['providers.json']);
  });

  it('a BOM is read (and not kept); a key that appears twice keeps the last value; unknown fields and disabled providers stay', () => {
    const text = '{"schemaVersion":1,"future":{"x":[1,2]},"providers":[{"id":"a","name":"first","name":"A","protocols":[{"protocol":"openai-chat","baseUrl":"https://a.example/v1","tomorrow":true}]},{"id":"dead","name":"D","apiKey":"sk-test-0009"},7]}';
    writeFileSync(file, `﻿${text}`);
    must(updateProvidersFile(file, ADD_C));
    const out = read(file);
    expect(out.charCodeAt(0)).toBe(0x7b);
    const parsed = JSON.parse(out) as { future: unknown; providers: Array<Record<string, unknown>> };
    expect(parsed.future).toEqual({ x: [1, 2] });
    expect(parsed.providers[0].name).toBe('A');
    expect((parsed.providers[0].protocols as Array<Record<string, unknown>>)[0].tomorrow).toBe(true);
    expect(parsed.providers[1]).toEqual({ id: 'dead', name: 'D', apiKey: 'sk-test-0009' }); // disabled, byte for byte as data (the writer never READS it back as a key)
    expect(parsed.providers[2]).toBe(7);
    expect(parsed.providers.map((p) => (p as { id?: string }).id)).toEqual(['a', 'dead', undefined, 'c']);
  });
});

describe('another writer in the middle (O3.6, O10): mtime, size AND sha256, one re-application, no loop', () => {
  const base = doc(provider('a'), provider('b'));

  it('an unrelated change by the other writer survives: both changes are in the file, reapplied is true, the .bak is THEIR content', () => {
    writeFileSync(file, base);
    const theirs = doc(provider('a'), provider('b'), provider('mac-added'));
    const { ops, plan } = instrument();
    plan.before.push({ op: 'readFile', nth: 2, run: () => writeFileSync(file, theirs) });
    const result = must(updateProvidersFile(file, ADD_C, { fs: ops }));
    expect(result.reapplied).toBe(true);
    expect(ids(read(file))).toEqual(['a', 'b', 'mac-added', 'c']);
    expect(read(`${file}.bak`)).toBe(theirs);
    expect(leftovers(dir)).toEqual([]);
  });

  it('a change of the SAME provider is a conflict: refused with a message, their content is untouched', () => {
    writeFileSync(file, base);
    const theirs = doc(provider('a'), provider('b', { description: 'edited by the Mac app' }));
    const { ops, plan } = instrument();
    plan.before.push({ op: 'readFile', nth: 2, run: () => writeFileSync(file, theirs) });
    const result = mustFail(updateProvidersFile(file, { kind: 'set-base-url', id: 'b', protocolIndex: 0, url: 'https://b2.example/v1' }, { fs: ops }));
    expect(result.code).toBe('conflict');
    expect(result.message).toMatch(/provider you are changing/);
    expect(read(file)).toBe(theirs);
    expect(leftovers(dir)).toEqual([]);
  });

  it('the provider removed by the other writer is a conflict; an `add` of an id the other writer just added is a conflict', () => {
    writeFileSync(file, base);
    const first = instrument();
    first.plan.before.push({ op: 'readFile', nth: 2, run: () => writeFileSync(file, doc(provider('a'))) });
    expect(mustFail(updateProvidersFile(file, { kind: 'replace', id: 'b', element: provider('b', { description: 'x' }) }, { fs: first.ops })).code).toBe('conflict');
    writeFileSync(file, base);
    const second = instrument();
    second.plan.before.push({ op: 'readFile', nth: 2, run: () => writeFileSync(file, doc(provider('a'), provider('b'), provider('c', { description: 'theirs' }))) });
    expect(mustFail(updateProvidersFile(file, ADD_C, { fs: second.ops })).code).toBe('conflict');
    expect(JSON.parse(read(file)).providers[2].description).toBe('theirs');
  });

  it('the other writer replacing the file with something unreadable, read-only or not a file is not overwritten', () => {
    for (const theirs of ['{ broken', JSON.stringify({ schemaVersion: 3, providers: [] })]) {
      writeFileSync(file, base);
      const { ops, plan } = instrument();
      plan.before.push({ op: 'readFile', nth: 2, run: () => writeFileSync(file, theirs) });
      expect(mustFail(updateProvidersFile(file, ADD_C, { fs: ops })).ok).toBe(false);
      expect(read(file)).toBe(theirs);
      expect(leftovers(dir)).toEqual([]);
    }
  });

  it('no loop: a writer that changes the file at EVERY comparison ends in a conflict after two tries, with no rename and no temporary file', () => {
    writeFileSync(file, base);
    const { ops, plan, counts } = instrument();
    let version = 0;
    plan.before.push(...[2, 3, 4, 5].map((nth) => ({ op: 'readFile' as const, nth, run: () => writeFileSync(file, doc(provider('a'), provider('b'), provider(`n${version++}`))) })));
    const result = mustFail(updateProvidersFile(file, ADD_C, { fs: ops }));
    expect(result.code).toBe('conflict');
    expect(counts.rename ?? 0).toBe(0);
    // the first load, and one comparison per try: three reads, never more
    expect(counts.readFile).toBe(3);
    expect(leftovers(dir)).toEqual([]);
    expect(ids(read(file)).includes('c')).toBe(false);
  });

  it('a rewrite of the SAME SIZE inside the clock granularity (same mtime, same size) is caught by the sha256', () => {
    const oldText = doc(provider('a'), provider('b'));
    writeFileSync(file, oldText);
    const same = oldText.replace('B.example', 'X.example').replace('"b"', '"x"');
    expect(Buffer.byteLength(same)).toBe(Buffer.byteLength(oldText));
    const { ops, plan } = instrument();
    const frozen = statSync(file);
    // a coarse clock: every stat of the file says the same mtime
    plan.override = { stat: (p) => { const s = statSync(p); return Object.assign(s, { mtimeMs: frozen.mtimeMs }) as ReturnType<FsOps['stat']>; } };
    plan.before.push({ op: 'readFile', nth: 2, run: () => { writeFileSync(file, same); utimesSync(file, frozen.atimeMs / 1000, frozen.mtimeMs / 1000); } });
    const result = must(updateProvidersFile(file, ADD_C, { fs: ops }));
    expect(result.reapplied).toBe(true);
    expect(ids(read(file))).toEqual(['a', 'x', 'c']);
  });

  it('only the mtime changing (nothing else) also makes the writer look again, then write', () => {
    writeFileSync(file, base);
    const { ops, plan } = instrument();
    plan.before.push({ op: 'readFile', nth: 2, run: () => { const t = new Date(Date.now() + 5000); utimesSync(file, t, t); } });
    const result = must(updateProvidersFile(file, ADD_C, { fs: ops }));
    expect(result.reapplied).toBe(true);
    expect(ids(read(file))).toEqual(['a', 'b', 'c']);
  });

  it('a file that is removed in the middle is a conflict, not a creation', () => {
    writeFileSync(file, base);
    const { ops, plan } = instrument();
    plan.before.push({ op: 'readFile', nth: 2, run: () => rmSync(file) });
    expect(mustFail(updateProvidersFile(file, ADD_C, { fs: ops })).code).toBe('conflict');
    expect(existsSync(file)).toBe(false);
    expect(leftovers(dir)).toEqual([]);
  });
});

describe('the window between the last look and the rename (review B-2): the backup is written BEFORE the compare', () => {
  const base = doc(provider('a'), provider('b'));

  it('the calls just before the rename are the compare and nothing else (stat, readFile, stat), right after the backup was closed', () => {
    writeFileSync(file, base);
    const { ops, trace } = instrument();
    must(updateProvidersFile(file, ADD_C, { fs: ops }));
    const at = trace.indexOf('rename');
    expect(trace.slice(at - 4, at + 1)).toEqual(['close', 'stat', 'readFile', 'stat', 'rename']);
  });

  it('a second writer that acts while the backup is written (it used to be after the compare) is seen: both changes are in the file', () => {
    writeFileSync(file, base);
    const theirs = doc(provider('a'), provider('b'), provider('mac-added'));
    const { ops, plan } = instrument();
    plan.before.push({ op: 'fsync', nth: 2, run: () => writeFileSync(file, theirs) }); // fsync #1 is the temporary file, #2 the backup
    const result = must(updateProvidersFile(file, ADD_C, { fs: ops }));
    expect(result.reapplied).toBe(true);
    expect(ids(read(file))).toEqual(['a', 'b', 'mac-added', 'c']);
    expect(read(`${file}.bak`)).toBe(theirs);
    expect(leftovers(dir)).toEqual([]);
  });

  it('and the same for a newer-schema file or a file that is broken: it is not overwritten', () => {
    for (const theirs of ['{ broken', JSON.stringify({ schemaVersion: 2, providers: [] })]) {
      writeFileSync(file, base);
      const { ops, plan } = instrument();
      plan.before.push({ op: 'close', nth: 2, run: () => writeFileSync(file, theirs) }); // the close of the backup
      expect(mustFail(updateProvidersFile(file, ADD_C, { fs: ops })).ok).toBe(false);
      expect(read(file)).toBe(theirs);
      expect(leftovers(dir)).toEqual([]);
    }
  });

  it('when nothing else writes, the .bak is exactly the bytes the rename replaced, mode 0600', () => {
    writeFileSync(file, base);
    must(updateProvidersFile(file, ADD_C));
    expect(read(`${file}.bak`)).toBe(base);
    expect(modeOf(`${file}.bak`)).toBe(0o600);
  });
});

describe('another writer right AFTER the rename (review B-1): a valid file of theirs is theirs, damage is undone', () => {
  const base = doc(provider('a'), provider('b'));

  it('a valid providers file that appears between the rename and the read back is NOT replaced by the old bytes: a conflict, nothing put back', () => {
    writeFileSync(file, base);
    const theirs = doc(provider('a'), provider('b'), provider('mac-added'));
    const { ops, plan } = instrument();
    plan.after.push({ op: 'rename', nth: 1, run: () => writeFileSync(file, theirs) });
    const failure = mustFail(updateProvidersFile(file, ADD_C, { fs: ops }));
    expect(failure.code).toBe('conflict');
    expect(failure.restored).toBeUndefined();
    expect(failure.message).toMatch(/Nothing was put back/);
    expect(read(file)).toBe(theirs);
    expect(leftovers(dir)).toEqual([]);
  });

  it('a newer-schema file of the Mac app in that window is left as it is too', () => {
    writeFileSync(file, base);
    const theirs = JSON.stringify({ schemaVersion: 2, providers: [] });
    const { ops, plan } = instrument();
    plan.after.push({ op: 'rename', nth: 1, run: () => writeFileSync(file, theirs) });
    expect(mustFail(updateProvidersFile(file, ADD_C, { fs: ops })).code).toBe('conflict');
    expect(read(file)).toBe(theirs);
  });

  it('control: damage in that window (garbage, bytes that are not UTF-8, a file that is not a providers document) is still undone', () => {
    // the third: a valid providers file in every way except that one byte inside a string is not UTF-8 (a strict decode is what tells it from another writer's file)
    const brokenUtf8 = Buffer.concat([Buffer.from('{"schemaVersion":1,"providers":[],"note":"'), Buffer.from([0xff]), Buffer.from('"}')]);
    for (const damaged of [Buffer.from('garbage'), Buffer.from([0xff, 0xfe, 0x00, 0x41]), Buffer.from('{"hello":"world"}'), brokenUtf8]) {
      writeFileSync(file, base);
      const { ops, plan } = instrument();
      plan.after.push({ op: 'rename', nth: 1, run: () => writeFileSync(file, damaged) });
      expect(mustFail(updateProvidersFile(file, ADD_C, { fs: ops }))).toMatchObject({ code: 'readback-failed', restored: true });
      expect(read(file)).toBe(base);
      expect(leftovers(dir)).toEqual([]);
    }
  });

  it('creating: somebody built on the new file before it was read back: the file is theirs and is NOT removed', () => {
    const SEED = [provider('s1')];
    const theirs = doc(provider('s1'), provider('mac-added'));
    const { ops, plan } = instrument();
    plan.after.push({ op: 'link', nth: 1, run: () => writeFileSync(file, theirs) });
    const failure = mustFail(updateProvidersFile(file, ADD_C, { fs: ops, seed: SEED }));
    expect(failure.code).toBe('conflict');
    expect(failure.message).toMatch(/left it as it is|left as it is/);
    expect(read(file)).toBe(theirs);
    expect(leftovers(dir)).toEqual([]);
  });

  it('creating: control, a new file that is damaged right after it was made is removed', () => {
    const { ops, plan } = instrument();
    plan.after.push({ op: 'link', nth: 1, run: () => writeFileSync(file, 'garbage') });
    expect(mustFail(updateProvidersFile(file, ADD_C, { fs: ops, seed: [provider('s1')] }))).toMatchObject({ code: 'readback-failed', restored: true });
    expect(existsSync(file)).toBe(false);
  });
});

describe('a file that does not exist (O4): created only from a seed, exclusively', () => {
  const SEED = [provider('s1'), provider('s2')];

  it('without a seed nothing is created, not even the folder', () => {
    const nested = join(dir, 'new-folder', 'providers.json');
    expect(mustFail(updateProvidersFile(nested, ADD_C)).code).toBe('no-seed');
    expect(existsSync(join(dir, 'new-folder'))).toBe(false);
  });

  it('with a seed the file is the seed plus the change, mode 0600, the folder 0700, no .bak, no temporary file', () => {
    const nested = join(dir, 'new-folder', 'providers.json');
    const result = must(updateProvidersFile(nested, ADD_C, { seed: SEED }));
    expect(result).toMatchObject({ created: true, reapplied: false, backupPath: null });
    expect(ids(read(nested))).toEqual(['s1', 's2', 'c']);
    expect(modeOf(nested)).toBe(0o600);
    expect(modeOf(join(dir, 'new-folder'))).toBe(0o700);
    expect(readdirSync(join(dir, 'new-folder'))).toEqual(['providers.json']);
  });

  it('the seed is not modified, and a seed that is not valid (key material) is refused before anything is written', () => {
    const seed = [provider('s1')];
    const frozen = JSON.stringify(seed);
    must(updateProvidersFile(file, ADD_C, { seed }));
    expect(JSON.stringify(seed)).toBe(frozen);
    const second = join(dir, 'second.json');
    expect(mustFail(updateProvidersFile(second, ADD_C, { seed: [provider('bad', { apiKey: 'sk-test-0007' })] })).code).toBe('refused');
    expect(existsSync(second)).toBe(false);
  });

  it('EEXIST: a file that appears between the check and the link is NOT overwritten; the change is applied to it as a normal write', () => {
    const theirs = doc(provider('mac1'));
    const { ops, plan } = instrument();
    plan.before.push({ op: 'link', nth: 1, run: () => writeFileSync(file, theirs) });
    const result = must(updateProvidersFile(file, ADD_C, { fs: ops, seed: SEED }));
    expect(result).toMatchObject({ created: false, reapplied: true });
    expect(ids(read(file))).toEqual(['mac1', 'c']); // their file, plus the change; the seed is NOT merged in
    expect(read(`${file}.bak`)).toBe(theirs);
    expect(leftovers(dir)).toEqual([]);
  });

  it('EEXIST with a file that has the id the change is about: a conflict, their file untouched', () => {
    const theirs = doc(provider('c', { description: 'theirs' }));
    const { ops, plan } = instrument();
    plan.before.push({ op: 'link', nth: 1, run: () => writeFileSync(file, theirs) });
    expect(mustFail(updateProvidersFile(file, ADD_C, { fs: ops, seed: SEED })).code).toBe('conflict');
    expect(read(file)).toBe(theirs);
    expect(leftovers(dir)).toEqual([]);
  });

  it('EEXIST with an unreadable file is not overwritten', () => {
    const { ops, plan } = instrument();
    plan.before.push({ op: 'link', nth: 1, run: () => writeFileSync(file, '{ not json') });
    expect(mustFail(updateProvidersFile(file, ADD_C, { fs: ops, seed: SEED })).code).toBe('unreadable');
    expect(read(file)).toBe('{ not json');
  });

  it('two writers at once: the second one finds the first one\'s file and adds to it; both changes are there', () => {
    const { ops, plan } = instrument();
    plan.before.push({ op: 'link', nth: 1, run: () => { must(updateProvidersFile(file, { kind: 'add', element: provider('from-b') }, { seed: SEED, pid: 2 })); } });
    const result = must(updateProvidersFile(file, { kind: 'add', element: provider('from-a') }, { fs: ops, seed: SEED, pid: 1 }));
    expect(result.reapplied).toBe(true);
    expect(ids(read(file))).toEqual(['s1', 's2', 'from-b', 'from-a']);
    expect(leftovers(dir)).toEqual([]);
  });

  it('a file system that cannot hard-link is an error: there is no fallback to a plain rename', () => {
    for (const code of ['EPERM', 'ENOSYS', 'EXDEV', 'EOPNOTSUPP']) {
      const { ops, plan, counts } = instrument();
      plan.fail = { op: 'link', nth: 1, code };
      const result = mustFail(updateProvidersFile(file, ADD_C, { fs: ops, seed: SEED }));
      expect(result.code, code).toBe('exclusive-unsupported');
      expect(counts.rename ?? 0).toBe(0);
      expect(existsSync(file)).toBe(false);
      expect(leftovers(dir)).toEqual([]);
    }
  });

  it('a failure at any call while creating leaves no file and no temporary file', () => {
    const probe = instrument();
    must(updateProvidersFile(join(tempDir(), 'p', 'providers.json'), ADD_C, { fs: probe.ops, seed: SEED }));
    for (const op of ['mkdir', 'realpath', 'open', 'write', 'fsync', 'link', 'readFile'] as Array<keyof FsOps>) {
      for (let nth = 1; nth <= (probe.counts[op] ?? 1); nth++) {
        const target = join(tempDir(), 'p', 'providers.json');
        const { ops, plan } = instrument();
        plan.fail = { op, nth, code: 'EIO' };
        const result = updateProvidersFile(target, ADD_C, { fs: ops, seed: SEED });
        expect(result.ok, `${op} #${nth}`).toBe(false);
        expect(existsSync(target), `${op} #${nth}: no file`).toBe(false);
        const folder = join(target, '..');
        expect(existsSync(folder) ? leftovers(folder) : [], `${op} #${nth}: no temporary file`).toEqual([]);
      }
    }
  });

  it('a read back of the new file that fails removes the file that was just created', () => {
    const { ops, plan } = instrument();
    plan.fail = { op: 'readFile', nth: 1, code: 'EIO' };
    expect(mustFail(updateProvidersFile(file, ADD_C, { fs: ops, seed: SEED }))).toMatchObject({ code: 'readback-failed', restored: true });
    expect(existsSync(file)).toBe(false);
  });

  it('a link in the path of the folder: the temporary file and the file are made in the REAL folder', () => {
    const real = tempDir();
    const viaLink = join(dir, 'link');
    symlinkSync(real, viaLink);
    must(updateProvidersFile(join(viaLink, 'providers.json'), ADD_C, { seed: SEED }));
    expect(ids(read(join(real, 'providers.json')))).toEqual(['s1', 's2', 'c']);
    expect(leftovers(real)).toEqual([]);
  });
});
