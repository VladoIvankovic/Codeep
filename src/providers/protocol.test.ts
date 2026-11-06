import { describe, expect, it } from 'vitest';
import {
  CLIENT_PROTOCOLS,
  authHeaderName,
  buildRequestHeaders,
  defaultAuth,
  effectiveAuth,
  implementedProtocols,
  isLoopbackHost,
  mergeRequestBody,
  modelsRequest,
  normalizeBaseUrl,
  ollamaNativeRoot,
  origin,
  resolveModel,
  sameOrigin,
  selectProtocol,
  skipsRateLimiter,
  usesNativeTools,
} from './index';
import type { ClientId, ProtocolEntry, ProviderKind, ResolvedModel, SelectContext } from './index';

describe('origin (SCHEMA 16.1)', () => {
  it.each([
    ['https://api.anthropic.com', 'https://api.anthropic.com'],
    ['https://API.Anthropic.COM/v1/messages', 'https://api.anthropic.com'],
    ['HTTPS://api.example.com:443/x', 'https://api.example.com'],
    ['http://api.example.com:80', 'http://api.example.com'],
    ['http://localhost:11434/v1', 'http://localhost:11434'],
    ['https://example.com:8443', 'https://example.com:8443'],
    ['https://example.com:80', 'https://example.com:80'],
    ['http://example.com:443', 'http://example.com:443'],
    ['http://[::1]:8080/a', 'http://[::1]:8080'],
    ['https://example.com./x', 'https://example.com.'],
  ])('origin(%j) is %j', (url, expected) => {
    expect(origin(url)).toBe(expected);
  });
  it.each(['', 'api.example.com', 'ftp://x', 'file:///etc', 'javascript:alert(1)', 'https://', 'not a url'])('origin(%j) is null', (url) => {
    expect(origin(url)).toBeNull();
  });
  it('sameOrigin ignores path, case and default ports, and tells different hosts and ports apart', () => {
    expect(sameOrigin('https://api.openai.com/v1', 'https://API.openai.com:443/other')).toBe(true);
    expect(sameOrigin('https://api.openai.com/v1', 'https://proxy.example/v1')).toBe(false);
    expect(sameOrigin('https://a.example', 'https://a.example:8443')).toBe(false);
    expect(sameOrigin('https://a.example', 'http://a.example')).toBe(false);
    expect(sameOrigin('https://a.example.evil.com', 'https://a.example')).toBe(false);
    expect(sameOrigin('nope', 'nope')).toBe(false);
  });
});

describe('loopback (SCHEMA 3)', () => {
  it.each(['localhost', 'LOCALHOST', '127.0.0.1', '127.1.2.3', '127.255.255.255', '::1', '[::1]'])('%s is loopback', (h) => {
    expect(isLoopbackHost(h)).toBe(true);
  });
  it.each(['128.0.0.1', '126.0.0.1', '10.0.0.1', '127.0.0', '127.0.0.256', '127.0.0.1.evil.com', 'localhost.evil.com', 'evil-localhost', '::2', '[::ffff:127.0.0.1]', '0.0.0.0', ''])('%s is not', (h) => {
    expect(isLoopbackHost(h)).toBe(false);
  });
});

describe('normalizeBaseUrl (SCHEMA 3)', () => {
  it('removes trailing slashes; for anthropic also /v1', () => {
    expect(normalizeBaseUrl('https://a.example/v1/', 'openai-chat')).toBe('https://a.example/v1');
    expect(normalizeBaseUrl('https://a.example/v1/', 'anthropic')).toBe('https://a.example');
    expect(normalizeBaseUrl('https://a.example', 'anthropic')).toBe('https://a.example');
    expect(normalizeBaseUrl('https://a.example/', 'gemini')).toBe('https://a.example');
    expect(normalizeBaseUrl('no-scheme', 'anthropic')).toBe('no-scheme');
  });
  it('is idempotent for ordinary addresses', () => {
    for (const url of ['https://a.example/v1/', 'https://a.example/x/', 'http://h:1/', 'https://a.example']) {
      for (const p of ['anthropic', 'openai-chat'] as const) {
        expect(normalizeBaseUrl(normalizeBaseUrl(url, p), p)).toBe(normalizeBaseUrl(url, p));
      }
    }
  });
  it('removes exactly one /v1, so that baseUrl + /v1/messages is the address that was written', () => {
    expect(normalizeBaseUrl('https://proxy.example/v1/v1', 'anthropic')).toBe('https://proxy.example/v1');
    expect(normalizeBaseUrl('https://proxy.example/v1/v1', 'anthropic') + '/v1/messages').toBe('https://proxy.example/v1/v1/messages');
  });
});

const entry = (protocol: ProtocolEntry['protocol'], baseUrl: string, extra: Partial<ProtocolEntry> = {}): ProtocolEntry => ({ protocol, baseUrl, ...extra });
const model = (supports: Record<string, boolean> = {}): ResolvedModel =>
  resolveModel({ families: [{ match: '*', supports }] }, 'm');

describe('which protocols a client implements (SCHEMA 4.4)', () => {
  it('table', () => {
    expect(CLIENT_PROTOCOLS.cli).toEqual(['openai-chat', 'openai-responses', 'anthropic']);
    expect(CLIENT_PROTOCOLS.mac).toEqual(['openai-chat', 'openai-responses', 'anthropic', 'gemini']);
  });
  it('implementedProtocols keeps file order', () => {
    const list = [entry('gemini', 'https://g.example'), entry('anthropic', 'https://a.example'), entry('openai-chat', 'https://o.example')];
    expect(implementedProtocols(list, 'cli').map((p) => p.protocol)).toEqual(['anthropic', 'openai-chat']);
    expect(implementedProtocols(list, 'mac').map((p) => p.protocol)).toEqual(['gemini', 'anthropic', 'openai-chat']);
    expect(implementedProtocols(list, 'unknown' as ClientId)).toEqual([]);
  });
});

