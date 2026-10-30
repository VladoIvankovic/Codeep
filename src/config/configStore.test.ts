/**
 * The configuration file and its directory are owner-only (4.0 security round,
 * point 1): all three ways of opening the store — CODEEP_CONFIG_DIR, the
 * standard location, `.codeep` in the working directory — and the tightening of
 * a config an earlier version left at 0644.
 *
 * The standard location is decided by `env-paths` from the HOME that was current
 * when it was first loaded, which a test cannot change in a running worker; that
 * branch (and the check that `standardConfigDir` agrees with `conf`) runs in a
 * child process with a HOME of its own.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CONFIG_FILE_MODE, fallbackConfigDir, openConfigStore, standardConfigDir } from './configStore';

const mode = (path: string) => statSync(path).mode & 0o777;
const DEFAULTS = { greeting: 'hello', count: 0 };

describe.skipIf(process.platform === 'win32')('the configuration store', () => {
  let base: string;
  let savedUmask: number;

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-confstore-')));
    savedUmask = process.umask(0o022);
  });
  afterEach(() => {
    process.umask(savedUmask);
    rmSync(base, { recursive: true, force: true });
  });

  it('asks conf for 0600', () => {
    expect(CONFIG_FILE_MODE).toBe(0o600);
  });

  describe('CODEEP_CONFIG_DIR', () => {
    for (const umask of [0o022, 0o077, 0o002]) {
      it(`makes the directory 0700 and keeps the file 0600 through rewrites, under umask ${umask.toString(8).padStart(3, '0')}`, () => {
        process.umask(umask);
        const dir = join(base, 'above', 'cfg');
        const store = openConfigStore({ ...DEFAULTS }, { overrideDir: dir });
        expect(store.path).toBe(join(dir, 'config.json'));
        expect(mode(dir)).toBe(0o700);
        expect(mode(store.path)).toBe(0o600);
        // conf replaces the file on every set: the new one is 0600 because it is
        // told to, not because the old one was.
        store.set('count', 7);
        store.set('greeting', 'hi');
        process.umask(0o022);
        expect(mode(store.path)).toBe(0o600);
        expect(JSON.parse(readFileSync(store.path, 'utf8'))).toEqual({ greeting: 'hi', count: 7 });
        // What is above the directory is made as anything else makes it.
        expect(mode(join(base, 'above'))).toBe(0o777 & ~umask);
      });
    }

    it('tightens a config an earlier version left at 0644 in a 0755 directory, even when its content is current', () => {
      const dir = join(base, 'cfg');
      const first = openConfigStore({ ...DEFAULTS }, { overrideDir: dir });
      first.set('count', 3);
      chmodSync(dir, 0o755);
      chmodSync(first.path, 0o644);
      const inode = statSync(first.path).ino;

      // Same defaults, same content: conf finds nothing to write.
      const second = openConfigStore({ ...DEFAULTS }, { overrideDir: dir });

      expect(second.get('count')).toBe(3);
      expect(statSync(second.path).ino).toBe(inode); // not rewritten: tightened in place
      expect(mode(second.path)).toBe(0o600);
      expect(mode(dir)).toBe(0o700);
    });

    it('does not follow a config file that is a symlink when tightening', () => {
      const dir = join(base, 'cfg');
      const outside = join(base, 'outside.json');
      writeFileSync(outside, JSON.stringify({ ...DEFAULTS }));
      chmodSync(outside, 0o644);
      mkdirSync(dir);
      symlinkSync(outside, join(dir, 'config.json'));
      try { openConfigStore({ ...DEFAULTS }, { overrideDir: dir }); } catch { /* conf may refuse to write over it */ }
      expect(mode(outside)).toBe(0o644);
    });
  });

  describe('.codeep in the working directory (the fallback)', () => {
    // A standard location that cannot be made: a file where its parent should be.
    const unmakeable = () => {
      const blocker = join(base, 'a-file');
      writeFileSync(blocker, 'x');
      return join(blocker, 'config-dir');
    };

    it('is used when the standard location is not usable, with the directory 0700 and the file 0600', () => {
      const cwd = join(base, 'work');
      mkdirSync(cwd);
      const store = openConfigStore({ ...DEFAULTS }, { standardDir: unmakeable(), cwd });
      expect(store.path).toBe(join(cwd, '.codeep', 'config.json'));
      expect(mode(join(cwd, '.codeep'))).toBe(0o700);
      expect(mode(store.path)).toBe(0o600);
      store.set('count', 1);
      expect(mode(store.path)).toBe(0o600);
    });

    it('tightens a .codeep and a config of ours that are already there', () => {
      const cwd = join(base, 'work');
      mkdirSync(join(cwd, '.codeep'), { recursive: true });
      chmodSync(join(cwd, '.codeep'), 0o755);
      writeFileSync(join(cwd, '.codeep', 'config.json'), JSON.stringify({ ...DEFAULTS }));
      chmodSync(join(cwd, '.codeep', 'config.json'), 0o644);

      const store = openConfigStore({ ...DEFAULTS }, { standardDir: unmakeable(), cwd });

      expect(store.path).toBe(join(cwd, '.codeep', 'config.json'));
      expect(mode(join(cwd, '.codeep'))).toBe(0o700);
      expect(mode(store.path)).toBe(0o600);
    });

    it('is not used when .codeep is a symlink (a repository planted it): no key is written through it', () => {
      const cwd = join(base, 'work');
      const elsewhere = join(base, 'elsewhere');
      mkdirSync(cwd);
      mkdirSync(elsewhere);
      chmodSync(elsewhere, 0o755);
      symlinkSync(elsewhere, join(cwd, '.codeep'));

      expect(fallbackConfigDir(cwd)).toBeUndefined();
      // The last resort (the standard location, writable or not) takes over; whatever it does, nothing goes behind the link.
      const store = openConfigStore({ ...DEFAULTS }, { standardDir: unmakeable(), cwd });
      expect(store.path).not.toContain(elsewhere);
      expect(statSync(elsewhere).isDirectory()).toBe(true);
      expect(mode(elsewhere)).toBe(0o755);
      expect(() => statSync(join(elsewhere, 'config.json'))).toThrow();
    });

    it('is not used when .codeep is a directory somebody else owns (keys are not kept there)', () => {
      const cwd = join(base, 'work');
      mkdirSync(join(cwd, '.codeep'), { recursive: true });
      chmodSync(join(cwd, '.codeep'), 0o755);
      expect(fallbackConfigDir(cwd, (process.getuid?.() ?? 0) + 1)).toBeUndefined();
      expect(mode(join(cwd, '.codeep'))).toBe(0o755); // and it is left as it is
      expect(fallbackConfigDir(cwd, process.getuid?.() ?? null)).toBe(join(cwd, '.codeep')); // ours: used (and tightened)
      expect(mode(join(cwd, '.codeep'))).toBe(0o700);
    });

    it('is not used when .codeep is a file', () => {
      const cwd = join(base, 'work');
      mkdirSync(cwd);
      writeFileSync(join(cwd, '.codeep'), 'a file');
      expect(fallbackConfigDir(cwd)).toBeUndefined();
    });
  });
});

