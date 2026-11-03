import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { chmodSync, mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { execFileSync } from 'child_process';
import {
  UnsafeProjectPathError, ensureProjectDir, isPlainProjectFile, isSafeProjectDir, isSafeProjectWriteTarget,
  leadsOutsideProject, projectDirBlocker, writeFileNoFollow, writeProjectFile,
} from './projectPaths';

let base: string;
let root: string;
let outside: string;

beforeEach(() => {
  // Resolved: on macOS tmpdir() sits under the /var symlink, which would make
  // every outside path fail the directory walk for the wrong reason.
  base = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-paths-')));
  root = join(base, 'proj');
  outside = join(base, 'home');
  mkdirSync(join(root, '.codeep'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, '.zshrc'), 'export KEEP=1');
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('isSafeProjectWriteTarget', () => {
  it('allows a new or existing plain file inside the project', () => {
    expect(isSafeProjectWriteTarget(root, join(root, '.codeep', 'progress.md'))).toBe(true);
    writeFileSync(join(root, '.codeep', 'progress.md'), 'x');
    expect(isSafeProjectWriteTarget(root, join(root, '.codeep', 'progress.md'))).toBe(true);
    expect(isSafeProjectWriteTarget(root, join(root, '.codeep', 'sessions', 'a.json'))).toBe(true);
  });

  it('refuses a symlinked target file, even one pointing inside the project', () => {
    symlinkSync(join(outside, '.zshrc'), join(root, '.codeep', 'progress.md'));
    expect(isSafeProjectWriteTarget(root, join(root, '.codeep', 'progress.md'))).toBe(false);
    writeFileSync(join(root, 'notes.md'), 'n');
    symlinkSync(join(root, 'notes.md'), join(root, '.codeep', 'intelligence.json'));
    expect(isSafeProjectWriteTarget(root, join(root, '.codeep', 'intelligence.json'))).toBe(false);
  });

  it('refuses a dangling symlink, which writeFileSync would follow to create a file', () => {
    symlinkSync(join(outside, 'new-file'), join(root, '.codeep', 'config.json'));
    expect(isSafeProjectWriteTarget(root, join(root, '.codeep', 'config.json'))).toBe(false);
  });

  it('refuses a path under a symlinked directory', () => {
    rmSync(join(root, '.codeep'), { recursive: true });
    symlinkSync(outside, join(root, '.codeep'));
    expect(isSafeProjectWriteTarget(root, join(root, '.codeep', '.zshrc'))).toBe(false);
    mkdirSync(join(root, 'real'));
    symlinkSync(outside, join(root, 'real', 'sessions'));
    expect(isSafeProjectWriteTarget(root, join(root, 'real', 'sessions', 'a.json'))).toBe(false);
  });

  it('refuses paths outside the project by name, and the root itself', () => {
    expect(isSafeProjectWriteTarget(root, join(outside, '.zshrc'))).toBe(false);
    expect(isSafeProjectWriteTarget(root, join(root, '..', 'home', '.zshrc'))).toBe(false);
    expect(isSafeProjectWriteTarget(root, root)).toBe(false);
  });

  it('accepts a project opened through a symlink', () => {
    const link = join(base, 'link-to-proj');
    symlinkSync(root, link);
    expect(isSafeProjectWriteTarget(link, join(link, '.codeep', 'progress.md'))).toBe(true);
  });

  it('answers false, and does not throw ENOTDIR, when a directory above the target is a regular file', () => {
    // checkpoints and the learned profile call it directly, with a repo's .codeep.
    rmSync(join(root, '.codeep'), { recursive: true });
    writeFileSync(join(root, '.codeep'), 'NOT_A_DIRECTORY');
    expect(() => isSafeProjectWriteTarget(root, join(root, '.codeep', 'checkpoints', 'c.json'))).not.toThrow();
    expect(isSafeProjectWriteTarget(root, join(root, '.codeep', 'checkpoints', 'c.json'))).toBe(false);
    expect(isSafeProjectWriteTarget(root, join(root, '.codeep', 'progress.md'))).toBe(false);
  });
});

describe('isSafeProjectDir and projectDirBlocker', () => {
  const skills = () => join(root, '.codeep', 'skills', 'x');

  it('a real directory tree, existing or still to be made, is safe', () => {
    expect(isSafeProjectDir(root, skills())).toBe(true); // nothing below .codeep exists yet
    mkdirSync(skills(), { recursive: true });
    expect(isSafeProjectDir(root, skills())).toBe(true);
    expect(projectDirBlocker(root, skills())).toBeNull();
  });

  it('a symlink anywhere on the way, the last part included, is not', () => {
    symlinkSync(outside, join(root, '.codeep', 'skills'));
    expect(isSafeProjectDir(root, skills())).toBe(false);
    expect(projectDirBlocker(root, skills())).toEqual({ path: join(root, '.codeep', 'skills'), kind: 'symlink' });
    rmSync(join(root, '.codeep'), { recursive: true });
    symlinkSync(outside, join(root, '.codeep'));
    expect(projectDirBlocker(root, skills())).toEqual({ path: join(root, '.codeep'), kind: 'symlink' });
  });

  it('a regular file where a directory should be is not safe, and does not throw ENOTDIR', () => {
    // A repository whose `.codeep` is a file: lstat of `.codeep/skills/x` fails with ENOTDIR.
    rmSync(join(root, '.codeep'), { recursive: true });
    writeFileSync(join(root, '.codeep'), 'NOT_A_DIRECTORY');
    expect(() => isSafeProjectDir(root, skills())).not.toThrow();
    expect(isSafeProjectDir(root, skills())).toBe(false);
    expect(projectDirBlocker(root, skills())).toEqual({ path: join(root, '.codeep'), kind: 'not-a-directory' });
    expect(projectDirBlocker(root, join(root, '.codeep'))).toEqual({ path: join(root, '.codeep'), kind: 'not-a-directory' });
  });

  it('a file in the middle or at the end is reported as that file', () => {
    mkdirSync(join(root, '.codeep', 'skills'));
    writeFileSync(join(root, '.codeep', 'skills', 'x'), 'NOT_A_DIRECTORY');
    expect(projectDirBlocker(root, skills())).toEqual({ path: skills(), kind: 'not-a-directory' });
    expect(projectDirBlocker(root, join(skills(), 'deeper'))).toEqual({ path: skills(), kind: 'not-a-directory' });
  });

  it('a project root that is itself a regular file does not throw either', () => {
    const fileRoot = join(base, 'a-file');
    writeFileSync(fileRoot, 'NOT_A_DIRECTORY');
    expect(() => isSafeProjectDir(fileRoot, join(fileRoot, '.codeep', 'sessions'))).not.toThrow();
    expect(isSafeProjectDir(fileRoot, join(fileRoot, '.codeep', 'sessions'))).toBe(false);
    expect(projectDirBlocker(fileRoot, join(fileRoot, '.codeep', 'sessions'))?.kind).toBe('unreadable');
  });

  it.skipIf(process.platform === 'win32' || (typeof process.getuid === 'function' && process.getuid() === 0))(
    'a directory it may not look into is "unreadable" and not safe, with no exception',
    () => {
      mkdirSync(join(root, '.codeep', 'skills'));
      chmodSync(join(root, '.codeep'), 0o000);
      try {
        expect(() => isSafeProjectDir(root, skills())).not.toThrow();
        expect(isSafeProjectDir(root, skills())).toBe(false);
        expect(projectDirBlocker(root, skills())).toEqual({ path: join(root, '.codeep', 'skills'), kind: 'unreadable' });
      } finally {
        chmodSync(join(root, '.codeep'), 0o755);
      }
    },
  );

  it('a path outside the project, or the root itself, is not a directory to use', () => {
    expect(projectDirBlocker(root, outside)?.kind).toBe('outside');
    expect(projectDirBlocker(root, root)?.kind).toBe('outside');
    expect(isSafeProjectDir(root, join(root, '..', 'home'))).toBe(false);
  });

  it('a project opened through a symlink still works', () => {
    const link = join(base, 'link-to-proj');
    symlinkSync(root, link);
    expect(isSafeProjectDir(link, join(link, '.codeep', 'sessions'))).toBe(true);
  });
});

describe('leadsOutsideProject', () => {
  it('is true only for an existing path that resolves outside', () => {
    symlinkSync(join(outside, '.zshrc'), join(root, 'CODEEP.md'));
    expect(leadsOutsideProject(join(root, 'CODEEP.md'), root)).toBe(true);
    writeFileSync(join(root, 'docs.md'), 'd');
    symlinkSync(join(root, 'docs.md'), join(root, 'AGENTS.md'));
    expect(leadsOutsideProject(join(root, 'AGENTS.md'), root)).toBe(false);
    expect(leadsOutsideProject(join(root, 'missing.md'), root)).toBe(false);
  });
});

describe('symlinkedCodeepNotice', () => {
  it('names a symlinked .codeep or sessions directory, and nothing else', async () => {
    const { symlinkedCodeepNotice } = await import('./projectPaths');
    expect(symlinkedCodeepNotice(root)).toBeNull();
    symlinkSync(outside, join(root, '.codeep', 'sessions'));
    expect(symlinkedCodeepNotice(root)).toMatch(/sessions in this project is a symlink/);
    rmSync(join(root, '.codeep'), { recursive: true });
    symlinkSync(outside, join(root, '.codeep'));
    expect(symlinkedCodeepNotice(root)).toMatch(/^\.codeep in this project is a symlink/);
  });

  it('has nothing to say, and does not throw ENOTDIR at start-up, when .codeep is a regular file', async () => {
    const { symlinkedCodeepNotice } = await import('./projectPaths');
    rmSync(join(root, '.codeep'), { recursive: true });
    writeFileSync(join(root, '.codeep'), 'NOT_A_DIRECTORY');
    expect(() => symlinkedCodeepNotice(root)).not.toThrow();
    expect(symlinkedCodeepNotice(root)).toBeNull();
  });

  it('says the link is not read either (4.0), not only that it is not written', async () => {
    const { symlinkedCodeepNotice } = await import('./projectPaths');
    symlinkSync(outside, join(root, '.codeep', 'sessions'));
    // (this notice is for the sessions directory) ...
    expect(symlinkedCodeepNotice(root)).toMatch(/sessions/);
    rmSync(join(root, '.codeep'), { recursive: true });
    symlinkSync(outside, join(root, '.codeep'));
    const notice = symlinkedCodeepNotice(root)!;
    // ... and this one for .codeep, which now covers reading as well.
    expect(notice).toMatch(/writes nothing into it/);
    expect(notice).toMatch(/reads nothing from it/);
    expect(notice).toMatch(/agents, skills, rules, MCP configuration, hooks/);
  });
});

// The refusal says what is really in the way (m3 of the pass-3 review): a repo
// whose `.codeep` is a regular file used to be told it had a symlink.
describe('UnsafeProjectPathError names what is in the way', () => {
  const refusal = (fn: () => void): UnsafeProjectPathError => {
    try {
      fn();
    } catch (err) {
      expect(err).toBeInstanceOf(UnsafeProjectPathError);
      return err as UnsafeProjectPathError;
    }
    throw new Error('expected a refusal, but nothing was thrown');
  };

  it('a symlink keeps the original wording', () => {
    rmSync(join(root, '.codeep'), { recursive: true });
    symlinkSync(outside, join(root, '.codeep'));
    const err = refusal(() => ensureProjectDir(root, join(root, '.codeep', 'sessions')));
    expect(err.kind).toBe('symlink');
    expect(err.path).toBe(join(root, '.codeep'));
    expect(err.message).toBe(`Refusing to write ${join(root, '.codeep')}: it is a symlink or lies under one`);
  });

  it('a regular file where a directory is needed is a file in the way, not a symlink', () => {
    rmSync(join(root, '.codeep'), { recursive: true });
    writeFileSync(join(root, '.codeep'), 'NOT_A_DIRECTORY');
    for (const run of [
      () => ensureProjectDir(root, join(root, '.codeep', 'sessions')),
      () => writeProjectFile(root, join(root, '.codeep', 'mcp_servers.json'), '{}'),
      () => writeProjectFile(root, join(root, '.codeep', 'audit', 'd.jsonl'), 'x', 'private'),
    ]) {
      const err = refusal(run);
      expect(err.kind).toBe('not-a-directory');
      expect(err.path).toBe(join(root, '.codeep'));
      expect(err.message).toContain('a file is in the way where a directory is needed');
      expect(err.message).not.toMatch(/symlink/i);
    }
  });

  it('a path component too long to look at is "cannot be looked at"', () => {
    const err = refusal(() => ensureProjectDir(root, join(root, '.codeep', 'a'.repeat(300))));
    expect(err.kind).toBe('unreadable');
    expect(err.message).toContain('cannot be looked at');
    expect(err.message).not.toMatch(/symlink/i);
  });

  it('a file name too long to look at is "cannot be looked at", not a symlink', () => {
    const err = refusal(() => writeProjectFile(root, join(root, '.codeep', 'a'.repeat(300)), 'x'));
    expect(err.kind).toBe('unreadable');
    expect(err.message).toContain('cannot be looked at');
    expect(err.message).not.toMatch(/symlink/i);
  });

  it('a directory where the file should be is not a regular file', () => {
    mkdirSync(join(root, '.codeep', 'progress.md'));
    const err = refusal(() => writeProjectFile(root, join(root, '.codeep', 'progress.md'), 'x'));
    expect(err.kind).toBe('not-a-file');
    expect(err.message).toContain('not a regular file');
    expect(err.message).not.toMatch(/symlink/i);
    expect(refusal(() => writeFileNoFollow(join(root, '.codeep', 'progress.md'), 'x')).kind).toBe('not-a-file');
  });

  it.skipIf(process.platform === 'win32')('a FIFO where the file should be is not a regular file', () => {
    execFileSync('mkfifo', [join(root, '.codeep', 'progress.md')]);
    expect(refusal(() => writeProjectFile(root, join(root, '.codeep', 'progress.md'), 'x')).kind).toBe('not-a-file');
  });

  it('a symlinked target file is a symlink', () => {
    symlinkSync(join(outside, '.zshrc'), join(root, '.codeep', 'progress.md'));
    expect(refusal(() => writeProjectFile(root, join(root, '.codeep', 'progress.md'), 'x')).kind).toBe('symlink');
    expect(refusal(() => writeFileNoFollow(join(root, '.codeep', 'progress.md'), 'x')).kind).toBe('symlink');
  });

  it('a target outside the project says so', () => {
    expect(refusal(() => writeProjectFile(root, join(outside, 'x.md'), 'x')).kind).toBe('outside');
  });
});

describe('isPlainProjectFile fails closed', () => {
  it('a path lstat cannot even take (a NUL byte) is not a plain file, and nothing is thrown', () => {
    writeFileSync(join(root, 'real.ts'), 'x');
    expect(isPlainProjectFile(root, join(root, 'real.ts'))).toBe(true);
    expect(() => isPlainProjectFile(root, join(root, 're\0al.ts'))).not.toThrow();
    expect(isPlainProjectFile(root, join(root, 're\0al.ts'))).toBe(false);
  });
});
