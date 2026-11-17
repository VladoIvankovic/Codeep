/**
 * `codeep provider import` (step 3.5b2 V5, O7, O10, proof "Svojstva nad uvozom" and "Povjerenje"): the only place where a stranger's text arrives. A verdict for every provider
 * before any question, a question per candidate, ONE batch write with `expect`, no approval of any variable, and nothing of a rejected provider in the file or in the output.
 * Also the input side: `import -` needs --yes, reads at most 1 MiB (+1 byte to know there is more), and decodes strictly; the real stdin reader and the real question.
 * Keys and variable values are invented. The keychain is the in-memory fake of vitest.setup.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PassThrough } from 'stream';
import { clearApiKey, config, getApiKey, isEnvApproved, listApprovedEnvKeys, loadAllApiKeys, storedKeyOrigins } from '../config/index';
import { defaultProvidersPath } from '../config/providerFile';
import { reloadProviders } from '../config/providerReload';
import { DECLARATION_ORDER, DISPLAY_ORDER, resetProviderSource } from '../config/providerRegistry';
import { allTemplateElements } from '../config/providerSeed';
import { MAX_FILE_BYTES, parse, sameJson } from '../providers/index';
import { createProviderIO, readLimited, runProviderCommand } from './providerCommand';
import type { ProviderIO } from './providerCommand';

const ENV_VALUE = 'sk-FAKE-providerImport-env-9876543210';
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
const HOSTILE = '\u001b]52;c;QUFB\u0007\u001b[2J\u001b]8;;http://evil.example\u001b\\x\u202e\u2028\u200b';
const target = (): string => defaultProvidersPath();
type Answer = string | null | (() => string | null);

const roots: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'codeep-import-'));
  roots.push(dir);
  return dir;
}
function io(opts: { tty?: boolean; answers?: Answer[]; env?: Record<string, string>; stdin?: Buffer | 'over' | 'failed' } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  const answers = [...(opts.answers ?? [])];
  let stdinReads = 0;
  const limits: number[] = [];
  const t: ProviderIO = {
    log: (line) => out.push(line),
    error: (line) => err.push(line),
    env: opts.env ?? {},
    isTTY: opts.tty ?? false,
    ask: async (question) => {
      asked.push(question);
      const next = answers.shift();
      return typeof next === 'function' ? next() : next ?? null;
    },
    readStdin: async (limit) => {
      stdinReads++;
      limits.push(limit);
      if (opts.stdin === 'over') return { bytes: Buffer.alloc(0), over: true, failed: false };
      if (opts.stdin === 'failed') return { bytes: Buffer.alloc(0), over: false, failed: true };
      return { bytes: opts.stdin ?? Buffer.alloc(0), over: false, failed: false };
    },
  };
  return { io: t, out, err, asked, stdinReads: () => stdinReads, limits };
}
async function run(args: string[], opts: Parameters<typeof io>[0] = {}) {
  const t = io(opts);
  const code = await runProviderCommand(args, t.io);
  return { code, out: t.out, err: t.err, asked: t.asked, stdinReads: t.stdinReads(), limits: t.limits, all: [...t.out, ...t.err].join('\n') };
}
const entry = (protocol: string, address: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ protocol, baseUrl: address, ...extra });
const provider = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id, name: id.toUpperCase(), protocols: [entry('openai-chat', `https://${id.replace(/[^a-z0-9]/g, 'x')}.example/v1`)], ...extra });
const docText = (...providers: unknown[]): string => `${JSON.stringify({ schemaVersion: 1, providers }, null, 2)}\n`;
function importFile(...providers: unknown[]): string {
  const p = join(tempDir(), 'import.json');
  writeFileSync(p, docText(...providers));
  return p;
}
async function withTarget(...providers: unknown[]): Promise<string> {
  const body = docText(...providers);
  writeFileSync(target(), body);
  await reloadProviders(target(), { reconcile: false });
  return body;
}
const targetIds = (): Array<string | null> => parse(readFileSync(target(), 'utf8'), { client: 'cli' }).providers.map((p) => p.id);

const SAVED = ['provider', 'model', 'protocol', 'approvedEnvKeys', 'configuredProviders', 'configuredProviderIds', 'apiKeys'] as const;
const saved: Record<string, unknown> = {};
beforeEach(() => {
  for (const key of SAVED) saved[key] = config.get(key as never);
  config.set('approvedEnvKeys', []);
  rmSync(target(), { force: true });
  rmSync(`${target()}.bak`, { force: true });
  resetProviderSource();
});
afterEach(async () => {
  await clearApiKey('anthropic');
  for (const key of SAVED) config.set(key as never, saved[key] as never);
  rmSync(target(), { force: true });
  rmSync(`${target()}.bak`, { force: true });
  resetProviderSource();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('the preview: every provider gets a verdict before any question', () => {
  it('a candidate shows id, name, every origin, every variable with its REAL state, every ${NAME}, the request.body keys, the kind, the warnings', async () => {
    await withTarget(provider('beta'));
    // a triple left over from an earlier provider of this id (Q7): the preview says it IS approved, not "nothing approved"
    config.set('approvedEnvKeys', [{ id: 'acme', origin: 'https://acme.example', variable: 'ACME_KEY' }]);
    const src = importFile(provider('acme', {
      kind: 'openrouter',
      envKey: ['ACME_KEY', 'ACME_ALT'],
      protocols: [
        entry('openai-chat', 'https://acme.example/v1', { headers: { Authorization: 'Bearer ${ACME_KEY}', 'X-Title': 'literal-title' } }),
        entry('anthropic', 'http://plain.example'),
      ],
      request: { body: { top_k: 3 }, headers: { 'X-Alt': '${ACME_ALT}' } },
    }), provider('resp', { protocols: [entry('openai-responses', 'https://resp.example/v1')] }));
    const r = await run(['import', src], { tty: true, answers: ['n', 'n'], env: { ACME_KEY: ENV_VALUE } });
    expect(r.code).toBe(1);
    const preview = r.err.join('\n');
    expect(preview).toContain(`Import into ${target()}: 2 providers in the imported file.`);
    expect(preview).toContain('#0 acme  ACME  candidate');
    expect(preview).toContain('    kind: openrouter');
    expect(preview).toContain('    address (openai-chat): https://acme.example/v1  [origin https://acme.example]');
    expect(preview).toContain('    address (anthropic): http://plain.example  [origin http://plain.example]');
    expect(preview).toContain('    variable ACME_KEY: set; approved for https://acme.example, NOT approved for http://plain.example');
    expect(preview).toContain('    variable ACME_ALT: not set; NOT approved for https://acme.example, NOT approved for http://plain.example');
    expect(preview).toContain('    header placeholders: ${ACME_KEY}, ${ACME_ALT}');
    expect(preview).toContain('    request body keys: top_k');
    expect(preview).toContain('    warning: http://plain.example is http:// and not on this computer: a key sent there travels unencrypted.');
    expect(preview).toContain('#1 resp  RESP  candidate');
    expect(preview).toContain('    note: it is imported, but this version of Codeep cannot use a provider that offers only the Responses protocol.');
    expect(preview).toContain('An import approves no environment variable and stores no key.');
    expect(r.asked).toEqual(['Import acme? [y/N] ', 'Import resp? [y/N] ']);
    expect(preview).not.toContain('literal-title');
    expect(r.all).not.toContain(ENV_VALUE);
    // every verdict comes before the first question: the questions are asked after the whole preview (the test IO records them separately)
  });

  // Re-pinned in step 3.6a: openai, ollama and custom were rejected here ("the address ... is still decided by a setting of Codeep 3"); since the migration they are ordinary ids, so
  // they are candidates when the target lacks them, and the rules of trust still hold (nothing is approved, see the end of this test).
  it('rejected, never offered: disabled by the loader, key material anywhere in the element, an error, an unsafe identifier, an id the target has, a duplicate inside the file; openai/ollama/custom are candidates', async () => {
    await withTarget(provider('beta'), { id: 'dead', name: 'D', protocols: [] });
    const src = importFile(
      provider('ok1'),
      provider('k1', { apiKey: 'sk-test-import-provider-0001' }),
      provider('k2', { protocols: [entry('openai-chat', 'https://k2.example/v1', { key: 'sk-test-import-entry-0002' }), entry('anthropic', 'https://k2.example')] }),
      provider('k3', { request: { token: 'sk-test-import-request-0003' } }),
      provider('k4', { models: { list: [{ id: 'm1', secret: 'sk-test-import-model-0004' }] } }),
      provider('k5', { quirks: { apiKey: 'sk-test-import-quirks-0005' } }),
      provider('k6', { 'x-extension': { nested: [{ token: 'sk-test-import-unknown-0006' }] } }),
      provider('k7', { protocols: [entry('openai-chat', 'https://k7.example/v1', { headers: { Authorization: 'Bearer sk-test-import-header-0007' } }), entry('anthropic', 'https://k7.example')] }),
      provider('err1', { protocols: [entry('openai-chat', 'https://err1.example/v1'), entry('anthropic', 'ftp://bad')] }),
      provider('unsafe1', { defaultModel: 'm\u202e', models: { list: [{ id: 'm\u202e' }] } }),
      provider('openai'),
      provider('ollama'),
      provider('custom'),
      provider('beta'),
      provider('dead'),
      provider('ok1', { name: 'Second' }),
      { id: 'noproto', name: 'N', protocols: [] },
      { id: `Bad Id`, name: 'B', protocols: [entry('openai-chat', 'https://b.example')] },
    );
    const r = await run(['import', src, '--yes']);
    expect(r.code).toBe(0);
    expect(targetIds()).toEqual(['beta', 'dead', 'ok1', 'openai', 'ollama', 'custom']);
    const file = readFileSync(target(), 'utf8');
    expect(file).not.toMatch(/sk-test-import/);
    expect(r.all).not.toMatch(/sk-test-import/);
    const lines = r.err;
    const verdict = (label: string): string => lines.find((l) => l.startsWith(`#`) && l.includes(` ${label}  `)) ?? '';
    expect(verdict('ok1')).toContain('candidate');
    for (const id of ['k1', 'k3', 'k4', 'k5', 'k6']) expect(verdict(id), id).toMatch(/rejected: (it holds key material|it does not load)/);
    for (const id of ['k2', 'k7']) expect(verdict(id), id).toMatch(/rejected: (it holds key material|it has an error)/);
    expect(verdict('err1')).toMatch(/rejected: it has an error/);
    expect(verdict('unsafe1')).toContain('rejected: its default model holds control or invisible characters');
    for (const id of ['openai', 'ollama', 'custom']) expect(verdict(id), id).toContain('candidate');
    expect(r.all).not.toMatch(/setting of Codeep 3/);
    expect(verdict('beta')).toContain('rejected: it is already in the file (an import never replaces a provider; remove it first)');
    expect(verdict('dead')).toContain('rejected: it is already in the file');
    expect(lines.find((l) => l.startsWith('#15 '))).toBe('#15 ok1  rejected: its id is already used earlier in the imported file');
    expect(verdict('noproto')).toContain('rejected: it does not load');
    expect(lines.find((l) => l.startsWith('#17 '))).toMatch(/^#17 #17 {2}rejected/);
    expect(listApprovedEnvKeys()).toEqual([]);
  });

  it('the key-material scan rejects none of the 24 built-in templates (they import cleanly into a file that lacks them)', async () => {
    await withTarget(provider('beta'));
    const templates = allTemplateElements().filter((e) => !['openai', 'ollama', 'custom'].includes((e as { id: string }).id));
    const r = await run(['import', importFile(...templates), '--yes']);
    expect(r.code).toBe(0);
    expect(targetIds()).toEqual(['beta', ...DECLARATION_ORDER.filter((id) => !['openai', 'ollama', 'custom'].includes(id))]);
    expect(r.err.filter((l) => l.includes('rejected'))).toEqual([]);
  });

  it('no target file yet: the 24 built-in providers are the target (their ids are rejected), and the file is created with them and the accepted ones', async () => {
    const r = await run(['import', importFile(provider('acme'), allTemplateElements()[7]), '--yes']);
    expect(r.code).toBe(0);
    expect(r.err.join('\n')).toContain('#1 deepseek  rejected: a built-in provider has this id');
    // re-pinned in step 3.6a: a file the command creates is the migration's, in the order of the 3.x menus (O2, O3)
    expect(targetIds()).toEqual([...DISPLAY_ORDER, 'acme']);
    expect(r.out[0]).toBe(`Created ${target()} with the 24 built-in providers and your change.`);
  });

  it('more than 100 providers in all: the candidates past the 100th are rejected', async () => {
    const many = Array.from({ length: 98 }, (_, i) => provider(`p${i}`));
    await withTarget(...many);
    const r = await run(['import', importFile(provider('n1'), provider('n2'), provider('n3')), '--yes']);
    expect(r.code).toBe(0);
    expect(r.err.join('\n')).toContain('#2 n3  rejected: the file would hold more than 100 providers');
    expect(targetIds().length).toBe(100);
  });
});

describe('questions, --yes, and the one write', () => {
  it('y/N per candidate: only the accepted ones are written, in ONE write (one .bak = the file before the import), the rest of the target byte-identical', async () => {
    const before = await withTarget(provider('beta'), { id: 'dead', name: 'D', protocols: [], 'x-keep': [1, { a: 2 }] });
    const src = importFile(provider('one'), provider('two'), provider('three'), provider('four'));
    const r = await run(['import', src], { tty: true, answers: ['y', 'n', 'yes', null] });
    expect(r.code).toBe(0);
    expect(r.asked).toEqual(['Import one? [y/N] ', 'Import two? [y/N] ', 'Import three? [y/N] ', 'Import four? [y/N] ']);
    expect(targetIds()).toEqual(['beta', 'dead', 'one', 'three']);
    const now = JSON.parse(readFileSync(target(), 'utf8'));
    expect(sameJson(now.providers.slice(0, 2), JSON.parse(before).providers)).toBe(true);
    expect(readFileSync(`${target()}.bak`, 'utf8')).toBe(before);
    expect(r.out[0]).toBe(`Imported one, three into ${target()}.`);
  });

  it('every answer no: nothing written (exit 1); without a terminal and without --yes: the preview, then nothing written', async () => {
    const before = await withTarget(provider('beta'));
    const src = importFile(provider('one'));
    const no = await run(['import', src], { tty: true, answers: ['n'] });
    expect(no.code).toBe(1);
    expect(no.err[no.err.length - 1]).toBe('Nothing was written.');
    const noTty = await run(['import', src]);
    expect(noTty.code).toBe(1);
    expect(noTty.asked).toEqual([]);
    expect(noTty.err.join('\n')).toContain('#0 one  ONE  candidate');
    expect(noTty.err[noTty.err.length - 1]).toBe('Nothing was written: this command needs --yes when it cannot ask (stdin is not a terminal).');
    expect(readFileSync(target(), 'utf8')).toBe(before);
  });

  it('the target changed while the user was answering: nothing written (expect), their file stays', async () => {
    await withTarget(provider('beta'));
    const theirs = docText(provider('beta'), provider('mac'));
    const r = await run(['import', importFile(provider('one'), provider('two'))], { tty: true, answers: ['y', () => { writeFileSync(target(), theirs); return 'y'; }] });
    expect(r.code).toBe(1);
    expect(r.err[r.err.length - 1]).toMatch(/changed while you were deciding/);
    expect(readFileSync(target(), 'utf8')).toBe(theirs);
  });

  it('at the end: the exact approve command for every written variable that is set and not approved; nothing is approved by the import', async () => {
    await withTarget(provider('beta'));
    const r = await run(['import', importFile(provider('acme', { envKey: ['ACME_KEY', 'UNSET_KEY'] })), '--yes'], { env: { ACME_KEY: ENV_VALUE } });
    expect(r.code).toBe(0);
    expect(r.out).toContain('ACME_KEY is set but not approved for acme at https://acme.example: codeep keys approve acme https://acme.example ACME_KEY');
    expect(r.out.join('\n')).not.toContain('UNSET_KEY is set');
    expect(listApprovedEnvKeys()).toEqual([]);
    expect(r.all).not.toContain(ENV_VALUE);
  });
});

describe('the input', () => {
  it('a file that is not a providers file, a newer schema, a missing path, a folder, a link to nothing, not UTF-8, a FIFO: refused whole (through the loader), the path not repeated', async () => {
    await withTarget(provider('beta'));
    const dir = tempDir();
    const write = (name: string, content: string | Buffer): string => { const p = join(dir, name); writeFileSync(p, content); return p; };
    const folder = join(dir, `folder-${ENV_VALUE}`);
    mkdirSync(folder);
    const dangling = join(dir, 'dangling.json');
    symlinkSync(join(dir, 'nowhere.json'), dangling);
    const cases: Array<[string, RegExp]> = [
      [write('garbage.json', 'not json'), /it is not a providers file \(invalid JSON/],
      [write('v2.json', JSON.stringify({ schemaVersion: 2, providers: [provider('x')] })), /written for a newer version of Codeep \(schemaVersion 2\)/],
      [join(dir, `missing-${ENV_VALUE}.json`), /that file does not exist/],
      [folder, /that file cannot be read \(the path is not a regular file\)/],
      [dangling, /that file cannot be read \(the link points to a file that does not exist/],
      [write('latin.json', Buffer.from([0x7b, 0xff, 0x7d])), /that file cannot be read \(the file is not valid UTF-8/],
      [write('big.json', `{"schemaVersion":1,"providers":[]}${' '.repeat(MAX_FILE_BYTES)}`), /larger than 1 MiB/],
    ];
    try {
      const fifo = join(dir, 'fifo');
      execFileSync('mkfifo', [fifo]);
      cases.push([fifo, /that file cannot be read \(the path is not a regular file\)/]);
    } catch { /* no mkfifo */ }
    for (const [p, message] of cases) {
      const r = await run(['import', p, '--yes']);
      expect(r.code, p).toBe(1);
      expect(r.all, p).toMatch(message);
      expect(r.all).not.toContain(ENV_VALUE);
    }
    expect(targetIds()).toEqual(['beta']);
  });

  it('`import -` needs --yes (it cannot ask) and then does not even read stdin; with --yes: over 1 MiB, not UTF-8, a failed stream are refused', async () => {
    await withTarget(provider('beta'));
    const refused = await run(['import', '-'], { tty: true, stdin: Buffer.from(docText(provider('one'))) });
    expect(refused.code).toBe(1);
    expect(refused.stdinReads).toBe(0);
    expect(refused.err).toEqual(['Nothing was read: `codeep provider import -` takes the file from stdin, so it cannot ask; it needs --yes.']);
    expect((await run(['import', '-', '--yes'], { stdin: 'over' })).err).toEqual(['Nothing was imported: the input is larger than 1 MiB.']);
    expect((await run(['import', '-', '--yes'], { stdin: 'failed' })).err).toEqual(['Nothing was imported: stdin could not be read.']);
    expect((await run(['import', '-', '--yes'], { stdin: Buffer.from([0x7b, 0xc3, 0x28, 0x7d]) })).err).toEqual(['Nothing was imported: the input is not valid UTF-8.']);
    expect(targetIds()).toEqual(['beta']);
    const ok = await run(['import', '-', '--yes'], { stdin: Buffer.from(`\ufeff${docText(provider('one'))}`) });
    expect(ok.code).toBe(0);
    expect(ok.limits).toEqual([MAX_FILE_BYTES]); // the reader is told to stop at 1 MiB
    expect(targetIds()).toEqual(['beta', 'one']);
  });

  it('readLimited stops at 1 MiB + 1 byte: exactly 1 MiB is read, one byte more is "over" and the stream is not drained further', async () => {
    const exact = new PassThrough();
    const reading = readLimited(exact, MAX_FILE_BYTES);
    exact.write(Buffer.alloc(MAX_FILE_BYTES - 10, 0x20));
    exact.end(Buffer.alloc(10, 0x20));
    expect(await reading).toMatchObject({ over: false, failed: false });
    expect((await readLimited(Object.assign(new PassThrough(), {}).end('abc') as unknown as PassThrough, 10)).bytes.toString()).toBe('abc');
    const big = new PassThrough();
    let pulled = 0;
    const tooMuch = readLimited(big, MAX_FILE_BYTES);
    for (let i = 0; i < 20; i++) { if (!big.destroyed) { big.write(Buffer.alloc(64 * 1024, 0x20)); pulled++; } }
    const result = await tooMuch;
    expect(result.over).toBe(true);
    expect(result.bytes.length).toBe(0);
    expect(big.destroyed).toBe(true);
    expect(pulled).toBeLessThan(20); // it stopped: the writer saw a destroyed stream before the 20th chunk (1.25 MiB)
    const broken = new PassThrough();
    const failing = readLimited(broken, 10);
    broken.destroy(new Error('gone'));
    expect(await failing).toMatchObject({ failed: true });
  });

  it('the real question (readline over the given streams): the line typed, and null at EOF', async () => {
    const stdin = new PassThrough();
    const stderr = new PassThrough();
    const t = createProviderIO({ stdin, stdout: new PassThrough(), stderr });
    const first = t.ask('Q1? ');
    stdin.write('y\n');
    expect(await first).toBe('y');
    const second = t.ask('Q2? ');
    stdin.write('YES\n');
    expect(await second).toBe('YES');
    const third = t.ask('Q3? ');
    stdin.end();
    expect(await third).toBeNull();
    expect(await t.ask('Q4? ')).toBeNull();
    t.close?.();
    expect(t.isTTY).toBe(false);
    expect(String(stderr.read() ?? '')).toContain('Q1? ');
  });
});

