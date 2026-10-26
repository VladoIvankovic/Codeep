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

  // Review m4: SCHEMA 16.3 makes approval the only guard against a pasted file that points ANTHROPIC_API_KEY at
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
