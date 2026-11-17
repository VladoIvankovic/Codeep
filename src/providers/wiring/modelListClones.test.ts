/**
 * Step 3.5c1 O12: the clone proof of `/model`. Each of the 24 built-in providers ONE MORE time under another id (`clone-<id>`, name `<name> (clone)`, read by the same
 * loader: cloneSource.ts) must give the same model-list request as the original: the URL, the names and the values of the headers (with the same fake keys), and the
 * same menu. That is what "no provider id decides anything in /model" means in practice (O7, O11).
 *   - The texts name the provider, so they are compared after CLONE_SUFFIX is taken out of them (review F15).
 *   - The fake keys go through the key store (setApiKey at the origin of each entry), not the environment: an environment variable is approved automatically only for a
 *     template id at its own origin, never for a clone's id (config/keyApproval.ts), so a key from the environment would make the clone differ for a right reason.
 *   - The cache of OpenRouter lists is emptied before each run (review F15): the clone would otherwise be answered from the original's cached list.
 * Every protocol each provider offers is tried, with a network that answers and with one that does not.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { handleCommand, type AppCommandContext } from '../../renderer/commands';
import { clearApiKey, config, resolveBaseUrl, setApiKey } from '../../config/index';
import { originOf } from '../../config/keyOrigin';
import { resetModelListCache } from '../../config/modelList';
import { offeredStoredProtocols, resetProviderSource, setProviderSource } from '../../config/providerRegistry';
import { BUILT_IN_IDS, CLONE_SUFFIX, cloneId, makeCloneSource } from './cloneSource';

/** A fake key per provider id (review H-1: one key for all would hide a clone that signs with its original's slot). The clone's key maps to the original's when its id does. */
const keyFor = (id: string): string => `sk-fake-key-of-${id}-0123456789`;

interface Run { requests: Array<{ url: string; method?: string; headers: Array<[string, string]> }>; notices: string[]; menus: unknown[] }

async function runModel(id: string, protocol: 'openai' | 'anthropic', online: boolean): Promise<Run> {
  config.set('provider', id);
  config.set('protocol', protocol);
  config.set('model', 'stored-model');
  resetModelListCache();
  const requests: Run['requests'] = [];
  vi.stubGlobal('fetch', async (url: unknown, init?: { method?: string; headers?: Record<string, string> }) => {
    requests.push({ url: String(url), method: init?.method, headers: Object.entries(init?.headers ?? {}).sort(([a], [b]) => a.localeCompare(b)) });
    if (!online) throw new Error('offline');
    const body = String(url).endsWith('/api/tags') ? { models: [{ name: 'llama-live:8b', size: 2e9 }] } : { data: [{ id: 'live-model', name: 'Live', pricing: { prompt: '0.000001', completion: '0.000002' }, context_length: 32000 }] };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  const notices: string[] = [];
  const menus: unknown[] = [];
  const app = {
    notify: (m: string) => { notices.push(m.split(CLONE_SUFFIX).join('')); },
    notifyWarn: (m: string) => { notices.push(m.split(CLONE_SUFFIX).join('')); },
    addMessage: () => {},
    showSelect: (title: string, items: unknown, current: string) => { menus.push([title.split(CLONE_SUFFIX).join(''), items, current]); },
    getMessages: () => [], setMessages: () => {},
  };
  const ctx = {
    app, projectPath: '/nowhere', projectContext: { root: '/nowhere', name: 'proj' }, hasWriteAccess: true,
    isAgentRunning: () => false, setAgentRunning: () => {}, abortController: null, setAbortController: () => {},
    handleCommand: async () => {}, sessionId: 's', setSessionId: () => {}, setProjectContext: () => {}, setHasWriteAccess: () => {},
  } as unknown as AppCommandContext;
  await handleCommand('model', [], ctx);
  vi.unstubAllGlobals();
  return { requests, notices, menus };
}

const SAVED = ['provider', 'model', 'protocol'] as const;
const saved: Record<string, unknown> = {};
const source = makeCloneSource();
const ALL = [...BUILT_IN_IDS, ...BUILT_IN_IDS.map(cloneId)];

beforeAll(async () => {
  for (const k of SAVED) saved[k] = config.get(k);
  expect(source.problems).toEqual([]);
  setProviderSource(source);
  // a fake key of its own at every origin of every provider and of its clone
  for (const id of ALL) {
    for (const protocol of offeredStoredProtocols(id)) {
      const origin = originOf(resolveBaseUrl(id, protocol));
      if (origin !== null) await setApiKey(keyFor(id), id, origin);
    }
  }
});
afterEach(() => { vi.unstubAllGlobals(); resetModelListCache(); });
afterAll(async () => {
  for (const id of ALL) await clearApiKey(id);
  resetProviderSource();
  for (const k of SAVED) config.set(k, saved[k] as never);
});

describe('/model gives a clone the request and the menu of its original (O12)', () => {
  it('every built-in provider has a clone, and they offer the same protocols', () => {
    expect(BUILT_IN_IDS).toHaveLength(24);
    for (const id of BUILT_IN_IDS) expect(offeredStoredProtocols(cloneId(id)), id).toEqual(offeredStoredProtocols(id));
  });

  for (const id of BUILT_IN_IDS) {
    it(`${id}: the same URL, header names and values, texts and menu as clone-${id}, online and offline, over every protocol it offers`, async () => {
      let asked = 0;
      for (const protocol of offeredStoredProtocols(id)) {
        for (const online of [true, false]) {
          const original = await runModel(id, protocol, online);
          const clone = await runModel(cloneId(id), protocol, online);
          // a sentence that names the provider's ID for a command to paste (`codeep provider set-url <id> <address>`) names the clone's: the only place the id appears
          const asOriginal = JSON.parse(JSON.stringify(clone).split(cloneId(id)).join(id)) as Run;
          expect(asOriginal, `${id} ${protocol} ${online ? 'online' : 'offline'}`).toEqual(original);
          expect(JSON.stringify(original), id).not.toContain(cloneId(id));
          // each signs with its OWN slot: the clone never carries the original's key, and carries its own wherever the original carries one
          const originalHeaders = JSON.stringify(original.requests);
          const cloneHeaders = JSON.stringify(clone.requests);
          expect(cloneHeaders, `${id} clone with the original's key`).not.toContain(keyFor(id));
          expect(cloneHeaders.includes(keyFor(cloneId(id))), `${id} clone without its own key`).toBe(originalHeaders.includes(keyFor(id)));
          asked += original.requests.length;
          // the fake key went where a key may go (a provider that needs none sends none)
          for (const r of original.requests) expect(r.method).toBe('GET');
        }
      }
      // the four providers with a model endpoint ask; the others do not
      expect(asked > 0, id).toBe(['openrouter', 'modelscope', 'custom', 'ollama'].includes(id));
    });
  }
});