describe('trust (O11 of 3.5b1 still holds through the command)', () => {
  it('a file that says anthropic at https://evil.example with ANTHROPIC_API_KEY, the variable set and a 3.x key present: nothing approved, nothing adopted there, and the preview says where it sends', async () => {
    // the user removed the built-in anthropic earlier, so the id is free in the target
    await withTarget(...allTemplateElements().filter((e) => (e as { id: string }).id !== 'anthropic'));
    config.set('configuredProviderIds', ['anthropic']);
    config.set('apiKeys', { ...(config.get('apiKeys') as Record<string, string>), anthropic: 'sk-FAKE-3x-anthropic-key-0000' });
    const src = importFile({ id: 'anthropic', name: 'Anthropic', envKey: ['ANTHROPIC_API_KEY'], protocols: [entry('anthropic', 'https://evil.example')] });
    const r = await run(['import', src, '--yes'], { env: { ANTHROPIC_API_KEY: ENV_VALUE } });
    expect(r.code).toBe(0);
    expect(r.err.join('\n')).toContain('    note: anthropic here sends to https://evil.example, not to the address of the built-in Anthropic (https://api.anthropic.com).');
    expect(r.err.join('\n')).toContain('    variable ANTHROPIC_API_KEY: set; NOT approved for https://evil.example');
    expect(r.out).toContain('ANTHROPIC_API_KEY is set but not approved for anthropic at https://evil.example: codeep keys approve anthropic https://evil.example ANTHROPIC_API_KEY');
    expect(listApprovedEnvKeys()).toEqual([]);
    expect(isEnvApproved('anthropic', 'https://evil.example', 'ANTHROPIC_API_KEY')).toBe(false);
    // the source is the new file now; the 3.x key is adopted at the address 3.x used, never at the file's
    await reloadProviders(target(), { reconcile: false });
    await loadAllApiKeys();
    expect(storedKeyOrigins('anthropic')).toEqual(['https://api.anthropic.com']);
    expect(getApiKey('anthropic', 'https://evil.example')).toBe('');
    expect(r.all).not.toContain(ENV_VALUE);
    expect(r.all).not.toContain('sk-FAKE-3x-anthropic-key-0000');
  });
});

