/**
 * project.ts (the project context that goes into the prompt) and symlinks in
 * the project root (4.0 security round, second pass, F1).
 *
 * getProjectContext, getProjectSummary and getProjectType read package.json and
 * list the directory tree; the project name and the tree are part of the system
 * prompt. A committed `package.json -> ~/.aws/...` must not supply the name, a
 * symlinked directory must not put another directory's names into the tree, and
 * a link does not make the project TypeScript or Python. Real files, made-up
 * contents, a regular-file control for every case.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  detectProjectFeatures, getProjectContext, getProjectSummary, getProjectType, isProjectDirectory, scanDirectory,
} from './project';

let base: string;
let root: string;
let outside: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-project-')));
  root = join(base, 'repo');
  outside = join(base, 'home');
  mkdirSync(root);
  mkdirSync(outside);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const p = (...parts: string[]) => join(root, ...parts);
const out = (...parts: string[]) => join(outside, ...parts);
function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
function link(target: string, path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path);
}

describe('the project name from package.json', () => {
  const OUTSIDE = JSON.stringify({ name: 'outside-pkg-name', devDependencies: { typescript: '^5' } });

  it('a regular package.json names the project (context and summary)', () => {
    put(p('package.json'), JSON.stringify({ name: 'regular-pkg-name' }));
    expect(getProjectContext(root)?.name).toBe('regular-pkg-name');
    expect(getProjectContext(root)?.summary).toContain('regular-pkg-name');
    expect(getProjectSummary(root)?.name).toBe('regular-pkg-name');
  });

  it('a symlink to a file outside the project is not read: the directory name is used', () => {
    put(p('.git', 'HEAD'), 'ref: refs/heads/main\n'); // makes it a project without the manifest
    put(out('package.json'), OUTSIDE);
    link(out('package.json'), p('package.json'));
    const ctx = getProjectContext(root);
    expect(ctx?.name).toBe('repo');
    expect(JSON.stringify(ctx)).not.toContain('outside-pkg-name');
    expect(getProjectSummary(root)?.name).toBe('repo');
  });

  it('a symlink to another file inside the project is not read either', () => {
    put(p('.git', 'HEAD'), 'ref: refs/heads/main\n');
    put(p('docs', 'package.json'), JSON.stringify({ name: 'inside-pkg-name' }));
    link(p('docs', 'package.json'), p('package.json'));
    expect(getProjectContext(root)?.name).toBe('repo');
    expect(getProjectSummary(root)?.name).toBe('repo');
  });
});

describe('the project type', () => {
  it('package.json: a regular file makes a JavaScript project, a link does not', () => {
    put(p('package.json'), '{}');
    expect(getProjectType(root)).toBe('JavaScript/Node.js');
    rmSync(p('package.json'));
    put(out('package.json'), '{}');
    link(out('package.json'), p('package.json'));
    expect(getProjectType(root)).toBe('Unknown');
  });

  it('tsconfig.json and the typescript dependency: a linked tsconfig does not make it TypeScript', () => {
    put(p('package.json'), '{}');
    put(p('tsconfig.json'), '{}');
    expect(getProjectType(root)).toBe('TypeScript/Node.js');
    rmSync(p('tsconfig.json'));
    put(out('tsconfig.json'), '{}');
    link(out('tsconfig.json'), p('tsconfig.json'));
    expect(getProjectType(root)).toBe('JavaScript/Node.js');
  });

  it('a linked package.json does not supply the typescript dependency', () => {
    put(out('package.json'), JSON.stringify({ devDependencies: { typescript: '^5' } }));
    link(out('package.json'), p('package.json'));
    expect(getProjectType(root)).toBe('Unknown');
  });

  for (const file of ['Cargo.toml', 'go.mod', 'requirements.txt', 'setup.py', 'pyproject.toml', 'Gemfile', 'pom.xml', 'build.gradle', 'composer.json', 'mix.exs', 'pubspec.yaml', 'CMakeLists.txt']) {
    it(`${file}: a regular file counts, a link to a file outside the project does not`, () => {
      put(p(file), 'x\n');
      expect(getProjectType(root)).not.toBe('Unknown');
      rmSync(p(file));
      put(out('target'), 'x\n');
      link(out('target'), p(file));
      expect(getProjectType(root)).toBe('Unknown');
    });
  }
});

describe('the directory tree', () => {
  it('a symlinked directory is not walked and not listed, a regular one is', () => {
    put(p('src', 'real.ts'), 'export {};\n');
    put(out('tree', 'leaked-name.ts'), 'export {};\n');
    put(out('tree', 'deeper', 'leaked-deep.ts'), 'export {};\n');
    link(out('tree'), p('linkdir'));
    const files = scanDirectory(root, 3);
    const names = files.map((f) => f.relativePath);
    expect(names).toContain(join('src', 'real.ts'));
    expect(names.join('\n')).not.toContain('linkdir');
    expect(names.join('\n')).not.toContain('leaked');
    expect(JSON.stringify(getProjectContext(root))).not.toContain('leaked');
  });

  it('a symlinked file is not listed', () => {
    put(p('real.ts'), 'export {};\n');
    put(out('secret.ts'), 'export {};\n');
    link(out('secret.ts'), p('linked.ts'));
    expect(scanDirectory(root, 3).map((f) => f.name)).toEqual(['real.ts']);
  });

  it('key files that are links are not reported', () => {
    put(p('README.md'), '# x\n');
    put(out('tsconfig.json'), '{}');
    link(out('tsconfig.json'), p('tsconfig.json'));
    const ctx = getProjectContext(root);
    expect(ctx?.keyFiles).toContain('README.md');
    expect(ctx?.keyFiles).not.toContain('tsconfig.json');
  });
  const KEY_FILES = ['package.json', 'tsconfig.json', 'README.md', '.env.example', 'Cargo.toml', 'go.mod', 'requirements.txt', 'Gemfile', 'pom.xml', 'build.gradle', 'Makefile', 'docker-compose.yml', 'Dockerfile'];
  for (const name of KEY_FILES) {
    it(`getProjectContext: ${name} is a key file when it is real, not when it is a link`, () => {
      put(p(name), name === 'package.json' ? '{}' : 'x\n');
      expect(getProjectContext(root)?.keyFiles).toContain(name);
      rmSync(p(name));
      put(out('target'), 'x\n');
      link(out('target'), p(name));
      expect(getProjectContext(root)?.keyFiles ?? []).not.toContain(name);
    });
  }
});

describe('questions that only ask whether a marker exists', () => {
  // isProjectDirectory is existence only and asks the question config/index.ts's
  // isProjectDirectory asks (existsSync), so that the two never disagree about
  // a folder: a marker that is a link still makes the folder a project.
  // What the marker CONTAINS and which facts it stands for (getProjectType, the
  // scan) is what does not follow links, and is tested above and in
  // projectScanner.symlink.test.ts.
  it('isProjectDirectory: a marker that is a link still counts, as in config/index.ts', () => {
    put(out('target'), 'x\n');
    link(out('target'), p('package.json'));
    expect(isProjectDirectory(root)).toBe(true);
    expect(getProjectType(root)).toBe('Unknown'); // ... but it does not say what kind
  });

  it('isProjectDirectory: an empty folder is not a project', () => {
    expect(isProjectDirectory(root)).toBe(false);
  });

  it('getProjectSummary: a linked README is not a readme', () => {
    put(p('package.json'), '{}');
    put(out('README.md'), '# x\n');
    link(out('README.md'), p('README.md'));
    expect(getProjectSummary(root)?.hasReadme).toBe(false);
    rmSync(p('README.md'));
    put(p('README.md'), '# x\n');
    expect(getProjectSummary(root)?.hasReadme).toBe(true);
  });

  it('getProjectSummary: a linked readme.md (lower case) is not a readme either', () => {
    put(p('package.json'), '{}');
    put(out('readme.md'), '# x\n');
    link(out('readme.md'), p('readme.md'));
    expect(getProjectSummary(root)?.hasReadme).toBe(false);
  });

  // [flag, the files or directories that raise it]
  const FEATURES: Array<[keyof ReturnType<typeof detectProjectFeatures>, Array<[string, 'file' | 'dir']>]> = [
    ['hasGit', [['.git', 'dir']]],
    ['hasPackageJson', [['package.json', 'file']]],
    ['hasTypescript', [['tsconfig.json', 'file']]],
    ['hasPython', [['requirements.txt', 'file'], ['setup.py', 'file'], ['pyproject.toml', 'file']]],
    ['hasDocker', [['Dockerfile', 'file'], ['docker-compose.yml', 'file']]],
    ['hasTests', [['jest.config.js', 'file'], ['jest.config.ts', 'file'], ['pytest.ini', 'file'], ['test', 'dir'], ['tests', 'dir'], ['__tests__', 'dir'], ['spec', 'dir']]],
    ['hasCargo', [['Cargo.toml', 'file']]],
    ['hasGoMod', [['go.mod', 'file']]],
  ];
  for (const [flag, sources] of FEATURES) {
    for (const [name, kind] of sources) {
      it(`detectProjectFeatures: ${name} raises ${String(flag)} when it is real, not when it is a link`, () => {
        if (kind === 'dir') mkdirSync(p(name)); else put(p(name), 'x\n');
        expect(detectProjectFeatures(root)[flag]).toBe(true);
        rmSync(p(name), { recursive: true });
        if (kind === 'dir') mkdirSync(out('target')); else put(out('target'), 'x\n');
        link(out('target'), p(name));
        expect(detectProjectFeatures(root)[flag]).toBe(false);
      });
    }
  }
});
