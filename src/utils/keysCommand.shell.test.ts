/**
 * The command that the "key missing" sentences tell the user to paste must not be a way to run another command (review C-CV1 of step 3.5a).
 *
 * The URL parser keeps `; $ ( ) { } , &`, quotes and the backtick inside a host, and `originOf` returns the host unchanged, so an address that comes from an override
 * (OPENAI_BASE_URL, customBaseUrl, ollamaUrl) or from a provider file could turn `codeep keys approve <id> <origin> <VARIABLE>` into several commands once pasted.
 * `approveCommand` therefore prints the origin only when it is plain (`isPlainOrigin`) and a quoted placeholder otherwise. These tests PASTE the printed command into
 * real shells that have a stub `codeep` (a shell function that records its arguments) and look for the file the injected `touch` would create. The only thing that is
 * ever written is that marker, inside a temporary folder. Fake keys only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { config, keyMissingMessage, resolveBaseUrl } from '../config/index';
import { approveCommand, missingKeySentence } from '../config/keyApproval';
import { isPlainOrigin, originOf } from '../config/keyOrigin';
import { assertAuthHeaderSent, keyNotConfigured, resetOmittedWarnings, snapshotRequestTarget, warnOmittedOnce } from '../api/requestTarget';
import { envApprovalNotice, runKeysCommand } from './keysCommand';
import { sourceOfElements } from '../config/providerFile';
import { migratedElements } from '../config/providerMigration';
import { openaiBaseUrlNotice } from '../config/providerReload';
import { resetProviderSource, setProviderSource } from '../config/providerRegistry';
import { logger } from './logger';

// The URL parser lower-cases the host, so no upper-case name survives, and `/ : \ | < > ? # @ [ ] ^` and a space end or break a host. What is left is enough:
// bash: `{touch,mark}` (brace expansion). zsh does not expand a lone {a,b} command word; its `(s.x.)` flag splits ONE word into two with the lower-case flag:
// `$(${(s.x.)${v=touchxmark}})` runs `touch mark`. Both parts sit in one host and are accepted unchanged by the parser, by originOf and by the loader's pattern.
const HOSTILE = 'https://a.example;{touch,mark};$(${(s.x.)${v=touchxmark}});x.example/v1';
const HOSTILE_ORIGIN = 'https://a.example;{touch,mark};$(${(s.x.)${v=touchxmark}});x.example';
const SECRET = 'sk-test-0001-shell';

const available = (shell: string): boolean => {
  const r = spawnSync(shell, ['-c', 'true'], { encoding: 'utf8' });
  return r.error === undefined && r.status === 0;
};
const SHELLS = ['bash', 'zsh'].filter(available);

/** Pastes `command` into `shell` with a stub `codeep`; reports whether the injected `touch mark` ran, and what the stub saw. */
function paste(shell: string, command: string): { ran: boolean; stubArgs: string } {
  const dir = mkdtempSync(join(tmpdir(), 'codeep-paste-'));
  try {
    const r = spawnSync(shell, ['-c', `codeep() { printf '%s\\n' "$*" >> stub.log; }\n${command}\n`], { cwd: dir, encoding: 'utf8' });
    expect(r.error).toBeUndefined();
    return { ran: existsSync(join(dir, 'mark')), stubArgs: existsSync(join(dir, 'stub.log')) ? readFileSync(join(dir, 'stub.log'), 'utf8') : '' };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const commandIn = (text: string): string => {
  const match = /`(codeep keys approve [^`]*)`/.exec(text);
  expect(match, text).not.toBeNull();
  return match![1];
};

// (the configuration of a worker persists across test files, so what this file sets is put back: the environment, the provider, the protocol, the approvals)
const saved: Record<string, string | undefined> = {};
let savedConfig: { provider: unknown; protocol: unknown; approvedEnvKeys: unknown };
beforeEach(() => {
  for (const name of ['OPENAI_API_KEY', 'OPENAI_BASE_URL']) { saved[name] = process.env[name]; delete process.env[name]; }
  savedConfig = { provider: config.get('provider'), protocol: config.get('protocol'), approvedEnvKeys: config.get('approvedEnvKeys') };
  config.set('approvedEnvKeys', []);
  config.set('provider', 'openai');
  config.set('protocol', 'openai');
  resetOmittedWarnings();
});
afterEach(() => {
  resetProviderSource();
  for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  config.set('approvedEnvKeys', savedConfig.approvedEnvKeys as never);
  config.set('provider', savedConfig.provider as never);
  config.set('protocol', savedConfig.protocol as never);
});

describe.skipIf(SHELLS.length === 0)('the command a sentence tells the user to paste cannot run another command', () => {
  it('the hostile host is accepted unchanged by originOf (the premise), and a benign origin pasted into the shells runs nothing (the control)', () => {
    expect(originOf(HOSTILE)).toBe(HOSTILE_ORIGIN);
    expect(isPlainOrigin(HOSTILE_ORIGIN)).toBe(false);
    const benign = missingKeySentence({ providerId: 'openai', providerName: 'OpenAI', origin: 'https://proxy.example.test', unapprovedVariable: 'OPENAI_API_KEY', otherOrigin: null });
    for (const shell of SHELLS) {
      const r = paste(shell, commandIn(benign));
      expect(r.ran, shell).toBe(false);
      expect(r.stubArgs.trim(), shell).toBe('keys approve openai https://proxy.example.test OPENAI_API_KEY');
    }
  });

  // Re-pinned in step 3.6a O6: the hostile address reaches the request through the providers FILE (the migration of an OPENAI_BASE_URL that held it), not through the variable.
  it('the run error, `codeep keys list` and the notice at start, with the real configuration and the hostile address in the file (migrated from OPENAI_BASE_URL), run nothing', async () => {
    process.env.OPENAI_API_KEY = SECRET;
    setProviderSource(sourceOfElements(migratedElements({ openaiBaseUrl: HOSTILE }).elements));
    const address = resolveBaseUrl('openai', 'openai');
    expect(address).toBe(HOSTILE);
    const target = snapshotRequestTarget('openai', 'openai', address!);
    expect(target.origin).toBe(HOSTILE_ORIGIN);
    expect(target.apiKey).toBe('');
    const error = keyNotConfigured(target);
    expect(error.status).toBe(401);
    expect(keyMissingMessage('openai', target.origin)).toBe(error.message);
    const out: string[] = [];
    await runKeysCommand(['list'], { log: (line) => out.push(line), error: (line) => out.push(line), env: process.env });
    const notice = envApprovalNotice('openai');
    expect(notice).not.toBeNull();
    const listLine = out.find((line) => line.trim().startsWith('codeep keys approve'));
    expect(listLine).toBeDefined();
    for (const shell of SHELLS) {
      expect(paste(shell, commandIn(error.message)).ran, `run error in ${shell}`).toBe(false);
      expect(paste(shell, listLine!.trim()).ran, `keys list in ${shell}`).toBe(false);
      expect(paste(shell, commandIn(notice!)).ran, `notice in ${shell}`).toBe(false);
    }
    expect(JSON.stringify([error.message, out, notice])).not.toContain(SECRET);
  });

  it('the start notice about an OPENAI_BASE_URL the file does not follow (3.6a O6) prints a placeholder for the hostile address, and pasted it runs nothing', () => {
    process.env.OPENAI_BASE_URL = HOSTILE;
    const notice = openaiBaseUrlNotice('/home/u/.codeep/providers.json');
    expect(notice).not.toBeNull();
    const command = /Change it with: (codeep provider set-url .*)$/.exec(notice!)?.[1] ?? '';
    expect(command).toBe('codeep provider set-url openai --protocol openai-chat "<address>"');
    for (const shell of SHELLS) expect(paste(shell, command).ran, shell).toBe(false);
    // the control: a plain proxy is printed whole
    process.env.OPENAI_BASE_URL = 'https://proxy.example.test/v1';
    expect(openaiBaseUrlNotice('/p')).toContain('Change it with: codeep provider set-url openai --protocol openai-chat https://proxy.example.test/v1');
  });

  it('the sentence of an auth header taken from ${VAR} (N3) and the line logged once for another header say the same, and run nothing', () => {
    const origin = originOf(HOSTILE)!;
    let message = '';
    try { assertAuthHeaderSent({ auth: 'bearer', omitted: [{ header: 'Authorization', variable: 'GW_TOKEN', reason: 'not-approved' }] }, { providerId: 'gw', origin }); } catch (error) { message = (error as Error).message; }
    expect(message).toContain('codeep keys approve gw "<address>" GW_TOKEN');
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      warnOmittedOnce('gw', origin, 'bearer', [{ header: 'X-Org', variable: 'GW_ORG', reason: 'not-approved' }]);
      const line = String(warn.mock.calls[0][0]);
      expect(line).toContain('codeep keys approve gw "<address>" GW_ORG');
      for (const shell of SHELLS) {
        expect(paste(shell, commandIn(message)).ran, `N3 in ${shell}`).toBe(false);
        expect(paste(shell, commandIn(line)).ran, `warning in ${shell}`).toBe(false);
      }
    } finally {
      warn.mockRestore();
    }
  });

  it('what the shell receives is one command with the placeholder and nothing else', () => {
    const r = paste(SHELLS[0], approveCommand('gw', originOf(HOSTILE)!, 'GW_TOKEN'));
    expect(r.ran).toBe(false);
    expect(r.stubArgs.trim()).toBe('keys approve gw <address> GW_TOKEN');
  });
});

describe('isPlainOrigin and approveCommand: plain origins are printed as they are, everything else as a placeholder', () => {
  it('every host of the built-in providers, a port, an IPv6 literal, punycode and an underscore host are plain and unchanged', () => {
    for (const origin of ['https://api.openai.com', 'https://api.z.ai', 'http://localhost:11434', 'http://127.0.0.1:8000', 'http://[::1]:8080', 'https://xn--pi-uka.example', 'http://my_service:8000', 'https://api.z.ai.']) {
      expect(originOf(origin), origin).toBe(origin);
      expect(isPlainOrigin(origin), origin).toBe(true);
      expect(approveCommand('gw', origin, 'GW_TOKEN'), origin).toBe(`codeep keys approve gw ${origin} GW_TOKEN`);
    }
  });

  it('a host with a shell metacharacter, another scheme and no origin at all are not plain', () => {
    for (const origin of ['https://a.example;x.example', 'https://a.example$(id)', 'https://a`id`.example', 'https://a&b.example', "https://a'b.example", 'https://a"b.example', 'https://a~b.example', 'https://a{b,c}.example', 'https://a(b).example', 'ftp://a.example', 'https://', '']) {
      expect(isPlainOrigin(origin), origin).toBe(false);
      expect(approveCommand('gw', origin, 'GW_TOKEN'), origin).toBe('codeep keys approve gw "<address>" GW_TOKEN');
    }
    for (const notOrigin of [undefined, null, 5, {}]) expect(isPlainOrigin(notOrigin)).toBe(false);
  });
});
