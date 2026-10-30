/**
 * The project scanner (/scan, scanProject) and symlinks in the project root
 * (4.0 security round, second pass, F1).
 *
 * The scanner reads the manifests and source files a repository brings, and
 * what it finds goes into intelligence.json and from there into the system
 * prompt that is sent to the provider. A committed `requirements.txt ->
 * ~/.aws/credentials` used to put the target's lines there. Same rule as for
 * `.codeep/**` (projectPaths.readProjectFile): no symlinks, not to a file
 * outside the project and not to one inside it; and a symlink does not count as
 * "this project has a Dockerfile / a tests directory" either.
 *
 * Real files throughout, made-up contents. Each manifest is tested in a project
 * that holds only that manifest (a package.json next to it would end the type
 * detection before the other manifests are even looked at, and the test would
 * pass without proving anything), with a regular-file control in the same
 * layout so that "not read" cannot mean "never reached".
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { generateContextFromIntelligence, scanProject, type ProjectIntelligence } from './projectIntelligence';

let base: string;
let root: string;
let outside: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'codeep-scanner-')));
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

/** Everything the scan leaves behind: the saved object and the text built from it. */
const everything = (intel: ProjectIntelligence) => `${JSON.stringify(intel)}\n${generateContextFromIntelligence(intel)}`;

