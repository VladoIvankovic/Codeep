/**
 * Step 3.6a V2: the runner of the migration (config/providerMigration.ts `runProviderMigration`) over a real temporary folder, with the configuration and the approvals as
 * recording fakes (decisions O1, O5, O7, O8). Nothing here opens the configuration store or a key store: the runner only gets callbacks.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { realFs, serialize } from '../providers/index';
import type { FsOps } from '../providers/index';
import type { ApprovedTriple } from './keyApproval';
import { clearUnwrittenMigration, selectProviderSource } from './providerFile';
import { afterMigrationCreated, clearSessionMigrationRecord, EPHEMERAL_REASON, migratedElements, runProviderMigration, sessionMigrationRecord } from './providerMigration';
import type { MigratedAddresses, MigrationDeps, MigrationInputs } from './providerMigration';
import { DISPLAY_ORDER } from './providerRegistry';

const PROXY = { openaiBaseUrl: 'https://proxy.example:8443/v1', customBaseUrl: 'http://gpu.example:8000/v1', ollamaUrl: 'http://o.example:11434' };
const NOW = () => new Date('2026-11-12T10:00:00.000Z');

let dir: string;
let file: string;
interface Calls { record: MigratedAddresses[]; approve: ApprovedTriple[]; session: ApprovedTriple[]; fileExistedAtRecord: boolean[] }
let calls: Calls;

function deps(inputs: MigrationInputs, more: Partial<MigrationDeps> = {}): MigrationDeps {
  return {
    file,
    inputs,
    persistent: true,
    record: (value) => { calls.fileExistedAtRecord.push(existsSync(file)); calls.record.push(value); },
    approve: (triple) => { calls.fileExistedAtRecord.push(existsSync(file)); calls.approve.push(triple); },
    approveForSession: (triple) => { calls.session.push(triple); },
    now: NOW,
    ...more,
  };
}
const idsOfFile = (): string[] => (JSON.parse(readFileSync(file, 'utf8')) as { providers: Array<{ id: string }> }).providers.map((p) => p.id);
const listing = (folder: string): string[] => readdirSync(folder).sort();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'codeep-mig-'));
  file = join(dir, 'providers.json');
  calls = { record: [], approve: [], session: [], fileExistedAtRecord: [] };
});
afterEach(() => {
  clearUnwrittenMigration();
  clearSessionMigrationRecord();
  try { chmodSync(join(dir, 'ro'), 0o755); } catch { /* not made by every test */ }
  rmSync(dir, { recursive: true, force: true });
});

