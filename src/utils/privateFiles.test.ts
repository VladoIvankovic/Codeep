/**
 * Owner-only files and directories (4.0 security round, point 1): the helper
 * pair privateFiles.ts and its use by projectPaths' writers. Real files, real
 * umasks. Mode bits mean nothing on Windows, so none of it runs there.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync, closeSync, constants, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, statSync,
  symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  NotARegularFileError, PRIVATE_DIR_MODE, PRIVATE_FILE_MODE, appendPrivateFile, ensurePrivateDir, tightenPrivate, writePrivateFile,
} from './privateFiles';
import { UnsafeProjectPathError, appendProjectFile, writeFileNoFollow, writeProjectFile } from './projectPaths';

const mode = (path: string) => statSync(path).mode & 0o777;

describe.skipIf(process.platform === 'win32')('privateFiles', () => {
  let base: string;
  let savedUmask: number;

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-private-')));
    savedUmask = process.umask(0o022);
  });
  afterEach(() => {
    process.umask(savedUmask);
    rmSync(base, { recursive: true, force: true });
  });

  const withUmask = (umask: number, fn: () => void) => {
    const before = process.umask(umask);
    try { fn(); } finally { process.umask(before); }
  };

  it('names the two modes', () => {
    expect(PRIVATE_FILE_MODE).toBe(0o600);
    expect(PRIVATE_DIR_MODE).toBe(0o700);
  });

  describe('a new file', () => {
    for (const umask of [0o022, 0o077, 0o002, 0o000]) {
      it(`is 0600 under umask ${umask.toString(8).padStart(3, '0')}, written and appended alike`, () => {
        withUmask(umask, () => {
          writePrivateFile(join(base, 'written'), 'one');
          appendPrivateFile(join(base, 'appended'), 'one\n');
        });
        expect(mode(join(base, 'written'))).toBe(0o600);
        expect(mode(join(base, 'appended'))).toBe(0o600);
        expect(readFileSync(join(base, 'written'), 'utf8')).toBe('one');
      });
    }

    it('is replaced by a write and extended by an append', () => {
      writePrivateFile(join(base, 'f'), 'first');
      writePrivateFile(join(base, 'f'), 'second');
      expect(readFileSync(join(base, 'f'), 'utf8')).toBe('second');
      appendPrivateFile(join(base, 'f'), '+more');
      expect(readFileSync(join(base, 'f'), 'utf8')).toBe('second+more');
    });
  });

  describe('a new directory', () => {
    for (const umask of [0o022, 0o077, 0o002]) {
      it(`is 0700 under umask ${umask.toString(8).padStart(3, '0')}`, () => {
        withUmask(umask, () => ensurePrivateDir(join(base, `d${umask}`)));
        expect(mode(join(base, `d${umask}`))).toBe(0o700);
      });
    }

    it('makes only the leaf private by default; what is above it is made as anything else makes it', () => {
      ensurePrivateDir(join(base, 'above', 'leaf'));
      expect(mode(join(base, 'above', 'leaf'))).toBe(0o700);
      expect(mode(join(base, 'above'))).toBe(0o755);
    });

    it('makes every directory from the owned root down private, and nothing above the root', () => {
      ensurePrivateDir(join(base, 'above', 'home', 'sub', 'leaf'), join(base, 'above', 'home'));
      expect(mode(join(base, 'above', 'home'))).toBe(0o700);
      expect(mode(join(base, 'above', 'home', 'sub'))).toBe(0o700);
      expect(mode(join(base, 'above', 'home', 'sub', 'leaf'))).toBe(0o700);
      expect(mode(join(base, 'above'))).toBe(0o755);
    });
  });

  describe('something already there', () => {
    it('tightens a file that is ours and wider: written, appended', () => {
      for (const [name, write] of [['w', writePrivateFile], ['a', appendPrivateFile]] as const) {
        writeFileSync(join(base, name), 'old\n');
        chmodSync(join(base, name), 0o644);
        write(join(base, name), 'new\n');
        expect(mode(join(base, name))).toBe(0o600);
      }
      expect(readFileSync(join(base, 'a'), 'utf8')).toBe('old\nnew\n');
    });

    it('tightens a directory that is ours and wider, and every owned one on the way', () => {
      mkdirSync(join(base, 'home', 'sub'), { recursive: true });
      chmodSync(join(base, 'home'), 0o755);
      chmodSync(join(base, 'home', 'sub'), 0o777);
      ensurePrivateDir(join(base, 'home', 'sub'), join(base, 'home'));
      expect(mode(join(base, 'home'))).toBe(0o700);
      expect(mode(join(base, 'home', 'sub'))).toBe(0o700);
    });

    it('only clears the group and other bits: it never widens, never forces 0700', () => {
      mkdirSync(join(base, 'readonly'));
      chmodSync(join(base, 'readonly'), 0o555);
      expect(tightenPrivate(join(base, 'readonly'), 'dir')).toBe(true);
      expect(mode(join(base, 'readonly'))).toBe(0o500); // owner keeps what the owner had

      mkdirSync(join(base, 'closed'));
      chmodSync(join(base, 'closed'), 0o500);
      expect(tightenPrivate(join(base, 'closed'), 'dir')).toBe(false); // nothing wide to clear
      expect(mode(join(base, 'closed'))).toBe(0o500);

      writeFileSync(join(base, 'ro'), 'x');
      chmodSync(join(base, 'ro'), 0o440);
      expect(tightenPrivate(join(base, 'ro'), 'file')).toBe(true);
      expect(mode(join(base, 'ro'))).toBe(0o400);
    });

    it('leaves a file or directory that is not ours as it is', () => {
      const someoneElse = (process.getuid?.() ?? 0) + 1;
      writeFileSync(join(base, 'theirs'), 'x');
      chmodSync(join(base, 'theirs'), 0o644);
      mkdirSync(join(base, 'theirs-dir'));
      chmodSync(join(base, 'theirs-dir'), 0o755);

      expect(tightenPrivate(join(base, 'theirs'), 'file', { uid: someoneElse })).toBe(false);
      expect(tightenPrivate(join(base, 'theirs-dir'), 'dir', { uid: someoneElse })).toBe(false);
      ensurePrivateDir(join(base, 'theirs-dir'), join(base, 'theirs-dir'), { uid: someoneElse });
      writePrivateFile(join(base, 'theirs'), 'y', { uid: someoneElse });
      expect(mode(join(base, 'theirs'))).toBe(0o644);
      expect(mode(join(base, 'theirs-dir'))).toBe(0o755);
      expect(readFileSync(join(base, 'theirs'), 'utf8')).toBe('y'); // the write itself still happens
    });

    it('does not mistake a directory for a file or a file for a directory', () => {
      mkdirSync(join(base, 'dir'));
      chmodSync(join(base, 'dir'), 0o755);
      writeFileSync(join(base, 'file'), 'x');
      chmodSync(join(base, 'file'), 0o644);
      expect(tightenPrivate(join(base, 'dir'), 'file')).toBe(false);
      expect(tightenPrivate(join(base, 'file'), 'dir')).toBe(false);
      expect(tightenPrivate(join(base, 'missing'), 'file')).toBe(false);
      expect(mode(join(base, 'dir'))).toBe(0o755);
      expect(mode(join(base, 'file'))).toBe(0o644);
    });
  });

  describe('never through a symlink', () => {
    let outside: string;
    beforeEach(() => {
      outside = join(base, 'outside');
      mkdirSync(outside);
      chmodSync(outside, 0o755);
      writeFileSync(join(outside, 'target'), 'KEEP');
      chmodSync(join(outside, 'target'), 0o644);
    });

    it('does not tighten what a link points to', () => {
      symlinkSync(join(outside, 'target'), join(base, 'link-file'));
      symlinkSync(outside, join(base, 'link-dir'));
      expect(tightenPrivate(join(base, 'link-file'), 'file')).toBe(false);
      expect(tightenPrivate(join(base, 'link-dir'), 'dir')).toBe(false);
      ensurePrivateDir(join(base, 'link-dir'));
      expect(mode(join(outside, 'target'))).toBe(0o644);
      expect(mode(outside)).toBe(0o755);
    });

    it('does not write or append through a link, and leaves the target alone', () => {
      symlinkSync(join(outside, 'target'), join(base, 'link-file'));
      expect(() => writePrivateFile(join(base, 'link-file'), 'OVERWRITTEN')).toThrow();
      expect(() => appendPrivateFile(join(base, 'link-file'), 'APPENDED')).toThrow();
      expect(readFileSync(join(outside, 'target'), 'utf8')).toBe('KEEP');
      expect(mode(join(outside, 'target'))).toBe(0o644);
    });

    it('does not create a file where a dangling link points', () => {
      symlinkSync(join(outside, 'new-file'), join(base, 'dangling'));
      expect(() => writePrivateFile(join(base, 'dangling'), 'x')).toThrow();
      expect(() => statSync(join(outside, 'new-file'))).toThrow();
    });
  });
});

// How the project writers use it: private files and the directories they live in.
describe.skipIf(process.platform === 'win32')('private files in a project', () => {
  let base: string;
  let root: string;
  let outside: string;
  let savedUmask: number;

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-private-proj-')));
    root = join(base, 'proj');
    outside = join(base, 'home');
    mkdirSync(root);
    mkdirSync(outside);
    savedUmask = process.umask(0o022);
  });
  afterEach(() => {
    process.umask(savedUmask);
    rmSync(base, { recursive: true, force: true });
  });

  it('shared files keep the ordinary modes: 0644 in 0755 directories', () => {
    writeProjectFile(root, join(root, '.codeep', 'skills', 'x', 'SKILL.md'), 'shared');
    expect(mode(join(root, '.codeep', 'skills', 'x', 'SKILL.md'))).toBe(0o644);
    expect(mode(join(root, '.codeep', 'skills', 'x'))).toBe(0o755);
    expect(mode(join(root, '.codeep'))).toBe(0o755);
  });

  for (const umask of [0o022, 0o077, 0o002]) {
    it(`a private file is 0600 in a 0700 directory under umask ${umask.toString(8).padStart(3, '0')}; .codeep is made as any directory is`, () => {
      process.umask(umask);
      writeProjectFile(root, join(root, '.codeep', 'checkpoints', 'c.json'), 'x', 'private');
      appendProjectFile(root, join(root, '.codeep', 'logs', 'l.log'), 'x\n', 'private');
      process.umask(0o022);
      expect(mode(join(root, '.codeep', 'checkpoints', 'c.json'))).toBe(0o600);
      expect(mode(join(root, '.codeep', 'checkpoints'))).toBe(0o700);
      expect(mode(join(root, '.codeep', 'logs', 'l.log'))).toBe(0o600);
      expect(mode(join(root, '.codeep', 'logs'))).toBe(0o700);
      expect(mode(join(root, '.codeep'))).toBe(0o777 & ~umask);
    });
  }

  it('a private file directly in .codeep is 0600 and does not make .codeep private (it holds shared files)', () => {
    mkdirSync(join(root, '.codeep'));
    chmodSync(join(root, '.codeep'), 0o755);
    writeProjectFile(root, join(root, '.codeep', 'progress.md'), 'x', 'private');
    expect(mode(join(root, '.codeep', 'progress.md'))).toBe(0o600);
    expect(mode(join(root, '.codeep'))).toBe(0o755);
  });

  it('tightens a private file and directory an earlier version made wide', () => {
    mkdirSync(join(root, '.codeep', 'audit'), { recursive: true });
    chmodSync(join(root, '.codeep', 'audit'), 0o755);
    writeFileSync(join(root, '.codeep', 'audit', 'd.jsonl'), 'old\n');
    chmodSync(join(root, '.codeep', 'audit', 'd.jsonl'), 0o644);
    appendProjectFile(root, join(root, '.codeep', 'audit', 'd.jsonl'), 'new\n', 'private');
    expect(mode(join(root, '.codeep', 'audit'))).toBe(0o700);
    expect(mode(join(root, '.codeep', 'audit', 'd.jsonl'))).toBe(0o600);
    expect(readFileSync(join(root, '.codeep', 'audit', 'd.jsonl'), 'utf8')).toBe('old\nnew\n');
    expect(mode(join(root, '.codeep'))).toBe(0o755);
  });

  it('writeFileNoFollow: private is 0600, shared stays 0644', () => {
    writeFileNoFollow(join(root, 'shared.json'), 'x');
    writeFileNoFollow(join(root, 'private.json'), 'x', 'private');
    expect(mode(join(root, 'shared.json'))).toBe(0o644);
    expect(mode(join(root, 'private.json'))).toBe(0o600);
  });

  it('still refuses a symlinked file, a symlinked directory and a symlinked .codeep, and touches nothing behind them', () => {
    writeFileSync(join(outside, '.zshrc'), 'export KEEP=1\n');
    chmodSync(join(outside, '.zshrc'), 0o644);
    mkdirSync(join(root, '.codeep'));

    symlinkSync(join(outside, '.zshrc'), join(root, '.codeep', 'progress.md'));
    expect(() => writeProjectFile(root, join(root, '.codeep', 'progress.md'), 'x', 'private')).toThrow(UnsafeProjectPathError);

    symlinkSync(outside, join(root, '.codeep', 'audit'));
    chmodSync(outside, 0o755);
    expect(() => appendProjectFile(root, join(root, '.codeep', 'audit', 'd.jsonl'), 'x', 'private')).toThrow(UnsafeProjectPathError);

    rmSync(join(root, '.codeep'), { recursive: true });
    symlinkSync(outside, join(root, '.codeep'));
    expect(() => writeProjectFile(root, join(root, '.codeep', 'checkpoints', 'c.json'), 'x', 'private')).toThrow(UnsafeProjectPathError);

    expect(readFileSync(join(outside, '.zshrc'), 'utf8')).toBe('export KEEP=1\n');
    expect(mode(join(outside, '.zshrc'))).toBe(0o644);
    expect(mode(outside)).toBe(0o755);
    expect(() => statSync(join(outside, 'd.jsonl'))).toThrow();
    expect(() => statSync(join(outside, 'checkpoints'))).toThrow();
  });
});

// ─── An owned root that is not above the target (second pass, F6/M70) ───────────

describe.skipIf(process.platform === 'win32')('ensurePrivateDir with an owned root that is not above the target', () => {
  let base: string;
  beforeEach(() => { base = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-unrelated-root-'))); });
  afterEach(() => rmSync(base, { recursive: true, force: true }));
  const modeOf = (path: string) => statSync(path).mode & 0o777;

  it('treats the target as its own root: only the target is made private, nothing above it is tightened', () => {
    // Directories of ours, wider than 0700, above the target. Without the
    // guard the chain climbs from the target to the filesystem root and
    // tightens every one of them that is ours.
    chmodSync(base, 0o755);
    mkdirSync(join(base, 'a'), { mode: 0o755 });
    chmodSync(join(base, 'a'), 0o755);
    mkdirSync(join(base, 'unrelated'), { mode: 0o755 });
    chmodSync(join(base, 'unrelated'), 0o755);

    ensurePrivateDir(join(base, 'a', 'b'), join(base, 'unrelated'));

    expect(modeOf(join(base, 'a', 'b'))).toBe(0o700);
    expect(modeOf(join(base, 'a'))).toBe(0o755);
    expect(modeOf(base)).toBe(0o755);
    expect(modeOf(join(base, 'unrelated'))).toBe(0o755); // not on the path from the target upwards
  });

  it('the same for an owned root that is a sibling of the target\'s parent, or the target\'s own child', () => {
    chmodSync(base, 0o755);
    mkdirSync(join(base, 'a'));
    chmodSync(join(base, 'a'), 0o755);
    ensurePrivateDir(join(base, 'a', 'b'), join(base, 'a', 'b', 'deeper'));
    expect(modeOf(join(base, 'a', 'b'))).toBe(0o700);
    expect(modeOf(join(base, 'a'))).toBe(0o755);
    expect(modeOf(base)).toBe(0o755);
  });

  it('an owned root that IS above the target still has the whole chain from it down made private', () => {
    chmodSync(base, 0o755);
    ensurePrivateDir(join(base, 'root', 'x', 'y'), join(base, 'root'));
    expect(modeOf(join(base, 'root'))).toBe(0o700);
    expect(modeOf(join(base, 'root', 'x'))).toBe(0o700);
    expect(modeOf(join(base, 'root', 'x', 'y'))).toBe(0o700);
    expect(modeOf(base)).toBe(0o755); // above the owned root: not Codeep's
  });
});

// ─── Something that is not a regular file (4.0 security round, second pass, F7) ───

const here = dirname(fileURLToPath(import.meta.url));
/** tsx's loader, by absolute path: the child runs in a directory of its own. */
const TSX_LOADER = pathToFileURL(join(here, '..', '..', 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;

/**
 * writePrivateFile and appendPrivateFile on `path`, in a CHILD process with a
 * timeout: opening a FIFO for writing blocks for good when nobody reads it,
 * and a blocked open in this process would hang the whole test run. Reports
 * for each what it did ('wrote', or the error code/name) and whether the child
 * had to be killed.
 */
function writeInChild(path: string): { timedOut: boolean; write?: string; append?: string } {
  const code = `
    const { writePrivateFile, appendPrivateFile } = await import(${JSON.stringify(join(here, 'privateFiles.ts'))});
    const out = {};
    for (const [name, fn] of [['write', writePrivateFile], ['append', appendPrivateFile]]) {
      try { fn(${JSON.stringify(path)}, 'DATA-THAT-MUST-NOT-ARRIVE'); out[name] = 'wrote'; }
      catch (e) { out[name] = e.code ?? e.name; }
    }
    console.log(JSON.stringify(out));
  `;
  const r = spawnSync(process.execPath, ['--import', TSX_LOADER, '--input-type=module', '-e', code], {
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' },
    encoding: 'utf8',
    timeout: 20_000,
    killSignal: 'SIGKILL',
  });
  if (r.error || r.status === null) return { timedOut: true };
  return { timedOut: false, ...JSON.parse(r.stdout.trim().split('\n').pop()!) };
}

describe.skipIf(process.platform === 'win32')('a target that is not a regular file', () => {
  let dir: string;
  beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-notregular-'))); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('a FIFO nobody reads is refused at once, not waited on', () => {
    const fifo = join(dir, 'history.json');
    execFileSync('mkfifo', [fifo]);
    const r = writeInChild(fifo);
    expect(r.timedOut).toBe(false); // without O_NONBLOCK the open blocks for good
    expect(r.write).toBe('ENXIO');
    expect(r.append).toBe('ENXIO');
  });

  it('a FIFO somebody reads is opened and refused: not a byte arrives', () => {
    const fifo = join(dir, 'history.json');
    execFileSync('mkfifo', [fifo]);
    const reader = openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const r = writeInChild(fifo);
      expect(r.timedOut).toBe(false);
      expect(r.write).toBe('NotARegularFileError');
      expect(r.append).toBe('NotARegularFileError');
      let received = 0;
      try { received = readSync(reader, Buffer.alloc(64), 0, 64, null); } catch (e) { expect((e as NodeJS.ErrnoException).code).toBe('EAGAIN'); }
      expect(received).toBe(0);
    } finally {
      closeSync(reader);
    }
  });

  it('a device is refused', () => {
    expect(() => writePrivateFile('/dev/null', 'x')).toThrow(NotARegularFileError);
    expect(() => appendPrivateFile('/dev/null', 'x')).toThrow(NotARegularFileError);
  });

  it('a directory is refused and stays a directory', () => {
    mkdirSync(join(dir, 'd'));
    expect(() => writePrivateFile(join(dir, 'd'), 'x')).toThrow();
    expect(() => appendPrivateFile(join(dir, 'd'), 'x')).toThrow();
    expect(statSync(join(dir, 'd')).isDirectory()).toBe(true);
  });

  it('a regular file is still written, replaced and appended to', () => {
    writePrivateFile(join(dir, 'f'), 'one');
    appendPrivateFile(join(dir, 'f'), '+two');
    expect(readFileSync(join(dir, 'f'), 'utf8')).toBe('one+two');
    writePrivateFile(join(dir, 'f'), 'three');
    expect(readFileSync(join(dir, 'f'), 'utf8')).toBe('three');
  });
});