describe('manifests in the project root', () => {
  interface Manifest {
    file: string;
    /** A regular file of this name: what the scan should find. */
    regular: string;
    /** What the file outside the project holds: must never be found. */
    secret: string;
    type: string;
    found: string[];
    leaked: string[];
  }
  const MANIFESTS: Manifest[] = [
    {
      file: 'package.json',
      regular: JSON.stringify({ name: 'regular-pkg-name', description: 'REGULAR_PKG_DESC', dependencies: { REGULAR_PKG_DEP: '1' }, workspaces: ['packages/*'] }),
      secret: JSON.stringify({ name: 'outside-pkg-name', description: 'OUTSIDE_PKG_DESC', dependencies: { OUTSIDE_PKG_DEP: '1' }, workspaces: ['packages/*'] }),
      type: 'JavaScript/Node.js',
      found: ['regular-pkg-name', 'REGULAR_PKG_DESC', 'REGULAR_PKG_DEP', 'Yarn/npm workspaces'],
      leaked: ['outside-pkg-name', 'OUTSIDE_PKG_DESC', 'OUTSIDE_PKG_DEP', 'Yarn/npm workspaces', 'JavaScript/Node.js'],
    },
    {
      file: 'requirements.txt',
      regular: 'flask\nREGULAR_REQ_DEP==1.0\n',
      secret: 'django\nOUTSIDE_REQ_DEP\naws_secret_access_key = OUTSIDE_SECRET_KEY\n',
      type: 'Python',
      found: ['REGULAR_REQ_DEP', 'Flask'],
      leaked: ['OUTSIDE_REQ_DEP', 'OUTSIDE_SECRET_KEY', 'Django', 'Python'],
    },
    {
      file: 'go.mod',
      regular: 'module example.com/team/regular-go-name\n\ngo 1.21\n',
      secret: 'module example.com/team/outside-go-name\n\ngo 1.21\n',
      type: 'Go',
      found: ['regular-go-name'],
      leaked: ['outside-go-name', '"type":"Go"'],
    },
    {
      file: 'Cargo.toml',
      regular: '[package]\nname = "regular-rust-name"\nversion = "0.1.0"\n',
      secret: '[package]\nname = "outside-rust-name"\nversion = "0.1.0"\n',
      type: 'Rust',
      found: ['regular-rust-name'],
      leaked: ['outside-rust-name', '"type":"Rust"'],
    },
    {
      file: 'composer.json',
      regular: JSON.stringify({ name: 'vendor/regular-php-name', description: 'REGULAR_PHP_DESC', require: { 'laravel/framework': '^11' } }),
      secret: JSON.stringify({ name: 'vendor/outside-php-name', description: 'OUTSIDE_PHP_DESC', require: { 'laravel/framework': '^11' } }),
      type: 'PHP',
      found: ['regular-php-name', 'REGULAR_PHP_DESC', 'Laravel'],
      leaked: ['outside-php-name', 'OUTSIDE_PHP_DESC', 'Laravel', '"type":"PHP"'],
    },
  ];

  for (const m of MANIFESTS) {
    describe(m.file, () => {
      it('a regular file is read', async () => {
        put(p(m.file), m.regular);
        const intel = await scanProject(root);
        expect(intel.type).toBe(m.type);
        for (const marker of m.found) expect(everything(intel)).toContain(marker);
      });

      it('a symlink to a file outside the project is not read, and is not "there"', async () => {
        put(out(m.file), m.secret);
        link(out(m.file), p(m.file));
        const intel = await scanProject(root);
        expect(intel.type).toBe('Unknown');
        for (const marker of m.leaked) expect(everything(intel)).not.toContain(marker);
      });

      it('a symlink to another file inside the project is not read either', async () => {
        put(p('docs', `real-${m.file}`), m.secret);
        link(p('docs', `real-${m.file}`), p(m.file));
        const intel = await scanProject(root);
        expect(intel.type).toBe('Unknown');
        for (const marker of m.leaked) expect(everything(intel)).not.toContain(marker);
      });
    });
  }

  it('requirements.txt: a link is not read when another Python marker makes it a Python project', async () => {
    put(p('pyproject.toml'), '[project]\nname = "x"\n');
    put(out('requirements.txt'), 'django\nOUTSIDE_REQ_DEP\naws_secret_access_key = OUTSIDE_SECRET_KEY\n');
    link(out('requirements.txt'), p('requirements.txt'));
    const intel = await scanProject(root);
    expect(intel.type).toBe('Python');
    expect(intel.dependencies.runtime).toEqual([]);
    expect(everything(intel)).not.toContain('OUTSIDE_REQ_DEP');
    expect(everything(intel)).not.toContain('OUTSIDE_SECRET_KEY');
    expect(everything(intel)).not.toContain('Django');
  });

  it('requirements.txt, pyproject.toml and setup.py: a link does not make it a Python project', async () => {
    for (const file of ['pyproject.toml', 'setup.py']) {
      rmSync(root, { recursive: true, force: true });
      mkdirSync(root);
      put(out(file), 'name = "outside-python"\n');
      link(out(file), p(file));
      expect((await scanProject(root)).type).toBe('Unknown');
      // ... and the same file as a regular file does.
      rmSync(p(file));
      put(p(file), 'name = "regular-python"\n');
      expect((await scanProject(root)).type).toBe('Python');
    }
  });

  it('package.json: the "workspaces" check of the DevOps step does not read a link either', async () => {
    // A regular package.json that is NOT a workspace root, so a link cannot be
    // answered by the type step: only the DevOps step looks for "workspaces".
    put(out('package.json'), JSON.stringify({ name: 'outside-pkg-name', workspaces: ['packages/*'] }));
    link(out('package.json'), p('package.json'));
    const intel = await scanProject(root);
    expect(intel.architecture.monorepoTool).toBeNull();
  });

  it('a manifest over the size limit is skipped', async () => {
    put(p('go.mod'), `module example.com/team/huge-go-name\n${'// x\n'.repeat(300_000)}`);
    expect((await scanProject(root)).type).toBe('Unknown');
  });
});

