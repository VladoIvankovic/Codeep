/**
 * Where a request goes and how it is signed (step 3.3e, V1): the address of an entry, its auth mode, the one predicate "this needs a
 * key" and the headers of a request, each proven against the 3.x function it replaced (the oracle, kept in src/config/providers.ts until
 * step 3.7) and, where the 3.x answer was an accident or is changed on purpose (SCHEMA 21 #4, #12, #15), against the rule of the spec.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  ANTHROPIC_VERSION, authModeFor, defaultBaseUrlFor, entryFor, keyRequired, omittedAuthHeader, requestHeadersFor,
} from './providerRequest';
import { providerFor, resetProviderSource, setProviderSource } from './providerRegistry';
import type { ProviderSource } from './providerRegistry';
import * as legacy from './providers';
import { LEGACY_PROVIDER_IDS } from './legacyTemplates/generate';
import { skipsRateLimiter } from '../providers/index';
import type { AuthMode, ProtocolEntry, ProviderConfig } from '../providers/index';

afterEach(() => resetProviderSource());

const KEY = 'sk-FAKE-providerRequest-test-0123456789';
const PROTOTYPE_NAMES = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString'];

/** A provider only the registry knows: a template with a patch. */
function inject(id: string, base: string, patch: Partial<ProviderConfig>): void {
  resetProviderSource();
  const template = providerFor(base)!;
  const source: ProviderSource = {
    ids: () => [id],
    get: (asked) => (asked === id ? ({ ...template, ...patch, id } as ProviderConfig) : null),
  };
  setProviderSource(source);
}
const entry = (protocol: ProtocolEntry['protocol'], baseUrl: string, extra: Partial<ProtocolEntry> = {}): ProtocolEntry => ({ protocol, baseUrl, ...extra });

describe('defaultBaseUrlFor: the address of the entry is the 3.x address (E3)', () => {
  it('equals getProviderBaseUrl for all 24 providers on both stored protocols, byte for byte', () => {
    let compared = 0;
    for (const id of LEGACY_PROVIDER_IDS) {
      for (const protocol of ['openai', 'anthropic'] as const) {
        expect(defaultBaseUrlFor(id, protocol), `${id} ${protocol}`).toBe(legacy.getProviderBaseUrl(id, protocol));
        compared += 1;
      }
    }
    expect(compared).toBe(LEGACY_PROVIDER_IDS.length * 2);
    expect(LEGACY_PROVIDER_IDS.length).toBe(24);
  });

  it('is null where the provider does not offer the protocol (never another entry: H3), like the 3.x lookup', () => {
    for (const id of LEGACY_PROVIDER_IDS) {
      for (const stored of ['garbage', undefined, null, 5, 'openai-chat', 'responses', 'constructor', '']) {
        expect(defaultBaseUrlFor(id, stored), `${id} ${String(stored)}`).toBeNull();
      }
    }
    expect(defaultBaseUrlFor('ollama', 'anthropic')).toBeNull();
    expect(defaultBaseUrlFor('openai', 'anthropic')).toBeNull();
    expect(defaultBaseUrlFor('anthropic', 'openai')).toBeNull();
  });

  it('is null for an unknown provider and for every name from Object.prototype, which 3.x threw on (SCHEMA 21 #15, E11)', () => {
    for (const id of ['no-such-provider', '', ' ', 'Z.AI', 'z.ai ', ...PROTOTYPE_NAMES]) {
      for (const stored of ['openai', 'anthropic']) expect(defaultBaseUrlFor(id, stored), `${id} ${stored}`).toBeNull();
    }
    expect(() => legacy.getProviderBaseUrl('constructor', 'openai')).toThrow();
  });

  it('is null for an entry with an empty address, like the 3.x `|| null`', () => {
    inject('blank-url', 'custom', { protocols: [entry('openai-chat', '')] });
    expect(defaultBaseUrlFor('blank-url', 'openai')).toBeNull();
  });

  it('takes the entry of the stored protocol, not the first and not another (a provider that lists anthropic first)', () => {
    inject('two', 'minimax', { protocols: [entry('anthropic', 'https://a.example.test', { auth: 'x-api-key' }), entry('openai-chat', 'https://o.example.test/v1')] });
    expect(defaultBaseUrlFor('two', 'openai')).toBe('https://o.example.test/v1');
    expect(defaultBaseUrlFor('two', 'anthropic')).toBe('https://a.example.test');
    inject('only-chat', 'custom', { protocols: [entry('openai-chat', 'https://o.example.test/v1')] });
    expect(defaultBaseUrlFor('only-chat', 'anthropic')).toBeNull();
    inject('only-responses', 'custom', { protocols: [entry('openai-responses', 'https://r.example.test/v1')] });
    expect(defaultBaseUrlFor('only-responses', 'openai')).toBeNull();
  });

  it('entryFor is the entry itself and null for a protocol the CLI does not implement', () => {
    expect(entryFor('z.ai', 'anthropic')?.protocol).toBe('anthropic');
    expect(entryFor('openai', 'openai')?.protocol).toBe('openai-chat');
    inject('gem', 'google', { protocols: [entry('gemini', 'https://g.example.test')] });
    expect(entryFor('gem', 'openai')).toBeNull();
    expect(entryFor('gem', 'gemini')).toBeNull();
  });
});

