/**
 * Owner-only files and directories (4.0 security round, point 1).
 *
 * Codeep keeps prompts, conversations, undo history, logs, usage and — when
 * the system keychain is not there — API keys on disk. Those used to be
 * created with Node's defaults (0644 / 0755 under the usual umask), so on a
 * machine where /home is readable by others (a shared server, a CI box, an
 * Omarchy box with other accounts) every other user could read them. This is
 * the one place that decides how such a file or directory is made:
 *
 *   - a NEW file is opened with mode 0600 and a new directory is made with
 *     0700; the umask can only take bits away from those, never add any;
 *   - an entry that already EXISTS and is wider than that is tightened, but
 *     only when it is ours (same uid) and only by clearing the group and
 *     other bits (`mode & 0o700`): a directory someone made read-only on
 *     purpose stays read-only, a file or directory of another user is left
 *     alone;
 *   - nothing is ever followed through a symlink: files are opened with
 *     O_NOFOLLOW and tightened through the open descriptor (fchmod), never
 *     by path, because chmod follows links and a link planted in a cloned
 *     repository would otherwise change the mode of a file elsewhere;
 *   - the tighten step runs ONLY for entries that existed before the call,
 *     so the create path and the tighten path are separately observable.
 *
 * It does nothing about modes on Windows (they are not a permission there).
 * Every function is best effort in the one way that matters: failing to
 * tighten never fails the caller's real work, because an unreadable-by-others
 * file that could not be tightened is no worse than it was. The failure is
 * also SILENT: nothing reports it, so a caller must not take "I called this" to
 * mean "the file is 0600" — in particular step 3.4 (API keys in the config
 * file when there is no keychain) must not assume the mode, but check it or
 * say so to the user.
 */

import {
  closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, writeFileSync,
} from 'fs';
import { homedir } from 'os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'path';

export const PRIVATE_FILE_MODE = 0o600;
export const PRIVATE_DIR_MODE = 0o700;

// None of these exist on Windows; 0 there makes the flags harmless.
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const NONBLOCK = constants.O_NONBLOCK ?? 0;
const DIRECTORY = constants.O_DIRECTORY ?? 0;

/** Overridable for tests: who "we" are. `null` means no uid check (Windows). */
export interface PrivateOptions {
  uid?: number | null;
}

function ownUid(opts: PrivateOptions): number | null {
  if (opts.uid !== undefined) return opts.uid;
  return typeof process.getuid === 'function' ? process.getuid() : null;
}

/**
 * Clear the group and other bits of the file or directory at `path`, if it
 * exists, is what `kind` says (not a symlink), and is ours. Returns whether a
 * mode was changed. Never throws.
 */