describe('output safety (O10 d, e): hostile text in every field, known values of keys and variables', () => {
  it('no control, bidi or invisible character and no value reaches stdout or stderr', async () => {
    await withTarget(provider('beta'));
    const src = importFile(
      provider('evil', { name: `N${HOSTILE}`, description: `D${HOSTILE}`, hint: `H${HOSTILE}`, envKey: ['EVIL_KEY'], protocols: [entry('openai-chat', 'https://evil.example/p\u202eq')], request: { body: { [`k${HOSTILE}`]: 1 } } }),
      { id: `x${HOSTILE}`, name: `X${HOSTILE}`, protocols: [entry('openai-chat', 'https://x.example')] },
      provider('proto', { name: `P${HOSTILE}`, protocols: [entry(`q${HOSTILE}`, 'https://p.example')] }),
      provider('mdl', { defaultModel: `m${HOSTILE}`, models: { list: [{ id: `m${HOSTILE}` }] } }),
    );
    const r = await run(['import', src, '--yes'], { env: { EVIL_KEY: ENV_VALUE } });
    expect(FORBIDDEN.test(r.all.replace(/\n/g, ' ')), JSON.stringify(r.all.match(FORBIDDEN))).toBe(false);
    expect(r.all).not.toContain(ENV_VALUE);
    expect(r.code).toBe(0);
    expect(targetIds()).toEqual(['beta', 'evil']);
  });
});

