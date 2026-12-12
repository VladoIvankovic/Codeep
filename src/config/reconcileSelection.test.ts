/**
 * The saved choice stays coherent when the providers change (step 3.5b1 V6, O6 and O7): `reconcileSelection`, `applyProfile` and the fallback of `getCurrentProvider`,
 * `ProviderInfo.unusable` and `firstUsableProviderId`. The real configuration module (isolated per worker by vitest.setup.ts), sources injected into the registry.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyProfile, config, getCurrentProvider, reconcileSelection, setProvider } from './index';
import type { Profile } from './index';
import { BUILT_IN_SOURCE, UNUSABLE_RESPONSES_ONLY, declaredProviders, defaultStoredProtocol, firstUsableProviderId, listProviders, offeredStoredProtocols, providerInfo, resetProviderSource, setProviderSource } from './providerRegistry';
import { DECLARATION_ORDER } from '../providers/__fixtures__/legacySource';
import { coherentSelection } from './selection';
import { sourceFromTexts } from '../providers/wiring/cloneSource';

type Entry = { protocol: string; baseUrl: string };
const doc = (id: string, protocols: Entry[], extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ schemaVersion: 1, providers: [{ id, name: id.toUpperCase(), protocols, ...extra }] });
const chat = (host: string): Entry => ({ protocol: 'openai-chat', baseUrl: `https://${host}.example/v1` });
const anthropic = (host: string): Entry => ({ protocol: 'anthropic', baseUrl: `https://${host}.example` });
const responses = (host: string): Entry => ({ protocol: 'openai-responses', baseUrl: `https://${host}.example/v1` });

/** Installs a source of these providers, in this order. */
function install(texts: Record<string, string>, order: string[] = Object.keys(texts)): void {
  setProviderSource(sourceFromTexts(texts, order));
}
const ALPHA = doc('alpha', [chat('alpha')], { defaultModel: 'alpha-1' });
const BETA = doc('beta', [anthropic('beta')], { defaultModel: 'beta-1' });
const GAMMA = doc('gamma', [chat('gamma'), anthropic('gamma')], { defaultModel: 'gamma-1' });
const RESP = doc('resp', [responses('resp')], { defaultModel: 'resp-1' });

const saved: Record<string, unknown> = {};
beforeEach(() => {
  for (const key of ['provider', 'model', 'protocol']) saved[key] = config.get(key as 'provider');
});
afterEach(() => {
  resetProviderSource();
  vi.restoreAllMocks();
  for (const key of ['provider', 'model', 'protocol']) config.set(key as 'provider', saved[key] as never);
});

function choose(provider: string, model: string, protocol: string | undefined): void {
  config.set('provider', provider);
  config.set('model', model);
  if (protocol === undefined) config.delete('protocol'); else config.set('protocol', protocol as never);
}
const chosen = (): [unknown, unknown, unknown] => [config.get('provider'), config.get('model'), config.get('protocol')];

const profile = (provider: string, model: string, protocol: string): Profile => ({
  name: 'p', createdAt: '2026-11-10T00:00:00.000Z', provider, model, protocol: protocol as 'openai', temperature: 0.5, maxTokens: 1000, language: 'en',
  agentMode: 'off', agentConfirmation: 'dangerous', agentAutoCommit: false,
});

