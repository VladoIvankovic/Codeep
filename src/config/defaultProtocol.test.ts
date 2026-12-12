/**
 * Step 3.5c1 O3 (review F14): the protocol a provider starts on follows SCHEMA 5 step 3: (b) the first entry whose `preferredBy` names the client `cli`, else (c) the
 * first entry. Until 3.5c1 `defaultStoredProtocol` took the first entry and ignored (b), while `ProviderInfo.noApiKey` honoured it (B section 3 of the 3.5c facts):
 * a provider with `preferredBy: ["cli"]` on its SECOND entry started on the first and was judged keyless by the second. Now both are one reading
 * (providerRegistry.ts `startEntryOf`), and every reader of `defaultStoredProtocol` is driven here with such a provider: setProvider, the key origin of a provider that is
 * not the active one, the reconciliation of a saved choice (selection.ts), the sub-agent's model (agent.ts), a custom bot's model (personalities.ts), the key check
 * (api/index.ts), and `/provider use` without a protocol (renderer/commands/providerMenu.ts).
 * For the 24 built-in templates nothing changes: their `preferredBy` names only `mac` (the wire corpus' `proto` cells are the oracle, protocolOracle.test.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config, keyOriginOf, reconcileSelection, setProvider } from './index';
import { BUILT_IN_SOURCE, defaultStoredProtocol, offeredStoredProtocols, providerInfo, resetProviderSource, setProviderSource } from './providerRegistry';
import { DECLARATION_ORDER } from '../providers/__fixtures__/legacySource';
import type { ProviderSource } from './providerRegistry';
import { coherentSelection } from './selection';
import { resolveDelegateModel } from '../utils/agent';
import { resolvePersonalityRuntimeModel } from '../utils/personalities';
import type { Personality } from '../utils/personalities';
import { validateApiKey } from '../api/index';
import type { ProviderConfig } from '../providers/index';

const CHAT = 'https://chat.example.test/v1';
const CLAUDE = 'https://claude.example.test';

const provider = (id: string, protocols: unknown[]): ProviderConfig => ({
  id, name: `Name of ${id}`, kind: 'generic', envKey: [], flatFee: false, protocols,
  quirks: {}, families: [], request: {}, models: { list: [{ id: 'm' }], endpoint: null },
} as unknown as ProviderConfig);

/** `preferredBy: ["cli"]` on the SECOND entry: SCHEMA 5 step 3 (b) picks it. */
const PREF = provider('pref-x', [{ protocol: 'openai-chat', baseUrl: CHAT }, { protocol: 'anthropic', baseUrl: CLAUDE, preferredBy: ['cli'] }]);
/** The same with `preferredBy: ["mac"]`: (c), the first entry, as for the templates. */
const MAC = provider('mac-x', [{ protocol: 'openai-chat', baseUrl: CHAT }, { protocol: 'anthropic', baseUrl: CLAUDE, preferredBy: ['mac'] }]);
/** keyless on the preferred entry only: `noApiKey` is read from the entry the CLI starts on. */
const KEYLESS_PREF = provider('keyless-pref', [{ protocol: 'openai-chat', baseUrl: CHAT }, { protocol: 'anthropic', baseUrl: CLAUDE, preferredBy: ['cli'], auth: 'none' }]);
/** preferredBy cli on a Responses entry: it is not a base entry (SCHEMA 5 step 2), so (c) applies to the base. */
const RESP_PREF = provider('resp-pref', [{ protocol: 'openai-responses', baseUrl: CHAT, preferredBy: ['cli'] }, { protocol: 'openai-chat', baseUrl: CHAT }, { protocol: 'anthropic', baseUrl: CLAUDE }]);

function sourceOf(extra: ProviderConfig[], withBuiltIn = true): ProviderSource {
  const added = new Map(extra.map((p) => [p.id, p]));
  return {
    get: (id) => added.get(id) ?? (withBuiltIn ? BUILT_IN_SOURCE.get(id) : null),
    ids: () => [...(withBuiltIn ? DECLARATION_ORDER : []), ...added.keys()],
  };
}

const SAVED = ['provider', 'model', 'protocol'] as const;
const saved: Record<string, unknown> = {};
beforeEach(() => {
  for (const k of SAVED) saved[k] = config.get(k);
  setProviderSource(sourceOf([PREF, MAC, KEYLESS_PREF, RESP_PREF]));
});
afterEach(() => {
  resetProviderSource();
  vi.unstubAllGlobals();
  for (const k of SAVED) config.set(k, saved[k] as never);
});

