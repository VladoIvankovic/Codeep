/**
 * Editing providers.json: the half that touches the file (Codeep 4.0, phase 3, step 3.5b1; SCHEMA 1 "Writing", "Missing file", "Unknown fields").
 *
 * `updateProvidersFile(file, operation, options)` is the ONE way this client writes the file. The operations themselves are pure (store.ts); this is what makes them safe on a disk
 * that another program, or the Mac app, can write at the same time.
 *
 * WRITING (an existing file), in this order, each step with its own error:
 *   1. the path is resolved with `realpath` (a dotfile manager may have made it a symlink; `rename` would replace the link). A link whose target does not exist is not a missing file:
 *      nothing is written. The temporary file and the backup lie NEXT TO THE REAL FILE (a rename across directories can fail with EXDEV);
 *   2. the file is read ONCE into a snapshot: bytes, their sha256, mtime and size, strictly decoded as UTF-8 and parsed. A file that is not a regular file, over 1 MiB, not valid JSON,
 *      not a providers document, or written by a newer version (read-only) is never written;
 *   3. the operation is applied to the parsed root and the result is checked (store.ts `applyOperation`: it parses again, refuses key material, a provider that would not load, a change of
 *      another provider's state, more than 100 providers or more than 1 MiB). A refusal is returned as it is and nothing is created on disk;
 *   4. `<file>.tmp.<pid>` is written (exclusive create, mode 0600), flushed with `fsync`, closed;
 *   5. the bytes this call loaded are kept in `<file>.bak` (mode 0600, replaced on every try that gets this far). This comes BEFORE the compare on purpose: the backup is slow (a write and an `fsync`),
 *      and nothing slow may lie between the compare and the rename (review B-2);
 *   6. the target is read once more and compared with the snapshot: mtime, size AND sha256 of the bytes (mtime and size alone miss a rewrite of the same size inside the clock
 *      granularity of the file system). If anything differs the file is read again, the operation is applied ONCE MORE to the new content and the write is tried again (the backup is then
 *      written from THEIR bytes); if the provider the operation is about is gone or has changed in the meantime that is a conflict and nothing is written; if the file changes a second
 *      time, nothing is written. Never a loop: two writes at most. When the compare passes, the `.bak` is exactly the bytes the rename replaces;
 *   7. `rename` over the target; 8. the target is read back: it must be the bytes just written and must parse. If it is damaged (unreadable, not UTF-8, not a providers file) the previous
 *      bytes are put back (written to the temporary name and renamed over the target) and the call reports the failure. If it is another writer's VALID file, it is theirs: nothing is put
 *      back (that would undo their change as well as ours) and the call reports a conflict (review B-1);
 *   9. the temporary file does not stay (a `finally` removes it, after an error too), unless the removal itself fails: in the CREATE path a failing `unlink` leaves a hard link to the new file
 *      under the temporary name. A crash of the process can leave one: it is named with the pid, is never read as a source, and does not stand in the way of the next write.
 *
 * CREATING (no file): only with an explicit `seed` (the providers the file starts from: src/config/providerSeed.ts `seedElements`), because a first `add` that created a file with one provider
 * would make the 24 built-in ones vanish for the user. The folder is made (mode 0700) when it is absent. The file is created EXCLUSIVELY: `rename` cannot be exclusive, so the temporary
 * file is hard-linked to the target name (`link` fails with EEXIST when something appeared in the meantime) and then removed. EEXIST means another writer was first: the operation is applied
 * to THEIR file as an ordinary write (this counts as the one re-application). A file system that cannot hard-link (EPERM, ENOSYS, EXDEV, EOPNOTSUPP) is an error: there is no fallback to
 * a plain `rename` that might replace a file nobody has seen.
 *
 * THE LIMIT, stated: there is no lock between processes (Node has no `flock`, and a lock file would be one more thing for a dotfile manager or a sync tool to trip over). Between the
 * last look at the file (step 6) and the `rename` there is one call; a writer that replaces the file in exactly that moment has its change replaced by ours, with `ok` true. The `.bak`
 * holds the bytes this call loaded, so it does NOT hold such a change either. Everything before that moment is detected and handled as O3.6 asks.
 *
 * A CALLER THAT WAITED FOR A HUMAN (step 3.5b2: `codeep provider ...` shows the file, asks, then writes) passes `expect`: what the user SAW. `{ sha256 }` is the digest of the bytes
 * the preview was printed from (`loadProvidersFileWithDigest`, the same read); `{ missing: true }` says the user saw that there was no file. Then the change is never applied to
 * anything else: if the file at the first read is not those bytes (or exists although the user saw none, or is gone although the user saw one), if it changes before the rename
 * (step 6), or if another writer creates it first (EEXIST at the `link`), nothing is written and the call answers `conflict` ("the file changed while you were deciding"): the
 * re-application of step 6 is right for a change the user never looked at, not for one the user approved line by line (3.5b1 review C-CV9). Without `expect` nothing changes.
 *
 * Not done on purpose: no `fsync` of the folder (a crash may lose the rename, never leaves half a file); the mode of the target is that of the temporary file (0600) whatever it was before.
 * Imports: node:fs, node:path, node:crypto and the pure half only.
 */
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { MAX_FILE_BYTES, parse } from './loader';
import type { FileLoad, ParseOptions } from './loader';
import type { Diagnostic, DiagnosticCode, ParseResult } from './types';
import { applyOperation, sameJson, touchedElement } from './store';
import type { JsonRoot, Operation, OperationFailureCode } from './store';