describe('the files the scan skims', () => {
  const keyFile = (intel: ProjectIntelligence, name: string) => intel.keyFiles.find((k) => k.path === name);

  it('README.md: the first paragraph of a regular file is taken, a link is not read', async () => {
    put(p('README.md'), '# Title\n\nREGULAR_README_PARAGRAPH is what it does.\n');
    expect(keyFile(await scanProject(root), 'README.md')?.summary).toContain('REGULAR_README_PARAGRAPH');

    rmSync(p('README.md'));
    put(out('README.md'), '# Title\n\nOUTSIDE_README_SECRET is not for the provider.\n');
    link(out('README.md'), p('README.md'));
    const intel = await scanProject(root);
    expect(everything(intel)).not.toContain('OUTSIDE_README_SECRET');
    expect(keyFile(intel, 'README.md')).toBeUndefined();
  });

  it('README.md: a link to a file inside the project is not read either', async () => {
    put(p('docs', 'about.md'), '# Title\n\nINSIDE_README_TEXT is not read.\n');
    link(p('docs', 'about.md'), p('README.md'));
    const intel = await scanProject(root);
    expect(everything(intel)).not.toContain('INSIDE_README_TEXT');
    expect(keyFile(intel, 'README.md')).toBeUndefined();
  });

  it('README.md: a long readme is cut, not skipped', async () => {
    put(p('README.md'), `# Title\n\nLONG_README_START\n${'padding line\n'.repeat(200_000)}`);
    expect(keyFile(await scanProject(root), 'README.md')?.summary).toContain('LONG_README_START');
  });

  it('tsconfig.json, .env.example and Dockerfile: regular files are summarised, links are not read', async () => {
    put(p('tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'REGULAR_TARGET', module: 'REGULAR_MODULE' } }));
    put(p('.env.example'), 'A=1\nB=2\nC=3\n');
    put(p('Dockerfile'), 'FROM scratch\n');
    let intel = await scanProject(root);
    expect(keyFile(intel, 'tsconfig.json')?.summary).toContain('REGULAR_TARGET');
    expect(keyFile(intel, '.env.example')?.summary).toBe('3 environment variables');
    expect(keyFile(intel, 'Dockerfile')).toBeDefined();

    for (const f of ['tsconfig.json', '.env.example', 'Dockerfile']) rmSync(p(f));
    put(out('tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'OUTSIDE_TARGET', module: 'OUTSIDE_MODULE' } }));
    put(out('env'), 'S1=1\nS2=2\nS3=3\nS4=4\nS5=5\nS6=6\nS7=7\n');
    put(out('Dockerfile'), 'FROM outside\n');
    link(out('tsconfig.json'), p('tsconfig.json'));
    link(out('env'), p('.env.example'));
    link(out('Dockerfile'), p('Dockerfile'));
    intel = await scanProject(root);
    expect(everything(intel)).not.toContain('OUTSIDE_TARGET');
    expect(everything(intel)).not.toContain('7 environment variables');
    expect(keyFile(intel, 'tsconfig.json')).toBeUndefined();
    expect(keyFile(intel, '.env.example')).toBeUndefined();
    expect(keyFile(intel, 'Dockerfile')).toBeUndefined();
  });

  it('a sample source file that is a link does not decide the code conventions', async () => {
    const tabbed = `function f() {\n${'\tconst a = 1;\n'.repeat(30)}}\n`;
    put(p('src', 'index.ts'), tabbed);
    expect((await scanProject(root)).conventions.indentation).toBe('tabs');

    rmSync(p('src', 'index.ts'));
    put(out('index.ts'), tabbed);
    link(out('index.ts'), p('src', 'index.ts'));
    expect((await scanProject(root)).conventions.indentation).toBe('spaces'); // the default: nothing was read
  });

  it('a symlinked src directory counts as absent: the sample comes from the project root instead', async () => {
    const tabbed = `function f() {\n${'\tconst a = 1;\n'.repeat(30)}}\n`;
    put(out('srcdir', 'other.ts'), `function g() {\n${'  const b = 1;\n'.repeat(30)}}\n`);
    link(out('srcdir'), p('src'));
    put(p('index.ts'), tabbed);
    expect((await scanProject(root)).conventions.indentation).toBe('tabs');
  });

  it('a symlinked src directory is not listed for a sample source file', async () => {
    put(out('srcdir', 'index.ts'), `function f() {\n${'\tconst a = 1;\n'.repeat(30)}}\n`);
    link(out('srcdir'), p('src'));
    expect((await scanProject(root)).conventions.indentation).toBe('spaces');
  });
});

describe('API endpoints found in source files', () => {
  const endpoints = async () => (await scanProject(root)).architecture.apiEndpoints ?? [];

  it('Next.js app router: a regular route file is read, a link is not', async () => {
    put(p('app', 'api', 'regular', 'route.ts'), 'export async function GET() { return new Response("ok"); }\n');
    put(out('route.ts'), 'export async function POST() { return new Response("no"); }\n');
    link(out('route.ts'), p('app', 'api', 'linked', 'route.ts'));
    const found = await endpoints();
    expect(found).toContain('GET /api/regular');
    expect(found.join('\n')).not.toContain('/api/linked');
  });

  it('Express: a regular file is read, a link to a file outside the project is not', async () => {
    put(p('server.js'), "app.get('/regular-route', (req, res) => res.end());\n");
    put(out('other.js'), "app.get('/outside-route-secret', (req, res) => res.end());\n");
    link(out('other.js'), p('linked.js'));
    const found = (await endpoints()).join('\n');
    expect(found).toContain('GET /regular-route');
    expect(found).not.toContain('outside-route-secret');
  });

  it('Express: a link to a file inside the project is not read either', async () => {
    // The target lies where the scan does not walk (node_modules is ignored), so
    // the route can only come from the link.
    put(p('node_modules', 'pkg', 'inner.js'), "app.get('/only-through-the-link', (req, res) => res.end());\n");
    link(p('node_modules', 'pkg', 'inner.js'), p('inner-link.js'));
    expect((await endpoints()).join('\n')).not.toContain('only-through-the-link');
  });

  it('Laravel: a regular routes file is read, a link is not', async () => {
    put(p('routes', 'api.php'), "<?php Route::get('/regular-laravel', fn() => 1);\n");
    put(out('web.php'), "<?php Route::get('/outside-laravel-secret', fn() => 1);\n");
    link(out('web.php'), p('routes', 'web.php'));
    const found = (await endpoints()).join('\n');
    expect(found).toContain('GET /regular-laravel');
    expect(found).not.toContain('outside-laravel-secret');
  });

  it('Laravel: a symlinked routes directory does not exist as far as the scan is concerned', async () => {
    put(out('routes', 'api.php'), "<?php Route::get('/outside-laravel-secret', fn() => 1);\n");
    link(out('routes'), p('routes'));
    expect((await endpoints()).join('\n')).not.toContain('outside-laravel-secret');
  });

  it('Django: a regular urls.py is read, a link is not', async () => {
    put(p('app', 'urls.py'), "urlpatterns = [path('regular-django/', v)]\n");
    put(out('api_urls.py'), "urlpatterns = [path('outside-django-secret/', v)]\n");
    link(out('api_urls.py'), p('app', 'api_urls.py'));
    const found = (await endpoints()).join('\n');
    expect(found).toContain('/regular-django/');
    expect(found).not.toContain('outside-django-secret');
  });

  it('a symlinked directory is not walked for source files', async () => {
    put(out('lib', 'server.js'), "app.get('/outside-dir-secret', (req, res) => res.end());\n");
    link(out('lib'), p('lib'));
    put(out('pages-api', 'leaked-name.ts'), 'export default function h() {}\n');
    link(out('pages-api'), p('pages', 'api', 'linkeddir'));
    const found = (await endpoints()).join('\n');
    expect(found).not.toContain('outside-dir-secret');
    expect(found).not.toContain('leaked-name');
  });
});

describe('the structure counts', () => {
  it('a symlinked directory outside the project is not walked, and a symlinked file is not counted', async () => {
    put(p('real.py'), 'x = 1\n');
    for (let i = 0; i < 6; i++) put(out('tree', `f${i}.rb`), 'x\n');
    put(out('tree', 'deeper', 'g.rb'), 'x\n');
    link(out('tree'), p('linkdir'));
    link(out('tree', 'f0.rb'), p('linkfile.rb'));
    const { structure } = await scanProject(root);
    expect(structure.totalFiles).toBe(1);
    expect(structure.totalDirectories).toBe(0);
    expect(structure.languages).toEqual({ '.py': 1 });
    expect(structure.topDirectories).toEqual([]);
  });
});

describe('facts that only ask whether something exists', () => {
  // [what is looked for, how to make a real one, how to make a link to something outside]
  interface Fact {
    name: string;
    kind: 'file' | 'dir';
    path: string;
    seen: (i: ProjectIntelligence) => boolean;
  }
  const ci = (name: string) => (i: ProjectIntelligence) => i.architecture.ciSystem === name;
  const container = (name: string) => (i: ProjectIntelligence) => (i.architecture.containerization ?? []).includes(name);
  const monorepo = (name: string) => (i: ProjectIntelligence) => i.architecture.monorepoTool === name;
  const testDir = (name: string) => (i: ProjectIntelligence) => i.testing.hasTests && i.testing.testDirectory === name;
  const framework = (name: string) => (i: ProjectIntelligence) => i.testing.framework === name;
  const FACTS: Fact[] = [
    // CI/CD
    { name: '.github/workflows', kind: 'dir', path: join('.github', 'workflows'), seen: ci('GitHub Actions') },
    { name: '.gitlab-ci.yml', kind: 'file', path: '.gitlab-ci.yml', seen: ci('GitLab CI') },
    { name: '.circleci/config.yml', kind: 'file', path: join('.circleci', 'config.yml'), seen: ci('CircleCI') },
    { name: 'azure-pipelines.yml', kind: 'file', path: 'azure-pipelines.yml', seen: ci('Azure Pipelines') },
    { name: '.travis.yml', kind: 'file', path: '.travis.yml', seen: ci('Travis CI') },
    { name: 'Jenkinsfile', kind: 'file', path: 'Jenkinsfile', seen: ci('Jenkins') },
    { name: '.drone.yml', kind: 'file', path: '.drone.yml', seen: ci('Drone CI') },
    // Containers
    { name: 'Dockerfile', kind: 'file', path: 'Dockerfile', seen: container('Docker') },
    { name: 'docker-compose.yml', kind: 'file', path: 'docker-compose.yml', seen: container('docker-compose') },
    { name: 'docker-compose.yaml', kind: 'file', path: 'docker-compose.yaml', seen: container('docker-compose') },
    { name: 'compose.yml', kind: 'file', path: 'compose.yml', seen: container('docker-compose') },
    { name: 'compose.yaml', kind: 'file', path: 'compose.yaml', seen: container('docker-compose') },
    { name: 'k8s', kind: 'dir', path: 'k8s', seen: container('Kubernetes') },
    { name: 'kubernetes', kind: 'dir', path: 'kubernetes', seen: container('Kubernetes') },
    { name: 'Chart.yaml', kind: 'file', path: 'Chart.yaml', seen: container('Helm') },
    // Monorepo tooling
    { name: 'turbo.json', kind: 'file', path: 'turbo.json', seen: monorepo('Turborepo') },
    { name: 'nx.json', kind: 'file', path: 'nx.json', seen: monorepo('Nx') },
    { name: 'lerna.json', kind: 'file', path: 'lerna.json', seen: monorepo('Lerna') },
    { name: 'pnpm-workspace.yaml', kind: 'file', path: 'pnpm-workspace.yaml', seen: monorepo('pnpm workspaces') },
    { name: 'rush.json', kind: 'file', path: 'rush.json', seen: monorepo('Rush') },
    // Tests
    { name: 'test', kind: 'dir', path: 'test', seen: testDir('test') },
    { name: 'tests', kind: 'dir', path: 'tests', seen: testDir('tests') },
    { name: '__tests__', kind: 'dir', path: '__tests__', seen: testDir('__tests__') },
    { name: 'spec', kind: 'dir', path: 'spec', seen: testDir('spec') },
    { name: 'specs', kind: 'dir', path: 'specs', seen: testDir('specs') },
    { name: 'src/__tests__', kind: 'dir', path: join('src', '__tests__'), seen: testDir('src/__tests__') },
    { name: 'jest.config.js', kind: 'file', path: 'jest.config.js', seen: framework('Jest') },
    { name: 'jest.config.ts', kind: 'file', path: 'jest.config.ts', seen: framework('Jest') },
    { name: 'vitest.config.ts', kind: 'file', path: 'vitest.config.ts', seen: framework('Vitest') },
    { name: 'vitest.config.js', kind: 'file', path: 'vitest.config.js', seen: framework('Vitest') },
    { name: 'pytest.ini', kind: 'file', path: 'pytest.ini', seen: framework('Pytest') },
    { name: 'pyproject.toml (for pytest)', kind: 'file', path: 'pyproject.toml', seen: framework('Pytest') },
    // Architecture
    { name: 'src/components', kind: 'dir', path: join('src', 'components'), seen: (i) => i.architecture.patterns.includes('Component-based') },
    { name: 'src/api', kind: 'dir', path: join('src', 'api'), seen: (i) => i.architecture.patterns.includes('Service-oriented') },
    { name: 'src/services', kind: 'dir', path: join('src', 'services'), seen: (i) => i.architecture.patterns.includes('Service-oriented') },
    { name: 'src/hooks', kind: 'dir', path: join('src', 'hooks'), seen: (i) => i.architecture.mainModules.includes('hooks') },
  ];

  for (const f of FACTS) {
    it(`${f.name}: a real ${f.kind} is noticed, a symlink to one outside the project is not`, async () => {
      const make = (at: string) => {
        if (f.kind === 'dir') mkdirSync(at, { recursive: true });
        else put(at, 'x: 1\n');
      };
      make(p(f.path));
      expect(f.seen(await scanProject(root))).toBe(true);

      rmSync(p(f.path), { recursive: true });
      make(out('target'));
      link(out('target'), p(f.path));
      expect(f.seen(await scanProject(root))).toBe(false);
    });
  }


  it('tsconfig.json: a link does not make a Node.js project TypeScript', async () => {
    put(p('package.json'), JSON.stringify({ name: 'regular-pkg-name' }));
    put(p('tsconfig.json'), '{}');
    expect((await scanProject(root)).type).toBe('TypeScript/Node.js');
    rmSync(p('tsconfig.json'));
    put(out('tsconfig.json'), '{}');
    link(out('tsconfig.json'), p('tsconfig.json'));
    expect((await scanProject(root)).type).toBe('JavaScript/Node.js');
  });

  for (const dir of [join('pages', 'api'), join('src', 'pages', 'api')]) {
    it(`${dir}: a symlinked directory is not listed as endpoints, a real one is`, async () => {
      put(p(dir, 'regular-endpoint.ts'), 'export default function h() {}\n');
      expect((await scanProject(root)).architecture.apiEndpoints).toContain('* /api/regular-endpoint');

      rmSync(p(dir), { recursive: true });
      put(out('pages-api', 'leaked-endpoint.ts'), 'export default function h() {}\n');
      link(out('pages-api'), p(dir));
      expect(((await scanProject(root)).architecture.apiEndpoints ?? []).join('\n')).not.toContain('leaked-endpoint');
    });
  }

  it('something under a symlinked directory does not exist either', async () => {
    mkdirSync(out('real-github', 'workflows'), { recursive: true });
    link(out('real-github'), p('.github'));
    expect((await scanProject(root)).architecture.ciSystem).toBeNull();
  });
});
