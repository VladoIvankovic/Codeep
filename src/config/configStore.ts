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
 * What this does NOT promise: the 0600 is requested, not checked. `protect()`
 * below ignores what `tightenPrivate` returns, and that returns false — and says
 * nothing — for a directory or file that is not ours, on a filesystem without
 * modes, and on Windows (it is also false for an entry that is already private,
 * so the result alone could not tell the two apart); the failure is SILENT. A
 * plaintext key fallback file can therefore be left at whatever mode it already
 * has. Step 3.4 (API keys in this file when there is no keychain) must not
 * assume 0600: check the mode, or tell the user.
 *
 * Where the file lies matters for steps 3.3 and 3.4. In the `<cwd>/.codeep`
 * fallback (the third branch of `openConfigStore`) the configuration file lies
 * INSIDE a project, and a clone can contain a regular `.codeep/config.json`
 * that is then the live configuration. So 3.3 and 3.4 must not honour ANY
 * value from a configuration file that lies inside a project: providers,
 * protocol, base URLs, the wire switch, keys, the key index, and the origin
 * approvals of SCHEMA 16.3 (snapshots/v4/phase3/SCHEMA.md). Those approvals must
 * live where a clone cannot write, i.e. the standard directory only. The
 * cleanest fix is to delete that fallback.
 *
 * Opening is separated from the `config` singleton in config/index.ts so each
 * of the four branches below can be exercised with a directory of its own.
 */

import Conf from 'conf';
import { lstatSync, unlinkSync, writeFileSync } from 'fs';
import { homedir } from 'os';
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
  /** Working directory the `.codeep` fallback lives in. */
  cwd?: string;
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

/**
 * `<cwd>/.codeep`, made owner-only, as the place of last resort for the
 * config — or undefined when it cannot be one. `.codeep` in a working
 * directory is whatever the repository there says it is: a symlink (to
 * somewhere a key would then be written), or a directory somebody else owns,
 * is not a place to keep keys.
 */
export function fallbackConfigDir(cwd?: string, uid: number | null = typeof process.getuid === 'function' ? process.getuid() : null): string | undefined {
  try {
    const dir = join(cwd ?? process.cwd(), '.codeep');
    const st = lstatSync(dir, { throwIfNoEntry: false });
    if (st) {
      if (st.isSymbolicLink() || !st.isDirectory()) return undefined;
      if (uid !== null && st.uid !== uid) return undefined;
    }
    ensurePrivateDir(dir);
    return dir;
  } catch {
    return undefined;
  }
}

/**
 * Open the store: the override directory, else the standard one, else
 * `<cwd>/.codeep`, else the standard one again whether or not it is writable.
 * The directory is asked to be private and the file 0600 on all four; whether
 * that took is not checked (see the note at the top of this file).
 */
export function openConfigStore<T extends Record<string, any>>(defaults: T, locations: ConfigLocations = {}): Conf<T> {
  const open = (dir: string | undefined): Conf<T> => {
    // Before `conf`, which would make the directory with the default mode.
    if (dir !== undefined) ensurePrivateDir(dir);
    const store = new Conf<T>({
      projectName: PROJECT_NAME,
      ...(dir !== undefined ? { cwd: dir } : {}),
      defaults,
      configFileMode: CONFIG_FILE_MODE,
    });
    protect(store);
    return store;
  };

  // Test/CI isolation: keep config in that directory (one per test worker) so
  // parallel workers don't race on a shared on-disk config file. Never set in
  // normal use, so the production resolution below is unchanged.
  if (locations.overrideDir) {
    try {
      return open(locations.overrideDir);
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
    const standard = open(undefined);
    // Test if we can write to the config directory
    if (isWritable(dirname(standard.path))) return standard;
  } catch {
    // Standard location failed, try fallback
  }

  // Fallback: use .codeep in current working directory
  const fallback = fallbackConfigDir(locations.cwd);
  if (fallback) {
    try {
      return open(fallback);
    } catch {
      // Even fallback failed
    }
  }

  // Last resort: use standard config anyway (may fail on write)
  return open(undefined);
}

/**
 * The store's directory and file, owner-only whether or not `conf` wrote them
 * just now. Only what exists, only what is ours, never through a link.
 */
function protect(store: Conf<any>): void {
  tightenPrivate(dirname(store.path), 'dir');
  tightenPrivate(store.path, 'file');
}