/** The file system calls the writer makes, so that a test can make any one of them fail or change the world between two of them. */
export interface FsOps {
  realpath(file: string): string;
  lstat(file: string): fs.Stats;
  stat(file: string): fs.Stats;
  readFile(file: string): Buffer;
  open(file: string, flags: string, mode: number): number;
  write(fd: number, data: Buffer): void;
  fsync(fd: number): void;
  close(fd: number): void;
  rename(from: string, to: string): void;
  link(existing: string, created: string): void;
  unlink(file: string): void;
  mkdir(dir: string): void;
}

export const realFs: FsOps = {
  realpath: (file) => fs.realpathSync(file),
  lstat: (file) => fs.lstatSync(file),
  stat: (file) => fs.statSync(file),
  readFile: (file) => fs.readFileSync(file),
  open: (file, flags, mode) => fs.openSync(file, flags, mode),
  write: (fd, data) => {
    let done = 0;
    while (done < data.length) done += fs.writeSync(fd, data, done, data.length - done);
  },
  fsync: (fd) => fs.fsyncSync(fd),
  close: (fd) => fs.closeSync(fd),
  rename: (from, to) => fs.renameSync(from, to),
  link: (existing, created) => fs.linkSync(existing, created),
  unlink: (file) => fs.unlinkSync(file),
  mkdir: (dir) => { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); },
};

/** What the user saw before deciding (see the header): the digest of the bytes of the file, or that there was no file. */
export type ExpectedFile = { readonly sha256: string } | { readonly missing: true };

export interface StoreOptions {
  /** File system calls (default: the real ones). */
  fs?: FsOps;
  /** The pid in the temporary name (default: this process's). */
  pid?: number;
  /** The providers a file that does not exist yet starts from. Without it a missing file is not created. */
  seed?: readonly unknown[];
  /** The file the change was decided on (step 3.5b2). With it, a file that is not that one is a conflict and the change is never applied to other content. */
  expect?: ExpectedFile;
}

export type StoreFailureCode =
  | 'dangling-link' | 'not-regular-file' | 'unreadable' | 'read-only' | 'too-large' | 'no-seed'
  | 'refused' | 'conflict' | 'exclusive-unsupported' | 'io' | 'readback-failed';

export interface StoreFailure {
  readonly ok: false;
  readonly code: StoreFailureCode;
  /** One or two sentences; names the step and the system error code, never a value from the file. */
  readonly message: string;
  /** When the operation itself was refused: why (store.ts) and what the loader said about the touched provider. */
  readonly refusal?: OperationFailureCode;
  readonly diagnostics?: readonly Diagnostic[];
  /** After `readback-failed`: whether the previous content is back. */
  readonly restored?: boolean;
}