describe('authModeFor and keyRequired: the auth mode of the entry and the one predicate (E2, E4, E5)', () => {
  const scheme = (mode: AuthMode): 'Bearer' | 'x-api-key' => (mode === 'x-api-key' ? 'x-api-key' : 'Bearer');

  it('is the entry mode of every template, written out', () => {
    const expected: Record<string, [AuthMode | null, AuthMode | null]> = {
      anthropic: [null, 'x-api-key'], custom: ['bearer-optional', null], deepseek: ['bearer', 'x-api-key'], google: ['bearer', null], grok: ['bearer', null],
      'kimi-api': ['bearer', null], 'kimi-cn': ['bearer', null], kimi: ['bearer', null], 'minimax-api': ['bearer', null], 'minimax-cn': ['bearer', 'x-api-key'],
      minimax: ['bearer', 'x-api-key'], modelscope: ['bearer', null], ollama: ['none', null], openai: ['bearer', null], openrouter: ['bearer', null],
      'qwen-api': ['bearer', null], 'qwen-cn-api': ['bearer', null], 'qwen-cn': ['bearer', null], 'qwen-token-plan': ['bearer', null], qwen: ['bearer', null],
      'z.ai-api': ['bearer', null], 'z.ai-cn-api': ['bearer', null], 'z.ai-cn': ['bearer', 'bearer'], 'z.ai': ['bearer', 'bearer'],
    };
    expect(Object.keys(expected).sort()).toEqual([...LEGACY_PROVIDER_IDS].sort());
    for (const [id, [openai, anthropic]] of Object.entries(expected)) {
      if (openai !== null) expect(authModeFor(id, 'openai'), `${id} openai`).toBe(openai);
      if (anthropic !== null) expect(authModeFor(id, 'anthropic'), `${id} anthropic`).toBe(anthropic);
    }
  });

  it('equals the 3.x header style for every offered (provider, protocol) except Z.AI on Anthropic (#4); Ollama and custom stay on the Bearer style (#12 only drops the stand-in key)', () => {
    const different: string[] = [];
    for (const id of LEGACY_PROVIDER_IDS) {
      for (const protocol of ['openai', 'anthropic'] as const) {
        if (defaultBaseUrlFor(id, protocol) === null) continue;
        if (scheme(authModeFor(id, protocol)) !== legacy.getProviderAuthHeader(id, protocol)) different.push(`${id} ${protocol}`);
      }
    }
    expect(different.sort()).toEqual(['z.ai anthropic', 'z.ai-cn anthropic']);
    expect(legacy.getProviderAuthHeader('z.ai', 'anthropic')).toBe('x-api-key');
    expect(authModeFor('z.ai', 'anthropic')).toBe('bearer');
    expect(authModeFor('minimax', 'anthropic')).toBe('x-api-key');
    expect(authModeFor('deepseek', 'anthropic')).toBe('x-api-key');
  });

  it('needs a key exactly when the 3.x flag `noApiKey` says the provider needs one (ollama and custom need none)', () => {
    for (const id of LEGACY_PROVIDER_IDS) {
      const stored = defaultBaseUrlFor(id, 'openai') !== null ? 'openai' : 'anthropic';
      expect(keyRequired(authModeFor(id, stored)), id).toBe(!legacy.isNoApiKeyProvider(id));
    }
  });

  it('keyRequired is the negation of the rate-limiter bypass, on every mode (one predicate)', () => {
    const modes: AuthMode[] = ['bearer', 'x-api-key', 'x-goog-api-key', 'none', 'bearer-optional'];
    for (const mode of modes) expect(keyRequired(mode), mode).toBe(!skipsRateLimiter(mode));
    expect(keyRequired('none')).toBe(false);
    expect(keyRequired('bearer-optional')).toBe(false);
    expect(keyRequired('bearer')).toBe(true);
    expect(keyRequired('x-api-key')).toBe(true);
    expect(keyRequired('x-goog-api-key')).toBe(true);
  });

  it('for a target the provider cannot serve it is the mode of the entry the provider starts on, so the key check answers as before', () => {
    expect(authModeFor('ollama', 'anthropic')).toBe('none');
    expect(authModeFor('custom', 'anthropic')).toBe('bearer-optional');
    expect(authModeFor('anthropic', 'openai')).toBe('x-api-key');
    expect(authModeFor('openai', 'anthropic')).toBe('bearer');
    expect(authModeFor('minimax', 'garbage')).toBe('x-api-key');
    expect(keyRequired(authModeFor('ollama', 'anthropic'))).toBe(false);
    for (const id of ['no-such-provider', '', ' ', ...PROTOTYPE_NAMES]) {
      expect(authModeFor(id, 'openai'), id).toBe('bearer');
      expect(keyRequired(authModeFor(id, 'anthropic')), id).toBe(true);
    }
  });
});

