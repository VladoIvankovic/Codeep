/**
 * Step 3.5c3a, the body of the request (spec "Dokaz", "Tijelo zahtjeva"): chat() for a provider of kind openrouter whose id is NOT built in, with the REAL
 * store (this worker's own config directory and the fake keyring of vitest.setup.ts) and a stub of fetch that keeps the body and answers. Nothing leaves the
 * machine: the stub answers every request itself and opens no connection.
 *   - the `provider` object of the body is what the /settings rows wrote (driven through handleSettingsKey over settingsFor('openrouter'));
 *   - once the rows removed every field, the body has no `provider`;
 *   - for a provider of another kind the preferences stay stored and the body has none of them (A5).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chat } from './index';
import { clearApiKey, config, resolveBaseUrl, setApiKey } from '../config/index';
import { resetProviderSource, setProviderSource } from '../config/providerRegistry';
import { sourceFromTexts } from '../providers/wiring/cloneSource';
import { handleSettingsKey, settingsFor, type SettingsState } from '../renderer/components/Settings';

const FAKE_KEY = 'sk-fake-routing-proof-0001';
const BASE = 'https://routing.example.test/api/v1';
const OPENAI_OK = JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });

const text = (id: string, name: string, kind: string): string =>
  JSON.stringify({ schemaVersion: 1, providers: [{ id, name, kind, protocols: [{ protocol: 'openai-chat', baseUrl: BASE, auth: 'bearer' }], models: { list: [{ id: 'm-1' }], endpoint: null } }] });

const store = config as unknown as { get(k: string): unknown; set(k: string, v: unknown): void; delete(k: string): void };
const KEYS = ['provider', 'protocol', 'model', 'openrouterPreferences'] as const;
let saved: Array<readonly [string, unknown]> = [];
const bodies: Array<Record<string, unknown>> = [];
const urls: string[] = [];

beforeEach(() => {
  saved = KEYS.map((k) => [k, store.get(k)] as const);
  bodies.length = 0;
  urls.length = 0;
  const source = sourceFromTexts({ 'route-x': text('route-x', 'Route X', 'openrouter'), 'plain-x': text('plain-x', 'Plain X', 'generic') });
  expect(source.problems).toEqual([]);
  setProviderSource(source);
  store.delete('openrouterPreferences');
  vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
    urls.push(String(input));
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(OPENAI_OK, { status: 200, headers: { 'content-type': 'application/json' } });
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const id of ['route-x', 'plain-x']) await clearApiKey(id).catch(() => false);
  resetProviderSource();
  for (const [k, v] of saved) {
    if (v === undefined) store.delete(k); else store.set(k, v);
  }
});

async function use(id: string): Promise<void> {
  config.set('provider', id);
  config.set('protocol', 'openai');
  config.set('model', 'm-1');
  const base = resolveBaseUrl(id, 'openai');
  expect(base, id).toBe(BASE);
  await setApiKey(FAKE_KEY, id, new URL(String(base)).origin);
}

/** The OpenRouter rows of /settings, driven at the key handler as the panel drives them. */
const ROWS = settingsFor('openrouter');
const at = (label: string): SettingsState => ({ rows: ROWS, selectedIndex: ROWS.findIndex((r) => r.label === label), editing: false, editValue: '' });
const typeInto = (label: string, value: string) => {
  const open = handleSettingsKey('enter', false, at(label)).newState;
  expect(open.editing).toBe(true);
  const done = handleSettingsKey('enter', false, { ...open, editValue: value });
  expect(done.warn).toBeUndefined();
};
const press = (label: string, key: 'left' | 'right') => handleSettingsKey(key, false, at(label));

describe('chat() for a provider of kind openrouter carries what the /settings rows wrote (step 3.5c3a)', () => {
  it('the provider object of the body is the one the five rows wrote, and it goes once every field is removed', async () => {
    await use('route-x');
    typeInto('OpenRouter: Prefer', 'DeepInfra, Together');
    typeInto('OpenRouter: Ignore', 'OpenAI');
    press('OpenRouter: Fallbacks', 'left');
    press('OpenRouter: Data Collection', 'left');
    press('OpenRouter: Require Parameters', 'right');
    const written = { order: ['DeepInfra', 'Together'], ignore: ['OpenAI'], allow_fallbacks: false, data_collection: 'deny', require_parameters: true };
    expect(store.get('openrouterPreferences')).toEqual(written);

    expect(await chat('hello')).toBe('ok');
    expect(urls).toEqual([`${BASE}/chat/completions`]);
    expect(bodies[0].provider).toEqual(written);
    expect(bodies[0].usage).toEqual({ include: true });

    // every field removed through the rows: the key is gone, and the body has no provider object
    typeInto('OpenRouter: Prefer', '');
    typeInto('OpenRouter: Ignore', '');
    press('OpenRouter: Fallbacks', 'right');
    press('OpenRouter: Data Collection', 'right');
    press('OpenRouter: Require Parameters', 'right');
    press('OpenRouter: Require Parameters', 'right');
    expect(store.get('openrouterPreferences')).toBeUndefined();
    expect(await chat('hello again')).toBe('ok');
    expect(bodies).toHaveLength(2);
    expect(Object.keys(bodies[1])).not.toContain('provider');
    expect(bodies[1].usage).toEqual({ include: true });
  });

  it('one field set sends exactly that field', async () => {
    await use('route-x');
    press('OpenRouter: Require Parameters', 'left');
    expect(await chat('hello')).toBe('ok');
    expect(bodies[0].provider).toEqual({ require_parameters: false });
  });

  it('for a provider of another kind the preferences stay stored, and the body has none of them', async () => {
    await use('route-x');
    typeInto('OpenRouter: Prefer', 'DeepInfra');
    await use('plain-x');
    expect(await chat('hello')).toBe('ok');
    expect(Object.keys(bodies[0])).not.toContain('provider');
    expect(Object.keys(bodies[0])).not.toContain('usage');
    expect(store.get('openrouterPreferences')).toEqual({ order: ['DeepInfra'] });
    // and back on the OpenRouter provider they are sent again
    await use('route-x');
    expect(await chat('hello')).toBe('ok');
    expect(bodies[1].provider).toEqual({ order: ['DeepInfra'] });
  });
});