describe('the start protocol is SCHEMA 5 step 3 (b) then (c), one reading with noApiKey', () => {
  it('preferredBy cli on the second entry is the start protocol; preferredBy mac is not', () => {
    expect(offeredStoredProtocols('pref-x')).toEqual(['openai', 'anthropic']);
    expect(defaultStoredProtocol('pref-x')).toBe('anthropic');
    expect(defaultStoredProtocol('mac-x')).toBe('openai');
    expect(defaultStoredProtocol('resp-pref')).toBe('openai');
  });

  it('noApiKey is read from the same entry: keyless on the preferred entry is keyless, keyless elsewhere is not', () => {
    expect(providerInfo('keyless-pref')?.noApiKey).toBe(true);
    expect(defaultStoredProtocol('keyless-pref')).toBe('anthropic');
    const swapped = provider('keyless-first', [{ protocol: 'openai-chat', baseUrl: CHAT, auth: 'none' }, { protocol: 'anthropic', baseUrl: CLAUDE, preferredBy: ['cli'] }]);
    setProviderSource(sourceOf([swapped]));
    expect(providerInfo('keyless-first')?.noApiKey).toBe(false);
    expect(defaultStoredProtocol('keyless-first')).toBe('anthropic');
  });

  it('the 24 templates start where they always did (their preferredBy names only mac)', () => {
    resetProviderSource();
    for (const id of DECLARATION_ORDER) expect(defaultStoredProtocol(id), id).toBe(offeredStoredProtocols(id)[0]);
  });
});

describe('every reader of the start protocol follows it (review F14)', () => {
  it('setProvider writes it', () => {
    config.set('provider', 'z.ai');
    expect(setProvider('pref-x')).toBe(true);
    expect(config.get('protocol')).toBe('anthropic');
    expect(setProvider('mac-x')).toBe(true);
    expect(config.get('protocol')).toBe('openai');
  });

  it('the key origin of a provider that is NOT the active one is the origin of its start entry', () => {
    config.set('provider', 'z.ai');
    expect(keyOriginOf('pref-x')).toBe(CLAUDE);
    expect(keyOriginOf('mac-x')).toBe('https://chat.example.test');
  });

  it('a saved choice with a protocol the provider does not offer is put right to it (coherentSelection, reconcileSelection)', () => {
    expect(coherentSelection('pref-x', 'm', 'garbage')).toMatchObject({ provider: 'pref-x', model: 'm', protocol: 'anthropic', unchanged: false });
    config.set('provider', 'pref-x');
    config.set('model', 'm');
    config.set('protocol', 'garbage' as never);
    expect(reconcileSelection()).toMatchObject({ changed: true, provider: 'pref-x', protocol: 'anthropic' });
  });

  it('the fallback of a choice whose provider is gone starts the fallback provider on its start protocol', () => {
    setProviderSource(sourceOf([PREF], false));
    expect(coherentSelection('gone-provider', 'x', 'openai')).toMatchObject({ provider: 'pref-x', model: 'm', protocol: 'anthropic', providerChanged: true });
  });

  it('a sub-agent and a custom bot that name the provider run on its start protocol', async () => {
    const runtime = await resolveDelegateModel('pref-x/m', { providerId: 'z.ai', model: 'glm-5.3', protocol: 'openai' });
    expect(runtime).toEqual({ providerId: 'pref-x', model: 'm', protocol: 'anthropic' });
    const bot = { name: 'bot', displayName: 'Bot', structured: true, modelPreference: 'pref-x/m' } as unknown as Personality;
    expect(resolvePersonalityRuntimeModel(bot, { providerId: 'z.ai', model: 'x', protocol: 'openai' })).toEqual({ providerId: 'pref-x', model: 'm', protocol: 'anthropic' });
  });

  it('the key check asks the start entry of the provider', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: unknown) => { urls.push(String(url)); return new Response('{}', { status: 401 }); });
    await validateApiKey('sk-candidate-0123456789', 'pref-x');
    expect(urls).toHaveLength(1);
    expect(urls[0].startsWith(`${CLAUDE}/`)).toBe(true);
  });
});
