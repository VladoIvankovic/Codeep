/**
 * The one reader for files a repository controls (4.0 security round, point 2):
 * readProjectFile, listProjectDir, isPlainProjectFile and projectEntryExists. Real files only —
 * what matters is what the disk lets the reader reach.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isPlainProjectFile, listProjectDir, projectEntryExists, readProjectFile } from './projectPaths';

let base: string;
let root: string;
let outside: string;
const SECRET = 'aws_secret_access_key = OUTSIDE_SECRET';

beforeEach(() => {
  // Resolved: on macOS tmpdir() sits under the /var symlink.
  base = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-read-')));
  root = join(base, 'repo');
  outside = join(base, 'home');
  mkdirSync(join(root, '.codeep', 'agents'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, 'credentials'), SECRET);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const file = (...parts: string[]) => join(root, ...parts);

describe('readProjectFile', () => {
  it('reads a regular file', () => {
    writeFileSync(file('.codeep', 'rules.md'), 'Use tabs.\n');
    expect(readProjectFile(root, file('.codeep', 'rules.md'))).toEqual({ text: 'Use tabs.\n', truncated: false });
  });

  it('reads a file in the project root itself', () => {
    writeFileSync(file('CODEEP.md'), 'Rules.');
    expect(readProjectFile(root, file('CODEEP.md'))?.text).toBe('Rules.');
  });

  it('does not read a symlink to a file outside the project', () => {
    symlinkSync(join(outside, 'credentials'), file('.codeep', 'intelligence.json'));
    expect(readProjectFile(root, file('.codeep', 'intelligence.json'))).toBeNull();
  });

  it('does not read a symlink to a file inside the project either', () => {
    writeFileSync(file('notes.md'), 'INSIDE_TEXT');
    symlinkSync(file('notes.md'), file('.codeep', 'rules.md'));
    expect(readProjectFile(root, file('.codeep', 'rules.md'))).toBeNull();
  });

  it('does not read a dangling symlink', () => {
    symlinkSync(join(outside, 'nothing-here'), file('.codeep', 'rules.md'));
    expect(readProjectFile(root, file('.codeep', 'rules.md'))).toBeNull();
  });

  it('does not read through a symlinked directory: .codeep itself', () => {
    mkdirSync(join(outside, 'dotcodeep'));
    writeFileSync(join(outside, 'dotcodeep', 'rules.md'), SECRET);
    rmSync(file('.codeep'), { recursive: true });
    symlinkSync(join(outside, 'dotcodeep'), file('.codeep'));
    expect(readProjectFile(root, file('.codeep', 'rules.md'))).toBeNull();
  });

  it('does not read through a symlinked directory: .codeep/agents', () => {
    mkdirSync(join(outside, 'agents'));
    writeFileSync(join(outside, 'agents', 'a.md'), SECRET);
    rmSync(file('.codeep', 'agents'), { recursive: true });
    symlinkSync(join(outside, 'agents'), file('.codeep', 'agents'));
    expect(readProjectFile(root, file('.codeep', 'agents', 'a.md'))).toBeNull();
  });

  it('does not read through a symlinked directory that points inside the project', () => {
    mkdirSync(file('shared'));
    writeFileSync(file('shared', 'a.md'), 'INSIDE_TEXT');
    rmSync(file('.codeep', 'agents'), { recursive: true });
    symlinkSync(file('shared'), file('.codeep', 'agents'));
    expect(readProjectFile(root, file('.codeep', 'agents', 'a.md'))).toBeNull();
  });

  it('does not read a link to a device', () => {
    symlinkSync('/dev/null', file('.codeep', 'rules.md'));
    expect(readProjectFile(root, file('.codeep', 'rules.md'))).toBeNull();
  });

  it.skipIf(process.platform === 'win32')('does not open a FIFO, which would never come back', () => {
    execFileSync('mkfifo', [file('.codeep', 'rules.md')]);
    expect(readProjectFile(root, file('.codeep', 'rules.md'))).toBeNull();
  });

  it('does not read a directory', () => {
    expect(readProjectFile(root, file('.codeep', 'agents'))).toBeNull();
  });

  it('does not read a path outside the project, or the root itself', () => {
    expect(readProjectFile(root, join(outside, 'credentials'))).toBeNull();
    expect(readProjectFile(root, file('..', 'home', 'credentials'))).toBeNull();
    expect(readProjectFile(root, root)).toBeNull();
  });

  it('returns null for a file that is not there', () => {
    expect(readProjectFile(root, file('.codeep', 'nope.md'))).toBeNull();
    expect(readProjectFile(root, file('nodir', 'nope.md'))).toBeNull();
  });

  it('accepts a project that was opened through a symlink', () => {
    const link = join(base, 'link-to-repo');
    symlinkSync(root, link);
    writeFileSync(file('.codeep', 'rules.md'), 'Opened by link.');
    expect(readProjectFile(link, join(link, '.codeep', 'rules.md'))?.text).toBe('Opened by link.');
  });

  describe('size', () => {
    it('refuses a file over the limit by default', () => {
      writeFileSync(file('.codeep', 'big.md'), 'x'.repeat(101));
      expect(readProjectFile(root, file('.codeep', 'big.md'), { maxBytes: 100 })).toBeNull();
    });

    it('reads a file of exactly the limit', () => {
      writeFileSync(file('.codeep', 'edge.md'), 'x'.repeat(100));
      expect(readProjectFile(root, file('.codeep', 'edge.md'), { maxBytes: 100 })?.truncated).toBe(false);
    });

    it('cuts at the limit when asked to, and says so', () => {
      writeFileSync(file('.codeep', 'big.md'), 'a'.repeat(100) + 'TAIL_NOT_READ');
      const read = readProjectFile(root, file('.codeep', 'big.md'), { maxBytes: 100, truncate: true });
      expect(read?.truncated).toBe(true);
      expect(read?.text).toBe('a'.repeat(100));
    });

    it('never splits a multi-byte character when it cuts', () => {
      // 99 bytes, then 'é' (two bytes) straddling the 100-byte limit.
      writeFileSync(file('.codeep', 'big.md'), 'a'.repeat(99) + 'é'.repeat(5));
      const read = readProjectFile(root, file('.codeep', 'big.md'), { maxBytes: 100, truncate: true });
      expect(read?.truncated).toBe(true);
      expect(read?.text).not.toContain('�');
    });

    it('has a default limit well above any configuration file', () => {
      writeFileSync(file('.codeep', 'ok.json'), 'y'.repeat(500 * 1024));
      expect(readProjectFile(root, file('.codeep', 'ok.json'))?.text.length).toBe(500 * 1024);
      writeFileSync(file('.codeep', 'huge.json'), 'y'.repeat(1024 * 1024 + 1));
      expect(readProjectFile(root, file('.codeep', 'huge.json'))).toBeNull();
    });
  });
});

describe('listProjectDir', () => {
  it('lists a real directory', () => {
    writeFileSync(file('.codeep', 'agents', 'a.md'), 'a');
    writeFileSync(file('.codeep', 'agents', 'b.md'), 'b');
    expect(listProjectDir(root, file('.codeep', 'agents')).sort()).toEqual(['a.md', 'b.md']);
  });

  it('returns [] for a directory that is a symlink: .codeep/agents', () => {
    mkdirSync(join(outside, 'agents'));
    writeFileSync(join(outside, 'agents', 'a.md'), SECRET);
    rmSync(file('.codeep', 'agents'), { recursive: true });
    symlinkSync(join(outside, 'agents'), file('.codeep', 'agents'));
    expect(listProjectDir(root, file('.codeep', 'agents'))).toEqual([]);
  });

  it('returns [] for a directory under a symlinked .codeep', () => {
    mkdirSync(join(outside, 'dotcodeep', 'agents'), { recursive: true });
    rmSync(file('.codeep'), { recursive: true });
    symlinkSync(join(outside, 'dotcodeep'), file('.codeep'));
    expect(listProjectDir(root, file('.codeep', 'agents'))).toEqual([]);
  });

  it('returns [] for a missing directory and for a file', () => {
    expect(listProjectDir(root, file('.codeep', 'nope'))).toEqual([]);
    writeFileSync(file('.codeep', 'rules.md'), 'x');
    expect(listProjectDir(root, file('.codeep', 'rules.md'))).toEqual([]);
  });

  it('lists the root itself', () => {
    writeFileSync(file('CODEEP.md'), 'x');
    expect(listProjectDir(root, root)).toContain('CODEEP.md');
  });
});

describe('isPlainProjectFile', () => {
  it('is true for a regular file and false for anything reached by a link', () => {
    writeFileSync(file('.codeep', 'hook.sh'), '#!/bin/sh\n');
    expect(isPlainProjectFile(root, file('.codeep', 'hook.sh'))).toBe(true);

    symlinkSync(file('.codeep', 'hook.sh'), file('.codeep', 'inside.sh'));
    symlinkSync(join(outside, 'credentials'), file('.codeep', 'outside.sh'));
    expect(isPlainProjectFile(root, file('.codeep', 'inside.sh'))).toBe(false);
    expect(isPlainProjectFile(root, file('.codeep', 'outside.sh'))).toBe(false);
    expect(isPlainProjectFile(root, file('.codeep', 'agents'))).toBe(false);
    expect(isPlainProjectFile(root, file('.codeep', 'missing'))).toBe(false);
  });
});

describe('projectEntryExists', () => {
  it('is true for a regular file and for a real directory', () => {
    writeFileSync(file('Dockerfile'), 'FROM scratch\n');
    mkdirSync(file('k8s'));
    mkdirSync(file('.github', 'workflows'), { recursive: true });
    expect(projectEntryExists(root, file('Dockerfile'))).toBe(true);
    expect(projectEntryExists(root, file('k8s'))).toBe(true);
    expect(projectEntryExists(root, file('.github', 'workflows'))).toBe(true);
  });

  it('is false for something that is not there', () => {
    expect(projectEntryExists(root, file('Dockerfile'))).toBe(false);
    expect(projectEntryExists(root, file('missing', 'deeper'))).toBe(false);
  });

  it('is false for a symlink to a file or a directory outside the project', () => {
    symlinkSync(join(outside, 'credentials'), file('requirements.txt'));
    symlinkSync(outside, file('tests'));
    expect(projectEntryExists(root, file('requirements.txt'))).toBe(false);
    expect(projectEntryExists(root, file('tests'))).toBe(false);
  });

  it('is false for a symlink to something inside the project too', () => {
    writeFileSync(file('real.txt'), 'x');
    mkdirSync(file('realdir'));
    symlinkSync(file('real.txt'), file('link.txt'));
    symlinkSync(file('realdir'), file('linkdir'));
    expect(projectEntryExists(root, file('link.txt'))).toBe(false);
    expect(projectEntryExists(root, file('linkdir'))).toBe(false);
  });

  it('is false for a dangling symlink', () => {
    symlinkSync(join(outside, 'nothing-here'), file('go.mod'));
    expect(projectEntryExists(root, file('go.mod'))).toBe(false);
  });

  it('is false for anything below a symlinked directory', () => {
    mkdirSync(join(outside, 'workflows'), { recursive: true });
    symlinkSync(outside, file('.github'));
    expect(projectEntryExists(root, file('.github', 'workflows'))).toBe(false);
    expect(projectEntryExists(root, file('.github', 'credentials'))).toBe(false);
  });

  it('is false for a path outside the project, whatever is there', () => {
    expect(projectEntryExists(root, join(outside, 'credentials'))).toBe(false);
    expect(projectEntryExists(root, join(root, '..', 'home', 'credentials'))).toBe(false);
    expect(projectEntryExists(root, root)).toBe(false);
  });

  it('accepts a project root that is itself a symlink: the user chose to open it', () => {
    writeFileSync(file('Dockerfile'), 'FROM scratch\n');
    const viaLink = join(base, 'repo-link');
    symlinkSync(root, viaLink);
    expect(projectEntryExists(viaLink, join(viaLink, 'Dockerfile'))).toBe(true);
  });
});
