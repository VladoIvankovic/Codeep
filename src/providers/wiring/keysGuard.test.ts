/**
 * The two key rules of the guard (keysGuard.ts): who opens the key store, and who names a key variable. Each rule is shown on made-up files both ways, then on the real
 * tree. The real tree's key variable names are the registry's `envKey` names of the 24 built-in providers.
 */
import { describe, expect, it, vi } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALLOWED_KEYCHAIN_IMPORTERS, scanKeyVariableReads, scanKeychainImports, scanKeysTree } from './keysGuard';
import { BUILT_IN_SOURCE, DECLARATION_ORDER } from '../../config/providerRegistry';

// This file reads the whole source tree: about 3 s on a quiet machine against the 5 s default, so a busy one (a simulator, a CI runner) timed it out (step 3.5b1 review).
vi.setConfig({ testTimeout: 30_000 });

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const NAMES: ReadonlySet<string> = new Set(DECLARATION_ORDER.flatMap((id) => [...(BUILT_IN_SOURCE.get(id)?.envKey ?? [])]));

describe('rule 1: who may open utils/keychain', () => {
  const scan = (file: string, text: string) => scanKeychainImports('/repo', file, text);

  it('the real tree: only the three allowed files import it, in any form', () => {
    expect(scanKeysTree(ROOT, NAMES).keychainImports).toEqual([]);
    expect(ALLOWED_KEYCHAIN_IMPORTERS).toEqual(['src/config/index.ts', 'src/config/configStore.ts', 'src/utils/telegramCredentials.ts']);
  });

  it.each([
    ["import { createSecureStorage } from '../utils/keychain';", 'import'],
    ["import { createSecureStorage } from './keychain.js';", 'import'],
    ["import type { SecureStorage } from '../utils/keychain';", 'import'],
    ["export { createSecureStorage } from '../utils/keychain';", 'export from'],
    ["export * from '../utils/keychain';", 'export from'],
    ["const k = await import('../utils/keychain');", 'dynamic import'],
    ["const k = require('../utils/keychain.js');", 'require'],
    ["import k = require('../utils/keychain');", 'import = require'],
    ["type T = import('../utils/keychain').SecureStorage;", 'type import'],
    ["const k = await import(name);", 'import with a computed specifier (cannot be followed)'],
  ])('%s from src/utils/other.ts is a violation (%s)', (text, how) => {
    const found = scan('src/utils/other.ts', text);
    expect(found).toHaveLength(1);
    expect(found[0].how).toBe(how);
    expect(found[0].file).toBe('src/utils/other.ts');
  });

  it('the same line is fine in an allowed file, and a different module with a similar name is fine anywhere', () => {
    for (const file of ALLOWED_KEYCHAIN_IMPORTERS) expect(scan(file, "import { createSecureStorage } from '../utils/keychain';")).toEqual([]);
    expect(scan('src/utils/other.ts', "import { x } from './keychainish';")).toEqual([]);
    expect(scan('src/utils/other.ts', "import { x } from 'keychain';")).toEqual([]);
    expect(scan('src/renderer/other.ts', "import { x } from '../utils/keychain';")).toHaveLength(1);
    expect(scan('src/renderer/other.ts', "import { x } from '../config/keyStore';")).toEqual([]);
  });

  it('a new production file that imports the key store is caught on a copy of the real tree layout', () => {
    expect(scan('src/utils/newFile.ts', "import { createSecureStorage } from './keychain.js';\nexport const k = createSecureStorage({});")).toHaveLength(1);
  });
});