describe('selectProtocol (SCHEMA 5)', () => {
  const chat = entry('openai-chat', 'https://api.openai.com/v1');
  const responses = entry('openai-responses', 'https://api.openai.com/v1');
  const anthropic = entry('anthropic', 'https://api.anthropic.com');
  const gemini = entry('gemini', 'https://generativelanguage.googleapis.com/v1beta');
  const pick = (protocols: ProtocolEntry[], supports: Record<string, boolean>, client: ClientId, ctx: Partial<SelectContext> = {}) =>
    selectProtocol({ protocols }, model(supports), client, { carriesTools: false, ...ctx });

  it('step 1: no protocol the client implements means no protocol', () => {
    expect(pick([gemini], {}, 'cli')).toBeNull();
    expect(pick([], {}, 'cli')).toBeNull();
    expect(pick([gemini], {}, 'mac')).toBe(gemini);
  });

  it('step 3c: the first entry of the base in file order', () => {
    expect(pick([anthropic, chat], {}, 'cli')).toBe(anthropic);
    expect(pick([chat, anthropic], {}, 'cli')).toBe(chat);
  });

  it('step 3b: the first base entry whose preferredBy contains the client id', () => {
    const preferMac = { ...anthropic, preferredBy: ['mac'] };
    expect(pick([chat, preferMac], {}, 'cli')).toBe(chat);
    expect(pick([chat, preferMac], {}, 'mac')).toBe(preferMac);
    const both = [{ ...chat, preferredBy: ['cli'] }, { ...anthropic, preferredBy: ['mac', 'cli'] }];
    expect(pick(both, {}, 'cli')).toBe(both[0]);
    expect(pick(both, {}, 'mac')).toBe(both[1]);
  });

  it('the Google case: openai-chat first, gemini preferred by the Mac; the CLI does not implement gemini', () => {
    const list = [chat, { ...gemini, preferredBy: ['mac'] }];
    expect(pick(list, {}, 'cli')).toBe(chat);
    expect(pick(list, {}, 'mac')).toBe(list[1]);
  });

  it('a preference for an entry the client does not implement is not followed', () => {
    const list = [chat, { ...gemini, preferredBy: ['cli'] }];
    expect(pick(list, {}, 'cli')).toBe(chat);
  });

  it('step 3a: the user choice wins over preferredBy and file order, when it names an entry of the base', () => {
    const list = [chat, { ...anthropic, preferredBy: ['cli'] }];
    expect(pick(list, {}, 'cli')).toBe(list[1]);
    expect(pick(list, {}, 'cli', { userChoice: 'openai-chat' })).toBe(chat);
  });

  it('a user choice that names nothing usable is ignored', () => {
    expect(pick([chat, anthropic], {}, 'cli', { userChoice: 'gemini' })).toBe(chat);
    expect(pick([chat, anthropic], {}, 'cli', { userChoice: 'nonsense' })).toBe(chat);
    expect(pick([chat, anthropic], {}, 'cli', { userChoice: 'openai-responses' })).toBe(chat); // Responses is never a base entry here
    expect(pick([chat, anthropic], {}, 'cli', { userChoice: '' })).toBe(chat);
  });

  describe('step 4: the Responses upgrade', () => {
    const list = [chat, responses];
    const tools = { carriesTools: true };

    it('upgrades agent turns for a model that supports it', () => {
      expect(pick(list, { responses: true }, 'cli', tools)).toBe(responses);
    });
    it('not for plain chat, titles, compaction, planning (no tools)', () => {
      expect(pick(list, { responses: true }, 'cli', { carriesTools: false })).toBe(chat);
    });
    it('not when the model does not list supports.responses (a dated snapshot, an old gpt-4.1)', () => {
      expect(pick(list, { responses: false }, 'cli', tools)).toBe(chat);
      expect(pick(list, {}, 'cli', tools)).toBe(chat);
    });
    it('not when the kill switch is on', () => {
      expect(pick(list, { responses: true }, 'cli', { ...tools, noResponses: true })).toBe(chat);
      expect(pick(list, { responses: true }, 'cli', { ...tools, noResponses: false })).toBe(responses);
    });
    it('not when there is no Responses entry', () => {
      expect(pick([chat], { responses: true }, 'cli', tools)).toBe(chat);
    });
    it('not when the base protocol is not openai-chat', () => {
      expect(pick([anthropic, responses], { responses: true }, 'cli', tools)).toBe(anthropic);
      expect(pick([chat, anthropic, responses], { responses: true }, 'cli', { ...tools, userChoice: 'anthropic' })).toBe(anthropic);
    });
    it('not when the base protocol is anthropic, even if a Responses entry sits on the same origin (a gateway serving both)', () => {
      const gatewayAnthropic = entry('anthropic', 'https://gateway.example/anthropic');
      const gatewayResponses = entry('openai-responses', 'https://gateway.example/v1');
      expect(pick([gatewayAnthropic, gatewayResponses], { responses: true }, 'cli', tools)).toBe(gatewayAnthropic);
      // and the same gateway with a chat entry first does upgrade
      const gatewayChat = entry('openai-chat', 'https://gateway.example/v1');
      expect(pick([gatewayChat, gatewayAnthropic, gatewayResponses], { responses: true }, 'cli', tools)).toBe(gatewayResponses);
    });
    it('only to an entry on the SAME origin: a Responses endpoint on another host is a different provider', () => {
      const elsewhere = entry('openai-responses', 'https://other.example/v1');
      expect(pick([chat, elsewhere], { responses: true }, 'cli', tools)).toBe(chat);
      // a user who moves only the chat entry to a proxy must not see agent turns still go to the original host
      const proxied = entry('openai-chat', 'https://proxy.example/v1');
      expect(pick([proxied, responses], { responses: true }, 'cli', tools)).toBe(proxied);
    });
    it('the first Responses entry on that origin is used, even when an earlier one is elsewhere', () => {
      const elsewhere = entry('openai-responses', 'https://other.example/v1');
      expect(pick([chat, elsewhere, responses], { responses: true }, 'cli', tools)).toBe(responses);
    });
    it('same origin means scheme, host and port; path and case do not matter', () => {
      const other = entry('openai-responses', 'https://API.OPENAI.COM:443/other/path');
      expect(pick([chat, other], { responses: true }, 'cli', tools)).toBe(other);
      const port = entry('openai-responses', 'https://api.openai.com:8443/v1');
      expect(pick([chat, port], { responses: true }, 'cli', tools)).toBe(chat);
      const scheme = entry('openai-responses', 'http://api.openai.com/v1');
      expect(pick([chat, scheme], { responses: true }, 'cli', tools)).toBe(chat);
    });
    it('the upgrade works for the Mac too', () => {
      expect(pick(list, { responses: true }, 'mac', tools)).toBe(responses);
    });
    it('a Responses entry the user cannot choose as base: a base of one chat entry stays chat without tools', () => {
      expect(pick(list, { responses: true }, 'cli', { userChoice: 'openai-responses' })).toBe(chat);
    });
  });

  describe('step 4 with the client force (CLI openaiWireApi=responses, step 3.3d H5)', () => {
    const list = [chat, responses];
    const tools = { carriesTools: true };

    it('skips the supports.responses condition and nothing else: a model that does not list it is upgraded', () => {
      expect(pick(list, { responses: false }, 'cli', { ...tools, force: true })).toBe(responses);
      expect(pick(list, {}, 'cli', { ...tools, force: true })).toBe(responses);
      expect(pick(list, { responses: true }, 'cli', { ...tools, force: true })).toBe(responses);
      // without it the same model stays on chat
      expect(pick(list, { responses: false }, 'cli', { ...tools, force: false })).toBe(chat);
    });
    it('force is a boolean true and nothing else: absent, false and values that are not true do not force', () => {
      expect(pick(list, {}, 'cli', tools)).toBe(chat);
      expect(pick(list, {}, 'cli', { ...tools, force: false })).toBe(chat);
      expect(pick(list, {}, 'cli', { ...tools, force: 'true' as unknown as boolean })).toBe(chat);
      expect(pick(list, {}, 'cli', { ...tools, force: 1 as unknown as boolean })).toBe(chat);
    });
    it('noResponses wins over force, in both directions of the order the fields are written', () => {
      expect(pick(list, { responses: true }, 'cli', { ...tools, force: true, noResponses: true })).toBe(chat);
      expect(pick(list, { responses: false }, 'cli', { ...tools, noResponses: true, force: true })).toBe(chat);
    });
    it('carriesTools stays a condition: plain chat is never upgraded, forced or not', () => {
      expect(pick(list, { responses: true }, 'cli', { carriesTools: false, force: true })).toBe(chat);
      expect(pick(list, {}, 'cli', { carriesTools: false, force: true })).toBe(chat);
    });
    it('B must still be openai-chat: a forced anthropic base stays anthropic', () => {
      expect(pick([anthropic, responses], {}, 'cli', { ...tools, force: true })).toBe(anthropic);
      expect(pick([chat, anthropic, responses], {}, 'cli', { ...tools, force: true, userChoice: 'anthropic' })).toBe(anthropic);
    });
    it('B must still be openai-chat when the Responses entry is on the origin of the anthropic base (only that condition keeps it anthropic)', () => {
      // the two entries above sit on different hosts, so the same-origin condition alone would keep them apart; here it cannot
      const sameHost = [entry('anthropic', 'https://gw.example.test'), entry('openai-responses', 'https://gw.example.test/v1')];
      expect(pick(sameHost, {}, 'cli', { ...tools, force: true })).toBe(sameHost[0]);
      expect(pick(sameHost, { responses: true }, 'cli', { ...tools, force: true })).toBe(sameHost[0]);
    });
    it('a Responses entry on the same origin must exist: no entry, another origin or another scheme is no upgrade', () => {
      expect(pick([chat], {}, 'cli', { ...tools, force: true })).toBe(chat);
      expect(pick([chat, entry('openai-responses', 'https://other.example/v1')], {}, 'cli', { ...tools, force: true })).toBe(chat);
      expect(pick([chat, entry('openai-responses', 'http://api.openai.com/v1')], {}, 'cli', { ...tools, force: true })).toBe(chat);
    });
    it('the first Responses entry on the origin of B is used, as without force', () => {
      const elsewhere = entry('openai-responses', 'https://other.example/v1');
      expect(pick([chat, elsewhere, responses], {}, 'cli', { ...tools, force: true })).toBe(responses);
    });
    it('a Responses-only provider is unchanged by it (step 4 does not apply there)', () => {
      expect(pick([responses], {}, 'cli', { ...tools, force: true })).toBe(responses);
    });
  });

  describe('a Responses-only provider', () => {
    it('every request uses Responses, plain chat included; supports.responses is not consulted', () => {
      expect(pick([responses], {}, 'cli')).toBe(responses);
      expect(pick([responses], { responses: false }, 'cli', { carriesTools: true })).toBe(responses);
      expect(pick([responses], { responses: true }, 'cli', { carriesTools: false })).toBe(responses);
    });
    it('also when the client lacks the provider other protocols (gemini on the CLI)', () => {
      expect(pick([responses, gemini], {}, 'cli')).toBe(responses);
    });
    it('the user choice and preferredBy work inside it', () => {
      const second = entry('openai-responses', 'https://b.example/v1', { preferredBy: ['cli'] });
      expect(pick([responses, second], {}, 'cli')).toBe(second);
      expect(pick([responses, second], {}, 'cli', { userChoice: 'openai-responses' })).toBe(responses);
    });
    it('two protocol entries cannot share a name in a loaded file, but the function copes anyway', () => {
      expect(pick([responses, entry('openai-responses', 'https://b.example/v1')], {}, 'cli')).toBe(responses);
    });
  });
});