describe('a MISSING file is migrated: one write, then the record, then the approval', () => {
  it('creates the file with the 24 providers in DISPLAY_ORDER and the migrated addresses, records what was applied and approves the proxy for OPENAI_API_KEY', () => {
    const outcome = runProviderMigration(deps(PROXY));
    expect(outcome.status).toBe('created');
    expect(idsOfFile()).toEqual([...DISPLAY_ORDER]);
    expect(readFileSync(file, 'utf8')).toBe(serialize({ schemaVersion: 1, providers: migratedElements(PROXY).elements }));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(listing(dir)).toEqual(['providers.json']); // no .bak (there were no previous bytes), no temporary file
    expect(calls.record).toEqual([{ openai: 'https://proxy.example:8443/v1', custom: 'http://gpu.example:8000/v1', ollama: 'http://o.example:11434/v1', at: '2026-11-12T10:00:00.000Z' }]);
    expect(calls.approve).toEqual([{ id: 'openai', origin: 'https://proxy.example:8443', variable: 'OPENAI_API_KEY' }]);
    expect(calls.session).toEqual([]);
    expect(calls.fileExistedAtRecord).toEqual([true, true]);
    expect(outcome.notice).toBe(`Codeep 4 created ${file} with the 24 built-in providers; from your Codeep 3 settings: OPENAI_BASE_URL \u2192 openai (https://proxy.example:8443), customBaseUrl \u2192 custom (http://gpu.example:8000), ollamaUrl \u2192 ollama (http://o.example:11434).`);
    expect(sessionMigrationRecord()).toBeNull();
  });

  it('a clean 3.x setup (nothing set): the 24 templates, an empty record, no approval, the one-line notice', () => {
    const outcome = runProviderMigration(deps({ ollamaUrl: 'http://localhost:11434' }));
    expect(outcome.status).toBe('created');
    expect(calls.record).toEqual([{ at: '2026-11-12T10:00:00.000Z' }]);
    expect(calls.approve).toEqual([]);
    expect(outcome.notice).toBe(`Codeep 4 created ${file} with the 24 built-in providers.`);
  });

  it('in a throw-away configuration (ephemeral: its settings are the defaults, not the user\'s) NO file is written: this session only, the next launch migrates (review C-CV2)', () => {
    const outcome = runProviderMigration(deps(PROXY, { persistent: false }));
    expect(outcome.status).toBe('unwritten');
    expect(existsSync(file)).toBe(false);
    expect(listing(dir)).toEqual([]);
    expect(selectProviderSource(file).state).toMatchObject({ kind: 'file', unwritten: EPHEMERAL_REASON });
    expect(calls.record).toEqual([]);
    expect(sessionMigrationRecord()).toEqual({ ...migratedElements(PROXY).applied, at: '2026-11-12T10:00:00.000Z' });
    expect(calls.approve).toEqual([]);
    expect(calls.session).toEqual([{ id: 'openai', origin: 'https://proxy.example:8443', variable: 'OPENAI_API_KEY' }]);
    expect(outcome.notice).toBe(`Codeep did not create ${file}: this session cannot save settings, so it cannot read your Codeep 3 settings either; it uses the built-in providers (OPENAI_BASE_URL \u2192 openai (https://proxy.example:8443), customBaseUrl \u2192 custom (http://gpu.example:8000), ollamaUrl \u2192 ollama (http://o.example:11434)) until a launch that can save settings creates the file.`);
    // the next launch, with the real configuration: the migration runs and writes
    clearUnwrittenMigration();
    clearSessionMigrationRecord();
    expect(runProviderMigration(deps(PROXY)).status).toBe('created');
    expect(calls.record).toHaveLength(1);
  });

  it('afterMigrationCreated (also the `codeep provider` create path): a configuration that cannot keep a standing decision approves for this session only', () => {
    afterMigrationCreated(migratedElements(PROXY).applied, deps(PROXY, { persistent: false }));
    expect(calls.approve).toEqual([]);
    expect(calls.session).toEqual([{ id: 'openai', origin: 'https://proxy.example:8443', variable: 'OPENAI_API_KEY' }]);
    afterMigrationCreated(migratedElements(PROXY).applied, deps(PROXY));
    expect(calls.approve).toEqual([{ id: 'openai', origin: 'https://proxy.example:8443', variable: 'OPENAI_API_KEY' }]);
  });

  it('a refused OPENAI_BASE_URL: the template address, the record says rejected, nothing is approved, the notice says which setting', () => {
    const outcome = runProviderMigration(deps({ openaiBaseUrl: 'proxy.example/v1' }));
    expect(outcome.status).toBe('created');
    expect(calls.record).toEqual([{ openai: 'rejected', at: '2026-11-12T10:00:00.000Z' }]);
    expect(calls.approve).toEqual([]);
    expect(outcome.notice).toContain('OPENAI_BASE_URL is not an address Codeep 4 accepts: openai keeps https://api.openai.com/v1');
    expect(outcome.notice).not.toContain('proxy.example');
  });

  it('a configuration that refuses the record keeps it for this session; a refused approval becomes a session approval', () => {
    const outcome = runProviderMigration(deps(PROXY, { record: () => { throw new Error('read-only config'); }, approve: () => { throw new Error('read-only config'); } }));
    expect(outcome.status).toBe('created');
    expect(sessionMigrationRecord()).toEqual({ openai: 'https://proxy.example:8443/v1', custom: 'http://gpu.example:8000/v1', ollama: 'http://o.example:11434/v1', at: '2026-11-12T10:00:00.000Z' });
    expect(calls.session).toEqual([{ id: 'openai', origin: 'https://proxy.example:8443', variable: 'OPENAI_API_KEY' }]);
  });

  it('the folder is made when it is absent', () => {
    file = join(dir, 'deep', 'er', 'providers.json');
    expect(runProviderMigration(deps({})).status).toBe('created');
    expect(idsOfFile()).toHaveLength(24);
  });

  it('a second run finds the file: nothing more is written, recorded or approved', () => {
    runProviderMigration(deps(PROXY));
    const bytes = readFileSync(file);
    const outcome = runProviderMigration(deps({ openaiBaseUrl: 'https://other.example/v1' }));
    expect(outcome).toEqual({ status: 'not-missing', notice: null });
    expect(readFileSync(file).equals(bytes)).toBe(true);
    expect(calls.record).toHaveLength(1);
    expect(calls.approve).toHaveLength(1);
  });
});