describe('ProviderInfo.unusable and firstUsableProviderId (O7)', () => {
  it('none of the 24 built-in providers is unusable, and the lists carry the field', () => {
    for (const id of DECLARATION_ORDER) expect(providerInfo(id)?.unusable, id).toBeNull();
    expect(declaredProviders().every((p) => p.unusable === null)).toBe(true);
    expect(listProviders().every((p) => p.unusable === null)).toBe(true);
    expect(firstUsableProviderId()).toBe('z.ai');
  });

  it('a provider that offers only the Responses protocol exists, is listed WITH a reason, and cannot be selected', () => {
    install({ resp: RESP, alpha: ALPHA });
    const info = providerInfo('resp');
    expect(info?.unusable).toBe(UNUSABLE_RESPONSES_ONLY);
    expect(info?.unusable).toMatch(/only the Responses protocol/);
    expect(offeredStoredProtocols('resp')).toEqual([]);
    expect(declaredProviders().map((p) => [p.id, p.unusable === null])).toEqual([['resp', false], ['alpha', true]]);
    expect(listProviders().map((p) => [p.id, p.unusable === null])).toEqual([['resp', false], ['alpha', true]]);
    choose('alpha', 'm', 'openai');
    expect(setProvider('resp')).toBe(false);
    expect(chosen()).toEqual(['alpha', 'm', 'openai']);
    expect(defaultStoredProtocol('resp')).toBeUndefined();
  });

  it('a provider with a chat entry AND a Responses entry is usable; the first usable one skips the others', () => {
    install({ resp: RESP, both: doc('both', [chat('both'), responses('both')]), alpha: ALPHA });
    expect(providerInfo('both')?.unusable).toBeNull();
    expect(firstUsableProviderId()).toBe('both');
    install({ resp: RESP, alpha: ALPHA });
    expect(firstUsableProviderId()).toBe('alpha');
    install({ resp: RESP });
    expect(firstUsableProviderId()).toBeUndefined();
    setProviderSource({ ids: () => [], get: () => null });
    expect(firstUsableProviderId()).toBeUndefined();
  });
});

describe('coherentSelection: the rules, from the registry alone', () => {
  it('a usable provider that offers the protocol: unchanged', () => {
    install({ gamma: GAMMA });
    expect(coherentSelection('gamma', 'typed', 'anthropic')).toMatchObject({ provider: 'gamma', model: 'typed', protocol: 'anthropic', unchanged: true, providerChanged: false });
  });
  it('a usable provider that does not offer it: the protocol it starts on, the model stays', () => {
    install({ alpha: ALPHA });
    expect(coherentSelection('alpha', 'typed', 'anthropic')).toMatchObject({ provider: 'alpha', model: 'typed', protocol: 'openai', unchanged: false, providerChanged: false });
    expect(coherentSelection('alpha', 'typed', undefined)).toMatchObject({ protocol: 'openai', unchanged: false });
    expect(coherentSelection('alpha', 'typed', 'responses')).toMatchObject({ protocol: 'openai' });
    expect(coherentSelection('alpha', 'typed', 'constructor')).toMatchObject({ protocol: 'openai' });
    install({ beta: BETA });
    expect(coherentSelection('beta', 'typed', 'openai')).toMatchObject({ protocol: 'anthropic' });
  });
  it('a provider that is gone, unusable or no string: the first usable one, with its own default model and starting protocol', () => {
    install({ resp: RESP, beta: BETA, alpha: ALPHA });
    for (const gone of ['ghost', 'resp', '', 'constructor', '__proto__', undefined, 7, null]) {
      expect(coherentSelection(gone, 'typed', 'openai'), String(gone)).toMatchObject({ provider: 'beta', model: 'beta-1', protocol: 'anthropic', unchanged: false, providerChanged: true });
    }
  });
  it('no usable provider at all: null (nothing to choose)', () => {
    install({ resp: RESP });
    expect(coherentSelection('resp', 'm', 'openai')).toBeNull();
    expect(coherentSelection('ghost', 'm', 'openai')).toBeNull();
    setProviderSource({ ids: () => [], get: () => null });
    expect(coherentSelection('z.ai', 'm', 'openai')).toBeNull();
  });
  it('a provider without a default model falls back with an empty model, not undefined', () => {
    install({ bare: doc('bare', [chat('bare')]) });
    expect(coherentSelection('ghost', 'x', 'openai')).toMatchObject({ provider: 'bare', model: '' });
  });
});

