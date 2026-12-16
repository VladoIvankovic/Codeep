/**
 * Guards for files Codeep writes inside a project.
 *
 * A project's `.codeep/` directory usually arrives with a cloned repo, so the
 * repo decides what its entries are. writeFileSync and mkdirSync follow
 * symlinks: a committed `.codeep/progress.md -> ~/.zshrc`, or a symlinked
 * `.codeep/` itself, would have Codeep overwrite, append to or delete files the
 * user never pointed it at.
 */

import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, type Stats,
} from 'fs';
import { isUtf8 } from 'node:buffer';
import { StringDecoder } from 'string_decoder';
import { dirname, join, relative, resolve, isAbsolute, sep } from 'path';
import { PRIVATE_FILE_MODE, ensurePrivateDir, writeThroughDescriptor } from './privateFiles';

/**
 * Why a project path was refused: the kinds of `ProjectDirBlocker`, plus
 * 'not-a-file' for a write target that exists and is a directory, a FIFO or a
 * device. 'symlink' is the default and the original reason.
 */
export type UnsafePathKind = ProjectDirBlocker['kind'] | 'not-a-file';

const UNSAFE_REASON: Record<UnsafePathKind, string> = {
  symlink: 'it is a symlink or lies under one',
  'not-a-directory': 'a file is in the way where a directory is needed',
  'not-a-file': 'it is not a regular file (a directory, FIFO or device)',
  unreadable: 'it cannot be looked at (no permission, a link loop or a name that is too long)',
  outside: 'it is outside the project',
};

export class UnsafeProjectPathError extends Error {
  constructor(readonly path: string, readonly kind: UnsafePathKind = 'symlink') {
    super(`Refusing to write ${path}: ${UNSAFE_REASON[kind]}`);
    this.name = 'UnsafeProjectPathError';
  }
}

