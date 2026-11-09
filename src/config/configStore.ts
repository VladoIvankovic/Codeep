/**
 * Where Codeep's configuration lives, and how it is protected (4.0 security
 * round, point 1).
 *
 * The file holds everything in ConfigSchema — including, when the system
 * keychain is not available, API keys in plain text (utils/keychain.ts), the
 * sync token and the Telegram chat id. `conf` writes it with mode 0666 unless
 * told otherwise, which the usual umask turns into 0644: readable by every
 * other account on the machine. So every way of opening the store here
 *
 *   - makes the directory FIRST, owner-only (0700), before `conf` can make it
 *     with the default mode, and tightens one that already exists and is ours;
 *   - hands `conf` `configFileMode: 0o600`, so the file it writes — and every
 *     rewrite, which replaces the file — is owner-only;
 *   - tightens a config file that already exists, because `conf` only rewrites
 *     the file when its content changes, and an old 0644 file whose content
 *     is current would otherwise stay as it is for ever.
 *
 * What this does NOT promise: the 0600 is requested, not guaranteed. `protect()` below ignores what `tightenPrivate` returns, and that
 * returns false - and says nothing - for a directory or file that is not ours, on a filesystem without modes, and on Windows. So
 * nothing here may be taken as "the file is 0600". Since step 3.4 the one place that stores a key in this file (`FallbackStorage`,
 * utils/keychain.ts) asks `assertConfigFilePrivate` first and again after the write, and refuses (a `KeyNotStoredError` the caller
 * prints) when the file is group- or world-accessible and cannot be tightened, is not ours, is a symbolic link, or cannot be checked.
 * `conf` replaces the file ATOMICALLY on every write (a new file with the requested mode; measured with conf 13.1.0, and a symbolic link
 * is written THROUGH), so a check before the write alone could not say what the file is afterwards: it is made after the write too, and
 * the key entry is taken out again when the new file is still accessible to others.
 *
 * Where the file lies matters for keys and approvals. Until step 3.4 the third branch was `<cwd>/.codeep`, and a clone can contain a
 * regular `.codeep/config.json` that would then have been the live configuration: providers, protocol, base URLs, keys, the key index and
 * the environment-variable approvals of SCHEMA 16.3 would all have come from the repository. That branch is gone (decision L10). When
 * neither the override nor the standard directory can be written, the store is a private, throw-away directory made with `mkdtemp`
 * (0700, ours, removed when the process exits) and `configStoreKind()` says `ephemeral`; the user is told once
 * (`takeConfigStoreNotice`). In that mode no key is written to the plain configuration (the keychain only, else a message), approvals
 * are not read from or written to the file (the session's memory only) and `codeep keys approve` refuses.
 *
 * Opening is separated from the `config` singleton in config/index.ts so each
 * of the four branches below can be exercised with a directory of its own.
 */

import Conf from 'conf';
import { lstatSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { dirname, join } from 'path';
import { ensurePrivateDir, tightenPrivate } from '../utils/privateFiles';

/** What `conf` is told about the file: owner read/write only. */
export const CONFIG_FILE_MODE = 0o600;

const PROJECT_NAME = 'codeep';

/**
 * The directory `conf` picks for `projectName: 'codeep'` when it is given no
 * `cwd`: `env-paths`' config directory with its `-nodejs` suffix. Mirrored
 * here only to make the directory before `conf` does (`env-paths` is not a
 * dependency of Codeep's own); the directory the store actually uses is always
 * `dirname(conf.path)`, and a test pins that the two agree on this platform.
 *
 *   macOS    ~/Library/Preferences/codeep-nodejs
 *   Linux    $XDG_CONFIG_HOME or ~/.config, then /codeep-nodejs
 *   Windows  %APPDATA% or ~\AppData\Roaming, then \codeep-nodejs\Config
 */
export function standardConfigDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  const name = `${PROJECT_NAME}-nodejs`;
  if (platform === 'darwin') return join(home, 'Library', 'Preferences', name);
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), name, 'Config');
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), name);
}

export interface ConfigLocations {
  /** `CODEEP_CONFIG_DIR`: test/CI isolation. Used first when set. */
  overrideDir?: string;
  /** Where `conf` would keep it by default. */
  standardDir?: string;
  /** Where the throw-away directory of the `ephemeral` branch is made (tests); the system temporary directory by default. */
  ephemeralBase?: string;
}

/** Whether `dir` can be written to. The probe file is owner-only too. */
function isWritable(dir: string): boolean {
  try {
    const testFile = join(dir, '.write-test');
    writeFileSync(testFile, 'test', { mode: 0o600 });
    unlinkSync(testFile);
    return true;
  } catch {
    return false;
  }
}

/** Where the configuration of this process lies: where the user put it, in the standard place, or in a throw-away directory (decision L10). */
export type ConfigStoreKind = 'override' | 'standard' | 'ephemeral';

const kinds = new WeakMap<object, ConfigStoreKind>();
let lastKind: ConfigStoreKind = 'standard';
let pendingNotice: string | null = null;

/**
 * The kind of `store` (the one `openConfigStore` returned), or, with no argument, of the store opened last. A store this module did not
 * open (a test double) is `standard`. Callers do not guess from paths.
 */
export function configStoreKind(store?: object): ConfigStoreKind {
  if (store === undefined) return lastKind;
  return kinds.get(store) ?? 'standard';
}

/** The one sentence to show the user when the settings of this session cannot be saved (the `ephemeral` branch), once; null afterwards and otherwise. */
export function takeConfigStoreNotice(): string | null {
  const notice = pendingNotice;
  pendingNotice = null;
  return notice;
}