describe('reconcileSelection (O6 a, b): after every applied replacement of the source', () => {
  it('a coherent choice costs no write at all', () => {
    install({ alpha: ALPHA, gamma: GAMMA });
    choose('gamma', 'm1', 'anthropic');
    const set = vi.spyOn(config, 'set');
    expect(reconcileSelection()).toMatchObject({ changed: false, provider: 'gamma', model: 'm1', protocol: 'anthropic' });
    expect(set).not.toHaveBeenCalled();
    expect(chosen()).toEqual(['gamma', 'm1', 'anthropic']);
  });

  it('(a) the active provider is gone: the first usable one, with ITS default model and starting protocol', () => {
    install({ beta: BETA, alpha: ALPHA });
    choose('z.ai', 'glm-5.3', 'openai');
    expect(reconcileSelection()).toMatchObject({ changed: true, provider: 'beta', model: 'beta-1', protocol: 'anthropic' });
    expect(chosen()).toEqual(['beta', 'beta-1', 'anthropic']);
    expect(reconcileSelection().changed).toBe(false); // and it stays
  });

  it('(a) the active provider is unusable (Responses only): treated like a provider that is gone', () => {
    install({ resp: RESP, alpha: ALPHA });
    choose('resp', 'resp-model', 'openai');
    expect(reconcileSelection()).toMatchObject({ changed: true, provider: 'alpha', model: 'alpha-1', protocol: 'openai' });
    expect(chosen()).toEqual(['alpha', 'alpha-1', 'openai']);
  });

  it('(a) the fallback never picks an unusable provider, also when it is the first of the source', () => {
    install({ resp: RESP, alpha: ALPHA }, ['resp', 'alpha']);
    choose('ghost', 'm', 'openai');
    expect(reconcileSelection().provider).toBe('alpha');
  });

  it('(b) the provider exists but does not offer the stored protocol: the protocol becomes the one it starts on, the model stays', () => {
    install({ alpha: ALPHA });
    choose('alpha', 'my-typed-model', 'anthropic');
    expect(reconcileSelection()).toMatchObject({ changed: true, provider: 'alpha', model: 'my-typed-model', protocol: 'openai' });
    expect(chosen()).toEqual(['alpha', 'my-typed-model', 'openai']);
  });

  it('an empty registry changes nothing, and getCurrentProvider answers with the stored id (the known gap)', () => {
    setProviderSource({ ids: () => [], get: () => null });
    choose('z.ai', 'glm-5.3', 'anthropic');
    const set = vi.spyOn(config, 'set');
    expect(reconcileSelection().changed).toBe(false);
    expect(getCurrentProvider()).toEqual({ id: 'z.ai', name: 'z.ai' });
    expect(set).not.toHaveBeenCalled();
    install({ resp: RESP });
    expect(reconcileSelection().changed).toBe(false);
    expect(chosen()).toEqual(['z.ai', 'glm-5.3', 'anthropic']);
  });

  it('writes only what differs: a gone provider whose replacement has the same default model and protocol writes the provider and nothing more', () => {
    install({ alpha: ALPHA });
    choose('ghost', 'alpha-1', 'openai');
    const set = vi.spyOn(config, 'set');
    reconcileSelection();
    expect(set.mock.calls.map((call) => call[0])).toEqual(['provider']);
  });
});

describe('the 24 built-in providers: what reconcileSelection changes (nothing for a valid pair)', () => {
  it('every offered (provider, protocol) pair is left alone; a protocol the provider does not offer is replaced by its start protocol, the provider and the model never', () => {
    resetProviderSource();
    expect(BUILT_IN_SOURCE.ids()).toHaveLength(24);
    let left = 0;
    const repaired: string[] = [];
    for (const id of DECLARATION_ORDER) {
      for (const stored of ['openai', 'anthropic']) {
        choose(id, 'typed-model', stored);
        const offered = offeredStoredProtocols(id);
        const result = reconcileSelection();
        expect(result.provider, `${id}/${stored}`).toBe(id);
        expect(result.model, `${id}/${stored}`).toBe('typed-model');
        if (offered.includes(stored as 'openai')) { expect(result.changed, `${id}/${stored}`).toBe(false); left++; }
        else { expect(result).toMatchObject({ changed: true, protocol: offered[0] }); repaired.push(`${id}/${stored}->${offered[0]}`); }
      }
    }
    // 48 pairs: the 24 providers x 2 stored names; 19 of the 24 offer one protocol only (3.5a: C-CV3), so 19 pairs are not offered
    expect(left + repaired.length).toBe(48);
    expect(repaired.length).toBe(19);
    expect(repaired).toContain('kimi/anthropic->openai');
  });
});