/** True if `target` lies strictly inside `root` by name. */
function insideByName(root: string, target: string): boolean {
  const rel = relative(root, target);
  return !!rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** What stands in the way of using a directory path inside a project. */
export interface ProjectDirBlocker {
  /** The first entry, from the root down, that is not a real directory. */
  path: string;
  /**
   * 'symlink' (a link, wherever it points), 'not-a-directory' (a regular file
   * or something else in the way: a repo whose `.codeep` is a file),
   * 'unreadable' (lstat itself failed: no permission, a loop, a name too long),
   * 'outside' (the path does not lie inside the root).
   */
  kind: 'symlink' | 'not-a-directory' | 'unreadable' | 'outside';
}

/**
 * Why `dirPath` is not a real directory tree under `projectRoot`, or null when
 * it is (or when what is missing of it can simply be created). Walks from the
 * root down, so the first thing in the way is the one reported, and an lstat
 * can only fail on an entry whose parents have all been seen to be
 * directories. Never throws: a failing lstat is a blocker, not an exception.
 *
 * The root itself may be a symlink; the user chose to open it.
 */
export function projectDirBlocker(projectRoot: string, dirPath: string): ProjectDirBlocker | null {
  const root = resolve(projectRoot);
  const dir = resolve(dirPath);
  if (!insideByName(root, dir)) return { path: dir, kind: 'outside' };
  let current = root;
  for (const part of relative(root, dir).split(sep)) {
    current = join(current, part);
    let st: Stats | undefined;
    try {
      st = lstatSync(current, { throwIfNoEntry: false });
    } catch {
      // ENOTDIR (the root itself is a file), EACCES, ELOOP, ENAMETOOLONG ...
      return { path: current, kind: 'unreadable' };
    }
    if (!st) return null; // nothing below a missing entry exists; mkdirSync makes real directories
    if (st.isSymbolicLink()) return { path: current, kind: 'symlink' };
    if (!st.isDirectory()) return { path: current, kind: 'not-a-directory' };
  }
  return null;
}

/**
 * True when `dirPath` is a real directory tree under `projectRoot`: it lies
 * inside the root by name, and every part of it that exists — itself
 * included — is a directory, not a symlink to one and not a file. Missing
 * parts are fine: mkdirSync creates real directories. Never throws; a path
 * lstat cannot look at is not safe (`projectDirBlocker` says why).
 *
 * The root itself may be a symlink; the user chose to open it.
 */
export function isSafeProjectDir(projectRoot: string, dirPath: string): boolean {
  return projectDirBlocker(projectRoot, dirPath) === null;
}

/**
 * True when writing `filePath` lands exactly where the path says: the file
 * lies inside `projectRoot`, no existing directory between the root and the
 * file is a symlink, and the file itself — if it exists — is a regular file,
 * not a symlink.
 */
export function isSafeProjectWriteTarget(projectRoot: string, filePath: string): boolean {
  const root = resolve(projectRoot);
  const target = resolve(filePath);
  if (!insideByName(root, target)) return false;
  let final: Stats | undefined;
  try {
    final = lstatSync(target, { throwIfNoEntry: false });
  } catch {
    return false; // ENOTDIR: a directory above the target is a regular file
  }
  if (final && !final.isFile()) return false; // symlinks, directories, devices, FIFOs
  const dir = dirname(target);
  return dir === root || isSafeProjectDir(root, dir);
}

/** The refusal for a directory path that `isSafeProjectDir` rejected, worded by what is really in the way. */
function unsafeDirError(projectRoot: string, dirPath: string): UnsafeProjectPathError {
  const blocker = projectDirBlocker(projectRoot, dirPath);
  return blocker ? new UnsafeProjectPathError(blocker.path, blocker.kind) : new UnsafeProjectPathError(dirPath);
}

/** The refusal for a file path that `isSafeProjectWriteTarget` rejected, worded by what is really in the way. */
function unsafeTargetError(projectRoot: string, filePath: string): UnsafeProjectPathError {
  const root = resolve(projectRoot);
  const target = resolve(filePath);
  if (!insideByName(root, target)) return new UnsafeProjectPathError(filePath, 'outside');
  let st: Stats | undefined;
  try {
    st = lstatSync(target, { throwIfNoEntry: false });
  } catch {
    return new UnsafeProjectPathError(filePath, 'unreadable');
  }
  if (st?.isSymbolicLink()) return new UnsafeProjectPathError(filePath, 'symlink');
  if (st && !st.isFile()) return new UnsafeProjectPathError(filePath, 'not-a-file');
  return unsafeDirError(root, dirname(target)); // the file itself is fine: it was a directory above it
}

/** Create `dirPath` under `projectRoot`, refusing a path through a symlink. */
export function ensureProjectDir(projectRoot: string, dirPath: string): void {
  if (!isSafeProjectDir(projectRoot, dirPath)) throw unsafeDirError(projectRoot, dirPath);
  mkdirSync(dirPath, { recursive: true });
}

// O_NOFOLLOW makes the open itself fail on a symlinked last component, so
// nothing can swap one in between the check and the write. Windows has no
// such flag; there the lstat check in isSafeProjectWriteTarget is what holds.
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const NONBLOCK = constants.O_NONBLOCK ?? 0;
const WRITE_FLAGS = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | NOFOLLOW;
const APPEND_FLAGS = constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | NOFOLLOW;

/**
 * Who may read what Codeep writes into a project.
 *
 *   - 'shared'  (default): files the user means to commit — intelligence.json,
 *     skills, the MCP configuration. Made the way any tool makes a file (0644
 *     under the usual umask).
 *   - 'private': prompts, conversations, logs, checkpoints, the audit log. The
 *     file is 0600 and the directory it lives in 0700 (see privateFiles.ts),
 *     except when that directory is the project root or `.codeep/` itself —
 *     a container of shared files, which stays as it is.
 */
export type FileAccess = 'shared' | 'private';

/** Whether a private file in `dir` gets a private directory of its own. */
function isPrivateContainer(root: string, dir: string): boolean {
  return dir !== root && dir !== join(root, '.codeep');
}

function checkedTarget(projectRoot: string, filePath: string, access: FileAccess): void {
  const root = resolve(projectRoot);
  const dir = dirname(resolve(filePath));
  if (access === 'private' && isPrivateContainer(root, dir)) {
    // The leaf is made (or tightened) below, with the private mode; only what
    // lies above it is made the ordinary way.
    if (!isSafeProjectDir(root, dir)) throw unsafeDirError(root, dir);
    if (dirname(dir) !== root) ensureProjectDir(root, dirname(dir));
    ensurePrivateDir(dir);
  } else if (dir !== root) {
    ensureProjectDir(root, dir);
  }
  if (!isSafeProjectWriteTarget(root, filePath)) throw unsafeTargetError(root, filePath);
}

function writeThroughFd(filePath: string, data: string, flags: number, access: FileAccess): void {
  if (access === 'private') {
    writeThroughDescriptor(filePath, data, flags, PRIVATE_FILE_MODE, true);
  } else {
    writeThroughDescriptor(filePath, data, flags, 0o644, false);
  }
}

/** Write a file under `projectRoot`, creating its directory, never through a symlink. */
export function writeProjectFile(projectRoot: string, filePath: string, data: string, access: FileAccess = 'shared'): void {
  checkedTarget(projectRoot, filePath, access);
  writeThroughFd(filePath, data, WRITE_FLAGS, access);
}

/** Append to a file under `projectRoot`, creating its directory, never through a symlink. */
export function appendProjectFile(projectRoot: string, filePath: string, data: string, access: FileAccess = 'shared'): void {
  checkedTarget(projectRoot, filePath, access);
  writeThroughFd(filePath, data, APPEND_FLAGS, access);
}

/**
 * writeFileSync that refuses a symlink as the file itself. For files whose
 * directory was already checked (or is the user's own), where only the last
 * component can still be a link.
 */
export function writeFileNoFollow(filePath: string, data: string, access: FileAccess = 'shared'): void {
  const st = lstatSync(filePath, { throwIfNoEntry: false });
  if (st && !st.isFile()) throw new UnsafeProjectPathError(filePath, st.isSymbolicLink() ? 'symlink' : 'not-a-file');
  writeThroughFd(filePath, data, WRITE_FLAGS, access);
}

// ─── Reading what the repository controls ────────────────────────────────────

/** The ceiling when a caller names none: far above any config file. */
export const DEFAULT_MAX_PROJECT_FILE_BYTES = 1024 * 1024;

export interface ProjectFileRead {
  text: string;
  /** True when the file was longer than `maxBytes` and only the start is in `text`. */
  truncated: boolean;
}

export interface ReadProjectFileOptions {
  /** Skip malformed text instead of decoding it with replacement characters. */
  requireUtf8?: boolean;
  /** Longest file taken. Default 1 MiB. */
  maxBytes?: number;
  /** A longer file is cut at `maxBytes` instead of refused. Default: refused. */
  truncate?: boolean;
}

/**
 * Whether `target` is a regular file inside `root` that is reached without
 * passing through a symlink: every directory from the root down is a real
 * directory, and so is the file — a link is a link even when it points inside
 * the project. The root itself may be a link; the user chose to open it.
 * Returns the file's lstat on success.
 */
function plainFileInside(root: string, target: string): Stats | null {
  if (!insideByName(root, target)) return null;
  const dir = dirname(target);
  if (dir !== root && !isSafeProjectDir(root, dir)) return null;
  const st = lstatSync(target, { throwIfNoEntry: false });
  if (!st || !st.isFile()) return null;
  return st;
}

/**
 * Whether `filePath` is a regular file in the project reached without a
 * symlink (the same rule as `readProjectFile`, without reading anything). Use
 * it to decide whether a file the repository supplies may be run (a hook
 * script) or READ into the system prompt (smart context's implicit files).
 * Never throws; any error counts as "not a plain file".
 */
export function isPlainProjectFile(projectRoot: string, filePath: string): boolean {
  try {
    return plainFileInside(resolve(projectRoot), resolve(filePath)) !== null;
  } catch {
    return false;
  }
}

/**
 * Whether `target` exists in the project as the thing itself, with the same
 * rule as `readProjectFile`: a symlink is not "there", whether it is the entry
 * or something above it, and whether it points outside the project or into it.
 * The question for tests that only ask "does this project have a Dockerfile /
 * a requirements.txt / a tests directory?" and read nothing: `existsSync`
 * follows links, so a committed `requirements.txt -> ~/.aws/credentials` would
 * make the project a Python project, and the file a `/scan` then reads. The
 * answer is true for a regular file and for a real directory (a FIFO or a
 * device is "there" as well; it is the reading that refuses those). The root
 * itself may be a link; the user chose to open it. Never throws.
 */
export function projectEntryExists(projectRoot: string, target: string): boolean {
  try {
    const root = resolve(projectRoot);
    const path = resolve(target);
    if (!insideByName(root, path)) return false;
    const dir = dirname(path);
    if (dir !== root && !isSafeProjectDir(root, dir)) return false;
    const st = lstatSync(path, { throwIfNoEntry: false });
    return st !== undefined && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * The text of a file that comes from the repository (`.codeep/**`, CODEEP.md,
 * AGENTS.md, ...), or null.
 *
 * One rule for all of them: NO SYMLINKS, not to somewhere outside the project
 * and not to somewhere inside it either. A committed `.codeep/intelligence.json
 * -> ~/.aws/credentials` would have the target's text sent to the provider as
 * project context, and a link to `/dev/zero` or a FIFO would hang the run. So
 * the file must be a regular file, every directory above it a real directory
 * (a symlinked `.codeep` or `.codeep/agents` is refused as a whole), it is
 * opened with O_NOFOLLOW and looked at again through the open descriptor so
 * nothing can be swapped in between the look and the read, and it is read up
 * to a size limit. Never throws: a missing, unreadable or refused file is null.
 */
export function readProjectFile(projectRoot: string, filePath: string, opts: ReadProjectFileOptions = {}): ProjectFileRead | null {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_PROJECT_FILE_BYTES;
  try {
    const root = resolve(projectRoot);
    const target = resolve(filePath);
    const before = plainFileInside(root, target);
    if (!before) return null;

    const fd = openSync(target, constants.O_RDONLY | NOFOLLOW | NONBLOCK);
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.dev !== before.dev || st.ino !== before.ino) return null;
      // Read one byte past the limit, so a file that grew since the lstat is
      // caught as well as one that was long to begin with.
      const chunks: Buffer[] = [];
      let total = 0;
      while (total <= maxBytes) {
        const buf = Buffer.alloc(Math.min(64 * 1024, maxBytes + 1 - total));
        const n = readSync(fd, buf, 0, buf.length, null);
        if (n === 0) break;
        chunks.push(n === buf.length ? buf : buf.subarray(0, n));
        total += n;
      }
      const all = Buffer.concat(chunks);
      if (all.length > maxBytes) {
        if (!opts.truncate) return null;
        // StringDecoder holds back a multi-byte character split by the cut.
        return { text: new StringDecoder('utf8').write(all.subarray(0, maxBytes)), truncated: true };
      }
      if (opts.requireUtf8 && !isUtf8(all)) return null;
      return { text: all.toString('utf8'), truncated: false };
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

/**
 * The names in a directory that comes from the repository, or [] when it is
 * missing, is not a directory, or is — or lies under — a symlink. The entries
 * are only names: each is still read with `readProjectFile`, which refuses a
 * link among them.
 */
export function listProjectDir(projectRoot: string, dirPath: string): string[] {
  try {
    const root = resolve(projectRoot);
    const dir = resolve(dirPath);
    if (dir !== root && !isSafeProjectDir(root, dir)) return [];
    const st = lstatSync(dir, { throwIfNoEntry: false });
    if (!st || !st.isDirectory()) return [];
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * A notice for a project whose `.codeep/` (or its sessions directory) is a
 * symlink, or null. Codeep does not write through it, so without this the
 * user would find their sessions, notes and logs silently not saved there.
 */
export function symlinkedCodeepNotice(projectRoot: string): string | null {
  // Called at start-up. A repository whose `.codeep` is a regular file makes
  // the lstat of `.codeep/sessions` fail with ENOTDIR; that is not a symlink
  // and not worth a crash, so a failed lookup is "no notice".
  const look = (path: string): Stats | undefined => {
    try { return lstatSync(path, { throwIfNoEntry: false }); } catch { return undefined; }
  };
  const codeep = look(join(projectRoot, '.codeep'));
  if (codeep?.isSymbolicLink()) {
    return '.codeep in this project is a symlink, so Codeep does not use it: it writes nothing into it (sessions are saved in ~/.codeep/sessions, and project notes, the progress log and the audit log are not written) and reads nothing from it (its agents, skills, rules, MCP configuration, hooks and checkpoints are ignored).';
  }
  const sessions = look(join(projectRoot, '.codeep', 'sessions'));
  if (sessions?.isSymbolicLink()) {
    return '.codeep/sessions in this project is a symlink, so sessions are saved in ~/.codeep/sessions instead.';
  }
  return null;
}

/**
 * True when `filePath` exists and, with symlinks resolved, lies outside the
 * (resolved) project root — a committed `CODEEP.md -> ~/.aws/credentials`.
 * A path that does not resolve is not judged here; reading it fails on its own.
 */
export function leadsOutsideProject(filePath: string, projectRoot: string): boolean {
  let real: string;
  let realRoot: string;
  try {
    real = realpathSync(filePath);
    realRoot = realpathSync(projectRoot);
  } catch {
    return false;
  }
  const rel = relative(realRoot, real);
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}