export interface StoreSuccess {
  readonly ok: true;
  /** The file written (the real path, after links). */
  readonly path: string;
  readonly created: boolean;
  /** The operation was applied a second time to content another writer put there. */
  readonly reapplied: boolean;
  readonly backupPath: string | null;
  readonly bytes: number;
  readonly touchedId: string;
  /** Every provider the operation touched (a batch: all of them, in order). */
  readonly touchedIds: readonly string[];
  readonly warnings: readonly Diagnostic[];
}

export type StoreResult = StoreSuccess | StoreFailure;

interface Snapshot {
  readonly bytes: Buffer;
  readonly sha: string;
  readonly mtimeMs: number;
  readonly size: number;
  readonly text: string;
}

class StepError extends Error {
  constructor(readonly step: string, readonly errno: string) {
    super(`${step}: ${errno}`);
  }
}

const errnoOf = (error: unknown): string => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' ? code : 'error';
};

/** Runs one file system call; a failure becomes a StepError that names the step and the system error code. */
function step<T>(name: string, call: () => T): T {
  try {
    return call();
  } catch (error) {
    if (error instanceof StepError) throw error;
    throw new StepError(name, errnoOf(error));
  }
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

class NotAFile extends Error {}
class TooLarge extends Error {}
class NotUtf8 extends Error {}

function readSnapshot(ops: FsOps, file: string): Snapshot {
  const first = ops.stat(file);
  if (!first.isFile()) throw new NotAFile();
  if (first.size > MAX_FILE_BYTES) throw new TooLarge();
  const bytes = ops.readFile(file);
  if (bytes.length > MAX_FILE_BYTES) throw new TooLarge();
  // taken AFTER the read: the bytes decide (the sha), the stat is the second witness
  const after = ops.stat(file);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new NotUtf8();
  }
  return { bytes, sha: sha256(bytes), mtimeMs: after.mtimeMs, size: after.size, text };
}

const sameSnapshot = (a: Snapshot, b: Snapshot): boolean => a.mtimeMs === b.mtimeMs && a.size === b.size && a.sha === b.sha;

/**
 * A read-back that is not the bytes just written: a VALID providers file is another writer's work (it is not ours to undo: putting our old bytes back would discard their change
 * as well as ours); anything else (unreadable, not UTF-8, not JSON, not a providers document) is damage and is undone (review B-1).
 */
function isAnotherWritersFile(back: Buffer, written: Buffer): boolean {
  if (back.equals(written)) return false;
  try {
    return parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(back), { client: 'cli' }).fileValid;
  } catch {
    return false;
  }
}

function fail(code: StoreFailureCode, message: string, more: Partial<StoreFailure> = {}): StoreFailure {
  return { ok: false, code, message, ...more };
}

function ioFailure(error: unknown): StoreFailure {
  if (error instanceof StepError) {
    return fail('io', `Could not ${error.step} (${error.errno}); nothing was changed in the file.`);
  }
  return fail('io', 'The file could not be written; nothing was changed in the file.');
}

/** Writes `bytes` to a NEW file (exclusive, mode 0600) and flushes it. A stale file of that name (an earlier crash with the same pid) is removed once. */
function writeNew(ops: FsOps, file: string, bytes: Buffer, label: string): void {
  let fd: number;
  try {
    fd = ops.open(file, 'wx', 0o600);
  } catch (error) {
    if (errnoOf(error) !== 'EEXIST') throw new StepError(`create the ${label}`, errnoOf(error));
    step(`remove an old ${label}`, () => ops.unlink(file));
    fd = step(`create the ${label}`, () => ops.open(file, 'wx', 0o600));
  }
  try {
    step(`write the ${label}`, () => ops.write(fd, bytes));
    step(`flush the ${label}`, () => ops.fsync(fd));
  } finally {
    try { ops.close(fd); } catch { /* the data was flushed (or the step above failed and says so) */ }
  }
}

function removeQuietly(ops: FsOps, file: string): void {
  try { ops.unlink(file); } catch { /* it is not there, or it cannot be removed: nothing more to do */ }
}

type Loaded =
  | { kind: 'ok'; snapshot: Snapshot; result: ParseResult; root: JsonRoot }
  | { kind: 'failed'; failure: StoreFailure };