export function tightenPrivate(path: string, kind: 'file' | 'dir', opts: PrivateOptions = {}): boolean {
  if (process.platform === 'win32') return false;
  const uid = ownUid(opts);
  try {
    const before = lstatSync(path, { throwIfNoEntry: false });
    if (!before || before.isSymbolicLink()) return false;
    if (kind === 'file' ? !before.isFile() : !before.isDirectory()) return false;
    if (uid !== null && before.uid !== uid) return false;
    if ((before.mode & 0o077) === 0) return false;
    // By descriptor, and only if it is still the entry looked at above.
    const fd = openSync(path, constants.O_RDONLY | NOFOLLOW | NONBLOCK | (kind === 'dir' ? DIRECTORY : 0));
    try {
      const st = fstatSync(fd);
      if (st.dev !== before.dev || st.ino !== before.ino) return false;
      if (uid !== null && st.uid !== uid) return false;
      fchmodSync(fd, st.mode & 0o700);
      return true;
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
}

/** Tighten an already open regular file that is ours. */
function tightenDescriptor(fd: number, opts: PrivateOptions): void {
  if (process.platform === 'win32') return;
  const uid = ownUid(opts);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return;
    if (uid !== null && st.uid !== uid) return;
    if ((st.mode & 0o077) === 0) return;
    fchmodSync(fd, st.mode & 0o700);
  } catch {
    /* best effort */
  }
}

/**
 * Make `dir` — and, with `ownedRoot`, every directory from `ownedRoot` down to
 * it — owner-only. A missing directory is created with 0700 (one level at a
 * time, so only directories Codeep owns get that mode; what lies above
 * `ownedRoot` is made the way anything else makes it). A directory that
 * already exists is tightened, if it is ours.
 *
 * `ownedRoot` defaults to `dir` itself: just the leaf is Codeep's. Pass
 * `~/.codeep` for `~/.codeep/history`, and so on. A directory that is not
 * under `ownedRoot` is treated as its own root.
 */
export function ensurePrivateDir(dir: string, ownedRoot: string = dir, opts: PrivateOptions = {}): void {
  const target = resolve(dir);
  let root = resolve(ownedRoot);
  const rel = relative(root, target);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) root = target;

  const chain: string[] = [];
  for (let d = target; ; d = dirname(d)) {
    chain.unshift(d);
    if (d === root || d === dirname(d)) break;
  }

  // Above the owned root: as anything else makes it.
  mkdirSync(dirname(chain[0]), { recursive: true });
  for (const d of chain) {
    const existing = lstatSync(d, { throwIfNoEntry: false });
    if (existing === undefined) {
      try {
        mkdirSync(d, { mode: PRIVATE_DIR_MODE });
        continue;
      } catch (err) {
        // Made by someone else between the look and the mkdir: treat it as
        // one that existed.
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
    }
    tightenPrivate(d, 'dir', opts);
  }
}

/** Thrown instead of writing to something that is not a regular file. */
export class NotARegularFileError extends Error {
  constructor(readonly path: string) {
    super(`Refusing to write ${path}: it is not a regular file`);
    this.name = 'NotARegularFileError';
  }
}

/**
 * Open `filePath` with `flags` and write `data`, creating the file with
 * `createMode` and — when `tightenExisting` and the file was already there —
 * tightening it first. Never follows a symlink where O_NOFOLLOW exists, and
 * never writes to anything but a regular file.
 *
 * The open is O_NONBLOCK and the descriptor is looked at before anything is
 * written: opening a FIFO for writing blocks until somebody reads it, so a
 * FIFO named `~/.codeep/history/x.json` would hang Codeep for good, and a
 * device or a directory is not a file to put a conversation in. With
 * O_NONBLOCK a FIFO nobody reads fails at once (ENXIO), and one somebody reads
 * (or a device) opens and is refused by the check, without writing a byte.
 * The flag changes nothing for a regular file.
 */
export function writeThroughDescriptor(
  filePath: string,
  data: string | Uint8Array,
  flags: number,
  createMode: number,
  tightenExisting: boolean,
  opts: PrivateOptions = {},
): void {
  const existed = tightenExisting && lstatSync(filePath, { throwIfNoEntry: false }) !== undefined;
  const fd = openSync(filePath, flags | NOFOLLOW | NONBLOCK, createMode);
  try {
    if (!fstatSync(fd).isFile()) throw new NotARegularFileError(filePath);
    if (existed) tightenDescriptor(fd, opts);
    writeFileSync(fd, data);
  } finally {
    closeSync(fd);
  }
}

const WRITE_FLAGS = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC;
const APPEND_FLAGS = constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND;

/** Write (replace) an owner-only file. The directory must exist. */
export function writePrivateFile(filePath: string, data: string | Uint8Array, opts: PrivateOptions = {}): void {
  writeThroughDescriptor(filePath, data, WRITE_FLAGS, PRIVATE_FILE_MODE, true, opts);
}

/** Append to an owner-only file. The directory must exist. */
export function appendPrivateFile(filePath: string, data: string | Uint8Array, opts: PrivateOptions = {}): void {
  writeThroughDescriptor(filePath, data, APPEND_FLAGS, PRIVATE_FILE_MODE, true, opts);
}

// ─── ~/.codeep ───────────────────────────────────────────────────────────────

/** `~/.codeep`, resolved on every call so a test's HOME is the one used. */
export function codeepHomeDir(): string {
  return join(homedir(), '.codeep');
}

/** A directory under `~/.codeep`, with `~/.codeep` and everything down to it owner-only. */
export function ensureHomePrivateDir(dir: string): void {
  ensurePrivateDir(dir, codeepHomeDir());
}

/** Write (replace) a file under `~/.codeep`, making its directories owner-only first. */
export function writeHomePrivateFile(filePath: string, data: string | Uint8Array): void {
  ensureHomePrivateDir(dirname(filePath));
  writePrivateFile(filePath, data);
}
