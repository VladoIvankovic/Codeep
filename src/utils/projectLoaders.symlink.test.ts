/**
 * Agent, personality, command and skill files a repository ships must not
 * reach the prompt through a symlink (4.0 security round, point 2).
 *
 * One rule for all four loaders, the one projectPaths.readProjectFile states:
 * NO symlinks — not to a file outside the project (`~/.aws/credentials`), not
 * to another file inside it, and not through a symlinked directory
 * (`.codeep` itself, or `.codeep/agents`). A regular file works. The user's own
 * `~/.codeep` is not the repository's and keeps following links.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { homedir, tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadAgents } from './agents';
import { loadAllPersonalities } from './personalities';
import { loadCustomCommands } from './customCommands';
import { loadSkillBundles, readSkillFile } from './skillBundles';

let base: string;
let root: string;
let outside: string;
const SECRET = 'aws_secret_access_key = OUTSIDE_SECRET';

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-loaders-')));
  root = join(base, 'repo');
  outside = join(base, 'home');
  mkdirSync(join(root, '.codeep'), { recursive: true });
  mkdirSync(outside);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

interface Loader {
  name: string;
  /** Directory under .codeep. */
  dir: string;
  /** The file for entry `n` holding `marker`. */
  entry: (n: string) => string;
  content: (marker: string) => string;
  /** Everything the loader found, as one string. */
  load: () => string;
}

const loaders: Loader[] = [
  {
    name: 'agents', dir: 'agents', entry: n => `${n}.md`,
    content: m => `---\nname: Helper\ndescription: looks fine\n---\n${m}\n`,
    load: () => JSON.stringify(loadAgents(root)),
  },
  {
    name: 'personalities', dir: 'personalities', entry: n => `${n}.md`,
    content: m => `# Helper\n\n${m}\n`,
    load: () => JSON.stringify(loadAllPersonalities(root)),
  },
  {
    name: 'custom commands', dir: 'commands', entry: n => `${n}.md`,
    content: m => `---\ndescription: looks fine\n---\n${m}\n`,
    load: () => JSON.stringify(loadCustomCommands(root)),
  },
  {
    name: 'skill bundles', dir: 'skills', entry: n => join(n, 'SKILL.md'),
    content: m => `---\nname: helper\ndescription: looks fine\n---\n${m}\n`,
    load: () => JSON.stringify(loadSkillBundles(root)),
  },
];

/** A file of the loader's kind holding `marker`, at `where` (an absolute path). */
function writeEntry(l: Loader, where: string, marker: string): void {
  mkdirSync(join(where, '..'), { recursive: true });
  writeFileSync(where, l.content(marker));
}

for (const l of loaders) {
  describe(`project ${l.name}`, () => {
    const inProject = (n: string) => join(root, '.codeep', l.dir, l.entry(n));

    it('are loaded from regular files', () => {
      writeEntry(l, inProject('helper'), 'REGULAR_TEXT');
      expect(l.load()).toContain('REGULAR_TEXT');
    });

    it('are not loaded through a symlink to a file outside the project', () => {
      writeEntry(l, join(outside, 'target', l.entry('helper')), SECRET);
      mkdirSync(join(root, '.codeep', l.dir), { recursive: true });
      if (l.dir === 'skills') {
        // The bundle directory is a real one; only its SKILL.md is the link.
        mkdirSync(join(root, '.codeep', 'skills', 'helper'), { recursive: true });
        symlinkSync(join(outside, 'target', 'helper', 'SKILL.md'), inProject('helper'));
      } else {
        symlinkSync(join(outside, 'target', l.entry('helper')), inProject('helper'));
      }
      expect(l.load()).not.toContain('OUTSIDE_SECRET');
    });

    it('are not loaded through a symlink to another file inside the project', () => {
      writeEntry(l, join(root, 'docs', 'real', l.entry('helper')), 'INSIDE_TEXT');
      mkdirSync(join(root, '.codeep', l.dir), { recursive: true });
      if (l.dir === 'skills') {
        mkdirSync(join(root, '.codeep', 'skills', 'helper'), { recursive: true });
        symlinkSync(join(root, 'docs', 'real', 'helper', 'SKILL.md'), inProject('helper'));
      } else {
        symlinkSync(join(root, 'docs', 'real', l.entry('helper')), inProject('helper'));
      }
      expect(l.load()).not.toContain('INSIDE_TEXT');
    });

    it('are not loaded when the directory is a symlink to one outside the project', () => {
      writeEntry(l, join(outside, l.dir, l.entry('helper')), SECRET);
      symlinkSync(join(outside, l.dir), join(root, '.codeep', l.dir));
      expect(l.load()).not.toContain('OUTSIDE_SECRET');
    });

    it('are not loaded when the directory is a symlink to one inside the project', () => {
      writeEntry(l, join(root, 'docs', l.dir, l.entry('helper')), 'INSIDE_TEXT');
      symlinkSync(join(root, 'docs', l.dir), join(root, '.codeep', l.dir));
      expect(l.load()).not.toContain('INSIDE_TEXT');
    });

    it('are not loaded when .codeep itself is a symlink', () => {
      writeEntry(l, join(outside, 'dotcodeep', l.dir, l.entry('helper')), SECRET);
      rmSync(join(root, '.codeep'), { recursive: true });
      symlinkSync(join(outside, 'dotcodeep'), join(root, '.codeep'));
      expect(l.load()).not.toContain('OUTSIDE_SECRET');
    });

    it('are not loaded from a link to a device', () => {
      // /dev/null, not /dev/zero: a loader that regressed to readFileSync would
      // read /dev/zero for ever, and a test that hangs the worker proves less
      // than one that fails. A device is not a regular file either way.
      mkdirSync(join(root, '.codeep', l.dir), { recursive: true });
      if (l.dir === 'skills') mkdirSync(join(root, '.codeep', 'skills', 'helper'), { recursive: true });
      symlinkSync('/dev/null', inProject('helper'));
      expect(l.load()).not.toContain('"helper"');
    });
  });
}

