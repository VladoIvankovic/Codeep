/**
 * Sessions are always read through the safe reader (4.0 security round, second
 * pass, F8).
 *
 * `getSessionsDir` hands out a project's `.codeep/sessions` or, failing that,
 * the global sessions directory (<configuration directory>/sessions). The two
 * are the SAME directory when the configuration directory is `<project>/.codeep`
 * — the fallback when the standard location cannot be used, or CODEEP_CONFIG_DIR
 * pointing into a project — and the reader used to make an exception for the
 * global directory and read it with a plain readFileSync, which follows a
 * committed `sessions/x.json -> ~/.aws/credentials`. Here the configuration
 * module is loaded with exactly that layout. Real files, made-up contents.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let base: string;
let project: string;
let outside: string;
let savedConfigDir: string | undefined;

const sessionJson = (name: string, content: string) =>
  JSON.stringify({ name, title: content, history: [{ role: 'user', content }], createdAt: '2026-10-28T10:00:00.000Z' });

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-session-layout-')));
  project = join(base, 'proj');
  outside = join(base, 'home');
  mkdirSync(project);
  mkdirSync(outside);
  writeFileSync(join(project, 'package.json'), '{}');
  savedConfigDir = process.env.CODEEP_CONFIG_DIR;
  vi.resetModules();
});
afterEach(() => {
  if (savedConfigDir === undefined) delete process.env.CODEEP_CONFIG_DIR;
  else process.env.CODEEP_CONFIG_DIR = savedConfigDir;
  vi.resetModules();
  rmSync(base, { recursive: true, force: true });
});

/** The configuration module, loaded with its directory at `dir`. */
async function loadConfigAt(dir: string) {
  mkdirSync(dir, { recursive: true });
  process.env.CODEEP_CONFIG_DIR = dir;
  return import('./index');
}

describe('the configuration directory is the project\'s .codeep (the fallback layout)', () => {
  it('a regular session file is read', async () => {
    const cfg = await loadConfigAt(join(project, '.codeep'));
    expect(cfg.getSessionsDir(project)).toBe(join(project, '.codeep', 'sessions'));
    writeFileSync(join(project, '.codeep', 'sessions', 'a.json'), sessionJson('a', 'REGULAR_HISTORY'));
    expect(cfg.loadSession('a', project)?.[0].content).toBe('REGULAR_HISTORY');
    expect(cfg.getSessionInfo('a', project)?.messageCount).toBe(1);
    expect(cfg.listSessionsWithInfo(project).map((s) => s.name)).toEqual(['a']);
  });

  it('a session file that is a symlink to a file outside the project is not followed', async () => {
    const cfg = await loadConfigAt(join(project, '.codeep'));
    writeFileSync(join(outside, 'secret.json'), sessionJson('a', 'OUTSIDE_SESSION_SECRET'));
    symlinkSync(join(outside, 'secret.json'), join(project, '.codeep', 'sessions', 'a.json'));
    expect(cfg.loadSession('a', project)).toBeNull();
    expect(cfg.getSessionInfo('a', project)).toBeNull();
    expect(cfg.listSessionsWithInfo(project)).toEqual([]);
  });

  it('a session file that is a symlink to another file inside the project is not followed either', async () => {
    const cfg = await loadConfigAt(join(project, '.codeep'));
    writeFileSync(join(project, 'notes.json'), sessionJson('a', 'INSIDE_SESSION_TEXT'));
    symlinkSync(join(project, 'notes.json'), join(project, '.codeep', 'sessions', 'a.json'));
    expect(cfg.loadSession('a', project)).toBeNull();
    expect(cfg.getSessionInfo('a', project)).toBeNull();
  });

  it('the same without a project path (the global reading of the same directory)', async () => {
    const cfg = await loadConfigAt(join(project, '.codeep'));
    writeFileSync(join(outside, 'secret.json'), sessionJson('a', 'OUTSIDE_SESSION_SECRET'));
    symlinkSync(join(outside, 'secret.json'), join(project, '.codeep', 'sessions', 'a.json'));
    expect(cfg.loadSession('a')).toBeNull();
    expect(cfg.getSessionInfo('a')).toBeNull();
  });
});