function load(ops: FsOps, file: string): Loaded {
  let snapshot: Snapshot;
  try {
    snapshot = readSnapshot(ops, file);
  } catch (error) {
    if (error instanceof NotAFile) return { kind: 'failed', failure: fail('not-regular-file', 'The providers file path is not a regular file; nothing was written.') };
    if (error instanceof TooLarge) return { kind: 'failed', failure: fail('too-large', 'The providers file is larger than 1 MiB; nothing was written.') };
    if (error instanceof NotUtf8) return { kind: 'failed', failure: fail('unreadable', 'The providers file is not valid UTF-8; Codeep does not change a file it cannot read.') };
    return { kind: 'failed', failure: fail('io', `Could not read the providers file (${errnoOf(error)}); nothing was written.`) };
  }
  const result = parse(snapshot.text, { client: 'cli' });
  if (!result.fileValid) {
    const why = result.diagnostics.find((d) => d.level === 'error')?.message ?? 'it is not a providers document';
    return { kind: 'failed', failure: fail('unreadable', `The providers file cannot be read (${why}); Codeep does not change a file it cannot read.`, { diagnostics: result.diagnostics }) };
  }
  if (result.readOnly) {
    return { kind: 'failed', failure: fail('read-only', 'The providers file was written by a newer version of Codeep; this version only reads it and will not change it.', { diagnostics: result.diagnostics }) };
  }
  return { kind: 'ok', snapshot, result, root: result.root as JsonRoot };
}

type Resolved = { kind: 'existing'; real: string } | { kind: 'missing' } | { kind: 'failed'; failure: StoreFailure };

function resolveTarget(ops: FsOps, file: string): Resolved {
  try {
    return { kind: 'existing', real: ops.realpath(file) };
  } catch (error) {
    if (errnoOf(error) !== 'ENOENT') {
      return { kind: 'failed', failure: fail('io', `Could not resolve the providers file path (${errnoOf(error)}); nothing was written.`) };
    }
  }
  // ENOENT from realpath: absent, or a link whose target is absent (a dotfile manager, a volume that is not mounted): the second is never "no file"
  try {
    ops.lstat(file);
    return { kind: 'failed', failure: fail('dangling-link', 'The providers file is a link to a file that does not exist; nothing was written (the target may be on a volume that is not mounted).') };
  } catch (error) {
    if (errnoOf(error) === 'ENOENT') return { kind: 'missing' };
    return { kind: 'failed', failure: fail('io', `Could not look at the providers file path (${errnoOf(error)}); nothing was written.`) };
  }
}

type Written = { kind: 'written'; bytes: number; backup: string } | { kind: 'changed'; current: Snapshot | null } | { kind: 'failed'; failure: StoreFailure };

/** One try at replacing an existing file. Steps 4 to 8 of the header. */
function replaceOnce(ops: FsOps, real: string, loaded: Snapshot, text: string, pid: number): Written {
  const tmp = `${real}.tmp.${pid}`;
  const bak = `${real}.bak`;
  const next = Buffer.from(text, 'utf8');
  try {
    writeNew(ops, tmp, next, 'temporary file');

    // the backup first: the bytes this call loaded. Nothing slow may lie between the compare and the rename (review B-2); when the compare passes these ARE the bytes the rename replaces.
    removeQuietly(ops, bak);
    try {
      writeNew(ops, bak, loaded.bytes, 'backup');
    } catch (error) {
      removeQuietly(ops, bak);
      throw error;
    }

    let current: Snapshot;
    try {
      current = readSnapshot(ops, real);
    } catch (error) {
      // gone, or no longer a file we can read: somebody else did something to it
      if (errnoOf(error) === 'ENOENT') return { kind: 'changed', current: null };
      if (error instanceof NotAFile || error instanceof TooLarge || error instanceof NotUtf8) return { kind: 'changed', current: null };
      throw new StepError('look at the file before replacing it', errnoOf(error));
    }
    if (!sameSnapshot(current, loaded)) return { kind: 'changed', current };

    step('replace the file', () => ops.rename(tmp, real));

    // read back: the bytes just written, and they must parse
    let ok = false;
    let theirs = false;
    try {
      const back = ops.readFile(real);
      ok = back.equals(next) && parse(back.toString('utf8'), { client: 'cli' }).fileValid;
      theirs = !ok && isAnotherWritersFile(back, next);
    } catch {
      ok = false;
      theirs = false;
    }
    if (theirs) {
      return { kind: 'failed', failure: fail('conflict', 'Another program replaced the providers file right after this change was written, so this change may be missing. Nothing was put back. Look at the file and try again.') };
    }
    if (!ok) {
      let restored = false;
      try {
        writeNew(ops, tmp, current.bytes, 'temporary file');
        ops.rename(tmp, real);
        restored = true;
      } catch {
        restored = false;
      }
      return {
        kind: 'failed',
        failure: fail('readback-failed', restored
          ? 'The file was written but could not be read back correctly; the previous content has been put back.'
          : `The file was written but could not be read back correctly, and the previous content could not be put back; it is in ${path.basename(bak)}.`, { restored }),
      };
    }
    return { kind: 'written', bytes: next.length, backup: bak };
  } catch (error) {
    return { kind: 'failed', failure: ioFailure(error) };
  } finally {
    removeQuietly(ops, tmp);
  }
}

