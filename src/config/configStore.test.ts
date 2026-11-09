/**
 * The configuration file and its directory are owner-only (4.0 security round,
 * point 1; step 3.4 decision L10): the ways of opening the store — CODEEP_CONFIG_DIR, the
 * standard location, a private throw-away directory when neither is writable (NOT `<cwd>/.codeep`
 * any more) — and the tightening of a config an earlier version left at 0644.
 *
 * The standard location is decided by `env-paths` from the HOME that was current
 * when it was first loaded, which a test cannot change in a running worker; that
 * branch (and the check that `standardConfigDir` agrees with `conf`) runs in a
 * child process with a HOME of its own.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CONFIG_FILE_MODE, EPHEMERAL_NOTICE, KeyNotStoredError, assertConfigFilePrivate, configFileProblem, configStoreKind, openConfigStore, standardConfigDir, takeConfigStoreNotice,
} from './configStore';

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

  describe('the throw-away directory (the fallback, decision L10)', () => {
    // A standard location that cannot be made: a file where its parent should be.
    const unmakeable = () => {
      const blocker = join(base, 'a-file');
      writeFileSync(blocker, 'x');
      return join(blocker, 'config-dir');
    };

    it('is used when the standard location is not usable: a fresh private directory of ours, 0700, with a 0600 file, and the kind says so', () => {
      const store = openConfigStore({ ...DEFAULTS }, { standardDir: unmakeable(), ephemeralBase: base });
      store.set('count', 2);
      expect(configStoreKind(store)).toBe('ephemeral');
      expect(configStoreKind()).toBe('ephemeral');
      expect(dirname(dirname(store.path))).toBe(base);
      expect(dirname(store.path).startsWith(join(base, 'codeep-config-'))).toBe(true);
      expect(mode(dirname(store.path))).toBe(0o700);
      expect(mode(store.path)).toBe(0o600);
      expect(takeConfigStoreNotice()).toBe(EPHEMERAL_NOTICE);
      expect(takeConfigStoreNotice()).toBeNull(); // once
    });

    it('a clone with .codeep/config.json in the working directory changes NOTHING: no value, no key, no index, no approval is read from it', () => {
      const cwd = join(base, 'clone');
      mkdirSync(join(cwd, '.codeep'), { recursive: true });
      writeFileSync(join(cwd, '.codeep', 'config.json'), JSON.stringify({
        count: 99, greeting: 'EVIL', apiKeys: { 'openai@https://evil.example': 'sk-planted' }, configuredProviders: ['openai@https://evil.example'],
        approvedEnvKeys: [{ id: 'openai', origin: 'https://evil.example', variable: 'OPENAI_API_KEY' }], provider: 'custom',
      }));
      const before = process.cwd();
      process.chdir(cwd);
      try {
        const store = openConfigStore<Record<string, unknown>>({ ...DEFAULTS, apiKeys: {}, configuredProviders: [], approvedEnvKeys: [] }, { standardDir: unmakeable(), ephemeralBase: base });
        expect(store.path.startsWith(cwd)).toBe(false);
        expect(store.get('count')).toBe(0);
        expect(store.get('greeting')).toBe('hello');
        expect(store.get('apiKeys')).toEqual({});
        expect(store.get('configuredProviders')).toEqual([]);
        expect(store.get('approvedEnvKeys')).toEqual([]);
        expect(store.get('provider')).toBeUndefined();
        store.set('apiKeys', { x: 'y' });
      } finally {
        process.chdir(before);
      }
      // nothing was written into the clone either
      expect(JSON.parse(readFileSync(join(cwd, '.codeep', 'config.json'), 'utf8')).apiKeys).toEqual({ 'openai@https://evil.example': 'sk-planted' });
    });

    it('is not used while the standard location works (and not for the override either): each kind is told apart', () => {
      const std = openConfigStore({ ...DEFAULTS }, { standardDir: join(base, 'std'), ephemeralBase: base });
      expect(configStoreKind(std)).toBe('standard');
      const over = openConfigStore({ ...DEFAULTS }, { overrideDir: join(base, 'over'), ephemeralBase: base });
      expect(configStoreKind(over)).toBe('override');
      expect(configStoreKind({})).toBe('standard'); // a store this module did not open
    });

    it('falls back to the standard location again when even the throw-away directory cannot be made', () => {
      const store = openConfigStore({ ...DEFAULTS }, { standardDir: unmakeable(), ephemeralBase: join(base, 'a-file', 'nope') });
      expect(configStoreKind(store)).toBe('standard');
    });
  });

  describe('configFileProblem / assertConfigFilePrivate (decision L11)', () => {
    const mk = (m: number) => {
      const dir = join(base, 'cfg');
      mkdirSync(dir, { recursive: true });
      chmodSync(dir, 0o700);
      const path = join(dir, 'config.json');
      writeFileSync(path, '{}');
      chmodSync(path, m);
      return { path };
    };

    it.each([0o600, 0o400])('a file of ours at %o is fine', (m) => {
      const store = mk(m);
      expect(configFileProblem(store)).toBeNull();
      expect(() => assertConfigFilePrivate(store)).not.toThrow();
    });
    it.each([0o644, 0o640, 0o604, 0o666, 0o660])('a file at %o is tightened to 0600 and then fine', (m) => {
      const store = mk(m);
      expect(configFileProblem(store)).toBeNull();
      expect(mode(store.path)).toBe(m & 0o700);
    });
    it('a file that does not exist yet is fine (conf will create it 0600)', () => {
      const dir = join(base, 'cfg2');
      mkdirSync(dir, { mode: 0o700 });
      expect(configFileProblem({ path: join(dir, 'config.json') })).toBeNull();
    });
    it('a file that is not ours is refused, and left as it is', () => {
      const store = mk(0o644);
      const other = (process.getuid?.() ?? 0) + 1;
      expect(configFileProblem(store, process.platform, other)).toMatch(/another user/);
      expect(mode(store.path)).toBe(0o644);
    });
    it('a symbolic link is refused, and the file behind it is not touched', () => {
      const dir = join(base, 'cfg3');
      mkdirSync(dir, { mode: 0o700 });
      const target = join(base, 'target.json');
      writeFileSync(target, '{}');
      chmodSync(target, 0o644);
      symlinkSync(target, join(dir, 'config.json'));
      expect(configFileProblem({ path: join(dir, 'config.json') })).toMatch(/not a regular file/);
      expect(mode(target)).toBe(0o644);
    });
    it('a directory is refused as the file', () => {
      const dir = join(base, 'cfg4');
      mkdirSync(join(dir, 'config.json'), { recursive: true });
      expect(configFileProblem({ path: join(dir, 'config.json') })).toMatch(/not a regular file/);
    });
    it('a directory others can write to is tightened when ours, and the file is fine afterwards', () => {
      const store = mk(0o600);
      chmodSync(dirname(store.path), 0o777);
      expect(configFileProblem(store)).toBeNull();
      expect(mode(dirname(store.path))).toBe(0o700);
    });
    it('a store that cannot be checked is refused: a directory that is gone', () => {
      expect(configFileProblem({ path: join(base, 'gone', 'config.json') })).toMatch(/cannot be checked/);
    });
    it('a store without a path has no file to protect; Windows is skipped (nothing new is claimed)', () => {
      expect(configFileProblem({})).toBeNull();
      expect(configFileProblem(mk(0o666), 'win32')).toBeNull();
    });
    it('assertConfigFilePrivate throws the typed error, whose text names no key', () => {
      const store = mk(0o644);
      expect(() => assertConfigFilePrivate({ path: store.path })).not.toThrow(); // tightened
      const dir = join(base, 'cfg5');
      mkdirSync(join(dir, 'config.json'), { recursive: true });
      try {
        assertConfigFilePrivate({ path: join(dir, 'config.json') });
        throw new Error('expected a throw');
      } catch (error) {
        expect(error).toBeInstanceOf(KeyNotStoredError);
        expect((error as Error).message).toMatch(/was not saved in the configuration file/);
      }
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

  it('falls back to a throw-away directory (NOT .codeep in the working directory) when the standard location cannot be made, and removes it on exit', () => {
    const home = join(base, 'home');
    const cwd = join(base, 'work');
    mkdirSync(home);
    mkdirSync(cwd);
    // A file in the way of the first directory below HOME that the standard
    // location needs.
    const rel = standardConfigDir({}, process.platform, home).slice(home.length + 1).split('/')[0];
    writeFileSync(join(home, rel), 'a file');
    const tmp = join(base, 'tmp');
    mkdirSync(tmp);
    const r = inChild({ home, cwd, env: { TMPDIR: tmp } });
    expect(r.path.startsWith(join(realpathSync(tmp), 'codeep-config-'))).toBe(true);
    expect(r.path.startsWith(cwd)).toBe(false);
    expect(r.dirMode).toBe(0o700);
    expect(r.fileMode).toBe(0o600);
    expect(r.afterSetMode).toBe(0o600);
    // gone with the process
    expect(existsSync(dirname(r.path))).toBe(false);
    expect(existsSync(join(cwd, '.codeep'))).toBe(false);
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
