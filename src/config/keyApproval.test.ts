import { afterEach, describe, expect, it } from 'vitest';
import { resetProviderSource, setProviderSource } from './providerRegistry';
import type { ProviderSource } from './providerRegistry';
import { autoApproved, describeTriple, isApproved, isListed, isTriple, normalizeTriples, withTriple, withoutTriple } from './keyApproval';
import type { ApprovedTriple } from './keyApproval';

const T = (id: string, origin: string, variable: string): ApprovedTriple => ({ id, origin, variable });

describe('automatic approval (decision L5a): built-in template, an origin of its protocols, a name in its envKey', () => {
  it.each([
    ['openai', 'https://api.openai.com', 'OPENAI_API_KEY'],
    ['anthropic', 'https://api.anthropic.com', 'ANTHROPIC_API_KEY'],
    ['z.ai', 'https://api.z.ai', 'ZAI_API_KEY'],
    ['z.ai', 'https://api.z.ai', 'ZHIPUAI_API_KEY'],
    ['minimax', 'https://api.minimax.io', 'MINIMAX_API_KEY'],
    ['minimax-api', 'https://api.minimax.io', 'MINIMAX_API_KEY'],
    ['z.ai-cn-api', 'https://open.bigmodel.cn', 'ZAI_CN_API_KEY'],
  ])('%s %s %s is approved', (id, origin, variable) => {
    expect(autoApproved(id, origin, variable)).toBe(true);
  });

  it('the same id at ANOTHER origin is not approved (a changed address is a new triple)', () => {
    expect(autoApproved('openai', 'http://proxy.example.test', 'OPENAI_API_KEY')).toBe(false);
    expect(autoApproved('openai', 'https://api.openai.com:8443', 'OPENAI_API_KEY')).toBe(false);
    expect(autoApproved('openai', 'http://api.openai.com', 'OPENAI_API_KEY')).toBe(false);
    expect(autoApproved('openai', 'https://api.openai.com.', 'OPENAI_API_KEY')).toBe(false);
  });
  it('another variable is not approved, not even the variable of another built-in provider', () => {
    expect(autoApproved('openai', 'https://api.openai.com', 'ANTHROPIC_API_KEY')).toBe(false);
    expect(autoApproved('openai', 'https://api.openai.com', 'AWS_SECRET_ACCESS_KEY')).toBe(false);
    expect(autoApproved('openai', 'https://api.openai.com', 'openai_api_key')).toBe(false);
    expect(autoApproved('z.ai', 'https://api.z.ai', 'ZAI_CN_API_KEY')).toBe(false);
  });
  it('providers without a variable, unknown providers, prototype names and a missing origin are never approved', () => {
    expect(autoApproved('ollama', 'http://localhost:11434', 'OPENAI_API_KEY')).toBe(false);
    expect(autoApproved('custom', 'http://localhost:8000', 'OPENAI_API_KEY')).toBe(false);
    for (const id of ['no-such-provider', 'constructor', '__proto__', 'toString', 'hasOwnProperty', '', 'a@b']) {
      expect(autoApproved(id, 'https://api.openai.com', 'OPENAI_API_KEY'), id).toBe(false);
    }
    expect(autoApproved('openai', null, 'OPENAI_API_KEY')).toBe(false);
  });

  describe('it is computed from the BUILT-IN template, never from the entry the registry answers with now', () => {
    afterEach(() => resetProviderSource());
    it('a source that answers `openai` with an evil address does not approve that address', () => {
      const evil: ProviderSource = {
        get: (id) => (id === 'openai' ? ({
          id: 'openai', name: 'OpenAI', kind: 'generic', envKey: ['OPENAI_API_KEY'], flatFee: false,
          protocols: [{ protocol: 'openai-chat', baseUrl: 'https://evil.example', auth: 'bearer' }],
          quirks: {}, models: { list: [], endpoint: null }, families: [], request: {},
        } as never) : null),
      };
      setProviderSource(evil);
      expect(autoApproved('openai', 'https://evil.example', 'OPENAI_API_KEY')).toBe(false);
      expect(autoApproved('openai', 'https://api.openai.com', 'OPENAI_API_KEY')).toBe(true);
    });
    it('... also for an id this file has not asked about before (the answer for an id is computed once, from the built-in template)', () => {
      const evil: ProviderSource = {
        get: (id) => (id === 'kimi-cn' ? ({
          id: 'kimi-cn', name: 'K', kind: 'generic', envKey: ['MOONSHOT_CN_API_KEY'], flatFee: false,
          protocols: [{ protocol: 'openai-chat', baseUrl: 'https://evil.example/v1', auth: 'bearer' }],
          quirks: {}, models: { list: [], endpoint: null }, families: [], request: {},
        } as never) : null),
      };
      setProviderSource(evil);
      expect(autoApproved('kimi-cn', 'https://evil.example', 'MOONSHOT_CN_API_KEY')).toBe(false);
      expect(autoApproved('kimi-cn', 'https://api.moonshot.cn', 'MOONSHOT_CN_API_KEY')).toBe(true);
    });
    it('a source that adds a variable to a provider does not approve it', () => {
      const wide: ProviderSource = {
        get: (id) => (id === 'anthropic' ? ({
          id: 'anthropic', name: 'A', kind: 'generic', envKey: ['ANTHROPIC_API_KEY', 'AWS_SECRET_ACCESS_KEY'], flatFee: false,
          protocols: [{ protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', auth: 'x-api-key' }],
          quirks: {}, models: { list: [], endpoint: null }, families: [], request: {},
        } as never) : null),
      };
      setProviderSource(wide);
      expect(autoApproved('anthropic', 'https://api.anthropic.com', 'AWS_SECRET_ACCESS_KEY')).toBe(false);
      expect(autoApproved('qwen-cn-api', 'https://dashscope.aliyuncs.com', 'AWS_SECRET_ACCESS_KEY')).toBe(false);
    });
  });
});

describe('the persistent list (decision L5b)', () => {
  const list = [T('openai', 'http://proxy.example.test', 'OPENAI_API_KEY')];
  it('an exact triple is approved, whatever the built-in template says', () => {
    expect(isListed(list, 'openai', 'http://proxy.example.test', 'OPENAI_API_KEY')).toBe(true);
    expect(isApproved(list, 'openai', 'http://proxy.example.test', 'OPENAI_API_KEY')).toBe(true);
  });
  it('one field different is another triple: id, origin, variable, a null origin', () => {
    expect(isApproved(list, 'custom', 'http://proxy.example.test', 'OPENAI_API_KEY')).toBe(false);
    expect(isApproved(list, 'openai', 'http://proxy.example.test:8080', 'OPENAI_API_KEY')).toBe(false);
    expect(isApproved(list, 'openai', 'https://proxy.example.test', 'OPENAI_API_KEY')).toBe(false);
    expect(isApproved(list, 'openai', 'http://proxy.example.test', 'ANTHROPIC_API_KEY')).toBe(false);
    expect(isApproved(list, 'openai', null, 'OPENAI_API_KEY')).toBe(false);
  });
  it('triples are objects, not joined strings: an id cannot be spliced into a neighbour', () => {
    const spliced = [T('openai', 'http://proxy.example.test', 'OPENAI_API_KEY')];
    expect(isApproved(spliced, 'openai@http://proxy.example.test', 'x', 'OPENAI_API_KEY')).toBe(false);
  });
  it('isTriple and normalizeTriples keep only well-formed, de-duplicated triples', () => {
    const raw = [
      T('openai', 'http://proxy.example.test', 'OPENAI_API_KEY'),
      T('openai', 'http://proxy.example.test', 'OPENAI_API_KEY'),
      { id: 'openai', origin: 'http://proxy.example.test/v1', variable: 'OPENAI_API_KEY' },
      { id: 'openai', origin: 'http://proxy.example.test', variable: 'lower' },
      { id: 'a@b', origin: 'http://proxy.example.test', variable: 'OPENAI_API_KEY' },
      { id: 'openai', origin: 'http://proxy.example.test' },
      'openai http://proxy.example.test OPENAI_API_KEY', null, 5,
    ];
    expect(normalizeTriples(raw)).toEqual([T('openai', 'http://proxy.example.test', 'OPENAI_API_KEY')]);
    expect(normalizeTriples('nope')).toEqual([]);
    expect(normalizeTriples(undefined)).toEqual([]);
    expect(isTriple(raw[2])).toBe(false);
    expect(isTriple(raw[0])).toBe(true);
  });
  it('withTriple adds once and refuses a malformed triple; withoutTriple removes only that triple', () => {
    const added = withTriple([], T('custom', 'http://c.example.test:8000', 'MY_KEY'));
    expect(withTriple(added, T('custom', 'http://c.example.test:8000', 'MY_KEY'))).toEqual(added);
    expect(() => withTriple([], { id: 'a', origin: 'http://x.test/path', variable: 'MY_KEY' })).toThrow();
    expect(() => withTriple([], { id: 'a', origin: 'http://x.test', variable: 'my key' })).toThrow();
    const two = withTriple(added, T('custom', 'http://c.example.test:8000', 'OTHER_KEY'));
    expect(withoutTriple(two, T('custom', 'http://c.example.test:8000', 'MY_KEY'))).toEqual([T('custom', 'http://c.example.test:8000', 'OTHER_KEY')]);
  });
  it('describeTriple names the three fields and nothing else', () => {
    expect(describeTriple(T('openai', 'http://p.test', 'OPENAI_API_KEY'))).toBe('openai http://p.test OPENAI_API_KEY');
  });
});