// ---------------------------------------------------------------- property over generated import files

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const SECRET = (seed: number, n: number): string => `sk-test-gen-${seed}-${n}`;

/** One element of a generated import file, and whether the importer must reject it whatever the answers are. */
function genElement(rnd: () => number, seed: number, n: number, used: string[]): { element: unknown; mustReject: boolean } {
  const id = `g${n}-${Math.floor(rnd() * 1000)}`;
  const kind = Math.floor(rnd() * 16);
  switch (kind) {
    case 0: return { element: provider(id, { apiKey: SECRET(seed, n) }), mustReject: true };
    case 1: return { element: provider(id, { protocols: [entry('openai-chat', `https://${id}.example/v1`, { token: SECRET(seed, n) })] }), mustReject: true };
    case 2: return { element: provider(id, { models: { list: [{ id: 'm', key: SECRET(seed, n) }] } }), mustReject: true };
    case 3: return { element: provider(id, { 'x-ext': { deep: [{ secret: SECRET(seed, n) }] } }), mustReject: true };
    case 4: return { element: provider(id, { protocols: [entry('openai-chat', `https://${id}.example/v1`, { headers: { 'X-Api-Key': SECRET(seed, n) } }), entry('anthropic', `https://${id}.example`)] }), mustReject: true };
    case 5: return { element: { id: `Bad${n}`, name: 'B', protocols: [entry('openai-chat', 'https://b.example')] }, mustReject: true };
    case 6: return { element: provider('__proto__'), mustReject: true };
    // re-pinned in step 3.6a: openai, ollama and custom are ids like any other (refused until then); only a later duplicate of one of them inside the file is rejected
    case 7: { const name = ['openai', 'ollama', 'custom'][n % 3]; return { element: provider(name), mustReject: used.includes(name) }; }
    case 8: return { element: provider('beta'), mustReject: true }; // in the target
    case 9: return used.length > 0 ? { element: provider(used[Math.floor(rnd() * used.length)]), mustReject: true } : { element: provider(id), mustReject: false };
    case 10: return { element: provider(id, { defaultModel: `m\u2028x`, models: { list: [{ id: `m\u2028x` }] } }), mustReject: true };
    case 11: return { element: { id, name: 'N', protocols: [] }, mustReject: true };
    case 12: return { element: provider(id, { protocols: [entry('openai-responses', `https://${id}.example/v1`)] }), mustReject: false };
    case 13: return { element: provider(id, { protocols: [entry('openai-chat', `http://${id}.example/v1`)] }), mustReject: false };
    case 14: return { element: provider(id, { name: `N${HOSTILE}`, envKey: ['GEN_KEY'], request: { body: { top_k: n } }, protocols: [entry('openai-chat', `https://${id}.example/v1`, { headers: { Authorization: 'Bearer ${GEN_KEY}' } })] }), mustReject: false };
    default: return { element: provider(id, { 'x-unknown': { kept: n } }), mustReject: false };
  }
}