// ─── The standard location, in a process with a HOME of its own ──────────────

const here = dirname(fileURLToPath(import.meta.url));
/** tsx's loader, by absolute path: the child runs in a directory of its own, where `--import tsx` would not resolve. */
const TSX_LOADER = pathToFileURL(join(here, '..', '..', 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;

/** Run `openConfigStore` in a child with this HOME/XDG, and report what it did. */
function inChild(opts: { home: string; cwd: string; env?: Record<string, string> }): {
  path: string; standard: string; dirMode: number; fileMode: number; afterSetMode: number;
} {
  const code = `
    import { statSync } from 'node:fs';
    import { dirname } from 'node:path';
    const { openConfigStore, standardConfigDir } = await import(${JSON.stringify(join(here, 'configStore.ts'))});
    const store = openConfigStore({ a: 1 }, {});
    const dirMode = statSync(dirname(store.path)).mode & 0o777;
    const fileMode = statSync(store.path).mode & 0o777;
    store.set('a', 2);
    const afterSetMode = statSync(store.path).mode & 0o777;
    console.log(JSON.stringify({ path: store.path, standard: standardConfigDir(), dirMode, fileMode, afterSetMode }));
  `;
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: opts.home, ...opts.env };
  const out = execFileSync(process.execPath, ['--import', TSX_LOADER, '--input-type=module', '-e', code], {
    cwd: opts.cwd, env, encoding: 'utf8',
  });
  return JSON.parse(out.trim().split('\n').pop()!);
}

describe.skipIf(process.platform === 'win32')('the standard location (child process)', () => {
  let base: string;
  beforeEach(() => { base = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-confstd-'))); });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it('is the directory conf picks, made 0700 before conf can make it, with a 0600 file', () => {
    const home = join(base, 'home');
    const cwd = join(base, 'work');
    mkdirSync(home);
    mkdirSync(cwd);
    const r = inChild({ home, cwd });
    // The mirror of env-paths agrees with conf on this platform — the directory
    // that was protected is the directory conf uses.
    expect(dirname(r.path)).toBe(r.standard);
    expect(dirname(r.path).startsWith(home)).toBe(true);
    expect(r.dirMode).toBe(0o700);
    expect(r.fileMode).toBe(0o600);
    expect(r.afterSetMode).toBe(0o600);
  });

  it('follows XDG_CONFIG_HOME on Linux, and is still the directory conf picks', () => {
    if (process.platform === 'darwin') return; // macOS ignores XDG_*
    const home = join(base, 'home');
    const cwd = join(base, 'work');
    const xdg = join(base, 'xdg');
    mkdirSync(home);
    mkdirSync(cwd);
    const r = inChild({ home, cwd, env: { XDG_CONFIG_HOME: xdg } });
    expect(r.path).toBe(join(xdg, 'codeep-nodejs', 'config.json'));
    expect(dirname(r.path)).toBe(r.standard);
    expect(r.dirMode).toBe(0o700);
  });

  it('tightens an existing 0755 directory and 0644 file of an earlier version', () => {
    const home = join(base, 'home');
    const cwd = join(base, 'work');
    mkdirSync(home);
    mkdirSync(cwd);
    // First run creates it; then make it look like 3.x left it.
    const first = inChild({ home, cwd });
    chmodSync(dirname(first.path), 0o755);
    chmodSync(first.path, 0o644);
    const second = inChild({ home, cwd });
    expect(second.path).toBe(first.path);
    expect(second.dirMode).toBe(0o700);
    expect(second.fileMode).toBe(0o600);
  });

  it('falls back to .codeep in the working directory when the standard location cannot be made — 0700 and 0600', () => {
    const home = join(base, 'home');
    const cwd = join(base, 'work');
    mkdirSync(home);
    mkdirSync(cwd);
    // A file in the way of the first directory below HOME that the standard
    // location needs.
    const rel = standardConfigDir({}, process.platform, home).slice(home.length + 1).split('/')[0];
    writeFileSync(join(home, rel), 'a file');
    const r = inChild({ home, cwd });
    expect(r.path).toBe(join(cwd, '.codeep', 'config.json'));
    expect(r.dirMode).toBe(0o700);
    expect(r.fileMode).toBe(0o600);
    expect(r.afterSetMode).toBe(0o600);
  });
});

describe('standardConfigDir', () => {
  it('follows the env-paths rule for each platform', () => {
    expect(standardConfigDir({}, 'darwin', '/Users/u')).toBe('/Users/u/Library/Preferences/codeep-nodejs');
    expect(standardConfigDir({}, 'linux', '/home/u')).toBe('/home/u/.config/codeep-nodejs');
    expect(standardConfigDir({ XDG_CONFIG_HOME: '/x' }, 'linux', '/home/u')).toBe('/x/codeep-nodejs');
    expect(standardConfigDir({ APPDATA: 'C:\\A' }, 'win32', 'C:\\Users\\u')).toMatch(/codeep-nodejs[\\/]Config$/);
  });
});
