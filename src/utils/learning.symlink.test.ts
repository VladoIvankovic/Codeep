/**
 * /learn (learnFromProject) and symlinks in the project (4.0 security round,
 * second pass, F1). What it learns — the libraries a file imports, its style —
 * goes into the system prompt, and the files are the repository's to name.
 * Real files, made-up contents.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatPreferencesForPrompt, learnFromProject } from './learning';

let base: string;
let root: string;
let outside: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-learn-')));
  root = join(base, 'repo');
  outside = join(base, 'home');
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(outside);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const CODE = (lib: string) => `import thing from '${lib}';\n${'const value = 1;\n'.repeat(10)}`;

describe('learnFromProject', () => {
  it('learns from a regular file', () => {
    writeFileSync(join(root, 'src', 'a.ts'), CODE('regular-lib'));
    const prefs = learnFromProject(root, ['src/a.ts']);
    expect(prefs.preferredLibraries).toContain('regular-lib');
    expect(formatPreferencesForPrompt(prefs)).toContain('regular-lib');
  });

  it('does not learn from a symlink to a file outside the project', () => {
    writeFileSync(join(outside, 'secret.ts'), CODE('outside-secret-lib'));
    symlinkSync(join(outside, 'secret.ts'), join(root, 'src', 'a.ts'));
    const prefs = learnFromProject(root, ['src/a.ts']);
    expect(prefs.preferredLibraries).not.toContain('outside-secret-lib');
    expect(formatPreferencesForPrompt(prefs)).not.toContain('outside-secret-lib');
  });

  it('does not learn from a symlink to another file inside the project either', () => {
    writeFileSync(join(root, 'src', 'real.ts'), CODE('inside-lib'));
    symlinkSync(join(root, 'src', 'real.ts'), join(root, 'src', 'a.ts'));
    const prefs = learnFromProject(root, ['src/a.ts']);
    expect(prefs.preferredLibraries).not.toContain('inside-lib');
  });

  it('does not learn from a file under a symlinked directory', () => {
    mkdirSync(join(outside, 'dir'));
    writeFileSync(join(outside, 'dir', 'b.ts'), CODE('outside-dir-lib'));
    symlinkSync(join(outside, 'dir'), join(root, 'linked'));
    const prefs = learnFromProject(root, ['linked/b.ts']);
    expect(prefs.preferredLibraries).not.toContain('outside-dir-lib');
  });
});