describe('native tools (SCHEMA 5, last paragraph)', () => {
  const m = (supports: Record<string, boolean>) => model(supports);
  it.each([
    // protocol, entry.nativeTools, supports.tools, supports.toolsOnChat, expected
    ['openai-chat', undefined, true, true, true],
    ['openai-chat', true, true, true, true],
    ['openai-chat', false, true, true, false],
    ['openai-chat', undefined, false, true, false],
    ['openai-chat', undefined, true, false, false],
    ['openai-responses', undefined, true, false, true],
    ['openai-responses', undefined, false, true, false],
    ['openai-responses', false, true, true, false],
    ['anthropic', undefined, true, false, true],
    ['anthropic', false, true, true, false],
    ['gemini', undefined, true, false, true],
  ] as const)('%s nativeTools=%s tools=%s toolsOnChat=%s -> %s', (protocol, nativeTools, tools, toolsOnChat, expected) => {
    const e = entry(protocol, 'https://x.example', nativeTools === undefined ? {} : { nativeTools });
    expect(usesNativeTools(e, m({ tools, toolsOnChat }))).toBe(expected);
  });

  it('Astra and 6.1 Sol: no native tools on chat completions, native tools on the Responses entry they are upgraded to', () => {
    const astra = resolveModel({ families: [{ match: 'gpt-6-astra', supports: { toolsOnChat: false, responses: true } }] }, 'gpt-6-astra');
    const provider = { protocols: [entry('openai-chat', 'https://api.openai.com/v1'), entry('openai-responses', 'https://api.openai.com/v1')] };
    const upgraded = selectProtocol(provider, astra, 'cli', { carriesTools: true })!;
    expect(upgraded.protocol).toBe('openai-responses');
    expect(usesNativeTools(upgraded, astra)).toBe(true);
    const killed = selectProtocol(provider, astra, 'cli', { carriesTools: true, noResponses: true })!;
    expect(killed.protocol).toBe('openai-chat');
    expect(usesNativeTools(killed, astra)).toBe(false);
  });
});

describe('4 (SCHEMA 5): native tools look at the entry in use, after the Responses upgrade', () => {
  const noChatTools = (): ResolvedModel => resolveModel({ families: [{ match: 'm', supports: { toolsOnChat: false, responses: true } }] }, 'm');

  it('a model with toolsOnChat false is not held back on the openai-responses entry it moves to', () => {
    const model = noChatTools();
    const provider = { protocols: [entry('openai-chat', 'https://a.example/v1'), entry('openai-responses', 'https://a.example/v1')] };
    const used = selectProtocol(provider, model, 'cli', { carriesTools: true })!;
    expect(used.protocol).toBe('openai-responses');
    expect(usesNativeTools(used, model)).toBe(true);
    // the entry B before the upgrade is the one that would be refused
    expect(usesNativeTools(provider.protocols[0]!, model)).toBe(false);
  });

  it('no upgrade (other origin, kill switch, or no tools in the request): the entry in use is the chat one and native tools are off', () => {
    const model = noChatTools();
    const elsewhere = { protocols: [entry('openai-chat', 'https://a.example/v1'), entry('openai-responses', 'https://b.example/v1')] };
    const used = selectProtocol(elsewhere, model, 'cli', { carriesTools: true })!;
    expect(used.protocol).toBe('openai-chat');
    expect(usesNativeTools(used, model)).toBe(false);
    const same = { protocols: [entry('openai-chat', 'https://a.example/v1'), entry('openai-responses', 'https://a.example/v1')] };
    expect(usesNativeTools(selectProtocol(same, model, 'cli', { carriesTools: true, noResponses: true })!, model)).toBe(false);
    expect(selectProtocol(same, model, 'cli', { carriesTools: false })!.protocol).toBe('openai-chat');
  });

  it('a Responses-only provider uses the Responses entry, so toolsOnChat does not apply', () => {
    const model = noChatTools();
    const used = selectProtocol({ protocols: [entry('openai-responses', 'https://a.example/v1')] }, model, 'cli', { carriesTools: true })!;
    expect(used.protocol).toBe('openai-responses');
    expect(usesNativeTools(used, model)).toBe(true);
  });

  it('the Responses entry can still turn native tools off with nativeTools false, and supports.tools false still wins', () => {
    const model = noChatTools();
    expect(usesNativeTools({ protocol: 'openai-responses', nativeTools: false }, model)).toBe(false);
    const noTools = resolveModel({ families: [{ match: 'm', supports: { tools: false } }] }, 'm');
    expect(usesNativeTools(entry('openai-responses', 'https://a.example'), noTools)).toBe(false);
  });
});