type Created = { kind: 'created'; path: string; bytes: number } | { kind: 'exists' } | { kind: 'failed'; failure: StoreFailure };

/** One try at creating a file that did not exist. */
function createOnce(ops: FsOps, file: string, text: string, pid: number): Created {
  let tmp: string | null = null;
  try {
    const dir = path.dirname(file);
    step('create the folder', () => ops.mkdir(dir));
    const target = path.join(step('resolve the folder', () => ops.realpath(dir)), path.basename(file));
    tmp = `${target}.tmp.${pid}`;
    const bytes = Buffer.from(text, 'utf8');
    writeNew(ops, tmp, bytes, 'temporary file');
    try {
      ops.link(tmp, target);
    } catch (error) {
      const code = errnoOf(error);
      if (code === 'EEXIST') return { kind: 'exists' };
      if (code === 'EPERM' || code === 'ENOSYS' || code === 'EXDEV' || code === 'EOPNOTSUPP' || code === 'ENOTSUP') {
        return { kind: 'failed', failure: fail('exclusive-unsupported', `This file system cannot create the providers file safely (hard links are not supported: ${code}); nothing was written.`) };
      }
      throw new StepError('create the file', code);
    }
    // the file exists now: read it back
    let ok = false;
    let theirs = false;
    try {
      const back = ops.readFile(target);
      ok = back.equals(bytes) && parse(back.toString('utf8'), { client: 'cli' }).fileValid;
      theirs = !ok && isAnotherWritersFile(back, bytes);
    } catch {
      ok = false;
      theirs = false;
    }
    if (theirs) {
      // somebody built on the new file already: it is theirs now and is left as it is (removing it would delete their work)
      return { kind: 'failed', failure: fail('conflict', 'Another program changed the providers file right after it was created; it was left as it is. Look at the file and try again.') };
    }
    if (!ok) {
      removeQuietly(ops, target); // ours: it was created a moment ago, exclusively
      return { kind: 'failed', failure: fail('readback-failed', 'The new file could not be read back correctly and has been removed.', { restored: true }) };
    }
    return { kind: 'created', path: target, bytes: bytes.length };
  } catch (error) {
    return { kind: 'failed', failure: ioFailure(error) };
  } finally {
    if (tmp !== null) removeQuietly(ops, tmp);
  }
}

function refused(failure: { code: OperationFailureCode; message: string; diagnostics?: readonly Diagnostic[] }): StoreFailure {
  return fail('refused', `Nothing was written: ${failure.message}.`, { refusal: failure.code, ...(failure.diagnostics ? { diagnostics: failure.diagnostics } : {}) });
}

/** The answer when the file is not the one the user decided on (`expect`; step 3.5b2). */
const changedWhileDeciding = (): StoreFailure =>
  fail('conflict', 'Nothing was written: the file changed while you were deciding; run the command again.');

/**
 * Applies one operation to the providers file at `file`, creating it from `options.seed` when it does not exist. Never throws. The steps and their guarantees are in the header.
 */