describe('requestHeadersFor: the headers of a request, built once (E1, E4, E5, E6, E7, E9)', () => {
  it('a bearer entry: Authorization: Bearer <key>, nothing else, and no Content-Type', () => {
    const signed = requestHeadersFor('z.ai', 'openai', KEY);
    expect(signed.headers).toEqual({ Authorization: `Bearer ${KEY}` });
    expect(signed.omitted).toEqual([]);
    expect(signed.auth).toBe('bearer');
  });

  it('the Anthropic protocol: x-api-key and the version header, the case of the names kept', () => {
    const signed = requestHeadersFor('anthropic', 'anthropic', KEY);
    expect(signed.headers).toEqual({ 'x-api-key': KEY, 'anthropic-version': ANTHROPIC_VERSION });
    expect(ANTHROPIC_VERSION).toBe('2023-06-01');
    expect(requestHeadersFor('minimax', 'anthropic', KEY).headers).toEqual({ 'x-api-key': KEY, 'anthropic-version': '2023-06-01' });
    expect(requestHeadersFor('deepseek', 'anthropic', KEY).headers).toEqual({ 'x-api-key': KEY, 'anthropic-version': '2023-06-01' });
  });

  it('Z.AI on its Anthropic protocol sends Authorization: Bearer, not x-api-key (SCHEMA 21 #4)', () => {
    for (const id of ['z.ai', 'z.ai-cn']) {
      expect(requestHeadersFor(id, 'anthropic', KEY).headers, id).toEqual({ Authorization: `Bearer ${KEY}`, 'anthropic-version': '2023-06-01' });
    }
    expect(requestHeadersFor('z.ai', 'openai', KEY).headers).toEqual({ Authorization: `Bearer ${KEY}` });
  });

  it('OpenRouter carries its two attribution headers from the entry, on every request of the protocol, and no other provider does (SCHEMA 6, #18)', () => {
    expect(requestHeadersFor('openrouter', 'openai', KEY).headers).toEqual({ Authorization: `Bearer ${KEY}`, 'HTTP-Referer': 'https://codeep.dev', 'X-Title': 'Codeep' });
    for (const id of LEGACY_PROVIDER_IDS.filter((p) => p !== 'openrouter')) {
      for (const stored of ['openai', 'anthropic'] as const) {
        const names = Object.keys(requestHeadersFor(id, stored, KEY).headers).map((n) => n.toLowerCase());
        expect(names.filter((n) => n === 'http-referer' || n === 'x-title'), `${id} ${stored}`).toEqual([]);
      }
    }
  });

  it('`none` (Ollama) sends no auth header, also when a key is stored; no stand-in key ever (SCHEMA 21 #12)', () => {
    expect(requestHeadersFor('ollama', 'openai', KEY).headers).toEqual({});
    expect(requestHeadersFor('ollama', 'openai', '').headers).toEqual({});
    expect(requestHeadersFor('ollama', 'openai', null).headers).toEqual({});
    expect(requestHeadersFor('ollama', 'openai', 'ollama').headers).toEqual({});
  });

  it('`bearer-optional` (custom) sends Bearer only when a key exists, never `Bearer ` with nothing and never `ollama`', () => {
    expect(requestHeadersFor('custom', 'openai', KEY).headers).toEqual({ Authorization: `Bearer ${KEY}` });
    expect(requestHeadersFor('custom', 'openai', '').headers).toEqual({});
    expect(requestHeadersFor('custom', 'openai', undefined).headers).toEqual({});
    expect(requestHeadersFor('custom', 'openai', null).headers).toEqual({});
  });

  it('an empty key on an entry that needs one sends no auth header (the callers refuse before: E7), and is not listed as omitted', () => {
    for (const id of ['z.ai', 'openai', 'anthropic', 'minimax', 'openrouter']) {
      const stored = id === 'anthropic' ? 'anthropic' : 'openai';
      const signed = requestHeadersFor(id, stored, '');
      expect(Object.keys(signed.headers).filter((n) => n.toLowerCase() === 'authorization' || n.toLowerCase() === 'x-api-key'), id).toEqual([]);
      expect(signed.omitted, id).toEqual([]);
      expect(keyRequired(signed.auth), id).toBe(true);
    }
  });

  it('a key that cannot be sent leaves the auth header out and says so: `omitted` with the header and `invalid-value`, never the key (E7)', () => {
    for (const bad of ['abc\u0001def', 'abc\u007fdef', 'abc​def', 'abc\ndef', 'abc中def']) {
      const signed = requestHeadersFor('z.ai', 'openai', bad);
      expect(Object.keys(signed.headers), JSON.stringify(bad)).toEqual([]);
      expect(signed.omitted).toEqual([{ header: 'Authorization', variable: '', reason: 'invalid-value' }]);
      expect(JSON.stringify(signed.omitted)).not.toContain('abc');
      expect(omittedAuthHeader(signed)?.header).toBe('Authorization');
    }
    const anthropic = requestHeadersFor('minimax', 'anthropic', 'abc\u0001def');
    expect(anthropic.omitted).toEqual([{ header: 'x-api-key', variable: '', reason: 'invalid-value' }]);
    expect(anthropic.headers).toEqual({ 'anthropic-version': '2023-06-01' });
    expect(omittedAuthHeader(anthropic)?.header).toBe('x-api-key');
    // sendable: Latin-1 letters pass, as does a non-breaking space (describeUnsendableKey, not the header builder, refuses that one)
    expect(requestHeadersFor('z.ai', 'openai', 'déjà').headers).toEqual({ Authorization: 'Bearer déjà' });
    expect(requestHeadersFor('z.ai', 'openai', 'a b').omitted).toEqual([]);
  });

  it('omittedAuthHeader names the auth header of the mode and only that one', () => {
    expect(omittedAuthHeader({ auth: 'none', omitted: [{ header: 'Authorization', variable: '', reason: 'invalid-value' }] })).toBeUndefined();
    expect(omittedAuthHeader({ auth: 'bearer', omitted: [{ header: 'X-Title', variable: '', reason: 'invalid-value' }] })).toBeUndefined();
    expect(omittedAuthHeader({ auth: 'bearer', omitted: [] })).toBeUndefined();
    expect(omittedAuthHeader({ auth: 'bearer-optional', omitted: [{ header: 'authorization', variable: '', reason: 'invalid-value' }] })?.header).toBe('authorization');
    expect(omittedAuthHeader({ auth: 'x-api-key', omitted: [{ header: 'X-API-Key', variable: '', reason: 'invalid-value' }] })?.header).toBe('X-API-Key');
  });

  it('is frozen, and so is its headers object', () => {
    const signed = requestHeadersFor('openrouter', 'openai', KEY);
    expect(Object.isFrozen(signed)).toBe(true);
    expect(Object.isFrozen(signed.headers)).toBe(true);
    expect(Object.isFrozen(signed.omitted)).toBe(true);
    expect(() => { (signed.headers as Record<string, string>).Authorization = 'x'; }).toThrow();
  });

  it('a provider or protocol without an entry has no headers (nothing to sign: the request is refused for its address)', () => {
    for (const [id, stored] of [['no-such-provider', 'openai'], ['ollama', 'anthropic'], ['openai', 'anthropic'], ['z.ai', 'garbage'], ['z.ai', undefined], ...PROTOTYPE_NAMES.map((n) => [n, 'openai'])] as Array<[string, unknown]>) {
      const signed = requestHeadersFor(id, stored, KEY);
      expect(signed.headers, `${id} ${String(stored)}`).toEqual({});
      expect(signed.omitted).toEqual([]);
    }
  });

  it('the headers of the entry and of `request.headers` ride along, the later wins, and a user anthropic-version replaces the constant', () => {
    inject('hdr', 'anthropic', {
      protocols: [entry('anthropic', 'https://h.example.test', { auth: 'x-api-key', headers: { 'anthropic-beta': 'a', 'X-Same': 'entry', 'anthropic-version': '2099-01-01' } })],
      request: { headers: { 'X-Same': 'request', 'X-Extra': 'e' } },
    } as Partial<ProviderConfig>);
    expect(requestHeadersFor('hdr', 'anthropic', KEY).headers).toEqual({
      'x-api-key': KEY, 'anthropic-beta': 'a', 'X-Same': 'request', 'anthropic-version': '2099-01-01', 'X-Extra': 'e',
    });
  });

  it('E9: a header that names an environment variable is NOT expanded and NOT sent, whatever the environment holds, until step 3.4 approves the triple', () => {
    const saved = process.env.CODEEP_E9_TEST_VAR;
    process.env.CODEEP_E9_TEST_VAR = 'super-secret-value';
    try {
      inject('envhdr', 'z.ai', {
        envKey: ['CODEEP_E9_TEST_VAR'],
        protocols: [entry('openai-chat', 'https://e.example.test/v1', { auth: 'bearer', headers: { 'X-From-Env': 'pre-${CODEEP_E9_TEST_VAR}', 'X-Plain': 'plain' } })],
      } as Partial<ProviderConfig>);
      const signed = requestHeadersFor('envhdr', 'openai', KEY);
      expect(signed.headers).toEqual({ Authorization: `Bearer ${KEY}`, 'X-Plain': 'plain' });
      expect(signed.omitted).toEqual([{ header: 'X-From-Env', variable: 'CODEEP_E9_TEST_VAR', reason: 'not-approved' }]);
      expect(JSON.stringify(signed)).not.toContain('super-secret-value');
      // a variable the provider does not list is refused for its own reason
      inject('envhdr2', 'z.ai', {
        envKey: [],
        protocols: [entry('openai-chat', 'https://e.example.test/v1', { auth: 'bearer', headers: { 'X-From-Env': '${CODEEP_E9_TEST_VAR}' } })],
      } as Partial<ProviderConfig>);
      expect(requestHeadersFor('envhdr2', 'openai', KEY).omitted).toEqual([{ header: 'X-From-Env', variable: 'CODEEP_E9_TEST_VAR', reason: 'not-allowed' }]);
    } finally {
      if (saved === undefined) delete process.env.CODEEP_E9_TEST_VAR;
      else process.env.CODEEP_E9_TEST_VAR = saved;
    }
  });

  it('a credential header whose placeholder is not approved leaves the request with no auth header at all, never the stored key instead', () => {
    inject('credhdr', 'z.ai', {
      envKey: ['CODEEP_E9_TEST_VAR'],
      protocols: [entry('openai-chat', 'https://e.example.test/v1', { auth: 'bearer', headers: { Authorization: 'Bearer ${CODEEP_E9_TEST_VAR}' } })],
    } as Partial<ProviderConfig>);
    const signed = requestHeadersFor('credhdr', 'openai', KEY);
    expect(signed.headers).toEqual({});
    expect(signed.omitted).toEqual([{ header: 'Authorization', variable: 'CODEEP_E9_TEST_VAR', reason: 'not-approved' }]);
    expect(omittedAuthHeader(signed)?.reason).toBe('not-approved');
  });
});