describe('getCurrentProvider: the fallback of "the stored provider no longer exists" (O6 d)', () => {
  it('goes to the first USABLE provider and puts the stored protocol right for it; the model is not touched', () => {
    install({ resp: RESP, alpha: ALPHA }, ['resp', 'alpha']);
    choose('ghost', 'old-model', 'anthropic');
    expect(getCurrentProvider()).toEqual({ id: 'alpha', name: 'ALPHA' });
    expect(chosen()).toEqual(['alpha', 'old-model', 'openai']);
  });
  it('a protocol the fallback does offer is left alone', () => {
    install({ gamma: GAMMA });
    choose('ghost', 'old-model', 'anthropic');
    getCurrentProvider();
    expect(chosen()).toEqual(['gamma', 'old-model', 'anthropic']);
  });
  it('an absent or garbage stored protocol is replaced by the start protocol', () => {
    install({ alpha: ALPHA });
    for (const protocol of [undefined, 'responses', 'garbage', 'constructor']) {
      choose('ghost', 'm', protocol);
      getCurrentProvider();
      expect(config.get('protocol'), String(protocol)).toBe('openai');
    }
  });
  it('a provider that exists is returned as it is, also an unusable one (reconcileSelection is what moves it)', () => {
    install({ resp: RESP, alpha: ALPHA });
    choose('resp', 'm', 'openai');
    const set = vi.spyOn(config, 'set');
    expect(getCurrentProvider()).toEqual({ id: 'resp', name: 'RESP' });
    expect(set).not.toHaveBeenCalled();
  });
  it('the built-in set: a vanished provider ends on z.ai exactly as before', () => {
    choose('no-such-provider', 'm', 'openai');
    expect(getCurrentProvider().id).toBe('z.ai');
    expect(chosen()).toEqual(['z.ai', 'm', 'openai']);
  });
});

describe('applyProfile checks the pair before it writes it (O6 c)', () => {
  it('a coherent profile is written as it stands', () => {
    install({ gamma: GAMMA });
    applyProfile(profile('gamma', 'typed', 'anthropic'));
    expect(chosen()).toEqual(['gamma', 'typed', 'anthropic']);
    expect(config.get('temperature')).toBe(0.5);
    expect(config.get('maxTokens')).toBe(1000);
  });
  it('a protocol the provider does not offer: put right, the model of the profile kept', () => {
    install({ alpha: ALPHA });
    applyProfile(profile('alpha', 'typed', 'anthropic'));
    expect(chosen()).toEqual(['alpha', 'typed', 'openai']);
  });
  it('a provider that is gone or unusable: the first usable provider, its default model and protocol (the profile\'s model belongs to the other provider)', () => {
    install({ resp: RESP, beta: BETA });
    applyProfile(profile('ghost', 'ghost-model', 'openai'));
    expect(chosen()).toEqual(['beta', 'beta-1', 'anthropic']);
    applyProfile(profile('resp', 'resp-model', 'openai'));
    expect(chosen()).toEqual(['beta', 'beta-1', 'anthropic']);
    expect(config.get('temperature')).toBe(0.5); // the rest of the profile is applied either way
  });
  it('an empty registry has nothing to choose from: the profile is written as it stands', () => {
    setProviderSource({ ids: () => [], get: () => null });
    applyProfile(profile('anything', 'whatever', 'anthropic'));
    expect(chosen()).toEqual(['anything', 'whatever', 'anthropic']);
  });
  it('a retired model id is still replaced (the registry decides it, before the pair is checked)', () => {
    resetProviderSource();
    applyProfile(profile('z.ai', 'glm-5.2', 'openai'));
    expect(chosen()).toEqual(['z.ai', 'glm-5.3', 'openai']);
  });
  it('the built-in set: a profile of kimi with the protocol anthropic is repaired to openai (a real example; the old code wrote the incoherent pair)', () => {
    resetProviderSource();
    applyProfile(profile('kimi', 'kimi-k3', 'anthropic'));
    expect(chosen()).toEqual(['kimi', 'kimi-k3', 'openai']);
    applyProfile(profile('minimax', 'MiniMax-M3.1', 'openai'));
    expect(config.get('protocol')).toBe('openai'); // minimax offers both
    applyProfile(profile('anthropic', 'claude-opus-5-5', 'openai'));
    expect(config.get('protocol')).toBe('anthropic');
  });
});