export function updateProvidersFile(file: string, op: Operation, options: StoreOptions = {}): StoreResult {
  const ops = options.fs ?? realFs;
  const pid = options.pid ?? process.pid;
  const expected = options.expect;
  const expectSha = expected !== undefined && typeof (expected as { sha256?: unknown }).sha256 === 'string' ? (expected as { sha256: string }).sha256 : null;
  const expectMissing = expected !== undefined && (expected as { missing?: unknown }).missing === true;
  // with `expect` the change is never applied to content the user did not see: no re-application
  const decided = expectSha !== null || expectMissing;
  try {
    const resolved = resolveTarget(ops, file);
    if (resolved.kind === 'failed') return resolved.failure;

    // ---- the content to start from, and the first try
    let baseline: JsonRoot;
    let loaded: Snapshot | null;
    let real = '';
    if (resolved.kind === 'existing') {
      // the user saw that there was no file: one that is there now is somebody else's
      if (expectMissing) return changedWhileDeciding();
      real = resolved.real;
      const first = load(ops, real);
      if (first.kind === 'failed') return first.failure;
      if (expectSha !== null && first.snapshot.sha !== expectSha) return changedWhileDeciding();
      baseline = first.root;
      loaded = first.snapshot;
    } else {
      // the user saw a file that is gone now
      if (expectSha !== null) return changedWhileDeciding();
      if (options.seed === undefined) {
        return fail('no-seed', 'The providers file does not exist yet, and nothing was given to start it from; it was not created.');
      }
      baseline = JSON.parse(JSON.stringify({ schemaVersion: 1, providers: options.seed })) as JsonRoot;
      loaded = null;
      // The seed is written as it is, so every provider in it must load by itself (key material in a seed would be written into a new file).
      const seeded = parse(JSON.stringify(baseline), { client: 'cli' });
      const broken = seeded.providers.find((p) => p.disabled !== null);
      if (!seeded.fileValid || broken !== undefined || seeded.diagnostics.some((d) => d.level === 'error')) {
        return fail('refused', 'Nothing was written: a provider in the starting set does not load, so the file was not created.', { refusal: 'invalid-result', diagnostics: seeded.diagnostics.filter((d) => d.level === 'error') });
      }
    }

    let applied = applyOperation(baseline, op);
    if (!applied.ok) return refused(applied);

    let reapplied = false;
    for (let attempt = 1; attempt <= 2; attempt++) {
      let current: Snapshot | null = null;
      if (loaded === null) {
        const made = createOnce(ops, file, applied.text, pid);
        if (made.kind === 'created') {
          return { ok: true, path: made.path, created: true, reapplied, backupPath: null, bytes: made.bytes, touchedId: applied.touchedId, touchedIds: applied.touchedIds, warnings: applied.warnings };
        }
        if (made.kind === 'failed') return made.failure;
        // EEXIST: another writer was first. A caller that decided on "no file" does not get its change applied to theirs.
        if (decided) return changedWhileDeciding();
        // Read THEIR file: the next lines treat it like any changed file.
        const found = resolveTarget(ops, file);
        if (found.kind !== 'existing') return fail('conflict', 'The providers file appeared while it was being created and cannot be read now; nothing was changed.');
        real = found.real;
        const theirs = load(ops, real);
        if (theirs.kind === 'failed') return theirs.failure;
        current = theirs.snapshot;
      } else {
        const wrote = replaceOnce(ops, real, loaded, applied.text, pid);
        if (wrote.kind === 'written') {
          return { ok: true, path: real, created: false, reapplied, backupPath: wrote.backup, bytes: wrote.bytes, touchedId: applied.touchedId, touchedIds: applied.touchedIds, warnings: applied.warnings };
        }
        if (wrote.kind === 'failed') return wrote.failure;
        // the compare before the rename found other bytes: a caller that decided on what it saw does not get its change applied to them
        if (decided) return changedWhileDeciding();
        if (wrote.current === null) return fail('conflict', 'The providers file was removed or replaced by something that is not a providers file while the change was being made; nothing was changed.');
        current = wrote.current;
      }

      // the file is not what the change was made against
      if (attempt === 2) return fail('conflict', 'The providers file changed again while the change was being made; nothing was changed. Try again.');
      const reread = parse(current.text, { client: 'cli' });
      if (!reread.fileValid) return fail('conflict', 'The providers file was changed by something else and cannot be read now; nothing was changed.', { diagnostics: reread.diagnostics });
      if (reread.readOnly) return fail('read-only', 'The providers file was changed by a newer version of Codeep; this version will not change it.', { diagnostics: reread.diagnostics });
      const root = reread.root as JsonRoot;
      // an unrelated change (another provider) is fine; a change of the provider this is about is a conflict
      if (!sameJson(touchedElement(baseline, op), touchedElement(root, op))) {
        return fail('conflict', 'The provider you are changing was changed in the file by something else in the meantime; nothing was changed. Look at the file and try again.');
      }
      const again = applyOperation(root, op);
      if (!again.ok) return refused(again);
      baseline = root;
      loaded = current;
      applied = again;
      reapplied = true;
    }
    return fail('conflict', 'The providers file changed while the change was being made; nothing was changed.');
  } catch {
    return fail('io', 'The providers file could not be changed; nothing was written.');
  }
}