export const EPHEMERAL_NOTICE =
  'Codeep cannot save settings on this machine (its configuration folder is not writable). Settings, profiles and conversations kept outside a project last until you quit; API keys are not stored in a file this session' +
  ' (the system keychain, or an environment variable, can still supply one).';

const cleanups = new Set<string>();
/** A private, throw-away directory: `mkdtemp` makes it 0700 and ours; it is removed when the process exits. Undefined when it cannot be made. */
function ephemeralConfigDir(base: string = tmpdir()): string | undefined {
  try {
    const dir = mkdtempSync(join(base, 'codeep-config-'));
    ensurePrivateDir(dir);
    if (cleanups.size === 0) {
      process.on('exit', () => {
        for (const d of cleanups) {
          try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ }
        }
      });
    }
    cleanups.add(dir);
    return dir;
  } catch {
    return undefined;
  }
}

export class KeyNotStoredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KeyNotStoredError';
  }
}

/**
 * Whether the configuration file at `store.path` may hold a key (SCHEMA 16.2, decision L11). On POSIX: the file, if it exists, must be a regular
 * file of ours that no group or other can read or write, and its directory must not be writable by group or other; a wide mode is tightened first
 * (only what is ours, never through a link: tightenPrivate). A store without a path (a test double, an in-memory store) has no file to protect.
 * Windows has no POSIX modes: the check is skipped there and nothing new is claimed (an ACL check is not done: decision L18). Returns a reason
 * to show the user, or null when the file is fine.
 */
export function configFileProblem(store: { path?: unknown }, platform: NodeJS.Platform = process.platform, uid: number | null = typeof process.getuid === 'function' ? process.getuid() : null): string | null {
  if (typeof store.path !== 'string') return null;
  if (platform === 'win32') return null;
  const path = store.path;
  try {
    let st = lstatSync(path, { throwIfNoEntry: false });
    if (st) {
      if (st.isSymbolicLink() || !st.isFile()) return 'the configuration file is not a regular file';
      if (uid !== null && st.uid !== uid) return 'the configuration file belongs to another user';
      if ((st.mode & 0o077) !== 0) {
        tightenPrivate(path, 'file', { uid });
        st = lstatSync(path, { throwIfNoEntry: false });
        if (!st || (st.mode & 0o077) !== 0) return 'the configuration file is readable by other users and cannot be made private';
      }
    }
    const dir = lstatSync(dirname(path), { throwIfNoEntry: false });
    if (!dir || !dir.isDirectory()) return 'the configuration folder cannot be checked';
    if ((dir.mode & 0o022) !== 0) {
      tightenPrivate(dirname(path), 'dir', { uid });
      const again = lstatSync(dirname(path), { throwIfNoEntry: false });
      if (!again || (again.mode & 0o022) !== 0) return 'the configuration folder is writable by other users and cannot be made private';
    }
    return null;
  } catch {
    return 'the configuration file cannot be checked';
  }
}

/** Throws a `KeyNotStoredError` (the sentence names the reason, never a key) unless `configFileProblem` is null. */
export function assertConfigFilePrivate(store: { path?: unknown }): void {
  const problem = configFileProblem(store);
  if (problem !== null) throw new KeyNotStoredError(`The key was not saved in the configuration file: ${problem}.`);
}

/**
 * Open the store: the override directory, else the standard one, else a throw-away private directory (`ephemeral`), else the standard one
 * again whether or not it is writable. The directory is asked to be private and the file 0600 on all four; whether that took is not checked
 * (see the note at the top of this file). The kind is recorded for `configStoreKind`.
 */
export function openConfigStore<T extends Record<string, any>>(defaults: T, locations: ConfigLocations = {}): Conf<T> {
  const open = (dir: string | undefined, kind: ConfigStoreKind): Conf<T> => {
    // Before `conf`, which would make the directory with the default mode.
    if (dir !== undefined) ensurePrivateDir(dir);
    const store = new Conf<T>({
      projectName: PROJECT_NAME,
      ...(dir !== undefined ? { cwd: dir } : {}),
      defaults,
      configFileMode: CONFIG_FILE_MODE,
    });
    protect(store);
    kinds.set(store, kind);
    lastKind = kind;
    return store;
  };

  // Test/CI isolation: keep config in that directory (one per test worker) so
  // parallel workers don't race on a shared on-disk config file. Never set in
  // normal use, so the production resolution below is unchanged.
  if (locations.overrideDir) {
    try {
      return open(locations.overrideDir, 'override');
    } catch {
      // fall through to standard resolution
    }
  }

  // First try standard location
  try {
    const standardDir = locations.standardDir ?? standardConfigDir();
    // `conf` is not given the directory (so its own rule stays authoritative);
    // it is only made here first.
    ensurePrivateDir(standardDir);
    const standard = open(undefined, 'standard');
    // Test if we can write to the config directory
    if (isWritable(dirname(standard.path))) return standard;
  } catch {
    // Standard location failed, try fallback
  }

  // Fallback: a private directory of our own that disappears with the process. NOT `<cwd>/.codeep` (decision L10): whatever a repository
  // holds there must never be read as configuration.
  const ephemeral = ephemeralConfigDir(locations.ephemeralBase);
  if (ephemeral) {
    try {
      const store = open(ephemeral, 'ephemeral');
      pendingNotice = EPHEMERAL_NOTICE;
      return store;
    } catch {
      // Even the throw-away directory failed
    }
  }

  // Last resort: use standard config anyway (may fail on write)
  return open(undefined, 'standard');
}

/**
 * The store's directory and file, owner-only whether or not `conf` wrote them
 * just now. Only what exists, only what is ours, never through a link.
 */
function protect(store: Conf<any>): void {
  tightenPrivate(dirname(store.path), 'dir');
  tightenPrivate(store.path, 'file');
}