describe('never over something that is not a missing file (SCHEMA 1): nothing created, nothing changed, no .bak, nothing recorded', () => {
  const cases: Array<[string, () => void]> = [
    ['a link to nothing', () => symlinkSync(join(dir, 'gone', 'providers.json'), file)],
    ['an unreadable file (not JSON)', () => writeFileSync(file, '{ not json')],
    ['"providers": [] (a deliberate empty setup)', () => writeFileSync(file, '{"schemaVersion":1,"providers":[]}\n')],
    ['a file of a newer version (read only)', () => writeFileSync(file, '{"schemaVersion":2,"providers":[]}\n')],
    ['a folder where the file should be', () => mkdirSync(file)],
    ['a file that is not UTF-8', () => writeFileSync(file, Buffer.from([0xff, 0xfe, 0x00]))],
  ];
  for (const [label, make] of cases) {
    it(label, () => {
      make();
      const before = listing(dir);
      const bytes = lstatSync(file).isFile() ? readFileSync(file) : null;
      const outcome = runProviderMigration(deps(PROXY));
      expect(outcome).toEqual({ status: 'not-missing', notice: null });
      expect(listing(dir)).toEqual(before);
      if (bytes !== null) expect(readFileSync(file).equals(bytes)).toBe(true);
      if (label === 'a link to nothing') expect(existsSync(join(dir, 'gone'))).toBe(false);
      expect(calls).toEqual({ record: [], approve: [], session: [], fileExistedAtRecord: [] });
      expect(sessionMigrationRecord()).toBeNull();
    });
  }
});

describe('another process creates the file first (O7: conflict = success)', () => {
  it('its file stays as it is, and THIS process records and approves nothing', () => {
    const theirs = `${JSON.stringify({ schemaVersion: 1, providers: migratedElements({}).elements }, null, 2)}\n`;
    // the other process links its file in at the very moment this one links
    const racing: FsOps = { ...realFs, link: (existing, created) => { writeFileSync(created, theirs); linkSync(existing, created); } };
    const outcome = runProviderMigration(deps(PROXY, { fs: racing }));
    expect(outcome).toEqual({ status: 'conflict', notice: null });
    expect(readFileSync(file, 'utf8')).toBe(theirs);
    expect(calls).toEqual({ record: [], approve: [], session: [], fileExistedAtRecord: [] });
    expect(sessionMigrationRecord()).toBeNull();
    expect(listing(dir)).toEqual(['providers.json']);
  });
});

describe('another program creates a DELIBERATELY EMPTY file at the same moment (`"providers": []`): never migrated over (expect: missing)', () => {
  it('the empty file stays byte for byte: a create that lost the race never writes its 24 providers into somebody else\'s file', () => {
    const empty = '{"schemaVersion":1,"providers":[]}\n';
    const racing: FsOps = { ...realFs, link: (existing, created) => { writeFileSync(created, empty); linkSync(existing, created); } };
    const outcome = runProviderMigration(deps(PROXY, { fs: racing }));
    expect(outcome).toEqual({ status: 'conflict', notice: null });
    expect(readFileSync(file, 'utf8')).toBe(empty);
    expect(listing(dir)).toEqual(['providers.json']);
    expect(calls).toEqual({ record: [], approve: [], session: [], fileExistedAtRecord: [] });
  });
});

describe('a write that fails (O7): this session uses the migrated providers from memory, nothing is written', () => {
  it('a read-only folder: no file; the source of this session is the migrated set, the record and the approval live in memory; the notice says why', () => {
    mkdirSync(join(dir, 'ro'));
    file = join(dir, 'ro', 'providers.json');
    chmodSync(join(dir, 'ro'), 0o555);
    const outcome = runProviderMigration(deps(PROXY));
    expect(outcome.status).toBe('unwritten');
    expect(existsSync(file)).toBe(false);
    expect(readdirSync(join(dir, 'ro'))).toEqual([]);
    expect(calls.record).toEqual([]);
    expect(calls.approve).toEqual([]);
    expect(calls.session).toEqual([{ id: 'openai', origin: 'https://proxy.example:8443', variable: 'OPENAI_API_KEY' }]);
    expect(sessionMigrationRecord()).toEqual({ openai: 'https://proxy.example:8443/v1', custom: 'http://gpu.example:8000/v1', ollama: 'http://o.example:11434/v1', at: '2026-11-12T10:00:00.000Z' });
    expect(outcome.notice).toMatch(new RegExp(`^Codeep could not create ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(could not [a-z ]+ \\(EACCES\\)\\); this session uses the providers it would hold \\(OPENAI_BASE_URL \u2192 openai \\(https://proxy.example:8443\\), `));
    const selection = selectProviderSource(file);
    expect(selection.state.kind).toBe('file');
    expect(selection.state.unwritten).toMatch(/EACCES/);
    expect([...selection.source.ids()]).toEqual([...DISPLAY_ORDER]);
    expect(selection.source.get('openai')?.protocols.map((e) => e.baseUrl)).toEqual(['https://proxy.example:8443/v1', 'https://api.openai.com/v1']);
    expect(selection.source.get('ollama')?.protocols[0].baseUrl).toBe('http://o.example:11434/v1');
    // another path is not affected
    expect(selectProviderSource(join(dir, 'elsewhere.json')).state.kind).toBe('built-in');
    // the next launch tries again (and fails again): still nothing on disk
    clearUnwrittenMigration();
    expect(runProviderMigration(deps(PROXY)).status).toBe('unwritten');
    expect(readdirSync(join(dir, 'ro'))).toEqual([]);
  });

  it('a file system without hard links (exclusive-unsupported): the same, with its reason', () => {
    const noLinks: FsOps = { ...realFs, link: () => { throw Object.assign(new Error('nope'), { code: 'EPERM' }); } };
    const outcome = runProviderMigration(deps({}, { fs: noLinks }));
    expect(outcome.status).toBe('unwritten');
    expect(outcome.notice).toBe(`Codeep could not create ${file} (this file system cannot create the providers file safely (hard links are not supported: EPERM)); this session uses the providers it would hold.`);
    expect(existsSync(file)).toBe(false);
    expect(listing(dir)).toEqual([]);
    expect(calls.session).toEqual([]);
  });

  it('once the file exists the in-memory providers are not used any more (the file is the source)', () => {
    const noLinks: FsOps = { ...realFs, link: () => { throw Object.assign(new Error('nope'), { code: 'ENOSYS' }); } };
    runProviderMigration(deps(PROXY, { fs: noLinks }));
    writeFileSync(file, `${JSON.stringify({ schemaVersion: 1, providers: [] })}\n`);
    expect(selectProviderSource(file).state.unwritten).toBeUndefined();
    expect([...selectProviderSource(file).source.ids()]).toEqual([]);
  });
});