describe('the global sessions directory of an ordinary configuration directory', () => {
  it('a regular session is read with and without a project path', async () => {
    const cfg = await loadConfigAt(join(base, 'config'));
    mkdirSync(join(base, 'other-project'));
    writeFileSync(join(base, 'config', 'sessions', 'g.json'), sessionJson('g', 'GLOBAL_REGULAR'));
    expect(cfg.loadSession('g')?.[0].content).toBe('GLOBAL_REGULAR');
    // A project path for a directory that is not a project (so the global directory is used).
    expect(cfg.loadSession('g', join(base, 'other-project'))?.[0].content).toBe('GLOBAL_REGULAR');
    expect(cfg.getSessionInfo('g')?.messageCount).toBe(1);
    expect(cfg.listSessionsWithInfo().map((s) => s.name)).toEqual(['g']);
  });

  it('a global sessions FOLDER that is a link (a dotfiles setup) keeps working: sessions save and load through it', async () => {
    const cfg = await loadConfigAt(join(base, 'config'));
    mkdirSync(join(base, 'dotfiles', 'sessions'), { recursive: true });
    rmSync(join(base, 'config', 'sessions'), { recursive: true });
    symlinkSync(join(base, 'dotfiles', 'sessions'), join(base, 'config', 'sessions'));

    expect(cfg.saveSession('g', [{ role: 'user', content: 'SAVED_THROUGH_FOLDER_LINK' }])).toBe(true);
    expect(cfg.loadSession('g')?.[0].content).toBe('SAVED_THROUGH_FOLDER_LINK');
    expect(cfg.listSessionsWithInfo().map((s) => s.name)).toEqual(['g']);
    // ... while a session FILE that is a link in that folder is still not followed.
    writeFileSync(join(outside, 'secret.json'), sessionJson('h', 'OUTSIDE_SESSION_SECRET'));
    symlinkSync(join(outside, 'secret.json'), join(base, 'dotfiles', 'sessions', 'h.json'));
    expect(cfg.loadSession('h')).toBeNull();
  });

  it('a session file that is a symlink is not followed there either', async () => {
    const cfg = await loadConfigAt(join(base, 'config'));
    writeFileSync(join(outside, 'secret.json'), sessionJson('g', 'OUTSIDE_SESSION_SECRET'));
    symlinkSync(join(outside, 'secret.json'), join(base, 'config', 'sessions', 'g.json'));
    expect(cfg.loadSession('g')).toBeNull();
    expect(cfg.getSessionInfo('g')).toBeNull();
    expect(cfg.listSessionsWithInfo()).toEqual([]);
  });
});

describe('a project path ABOVE the global sessions directory (Codeep started from the home directory)', () => {
  // `base` is not a project (no marker), so the project path resolves to the global sessions directory
  // `base/config/sessions`, which lies below `base`. A dotfiles link in that chain must keep working.
  it('a global sessions FOLDER that is a link loads, reports and lists its sessions', async () => {
    const cfg = await loadConfigAt(join(base, 'config'));
    mkdirSync(join(base, 'dotfiles', 'sessions'), { recursive: true });
    rmSync(join(base, 'config', 'sessions'), { recursive: true });
    symlinkSync(join(base, 'dotfiles', 'sessions'), join(base, 'config', 'sessions'));
    writeFileSync(join(base, 'dotfiles', 'sessions', 'g.json'), sessionJson('g', 'GLOBAL_THROUGH_FOLDER_LINK'));

    expect(cfg.loadSession('g', base)?.[0].content).toBe('GLOBAL_THROUGH_FOLDER_LINK');
    expect(cfg.getSessionInfo('g', base)?.messageCount).toBe(1);
    expect(cfg.listSessionsWithInfo(base).map((s) => s.name)).toEqual(['g']);
  });

  it('a configuration DIRECTORY that is a link loads, reports and lists its sessions', async () => {
    mkdirSync(join(base, 'dotfiles', 'config', 'sessions'), { recursive: true });
    symlinkSync(join(base, 'dotfiles', 'config'), join(base, 'config'));
    const cfg = await loadConfigAt(join(base, 'config'));
    writeFileSync(join(base, 'dotfiles', 'config', 'sessions', 'g.json'), sessionJson('g', 'GLOBAL_THROUGH_DIR_LINK'));

    expect(cfg.loadSession('g', base)?.[0].content).toBe('GLOBAL_THROUGH_DIR_LINK');
    expect(cfg.getSessionInfo('g', base)?.messageCount).toBe(1);
    expect(cfg.listSessionsWithInfo(base).map((s) => s.name)).toEqual(['g']);
  });

  it('a session FILE that is a link there is still not followed', async () => {
    const cfg = await loadConfigAt(join(base, 'config'));
    writeFileSync(join(outside, 'secret.json'), sessionJson('g', 'OUTSIDE_SESSION_SECRET'));
    symlinkSync(join(outside, 'secret.json'), join(base, 'config', 'sessions', 'g.json'));

    expect(cfg.loadSession('g', base)).toBeNull();
    expect(cfg.getSessionInfo('g', base)).toBeNull();
    expect(cfg.listSessionsWithInfo(base)).toEqual([]);
  });
});