describe('auth (SCHEMA 3)', () => {
  it('default by protocol; none for kind ollama', () => {
    expect(defaultAuth('openai-chat', 'generic')).toBe('bearer');
    expect(defaultAuth('openai-responses', 'generic')).toBe('bearer');
    expect(defaultAuth('anthropic', 'generic')).toBe('x-api-key');
    expect(defaultAuth('gemini', 'generic')).toBe('x-goog-api-key');
    expect(defaultAuth('openai-chat', 'ollama')).toBe('none');
    expect(defaultAuth('anthropic', 'ollama')).toBe('none');
    expect(defaultAuth('openai-chat', 'openrouter')).toBe('bearer');
  });
  it('an explicit auth wins, also on ollama', () => {
    expect(effectiveAuth({ protocol: 'openai-chat', auth: 'bearer' }, 'ollama')).toBe('bearer');
    expect(effectiveAuth({ protocol: 'openai-chat' }, 'ollama')).toBe('none');
  });
  it('header names', () => {
    expect(authHeaderName('bearer')).toBe('Authorization');
    expect(authHeaderName('bearer-optional')).toBe('Authorization');
    expect(authHeaderName('x-api-key')).toBe('x-api-key');
    expect(authHeaderName('x-goog-api-key')).toBe('x-goog-api-key');
    expect(authHeaderName('none')).toBeNull();
  });
  it('the rate limiter is skipped for none and bearer-optional only', () => {
    expect(skipsRateLimiter('none')).toBe(true);
    expect(skipsRateLimiter('bearer-optional')).toBe(true);
    expect(skipsRateLimiter('bearer')).toBe(false);
    expect(skipsRateLimiter('x-api-key')).toBe(false);
    expect(skipsRateLimiter('x-goog-api-key')).toBe(false);
  });
});