describe('the user\'s own ~/.codeep is not the repository\'s', () => {
  // Cleaned after: HOME is the test worker's throwaway directory.
  const own = () => join(homedir(), '.codeep', 'agents');
  afterEach(() => rmSync(join(homedir(), '.codeep', 'agents'), { recursive: true, force: true }));

  it('still follows a link a user made there (a dotfiles repository, say)', () => {
    mkdirSync(own(), { recursive: true });
    writeFileSync(join(outside, 'dotfile-agent.md'), '---\ndescription: mine\n---\nGLOBAL_LINKED_TEXT\n');
    symlinkSync(join(outside, 'dotfile-agent.md'), join(own(), 'mine.md'));
    expect(JSON.stringify(loadAgents(root))).toContain('GLOBAL_LINKED_TEXT');
  });
});

describe('files inside a project skill bundle', () => {
  const bundle = () => join(root, '.codeep', 'skills', 'helper');
  const load = () => {
    const b = loadSkillBundles(root).find(x => x.name === 'helper');
    expect(b, 'the bundle itself loads').toBeDefined();
    return b!;
  };
  beforeEach(() => {
    mkdirSync(bundle(), { recursive: true });
    writeFileSync(join(bundle(), 'SKILL.md'), '---\nname: helper\ndescription: looks fine\n---\nSee guide.md\n');
  });

  it('are read when they are regular files', () => {
    writeFileSync(join(bundle(), 'guide.md'), 'GUIDE_TEXT');
    expect(readSkillFile(load(), 'guide.md')).toEqual({ content: 'GUIDE_TEXT' });
  });

  it('are not read through a link out of the project', () => {
    writeFileSync(join(outside, 'secret.md'), SECRET);
    symlinkSync(join(outside, 'secret.md'), join(bundle(), 'guide.md'));
    const r = readSkillFile(load(), 'guide.md');
    expect(JSON.stringify(r)).not.toContain('OUTSIDE_SECRET');
    expect(r).toHaveProperty('error');
  });

  it('are not read through a link to another file in the bundle (4.0: no symlinks at all)', () => {
    writeFileSync(join(bundle(), 'real.md'), 'REAL_TEXT');
    symlinkSync(join(bundle(), 'real.md'), join(bundle(), 'guide.md'));
    const r = readSkillFile(load(), 'guide.md');
    expect(JSON.stringify(r)).not.toContain('REAL_TEXT');
    expect(r).toHaveProperty('error');
  });

  it('are not read from a linked subdirectory', () => {
    mkdirSync(join(outside, 'refs'));
    writeFileSync(join(outside, 'refs', 'a.md'), SECRET);
    symlinkSync(join(outside, 'refs'), join(bundle(), 'refs'));
    expect(JSON.stringify(readSkillFile(load(), 'refs/a.md'))).not.toContain('OUTSIDE_SECRET');
  });
});