// ---------------------------------------------------------------- reading, with the digest of the bytes (step 3.5b2)

/** What `loadProvidersFileWithDigest` gives: the loader's `FileLoad` and the sha256 of the bytes it parsed (null when nothing was loaded). */
export type DigestedFileLoad = FileLoad & { readonly sha256: string | null };

const unreadableLoad = (file: string, message: string, code: DiagnosticCode = 'invalid-json'): DigestedFileLoad =>
  ({ status: 'unreadable', path: file, diagnostics: [{ level: 'error', path: '', message, code }], sha256: null });

/**
 * The loader's door (`loadProvidersFile` of loader.ts: the same gates, the same answers, the same parse) that also gives the sha256 of the very bytes it parsed, so that what a
 * caller SHOWS and the `expect` it later passes to `updateProvidersFile` come from ONE read (step 3.5b2 O4c; config/providerFile.ts reads the file through it as well, which puts the
 * digest into `ProviderFileState`). It is here and not in loader.ts because the loader returns no bytes and step 3.5b2 may change only store.ts, storeFs.ts and index.ts of
 * src/providers. The digest is over the RAW bytes, a byte order mark included, exactly as `readSnapshot` computes it for the comparison of the writer.
 *   - a path that does not exist: `missing` (sha256 null); a link whose target does not exist is `unreadable`, never `missing` (SCHEMA 1);
 *   - not a regular file (a folder, a FIFO, a device), larger than 1 MiB, unreadable, not strict UTF-8: `unreadable`;
 *   - otherwise `loaded`: `parse(text, options)` (which itself refuses invalid JSON, a bad root, more than 100 providers), the stat taken before the read, and the digest.
 * Never throws.
 */
export function loadProvidersFileWithDigest(file: string, options: ParseOptions & { fs?: FsOps } = {}): DigestedFileLoad {
  const ops = options.fs ?? realFs;
  const parseOptions: ParseOptions = options.client !== undefined ? { client: options.client } : {};
  let stat: fs.Stats;
  try {
    stat = ops.stat(file);
  } catch (error) {
    if (errnoOf(error) === 'ENOENT') {
      // stat follows links: a link whose target is absent is not "no file" (a dotfile manager, a volume that is not mounted)
      try {
        ops.lstat(file);
        return unreadableLoad(file, 'the link points to a file that does not exist; no providers loaded');
      } catch {
        return { status: 'missing', path: file, sha256: null };
      }
    }
    return unreadableLoad(file, 'the file cannot be read');
  }
  if (!stat.isFile()) return unreadableLoad(file, 'the path is not a regular file');
  if (stat.size > MAX_FILE_BYTES) return unreadableLoad(file, 'the file is larger than 1 MiB; no providers loaded', 'file-too-large');
  let bytes: Buffer;
  try {
    bytes = ops.readFile(file);
  } catch {
    return unreadableLoad(file, 'the file cannot be read');
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return unreadableLoad(file, 'the file is not valid UTF-8; no providers loaded');
  }
  return { status: 'loaded', path: file, result: parse(text, parseOptions), stat: { mtimeMs: stat.mtimeMs, size: stat.size }, sha256: sha256(bytes) };
}