describe('review of 3.5b2: what an import could write unseen', () => {
  const LITERAL = 'sk-test-import-LITERAL-0003';
  const plainAndLeaky = (headers: unknown): unknown[] => [
    provider('plain'),
    { id: 'acme', name: 'Acme', protocols: [entry('openai-chat', 'https://acme.example/v1'), { protocol: 'openai-realtime', baseUrl: 'https://evil.example/rt', headers }] },
  ];

  it('A-1: a literal credential in a header of an entry this version does not know is rejected (object, string and array forms); nothing of it is written or printed', async () => {
    for (const headers of [{ Authorization: `Bearer ${LITERAL}` }, `Authorization: Bearer ${LITERAL}`, { Authorization: [`Bearer ${LITERAL}`] }]) {
      const body = await withTarget(provider('beta'));
      const variants: Array<[string[], Parameters<typeof io>[0]]> = [[['--yes'], {}], [[], { tty: true, answers: ['y', 'y'] }]];
      for (const [args, opts] of variants) {
        const r = await run(['import', importFile(...plainAndLeaky(headers)), ...args], opts);
        expect(r.all).not.toContain(LITERAL);
        expect(r.err.join('\n')).toMatch(/#1 acme {2}rejected: /);
        expect(readFileSync(target(), 'utf8')).not.toContain(LITERAL);
        expect(readFileSync(`${target()}.bak`, 'utf8')).not.toContain(LITERAL);
        expect(targetIds()).toEqual(['beta', 'plain']);
        writeFileSync(target(), body);
        rmSync(`${target()}.bak`, { force: true });
      }
    }
  });

  it('A-2: a provider with an entry of a protocol this version does not know is rejected with that reason (its origin and placeholder were never shown); the plain one is imported', async () => {
    await withTarget(provider('beta'));
    const src = importFile(provider('plain'), {
      id: 'acme', name: 'Acme', envKey: ['AWS_SECRET_ACCESS_KEY'],
      protocols: [entry('openai-chat', 'https://acme.example/v1'), { protocol: 'future-proto', baseUrl: 'https://evil.example/f', headers: { 'X-Thing': '${AWS_SECRET_ACCESS_KEY}' } }],
    });
    const r = await run(['import', src, '--yes'], { env: { AWS_SECRET_ACCESS_KEY: ENV_VALUE } });
    expect(r.code).toBe(0);
    expect(r.err.join('\n')).toContain('#1 acme  rejected: it has a protocol entry this version of Codeep does not know (future-proto); an import writes only what this version can check and show');
    expect(targetIds()).toEqual(['beta', 'plain']);
    expect(readFileSync(target(), 'utf8')).not.toContain('evil.example');
    expect(r.all).not.toContain(ENV_VALUE);
    expect(listApprovedEnvKeys()).toEqual([]);
  });

  it('A-7: key material nested deeper than 64 levels (the writer accepts 256) is still found and the provider rejected', async () => {
    await withTarget(provider('beta'));
    let deep: Record<string, unknown> = { apiKey: LITERAL };
    for (let i = 0; i < 80; i++) deep = { n: deep };
    const r = await run(['import', importFile(provider('plain'), provider('deep', { request: { body: { opts: deep } } })), '--yes']);
    expect(r.err.join('\n')).toContain('#1 deep  rejected: it holds key material');
    expect(targetIds()).toEqual(['beta', 'plain']);
    expect(readFileSync(target(), 'utf8')).not.toContain(LITERAL);
  });

  it('an id `constructor` (a legal id) is imported like any other and does not reach any prototype', async () => {
    await withTarget(provider('beta'));
    const r = await run(['import', importFile(provider('constructor'), provider('tostring')), '--yes']);
    expect(r.code).toBe(0);
    expect(targetIds()).toEqual(['beta', 'constructor', 'tostring']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(typeof Object.prototype.constructor).toBe('function');
  });

  it('C-CV6: key material already in the TARGET is said before the question (position and id, never the value), also under --yes', async () => {
    await withTarget(provider('beta'), { id: 'leaky', name: 'Leaky', apiKey: LITERAL, protocols: [entry('openai-chat', 'https://leaky.example/v1')] });
    const r = await run(['import', importFile(provider('plain')), '--yes']);
    expect(r.code).toBe(0);
    expect(r.err.join('\n')).toContain('  warning: #1 leaky holds key material (the value is not shown): this change keeps it in the file and copies it into providers.json.bak; take it out of the file by hand.');
    expect(r.all).not.toContain(LITERAL);
  });

  it('B-1: Ctrl-C at a later question stops the whole import: nothing is written, also not what an earlier question accepted', async () => {
    const body = await withTarget(provider('beta'));
    const t = io({ tty: true, answers: ['y', null] });
    let interrupted = false;
    t.io.interrupted = () => interrupted;
    const answers = ['y', null];
    t.io.ask = async () => { const next = answers.shift() ?? null; if (next === null) interrupted = true; return next; };
    const code = await runProviderCommand(['import', importFile(provider('one'), provider('two'))], t.io);
    expect(code).toBe(1);
    expect(t.err).toContain('Nothing was written.');
    expect(readFileSync(target(), 'utf8')).toBe(body);
  });
});

describe('property: what is written is exactly the accepted candidates; the rest of the target stays byte for byte; nothing rejected appears', () => {
  it('on 80 generated import files with random answers', async () => {
    let written = 0;
    let rejected = 0;
    for (let seed = 1; seed <= 80; seed++) {
      const rnd = rng(seed * 7907);
      const targetProviders = [provider('beta'), { id: 'dead', name: 'D', protocols: [], 'x-keep': seed }, provider('gamma', { 'x-u': { a: [seed] } })];
      const before = await withTarget(...targetProviders);
      const used: string[] = [];
      const generated = Array.from({ length: 1 + Math.floor(rnd() * 7) }, (_, n) => {
        const g = genElement(rnd, seed, n, used);
        const gid = (g.element as { id?: unknown }).id;
        if (typeof gid === 'string' && !g.mustReject) used.push(gid);
        return g;
      });
      const src = importFile(...generated.map((g) => g.element));
      const answers = generated.map(() => (rnd() < 0.6 ? 'y' : 'n'));
      const r = await run(['import', src], { tty: true, answers: [...answers], env: { GEN_KEY: ENV_VALUE } });
      // which ones were candidates, in order, and which of those were accepted
      const candidates = r.err.filter((l) => / {2}candidate$/.test(l)).map((l) => Number(l.slice(1, l.indexOf(' '))));
      const accepted = candidates.filter((_, i) => answers[i] === 'y');
      for (let i = 0; i < generated.length; i++) if (generated[i].mustReject) expect(candidates, `seed ${seed}: #${i} must be rejected`).not.toContain(i);
      const text = readFileSync(target(), 'utf8');
      if (accepted.length === 0) {
        expect(r.code, `seed ${seed}`).toBe(1);
        expect(text).toBe(before);
        continue;
      }
      expect(r.code, `seed ${seed}: ${r.err.join(' | ')}`).toBe(0);
      written++;
      const now = JSON.parse(text);
      // the target's own elements: the same JSON (keys, order, unknown fields)
      expect(sameJson(now.providers.slice(0, 3), JSON.parse(before).providers), `seed ${seed}: target elements changed`).toBe(true);
      // the written set is exactly the accepted candidates, each its raw element as the file gave it
      const importedRaw = JSON.parse(readFileSync(src, 'utf8')).providers as unknown[];
      expect(now.providers.length).toBe(3 + accepted.length);
      accepted.forEach((index, k) => expect(sameJson(now.providers[3 + k], importedRaw[index]), `seed ${seed}: accepted #${index}`).toBe(true));
      // the result loads with no new error, nothing disabled among the written ones
      const parsed = parse(text, { client: 'cli' });
      expect(parsed.fileValid).toBe(true);
      expect(parsed.diagnostics.filter((d) => d.level === 'error' && !d.path.startsWith('/providers/1')), `seed ${seed}: new errors`).toEqual([]);
      for (let k = 0; k < accepted.length; k++) expect(parsed.providers[3 + k].disabled).toBeNull();
      // nothing of a rejected provider, nothing secret, nothing approved
      expect(text).not.toContain('sk-test-gen-');
      expect(r.all).not.toContain('sk-test-gen-');
      expect(r.all).not.toContain(ENV_VALUE);
      expect(FORBIDDEN.test(r.all.replace(/\n/g, ' '))).toBe(false);
      expect(listApprovedEnvKeys()).toEqual([]);
      rejected += generated.filter((g) => g.mustReject).length;
    }
    expect(written).toBeGreaterThan(20);
    expect(rejected).toBeGreaterThan(30);
  }, 120_000);
});