describe('rule 2: who names a key variable', () => {
  const scan = (text: string, allowed: readonly string[] = []) => scanKeyVariableReads('src/utils/other.ts', text, NAMES, allowed);

  it('the registry has the names the rule watches', () => {
    for (const name of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ZAI_API_KEY', 'ZHIPUAI_API_KEY', 'MINIMAX_API_KEY', 'OPENROUTER_API_KEY', 'GOOGLE_API_KEY']) expect(NAMES.has(name), name).toBe(true);
    expect(NAMES.has('OPENAI_BASE_URL')).toBe(false);
  });

  it('the real tree: no production file names one', () => {
    expect(scanKeysTree(ROOT, NAMES).variableReads).toEqual([]);
  });

  it.each([
    ['const k = process.env.OPENAI_API_KEY;', 'OPENAI_API_KEY', 'process.env.NAME'],
    ["const k = process.env['ANTHROPIC_API_KEY'];", 'ANTHROPIC_API_KEY', "process.env['NAME']"],
    ['const k = process.env["ZHIPUAI_API_KEY"] || "";', 'ZHIPUAI_API_KEY', "process.env['NAME']"],
    ['const { OPENAI_API_KEY } = process.env;', 'OPENAI_API_KEY', 'const { NAME } = process.env'],
    ['const { OPENAI_API_KEY: key } = process.env;', 'OPENAI_API_KEY', 'const { NAME } = process.env'],
    ['if (process.env.XAI_API_KEY) go();', 'XAI_API_KEY', 'process.env.NAME'],
    // the same reads behind a type wrapper (review H-1): the wrapper changes the type, not the value
    ['const k = (process.env as any).OPENAI_API_KEY;', 'OPENAI_API_KEY', 'process.env.NAME'],
    ['const k = (<any>process.env).OPENAI_API_KEY;', 'OPENAI_API_KEY', 'process.env.NAME'],
    ['const k = process.env!.OPENAI_API_KEY;', 'OPENAI_API_KEY', 'process.env.NAME'],
    ['const k = (process.env).OPENAI_API_KEY;', 'OPENAI_API_KEY', 'process.env.NAME'],
    ['const k = (process.env satisfies NodeJS.ProcessEnv).OPENAI_API_KEY;', 'OPENAI_API_KEY', 'process.env.NAME'],
    ["const k = (process.env as Record<string, string>)['ANTHROPIC_API_KEY'];", 'ANTHROPIC_API_KEY', "process.env['NAME']"],
    ['const k = (process as any).env.OPENAI_API_KEY;', 'OPENAI_API_KEY', 'process.env.NAME'],
    ['const { OPENAI_API_KEY } = process.env as any;', 'OPENAI_API_KEY', 'const { NAME } = process.env'],
  ])('%s is a violation', (text, name, how) => {
    expect(scan(text)).toEqual([{ file: 'src/utils/other.ts', name, how }]);
  });

  it('other variables, other objects and the resolver\'s own dynamic read are not', () => {
    expect(scan('const u = process.env.OPENAI_BASE_URL;')).toEqual([]);
    expect(scan('const h = process.env.HOME;')).toEqual([]);
    expect(scan('const k = other.env.OPENAI_API_KEY;')).toEqual([]);
    expect(scan('const k = process.env[name];')).toEqual([]);
    expect(scan('const e = { OPENAI_API_KEY: 1 };')).toEqual([]);
    expect(scan('const { HOME } = process.env;')).toEqual([]);
    expect(scan('const k = process.env.OPENAI_API_KEY;', ['src/utils/other.ts'])).toEqual([]);
    // wrapped, but not process.env, or not a key variable: still fine
    expect(scan('const k = (other.env as any).OPENAI_API_KEY;')).toEqual([]);
    expect(scan('const u = (process.env as any).OPENAI_BASE_URL;')).toEqual([]);
    expect(scan('const e = (process.env as any);')).toEqual([]);
  });

  it('what the header admits it does not see really is not seen (so the header is true): the guard is a tripwire, not a proof', () => {
    expect(scan('const e = process.env; const k = e.OPENAI_API_KEY;')).toEqual([]);
    expect(scan("import { env } from 'node:process'; const k = env.OPENAI_API_KEY;")).toEqual([]);
    expect(scan('const k = globalThis.process.env.OPENAI_API_KEY;')).toEqual([]);
    expect(scan("const k = process['env'].OPENAI_API_KEY;")).toEqual([]);
    expect(scan('const k = process.env[name];')).toEqual([]);
    expect(scanKeychainImports('/repo', 'src/utils/other.ts', "import { AsyncEntry } from '@napi-rs/keyring';")).toEqual([]);
    expect(scanKeychainImports('/repo', 'src/utils/other.ts', "const k = createRequire(import.meta.url)('../utils/keychain');")).toEqual([]);
    expect(scanKeychainImports('/repo', 'src/utils/other.ts', "const v = config.get('apiKeys');")).toEqual([]);
  });
});
