/**
 * The keys corpus, KEYCHAIN DOWN (step 3.4, V0): which key a provider gets, from which source, and what the old stores hold afterwards must stay what 3.14.0
 * did, except for the differences keysAllowlist.ts names (SCHEMA 21 #10, SCHEMA 16.1 / P2 and what L1 and L7 of the 3.4 spec imply).
 *
 * keysDown.json was recorded from the code at HEAD 4a6c153 (before any caller moved). This test runs the same cases against the code as it is
 * now and compares cell by cell. A difference is an error unless an entry of keysAllowlist.ts explains it; an entry that explains nothing is an
 * error too. The OS keychain is replaced by a Map for the whole file (vi.mock below), so no case can touch the real one. See keys.ts for the matrix
 * and for what it leaves out.
 *
 * RECORD MODE (only on the pre-3.4 code): CODEEP_RECORD_KEYS_DOWN=<output path>. It refuses unless the caller files are byte for byte the
 * 4a6c153 ones (git blob hashes below); the script that starts it is snapshots/v4/phase3/step34/evidence/record_keys.py, which extracts
 * `git archive 4a6c153` into a scratch tree, copies the harness files there (with the PRE facade) and runs this file. After the callers moved
 * the corpus must never be recorded again: it would only record the new code against itself.
 */
import { vi } from 'vitest';

// The keychain is DOWN: the native module cannot be loaded (a headless box without libsecret). SmartStorage then keeps keys in the plaintext map.
vi.mock('@napi-rs/keyring', () => { throw new Error('native keyring binary unavailable'); });
vi.mock('../../utils/ratelimit', async () => {
  const { rateState } = await import('./identityState');
  return { checkApiRateLimit: () => { rateState.calls += 1; return { allowed: true }; } };
});
vi.mock('../../utils/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/logger')>()),
  logApiRequest: () => {},
  logApiResponse: () => {},
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}));
vi.mock('../../utils/openrouterPrefs', () => ({ readOpenRouterPreferences: () => ({}) }));
vi.mock('../../utils/tokenTracker', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/tokenTracker')>()),
  recordTokenUsage: () => {},
}));
vi.mock('../../utils/codeepCloud', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/codeepCloud')>()),
  syncProgress: () => {},
}));
vi.mock('../../utils/usageLedger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/usageLedger')>()),
  recordUsageInLedger: () => {},
}));
vi.mock('../../utils/tools', async (importOriginal) => {
  const { state } = await import('./corpusMocks');
  return {
    ...(await importOriginal<typeof import('../../utils/tools')>()),
    getOpenAITools: () => (state.toolsOn ? [{ type: 'function', function: { name: 'tool_a', description: 'd', parameters: { type: 'object' } } }] : []),
    getAnthropicTools: () => (state.toolsOn ? [{ name: 'tool_a', description: 'd', input_schema: { type: 'object' } }] : []),
    formatToolDefinitions: () => 'TOOLS',
  };
});
vi.mock('node:http', async (importOriginal) => {
  const { fakeHttpRequest } = await import('./corpusMocks');
  const actual = await importOriginal<typeof import('node:http')>();
  const fake = { ...actual, request: fakeHttpRequest('http') };
  return { ...fake, default: fake };
});
vi.mock('node:https', async (importOriginal) => {
  const { fakeHttpRequest } = await import('./corpusMocks');
  const actual = await importOriginal<typeof import('node:https')>();
  const fake = { ...actual, request: fakeHttpRequest('https') };
  return { ...fake, default: fake };
});

import { defineKeysSuite } from './keysSuite';

defineKeysSuite({ mode: 'down', corpusFile: 'keysDown.json', recordEnv: 'CODEEP_RECORD_KEYS_DOWN', minimumCases: 300 });
