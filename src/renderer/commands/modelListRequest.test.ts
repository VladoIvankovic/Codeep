/**
 * Step 3.5c2 O6: the one way a model list is asked (`/model` and the Ollama health check share it), and what the health check says. The fetch is a stub that
 * answers from a script and keeps every request (no network); the registry is real, with synthetic providers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as configIndex from '../../config/index';
import { clearApiKey, config, setApiKey } from '../../config/index';
import { resetProviderSource, setProviderSource } from '../../config/providerRegistry';
import { sourceFromTexts } from '../../providers/wiring/cloneSource';
import { EMPTY_LIST_REASON } from '../../config/modelList';
import { OLLAMA_BACK_NOTICE, ollamaAnswered, ollamaHealthCheck, ollamaNotRespondingNotice, requestModelList } from './modelListRequest';

const text = (id: string, kind: string, protocols: unknown[], endpoint: string | null): string =>
  JSON.stringify({ schemaVersion: 1, providers: [{ id, name: `Name ${id}`, kind, protocols, models: { list: [], endpoint } }] });

const BOX = 'http://box.example.test:11434';
type Reply = () => Response;
let replies: Reply[] = [];
let asked: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
const saved = { provider: config.get('provider'), protocol: config.get('protocol') };

beforeEach(() => {
  setProviderSource(sourceFromTexts({
    'box-tags': text('box-tags', 'ollama', [{ protocol: 'openai-chat', baseUrl: `${BOX}/v1`, auth: 'bearer' }], null),
    'box-own': text('box-own', 'ollama', [{ protocol: 'openai-chat', baseUrl: `${BOX}/v1` }], '/api/own-list'),
    'gen-none': text('gen-none', 'generic', [{ protocol: 'openai-chat', baseUrl: 'http://gen.example.test/v1' }], null),
  }));
  replies = [];
  asked = [];
  vi.stubGlobal('fetch', async (url: string, init: { method: string; headers: Record<string, string> }) => {
    asked.push({ url, method: init.method, headers: { ...init.headers } });
    const next = replies.shift();
    if (next === undefined) throw new TypeError('fetch failed');
    return next();
  });
  config.set('provider', 'box-tags');
  config.set('protocol', 'openai');
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetProviderSource();
  for (const id of ['box-tags', 'box-own']) await clearApiKey(id).catch(() => false);
  config.set('provider', saved.provider);
  config.set('protocol', saved.protocol);
});

const list = (names: string[]): Reply => () => new Response(JSON.stringify({ models: names.map((name) => ({ name })) }), { status: 200 });

describe('requestModelList', () => {
  it('a kind-ollama provider without models.endpoint is asked /api/tags at its native root ONLY when the caller asks for it (the health check, not /model)', async () => {
    expect(await requestModelList('box-tags')).toEqual({ asked: false, why: 'no-endpoint' });
    expect(asked).toEqual([]);
    replies = [list(['m1'])];
    const r = await requestModelList('box-tags', { ollamaTagsWithoutEndpoint: true });
    expect(r.asked && r.result.ok).toBe(true);
    expect(asked.map((a) => [a.method, a.url])).toEqual([['GET', `${BOX}/api/tags`]]);
    // a generic provider without an endpoint is never asked
    expect(await requestModelList('gen-none', { ollamaTagsWithoutEndpoint: true })).toEqual({ asked: false, why: 'no-endpoint' });
  });

  it('the provider\'s own endpoint wins; no selected entry (a stored protocol it does not offer) or no provider: nothing is asked', async () => {
    replies = [list(['m1'])];
    await requestModelList('box-own', { ollamaTagsWithoutEndpoint: true });
    expect(asked.map((a) => a.url)).toEqual([`${BOX}/api/own-list`]);
    config.set('protocol', 'anthropic');
    expect(await requestModelList('box-own', { ollamaTagsWithoutEndpoint: true })).toEqual({ asked: false, why: 'no-entry' });
    expect(await requestModelList('no-such-provider')).toEqual({ asked: false, why: 'no-provider' });
    expect(asked).toHaveLength(1);
  });

  it('signed with the key of (provider, origin of the URL); the key is loaded before the request unless the caller says it is loaded', async () => {
    await setApiKey('sk-fake-health-0003', 'box-tags', BOX);
    const loads = vi.spyOn(configIndex, 'loadApiKey');
    replies = [list(['m1']), list(['m1'])];
    await requestModelList('box-tags', { ollamaTagsWithoutEndpoint: true });
    expect(asked[0].headers).toMatchObject({ Authorization: 'Bearer sk-fake-health-0003' });
    expect(loads.mock.calls).toEqual([['box-tags', BOX]]);
    await requestModelList('box-tags', { ollamaTagsWithoutEndpoint: true, loadKey: () => false });
    expect(loads).toHaveBeenCalledTimes(1);
    expect(asked[1].headers).toMatchObject({ Authorization: 'Bearer sk-fake-health-0003' });
  });
});

describe('the health check', () => {
  it('answered: a list, an empty list, a list without a usable id; anything else is not', () => {
    expect(ollamaAnswered({ ok: true, list: { models: [], unusable: 0, duplicates: 0, hidden: 0, beyondCap: 0 }, fromCache: false })).toBe(true);
    expect(ollamaAnswered({ ok: false, reason: EMPTY_LIST_REASON })).toBe(true);
    expect(ollamaAnswered({ ok: false, reason: 'no usable model id in the list' })).toBe(true);
    for (const reason of ['no answer', 'HTTP 401', 'HTTP 404', 'the answer is not a model list', 'HTTP 302 to http://x.example.test, not followed']) {
      expect(ollamaAnswered({ ok: false, reason }), reason).toBe(false);
    }
  });

  it('says each change once: not responding (with the URL), back online; an empty list is running', async () => {
    const notices: string[] = [];
    const tick = ollamaHealthCheck((t) => notices.push(t));
    replies = [list(['m1']), () => new Response('{}', { status: 500 })];
    await tick('box-tags');
    await tick('box-tags');
    await tick('box-tags'); // no reply: no answer
    replies = [list([]), list(['m1'])];
    await tick('box-tags');
    await tick('box-tags');
    expect(notices).toEqual([ollamaNotRespondingNotice(`${BOX}/api/tags`), OLLAMA_BACK_NOTICE]);
    expect(notices[0]).toBe('\u26a0 Ollama is not responding at http://box.example.test:11434/api/tags. Check if it is still running.');
    expect(asked).toHaveLength(5);
  });

  it('a refused redirect is said in its own sentence, once, not as "not responding"; the other origin is never asked', async () => {
    const notices: string[] = [];
    const tick = ollamaHealthCheck((t) => notices.push(t));
    const away = (): Response => new Response(null, { status: 302, headers: { location: 'http://other.example.test:9/x' } });
    replies = [away, away];
    await tick('box-tags');
    await tick('box-tags');
    expect(notices).toEqual([
      '\u26a0 Name box-tags answered HTTP 302 with a redirect to http://other.example.test:9; Codeep follows a redirect only within the provider\'s address (http://box.example.test:11434), so nothing was sent there. If the provider moved, change its address with: codeep provider set-url box-tags "<address>"',
    ]);
    expect(asked.map((a) => a.url)).toEqual([`${BOX}/api/tags`, `${BOX}/api/tags`]);
  });

  it('does not report a late failure or carry offline state across a provider change', async () => {
    const notices: string[] = [];
    const tick = ollamaHealthCheck((t) => notices.push(t));
    let finish!: (r: Response) => void;
    const held = new Promise<Response>((resolve) => { finish = resolve; });
    const fetch = vi.fn().mockReturnValueOnce(held).mockResolvedValueOnce(list(['fresh'])());
    vi.stubGlobal('fetch', fetch);
    const old = tick('box-tags');
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    config.set('provider', 'box-own');
    await tick('box-own');
    finish(new Response(null, { status: 500 }));
    await old;
    expect(notices).toEqual([]);
  });

  it('loads the key ONCE per (provider, origin), then reads the cache; no selected entry: no check and nothing said', async () => {
    const loads = vi.spyOn(configIndex, 'loadApiKey');
    const notices: string[] = [];
    const tick = ollamaHealthCheck((t) => notices.push(t));
    replies = [list(['m1']), list(['m1']), list(['m1'])];
    await tick('box-tags');
    await tick('box-tags');
    config.set('provider', 'box-own');
    await tick('box-own');
    expect(loads.mock.calls).toEqual([['box-tags', BOX], ['box-own', BOX]]);
    config.set('protocol', 'anthropic');
    await tick('box-own');
    expect(asked).toHaveLength(3);
    expect(notices).toEqual([]);
  });
});