describe('two PROCESSES migrate at the same moment (real child processes; no configuration store, no key store in them)', () => {
  it('one file, both carry on, the record and the approval are written exactly once (by the one that created it)', async () => {
    const script = join(dir, 'race.mts'); // .mts: the temporary folder has no package.json that says "module"
    const runner = resolve(__dirname, 'providerMigration.ts');
    writeFileSync(script, [
      `import { appendFileSync } from 'node:fs';`,
      `import { runProviderMigration } from ${JSON.stringify(runner)};`,
      `const [file, log, start] = process.argv.slice(2);`,
      `while (Date.now() < Number(start)) { /* both start together */ }`,
      `const outcome = runProviderMigration({ file, inputs: { openaiBaseUrl: 'https://proxy.example:8443/v1' }, persistent: true,`,
      `  record: (v) => appendFileSync(log, JSON.stringify({ pid: process.pid, record: v }) + '\\n'),`,
      `  approve: (t) => appendFileSync(log, JSON.stringify({ pid: process.pid, approve: t }) + '\\n'),`,
      `  approveForSession: (t) => appendFileSync(log, JSON.stringify({ pid: process.pid, session: t }) + '\\n') });`,
      `appendFileSync(log, JSON.stringify({ pid: process.pid, status: outcome.status }) + '\\n');`,
    ].join('\n'));
    const log = join(dir, 'log.jsonl');
    const repo = resolve(__dirname, '..', '..');
    const tsx = join(repo, 'node_modules', 'tsx', 'dist', 'esm', 'index.mjs');
    for (let round = 0; round < 5; round++) {
      rmSync(file, { force: true });
      rmSync(log, { force: true });
      const start = String(Date.now() + 1500);
      const run = () => new Promise<number>((done) => {
        const child = spawn(process.execPath, ['--import', tsx, script, file, log, start], { cwd: repo, stdio: 'ignore', env: { ...process.env } });
        child.on('exit', (code) => done(code ?? -1));
      });
      expect(await Promise.all([run(), run()])).toEqual([0, 0]);
      const lines = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
      const statuses = lines.filter((l) => 'status' in l).map((l) => l.status).sort();
      expect(statuses.length).toBe(2);
      expect(statuses.filter((s) => s === 'created')).toHaveLength(1);
      expect(statuses.every((s) => s === 'created' || s === 'conflict' || s === 'not-missing')).toBe(true);
      const creator = lines.find((l) => l.status === 'created')!.pid;
      expect(lines.filter((l) => 'record' in l).map((l) => l.pid)).toEqual([creator]);
      expect(lines.filter((l) => 'approve' in l).map((l) => l.pid)).toEqual([creator]);
      expect(lines.filter((l) => 'session' in l)).toEqual([]);
      expect(idsOfFile()).toEqual([...DISPLAY_ORDER]);
      expect(readdirSync(dir).filter((n) => n.startsWith('providers.json')).sort()).toEqual(['providers.json']);
    }
  }, 60_000);
});