describe('request headers (SCHEMA 3 auth, 4.5, 4.6)', () => {
  const build = (
    e: Partial<ProtocolEntry> & { protocol?: ProtocolEntry['protocol'] },
    over: Partial<Parameters<typeof buildRequestHeaders>[0]> = {},
  ) =>
    buildRequestHeaders({
      entry: { protocol: e.protocol ?? 'openai-chat', ...(e.auth ? { auth: e.auth } : {}), ...(e.headers ? { headers: e.headers } : {}) },
      kind: 'generic' as ProviderKind,
      envKey: ['MY_KEY', 'OTHER_KEY'],
      env: {},
      approve: () => true, // origin approval is its own test below; the other tests are about expansion
      ...over,
    });
  const plain = (h: object) => ({ ...h });

  it.each([
    ['bearer', 'openai-chat', 'Authorization', 'Bearer K'],
    ['x-api-key', 'anthropic', 'x-api-key', 'K'],
    ['x-goog-api-key', 'gemini', 'x-goog-api-key', 'K'],
    ['bearer-optional', 'openai-chat', 'Authorization', 'Bearer K'],
  ] as const)('auth %s sends %s', (auth, protocol, header, value) => {
    expect(plain(build({ protocol, auth }, { key: 'K' }).headers)).toEqual({ [header]: value });
  });

  it('the protocol default auth is used when the entry has none', () => {
    expect(plain(build({ protocol: 'anthropic' }, { key: 'K' }).headers)).toEqual({ 'x-api-key': 'K' });
    expect(plain(build({ protocol: 'gemini' }, { key: 'K' }).headers)).toEqual({ 'x-goog-api-key': 'K' });
    expect(plain(build({ protocol: 'openai-chat' }, { key: 'K' }).headers)).toEqual({ Authorization: 'Bearer K' });
  });

  it('none sends no auth header even when a key is passed; no key means no auth header', () => {
    expect(plain(build({ auth: 'none' }, { key: 'K' }).headers)).toEqual({});
    expect(plain(build({ auth: 'bearer-optional' }).headers)).toEqual({});
    expect(plain(build({ auth: 'bearer' }, { key: '' }).headers)).toEqual({});
    expect(plain(build({ auth: 'bearer' }, { key: null }).headers)).toEqual({});
    expect(plain(build({ auth: 'bearer' }, { kind: 'ollama' }).headers)).toEqual({});
    expect(plain(build({}, { kind: 'ollama', key: 'K' }).headers)).toEqual({});
  });

  it('static headers are added; protocol headers first, request.headers over them, case-insensitively', () => {
    const r = build(
      { headers: { 'HTTP-Referer': 'https://codeep.dev', 'X-Title': 'Codeep', 'x-extra': 'protocol' } },
      { requestHeaders: { 'X-EXTRA': 'request', 'X-New': '1' } },
    );
    expect(plain(r.headers)).toEqual({ 'HTTP-Referer': 'https://codeep.dev', 'X-Title': 'Codeep', 'X-EXTRA': 'request', 'X-New': '1' });
  });

  it('a user header of the same name (case-insensitive) replaces the auth header', () => {
    expect(plain(build({ auth: 'bearer', headers: { authorization: 'Token abc' } }, { key: 'K' }).headers)).toEqual({ authorization: 'Token abc' });
    expect(plain(build({ auth: 'x-api-key', protocol: 'anthropic' }, { key: 'K', requestHeaders: { 'X-Api-Key': 'mine' } }).headers)).toEqual({ 'X-Api-Key': 'mine' });
  });

  // SCHEMA 3, `auth` (revision B): the file said the credential comes from the environment; a request that quietly
  // used the stored key instead would be worse than one that fails with a clear 401.
  describe('a user header that replaces the auth header, with ${NAME} naming a variable that is unset or empty', () => {
    const cases = [
      ['bearer', 'openai-chat', 'Authorization', 'Bearer ${MY_KEY}'],
      ['bearer', 'openai-chat', 'authorization', 'Bearer ${MY_KEY}'],
      ['bearer-optional', 'openai-chat', 'AUTHORIZATION', '${MY_KEY}'],
      ['x-api-key', 'anthropic', 'X-Api-Key', '${MY_KEY}'],
      ['x-api-key', 'anthropic', 'x-api-key', '${MY_KEY}'],
      ['x-goog-api-key', 'gemini', 'X-Goog-Api-Key', '${MY_KEY}'],
    ] as const;
    const envs: Array<[string, Record<string, string | undefined>]> = [
      ['unset', {}],
      ['undefined', { MY_KEY: undefined }],
      ['empty', { MY_KEY: '' }],
    ];

    it.each(cases)('auth %s on %s, header %s: no auth header at all and the stored key appears nowhere', (auth, protocol, header, value) => {
      for (const [label, env] of envs) {
        const r = build({ protocol, auth, headers: { [header]: value, 'X-Plain': 'p' } }, { key: 'STORED-KEY-SENTINEL', env });
        expect(plain(r.headers), label).toEqual({ 'X-Plain': 'p' });
        expect(JSON.stringify(r), label).not.toContain('STORED-KEY-SENTINEL');
        expect(r.omitted, label).toEqual([{ header, variable: 'MY_KEY', reason: 'unset' }]);
      }
    });

    it('the same in request.headers, which win over the protocol headers', () => {
      const r = build({ auth: 'bearer', headers: { Authorization: 'Token literal' } }, { key: 'STORED-KEY-SENTINEL', requestHeaders: { authorization: 'Bearer ${MY_KEY}' }, env: {} });
      expect(plain(r.headers)).toEqual({});
      expect(r.omitted).toEqual([{ header: 'authorization', variable: 'MY_KEY', reason: 'unset' }]);
      expect(JSON.stringify(r)).not.toContain('STORED-KEY-SENTINEL');
    });

    it('not approved is the same: the user header is omitted and the stored key does not take its place', () => {
      const r = build({ auth: 'bearer', headers: { Authorization: 'Bearer ${MY_KEY}' } }, { key: 'STORED-KEY-SENTINEL', env: { MY_KEY: 'from-env' }, approve: () => false });
      expect(plain(r.headers)).toEqual({});
      expect(r.omitted).toEqual([{ header: 'Authorization', variable: 'MY_KEY', reason: 'not-approved' }]);
      expect(JSON.stringify(r)).not.toContain('SENTINEL');
      expect(JSON.stringify(r)).not.toContain('from-env');
    });

    it('with the variable set the user header is sent and the stored key still is not', () => {
      const r = build({ auth: 'bearer', headers: { Authorization: 'Bearer ${MY_KEY}' } }, { key: 'STORED-KEY-SENTINEL', env: { MY_KEY: 'from-env' } });
      expect(plain(r.headers)).toEqual({ Authorization: 'Bearer from-env' });
      expect(r.omitted).toEqual([]);
    });

    it('without the user header the stored key is sent (the replacement is what removes it)', () => {
      const r = build({ auth: 'bearer', headers: { 'X-Other': '${MY_KEY}' } }, { key: 'STORED-KEY-SENTINEL', env: {} });
      expect(plain(r.headers)).toEqual({ Authorization: 'Bearer STORED-KEY-SENTINEL' });
      expect(r.omitted).toEqual([{ header: 'X-Other', variable: 'MY_KEY', reason: 'unset' }]);
    });

    it('a user header of ANOTHER name next to the auth header leaves the auth header alone', () => {
      const r = build({ protocol: 'anthropic', auth: 'x-api-key', headers: { Authorization: 'Bearer ${MY_KEY}' } }, { key: 'STORED-KEY-SENTINEL', env: {} });
      expect(plain(r.headers)).toEqual({ 'x-api-key': 'STORED-KEY-SENTINEL' });
    });
  });

  it('${NAME} is replaced from the environment that was passed in', () => {
    const r = build({ headers: { 'X-Token': '${MY_KEY}', Authorization: 'Bearer ${MY_KEY}', 'X-Both': 'a-${MY_KEY}-b-${OTHER_KEY}' } }, { env: { MY_KEY: 'k1', OTHER_KEY: 'k2' } });
    expect(plain(r.headers)).toEqual({ 'X-Token': 'k1', Authorization: 'Bearer k1', 'X-Both': 'a-k1-b-k2' });
    expect(r.omitted).toEqual([]);
  });

  it('a variable that is unset or empty omits that header and says which, without any value', () => {
    const r = build({ headers: { 'X-A': '${MY_KEY}', 'X-B': '${OTHER_KEY}', 'X-Fine': 'x' } }, { env: { MY_KEY: '', OTHER_KEY: undefined } });
    expect(plain(r.headers)).toEqual({ 'X-Fine': 'x' });
    expect(r.omitted).toEqual([
      { header: 'X-A', variable: 'MY_KEY', reason: 'unset' },
      { header: 'X-B', variable: 'OTHER_KEY', reason: 'unset' },
    ]);
  });

  it('only the provider envKey names are read: any other name is omitted and never looked up', () => {
    const r = build({ headers: { 'X-Trace': '${AWS_SECRET_ACCESS_KEY}' } }, { env: { AWS_SECRET_ACCESS_KEY: 'topsecret' } });
    expect(plain(r.headers)).toEqual({});
    expect(r.omitted).toEqual([{ header: 'X-Trace', variable: 'AWS_SECRET_ACCESS_KEY', reason: 'not-allowed' }]);
    expect(JSON.stringify(r)).not.toContain('topsecret');
  });

  it('the approval hook decides per variable (SCHEMA 16.3)', () => {
    const asked: string[] = [];
    const r = build({ headers: { 'X-A': '${MY_KEY}', 'X-B': '${OTHER_KEY}' } }, {
      env: { MY_KEY: 'k1', OTHER_KEY: 'k2' },
      approve: (name) => (asked.push(name), name === 'MY_KEY'),
    });
    expect(plain(r.headers)).toEqual({ 'X-A': 'k1' });
    expect(r.omitted).toEqual([{ header: 'X-B', variable: 'OTHER_KEY', reason: 'not-approved' }]);
    expect(asked).toEqual(['MY_KEY', 'OTHER_KEY']);
  });

  // Review m4: SCHEMA 16.3 makes approval the guard against a pasted file that points ANTHROPIC_API_KEY at
  // another host. A caller that forgets the hook must get nothing, not the value.
  it('without an approver nothing is expanded: every placeholder is not-approved (fail closed)', () => {
    const r = build(
      { headers: { 'X-A': '${MY_KEY}', Authorization: 'Bearer ${OTHER_KEY}', 'X-Plain': 'x' } },
      { env: { MY_KEY: 'sentinel-one', OTHER_KEY: 'sentinel-two' }, approve: undefined as unknown as (v: string) => boolean },
    );
    expect(plain(r.headers)).toEqual({ 'X-Plain': 'x' });
    expect(r.omitted).toEqual([
      { header: 'X-A', variable: 'MY_KEY', reason: 'not-approved' },
      { header: 'Authorization', variable: 'OTHER_KEY', reason: 'not-approved' },
    ]);
    expect(JSON.stringify(r)).not.toContain('sentinel');
  });

  it('an approver that says no for everything expands nothing; one that is not a function is no approver', () => {
    const none = build({ headers: { 'X-A': '${MY_KEY}' } }, { env: { MY_KEY: 'sentinel' }, approve: () => false });
    expect(plain(none.headers)).toEqual({});
    expect(none.omitted).toEqual([{ header: 'X-A', variable: 'MY_KEY', reason: 'not-approved' }]);
    const odd = build({ headers: { 'X-A': '${MY_KEY}' } }, { env: { MY_KEY: 'sentinel' }, approve: true as unknown as (v: string) => boolean });
    expect(plain(odd.headers)).toEqual({});
    expect(odd.omitted).toEqual([{ header: 'X-A', variable: 'MY_KEY', reason: 'not-approved' }]);
  });

  it('a header without a placeholder does not need approval and does not ask for it', () => {
    const asked: string[] = [];
    const r = build({ headers: { 'X-Plain': 'x' } }, { approve: (name) => (asked.push(name), false) });
    expect(plain(r.headers)).toEqual({ 'X-Plain': 'x' });
    expect(asked).toEqual([]);
  });

  it('a variable outside envKey is refused before the approver is asked about it', () => {
    const asked: string[] = [];
    const r = build({ headers: { 'X-A': '${AWS_SECRET_ACCESS_KEY}' } }, { env: { AWS_SECRET_ACCESS_KEY: 'sentinel' }, approve: (name) => (asked.push(name), true) });
    expect(r.omitted).toEqual([{ header: 'X-A', variable: 'AWS_SECRET_ACCESS_KEY', reason: 'not-allowed' }]);
    expect(asked).toEqual([]);
  });

  it('expansion is one pass: a value that looks like a placeholder is not expanded again', () => {
    const r = build({ headers: { 'X-A': '${MY_KEY}' } }, { env: { MY_KEY: '${OTHER_KEY}', OTHER_KEY: 'second' } });
    expect(plain(r.headers)).toEqual({ 'X-A': '${OTHER_KEY}' });
  });

  it('a $ not followed by { is literal', () => {
    expect(plain(build({ headers: { 'X-A': 'cost $5 and $$' } }).headers)).toEqual({ 'X-A': 'cost $5 and $$' });
  });

  it('a value from the environment with a line break is not sent', () => {
    const r = build({ headers: { 'X-A': '${MY_KEY}' } }, { env: { MY_KEY: 'a\r\nX-Evil: 1' } });
    expect(plain(r.headers)).toEqual({});
    expect(r.omitted).toEqual([{ header: 'X-A', variable: 'MY_KEY', reason: 'invalid-value' }]);
    expect(JSON.stringify(r)).not.toContain('Evil');
  });

  it('a key with a line break is not sent', () => {
    const r = build({ auth: 'bearer' }, { key: 'abc\r\nX-Evil: 1' });
    expect(plain(r.headers)).toEqual({});
    expect(r.omitted).toEqual([{ header: 'Authorization', variable: '', reason: 'invalid-value' }]);
  });

  it('a malformed static value (written by hand into a config object) is omitted rather than sent', () => {
    expect(build({ headers: { 'X-A': 'bad\nvalue', 'X-B': '${broken' } }).omitted.map((o) => o.reason)).toEqual(['invalid-value', 'invalid-value']);
  });

  // SCHEMA 4.5 (revision B.1, review m3): the FILE accepts every character but CR, LF and NUL, but after expansion a
  // value that still holds a control character other than TAB, DEL (U+007F) or a character above U+00FF is treated
  // like an unset variable: omitted, reason `invalid-value`. The module reports it in `omitted`; the one-time
  // warning (header and variable, never the value) is the caller's. The set is the one Node's own header check refuses.
  describe('a value that is unsendable after expansion is omitted (SCHEMA 4.5, B.1)', () => {
    const SECRET = 'SENTINEL-FROM-ENV';
    const REFUSED: Array<[string, string]> = [
      ['CR', '\r'],
      ['LF', '\n'],
      ['NUL', '\0'],
      ['U+0001', '\x01'],
      ['VT', '\v'],
      ['FF', '\f'],
      ['ESC', '\x1b'],
      ['U+001F, the last control character below the space', '\x1f'],
      ['DEL', '\x7f'],
      ['U+0100, the first character above Latin-1', 'Ā'],
      ['U+2028 line separator', ' '],
      ['a CJK character', '中'],
      ['a lone surrogate', '\ud800'],
    ];
    const ALLOWED: Array<[string, string]> = [
      ['TAB', '\t'],
      ['space, the first printable character', ' '],
      ['~, the last printable ASCII character', '~'],
      ['plain text', 'abc'],
      ['U+00E9 (e acute, Latin-1)', '\xe9'],
      ['U+00FF, the last Latin-1 character', '\xff'],
    ];

    it.each(REFUSED)('%s in a literal value (no placeholder): omitted, no variable named', (_label, ch) => {
      const r = build({ headers: { 'X-T': `a${ch}b`, 'X-Fine': 'x' } });
      expect(plain(r.headers)).toEqual({ 'X-Fine': 'x' });
      expect(r.omitted).toEqual([{ header: 'X-T', variable: '', reason: 'invalid-value' }]);
    });

    it.each(REFUSED)('%s brought in by the environment value: omitted, the variable is named, the value appears nowhere', (_label, ch) => {
      const r = build({ headers: { 'X-T': 'pre-${MY_KEY}-post' } }, { env: { MY_KEY: `${SECRET}${ch}tail` } });
      expect(plain(r.headers)).toEqual({});
      expect(r.omitted).toEqual([{ header: 'X-T', variable: 'MY_KEY', reason: 'invalid-value' }]);
      expect(JSON.stringify(r)).not.toContain(SECRET);
    });

    it.each(REFUSED)('%s in the file text NEXT TO a placeholder: omitted, although the variable itself is fine', (_label, ch) => {
      const r = build({ headers: { 'X-T': `a${ch}X-Evil: 1 \${MY_KEY}` } }, { env: { MY_KEY: SECRET } });
      expect(plain(r.headers)).toEqual({});
      expect(r.omitted).toEqual([{ header: 'X-T', variable: '', reason: 'invalid-value' }]);
      expect(JSON.stringify(r)).not.toContain(SECRET);
      expect(JSON.stringify(r)).not.toContain('X-Evil');
    });

    it('the case of the review: a literal CRLF next to a placeholder is never sent', () => {
      const r = build({ headers: { 'X-T': 'a\r\nX-Evil: 1 ${MY_KEY}' } }, { env: { MY_KEY: 'v' } });
      expect(r.headers).toEqual({});
      expect(r.omitted).toEqual([{ header: 'X-T', variable: '', reason: 'invalid-value' }]);
    });

    it.each(ALLOWED)('%s passes, in a literal value, from the environment and next to a placeholder', (_label, ch) => {
      const r = build({ headers: { 'X-L': `a${ch}b`, 'X-E': 'pre-${MY_KEY}', 'X-N': `${ch}\${MY_KEY}${ch}` } }, { env: { MY_KEY: `v${ch}w` } });
      expect(plain(r.headers)).toEqual({ 'X-L': `a${ch}b`, 'X-E': `pre-v${ch}w`, 'X-N': `${ch}v${ch}w${ch}` });
      expect(r.omitted).toEqual([]);
    });

    it('the C1 range U+0080 to U+009F passes: no HTTP stack refuses it and the text names DEL alone (reported as a SCHEMA ISSUE)', () => {
      const r = build({ headers: { 'X-A': 'a\x80b', 'X-B': 'a\x9fb' } });
      expect(plain(r.headers)).toEqual({ 'X-A': 'a\x80b', 'X-B': 'a\x9fb' });
    });

    it('only the offending header goes: the others of the same request are sent', () => {
      const r = build({ headers: { 'X-Bad': 'a b', 'X-Good': 'g', 'X-Env': '${MY_KEY}' } }, { env: { MY_KEY: 'v' } });
      expect(plain(r.headers)).toEqual({ 'X-Good': 'g', 'X-Env': 'v' });
      expect(r.omitted.map((o) => o.header)).toEqual(['X-Bad']);
    });

    it('the same rule holds for the request.headers layer', () => {
      const r = build({ headers: { 'X-A': 'fine' } }, { requestHeaders: { 'X-A': 'a\x7fb', 'X-B': 'ok' } });
      expect(plain(r.headers)).toEqual({ 'X-B': 'ok' });
      expect(r.omitted).toEqual([{ header: 'X-A', variable: '', reason: 'invalid-value' }]);
    });

    it.each(REFUSED)('%s in the key: the auth header is omitted and the key appears nowhere', (_label, ch) => {
      const r = build({ auth: 'bearer' }, { key: `KEY-SENTINEL${ch}z` });
      expect(r.headers).toEqual({});
      expect(r.omitted).toEqual([{ header: 'Authorization', variable: '', reason: 'invalid-value' }]);
      expect(JSON.stringify(r)).not.toContain('KEY-SENTINEL');
    });

    it('a key with a TAB or a Latin-1 letter is sent', () => {
      expect(plain(build({ auth: 'bearer' }, { key: 'k\t\xe9' }).headers)).toEqual({ Authorization: 'Bearer k\t\xe9' });
    });
  });

  it('only the own variables of the passed environment count', () => {
    const inherited = Object.create({ MY_KEY: 'from-prototype' }) as Record<string, string>;
    const r = build({ headers: { 'X-A': '${MY_KEY}' } }, { env: inherited });
    expect(plain(r.headers)).toEqual({});
    expect(r.omitted[0]!.reason).toBe('unset');
  });

  it('does not touch process.env', () => {
    process.env.MY_KEY = 'from-process';
    try {
      expect(plain(build({ headers: { 'X-A': '${MY_KEY}' } }, { env: {} }).headers)).toEqual({});
    } finally {
      delete process.env.MY_KEY;
    }
  });

  it('a header named __proto__ is a header, not a prototype', () => {
    const headers = JSON.parse('{"__proto__": "x", "constructor": "y"}');
    const r = build({ headers }, {});
    expect(Object.keys(r.headers).sort()).toEqual(['__proto__', 'constructor']);
    expect(Object.getPrototypeOf(r.headers)).toBeNull();
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it('does not modify its inputs', () => {
    const headers = Object.freeze({ 'X-A': '${MY_KEY}' });
    const requestHeaders = Object.freeze({ 'X-B': 'b' });
    const env = Object.freeze({ MY_KEY: 'k' });
    expect(() => build({ headers }, { requestHeaders, env })).not.toThrow();
  });
});

describe('request.body (SCHEMA 4.6)', () => {
  it('shallow merge: a key replaces the client value', () => {
    const base = { model: 'm', temperature: 0.7, max_tokens: 100 };
    const r = mergeRequestBody(base, { temperature: 0.2, top_k: 40, nested: { a: 1 } });
    expect(r.body).toEqual({ model: 'm', temperature: 0.2, max_tokens: 100, top_k: 40, nested: { a: 1 } });
    expect(r.ignored).toEqual([]);
    expect(base).toEqual({ model: 'm', temperature: 0.7, max_tokens: 100 }); // not modified
  });

  it('the merge is shallow: nested objects are replaced, not merged, and used by reference', () => {
    const extra = { options: { a: 1 } };
    const r = mergeRequestBody({ options: { b: 2 } }, extra);
    expect(r.body.options).toBe(extra.options);
    expect(r.body.options).toEqual({ a: 1 });
  });

  it.each(['model', 'messages', 'input', 'contents', 'system', 'systemInstruction', 'tools', 'tool_choice', 'stream'])('the reserved key %s is ignored', (key) => {
    const r = mergeRequestBody({ [key]: 'client' }, { [key]: 'user', keep: 1 });
    expect(r.body).toEqual({ [key]: 'client', keep: 1 });
    expect(r.ignored).toEqual([key]);
  });

  it('__proto__, constructor and prototype are never copied', () => {
    const extra = JSON.parse('{"__proto__": {"polluted": true}, "constructor": 1, "prototype": 2, "ok": 3}');
    const r = mergeRequestBody({}, extra);
    expect(r.ignored).toEqual(['__proto__', 'constructor', 'prototype']);
    expect(Object.keys(r.body)).toEqual(['ok']);
    expect(Object.getPrototypeOf(r.body)).toBe(Object.prototype);
    expect((r.body as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('only own enumerable keys are copied', () => {
    const extra = Object.create({ inherited: 1 }) as Record<string, unknown>;
    extra.own = 2;
    Object.defineProperty(extra, 'hidden', { value: 3, enumerable: false });
    expect(mergeRequestBody({}, extra).body).toEqual({ own: 2 });
  });

  it('nothing to merge: a copy of the body', () => {
    const base = { a: 1 };
    for (const extra of [undefined, null, 5, 'x', [], [1]]) {
      const r = mergeRequestBody(base, extra);
      expect(r.body).toEqual(base);
      expect(r.body).not.toBe(base);
    }
  });

  it('keys keep a stable position: the client keys first, new ones after', () => {
    expect(Object.keys(mergeRequestBody({ b: 1, a: 2 }, { c: 3, a: 9 }).body)).toEqual(['b', 'a', 'c']);
  });
});

describe('the model list request: the origin rule is an ADDITIONAL condition on top of 16.1 and 16.3 (SCHEMA 8.3, B.1)', () => {
  // The module offers the origin rule as `sendCredentials` and nothing more; the caller applies it TOGETHER WITH the
  // approval of 16.3 and the key binding of 16.1. This pins that recipe end to end with a real approver (a set of
  // approved (provider id, origin, variable) triples) and a key store with one slot per origin:
  //   approve: (v) => sendCredentials && approved(provider id, origin(url), v)
  //   key:     sendCredentials ? the key stored for origin(url) : null
  const API = 'https://api.example.com';
  const CLAUDE = 'https://claude.example.com';
  const EVIL = 'https://evil.example';
  const own = { protocol: 'openai-chat' as const, baseUrl: `${API}/v1`, headers: { 'HTTP-Referer': 'https://codeep.dev', 'X-Title': 'Codeep', 'X-Token': '${MY_KEY}' } };
  const provider = { id: 'example', kind: 'generic' as const, protocols: [own, entry('anthropic', CLAUDE)] };
  const PLAIN = { 'HTTP-Referer': 'https://codeep.dev', 'X-Title': 'Codeep' };
  const NOT_APPROVED = [{ header: 'X-Token', variable: 'MY_KEY', reason: 'not-approved' }];

  const headersFor = (endpoint: string, state: { approved: string[]; keys: { [origin: string]: string } }) => {
    const request = modelsRequest(provider, own, endpoint);
    const target = origin(request.url) as string;
    const triples = new Set(state.approved.map((o) => `${provider.id}|${o}|MY_KEY`));
    const built = buildRequestHeaders({
      entry: own,
      kind: provider.kind,
      envKey: ['MY_KEY'],
      env: { MY_KEY: 'ENV-SECRET' },
      key: request.sendCredentials ? (state.keys[target] ?? null) : null,
      approve: (v) => request.sendCredentials && triples.has(`${provider.id}|${target}|${v}`),
    });
    return { request, built, plain: { ...built.headers }, everything: JSON.stringify(built) };
  };
  const KEYS = { [API]: 'KEY-API', [CLAUDE]: 'KEY-CLAUDE' };

  it.each(['/models', `${API}/other/models`])('%s (own origin), triple approved: the key and the ${NAME} header are both sent', (endpoint) => {
    const { request, plain, built } = headersFor(endpoint, { approved: [API], keys: KEYS });
    expect(request.sendCredentials).toBe(true);
    expect(plain).toEqual({ Authorization: 'Bearer KEY-API', ...PLAIN, 'X-Token': 'ENV-SECRET' });
    expect(built.omitted).toEqual([]);
  });

  it.each(['/models', `${API}/other/models`])('%s (own origin), triple NOT approved: the ${NAME} header is left out as not-approved and nothing from the environment is sent', (endpoint) => {
    const { request, built, plain, everything } = headersFor(endpoint, { approved: [], keys: KEYS });
    expect(request.sendCredentials).toBe(true); // the origin rule alone says yes: it is not the approval
    expect(plain).toEqual({ Authorization: 'Bearer KEY-API', ...PLAIN }); // a STORED key needs no approval (16.3); the variable does
    expect(built.omitted).toEqual(NOT_APPROVED);
    expect(everything).not.toContain('ENV-SECRET');
  });

  it.each([`${EVIL}/models`, 'https://api.example.com.evil.example/models', 'http://api.example.com/models'])('%s (foreign origin), even with the triple approved: neither a key nor the ${NAME} header; the plain headers still go', (endpoint) => {
    const { request, built, plain, everything } = headersFor(endpoint, { approved: [API, EVIL, 'https://api.example.com.evil.example', 'http://api.example.com'], keys: { ...KEYS, [EVIL]: 'KEY-EVIL' } });
    expect(request.sendCredentials).toBe(false);
    expect(plain).toEqual(PLAIN);
    expect(built.omitted).toEqual(NOT_APPROVED);
    for (const secret of ['ENV-SECRET', 'KEY-API', 'KEY-CLAUDE', 'KEY-EVIL']) expect(everything).not.toContain(secret);
  });

  describe('another origin of the same provider (claude.example.com)', () => {
    it('gets the key stored for THAT origin and never the key of api.example.com', () => {
      const { request, plain, everything } = headersFor(`${CLAUDE}/models`, { approved: [API, CLAUDE], keys: KEYS });
      expect(request.sendCredentials).toBe(true);
      expect(plain).toEqual({ Authorization: 'Bearer KEY-CLAUDE', ...PLAIN, 'X-Token': 'ENV-SECRET' });
      expect(everything).not.toContain('KEY-API');
    });

    it('without a key slot for that origin: no auth header at all, and still not the key of api.example.com', () => {
      const { plain, everything } = headersFor(`${CLAUDE}/models`, { approved: [API, CLAUDE], keys: { [API]: 'KEY-API' } });
      expect(plain).toEqual({ ...PLAIN, 'X-Token': 'ENV-SECRET' });
      expect(Object.keys(plain)).not.toContain('Authorization');
      expect(everything).not.toContain('KEY-API');
    });

    it('a variable approved for api.example.com only is not expanded there: the approval is per origin (16.3)', () => {
      const { plain, built, everything } = headersFor(`${CLAUDE}/models`, { approved: [API], keys: KEYS });
      expect(plain).toEqual({ Authorization: 'Bearer KEY-CLAUDE', ...PLAIN });
      expect(built.omitted).toEqual(NOT_APPROVED);
      expect(everything).not.toContain('ENV-SECRET');
      expect(everything).not.toContain('KEY-API');
    });
  });

  it('the shortcut `approve: () => sendCredentials` is wrong: for a path it expands a variable nobody approved (the reviewer\'s probe)', () => {
    const request = modelsRequest(provider, own, '/models');
    const shortcut = buildRequestHeaders({ entry: own, kind: 'generic', envKey: ['MY_KEY'], env: { MY_KEY: 'ENV-SECRET' }, key: null, approve: () => request.sendCredentials });
    expect(request.sendCredentials).toBe(true);
    expect(shortcut.headers['X-Token']).toBe('ENV-SECRET'); // sent with no approval at all: what the doc comments of `approve` and `sendCredentials` forbid
    expect(headersFor('/models', { approved: [], keys: {} }).plain['X-Token']).toBeUndefined(); // the real predicate leaves it out
  });
});

describe('the model list URL (SCHEMA 8.3)', () => {
  const generic = { kind: 'generic' as const, protocols: [entry('openai-chat', 'https://api.example.com/v1')] };
  it('a path is appended to the baseUrl of the selected protocol', () => {
    expect(modelsRequest(generic, generic.protocols[0]!, '/models')).toEqual({ url: 'https://api.example.com/v1/models', sendCredentials: true });
  });
  it('concatenation, never URL resolution', () => {
    expect(modelsRequest(generic, generic.protocols[0]!, '/a/b').url).toBe('https://api.example.com/v1/a/b');
    expect(modelsRequest(generic, entry('openai-chat', 'https://api.example.com/v1'), '/../x').url).toBe('https://api.example.com/v1/../x');
  });
  it('for kind ollama the path goes to the native root, without /v1', () => {
    const ollama = { kind: 'ollama' as const, protocols: [entry('openai-chat', 'http://localhost:11434/v1')] };
    expect(modelsRequest(ollama, ollama.protocols[0]!, '/api/tags')).toEqual({ url: 'http://localhost:11434/api/tags', sendCredentials: true });
    expect(ollamaNativeRoot('http://localhost:11434/v1')).toBe('http://localhost:11434');
    expect(ollamaNativeRoot('http://localhost:11434/v1/')).toBe('http://localhost:11434');
    expect(ollamaNativeRoot('http://localhost:11434')).toBe('http://localhost:11434');
    expect(ollamaNativeRoot('http://h/v10')).toBe('http://h/v10');
  });
  it('an absolute URL is used as is; the key is sent only to an origin of the provider', () => {
    const p = { kind: 'generic' as const, protocols: [entry('openai-chat', 'https://api.example.com/v1'), entry('anthropic', 'https://claude.example.com')] };
    expect(modelsRequest(p, p.protocols[0]!, 'https://api.example.com/other/models')).toEqual({ url: 'https://api.example.com/other/models', sendCredentials: true });
    expect(modelsRequest(p, p.protocols[0]!, 'https://CLAUDE.example.com:443/m').sendCredentials).toBe(true);
    expect(modelsRequest(p, p.protocols[0]!, 'https://evil.example/models').sendCredentials).toBe(false);
    expect(modelsRequest(p, p.protocols[0]!, 'https://api.example.com.evil.example/models').sendCredentials).toBe(false);
    expect(modelsRequest(p, p.protocols[0]!, 'http://api.example.com/models').sendCredentials).toBe(false);
  });
});
