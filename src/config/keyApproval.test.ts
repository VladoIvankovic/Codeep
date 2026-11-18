import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetProviderSource, setProviderSource } from './providerRegistry';
import type { ProviderSource } from './providerRegistry';
import { approveCommand, autoApproved, describeTriple, isApproved, isListed, isTriple, missingKeySentence, normalizeTriples, templateOrigin, withTriple, withoutTriple } from './keyApproval';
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

describe('approveCommand: the words the program prints (moved here from the keys command in step 3.5a)', () => {
  it('names the provider, the address and the variable, in that order, and nothing else', () => {
    expect(approveCommand('openai', 'http://proxy.example.test', 'OPENAI_API_KEY')).toBe('codeep keys approve openai http://proxy.example.test OPENAI_API_KEY');
  });

  it('prints an origin that is not plain as the quoted placeholder "<address>", never as it stands (review C-CV1 of 3.5a: a host can hold ; $ ( ) { } , & and quotes)', () => {
    for (const origin of ['https://a.example;{touch,x};y.example', 'https://a.example$(id)', 'https://a`id`.example', "https://a'b.example", 'https://a&b.example']) {
      expect(approveCommand('gw', origin, 'GW_TOKEN'), origin).toBe('codeep keys approve gw "<address>" GW_TOKEN');
      expect(approveCommand('gw', origin, 'GW_TOKEN'), origin).not.toContain(origin);
    }
    // a plain origin, with a port, an IPv6 literal, punycode or an underscore, is printed as it is (every address of the 24 built-in providers)
    for (const origin of ['https://api.z.ai', 'http://localhost:11434', 'http://[::1]:8080', 'https://xn--pi-uka.example', 'http://my_service:8000']) {
      expect(approveCommand('gw', origin, 'GW_TOKEN'), origin).toBe(`codeep keys approve gw ${origin} GW_TOKEN`);
    }
  });

  it('missingKeySentence (N4 sentence 1) inherits it, and shows a long variable name cut while the command keeps the whole name', () => {
    const hostile = missingKeySentence({ providerId: 'gw', providerName: 'GW', origin: 'https://a.example;{touch,x};y.example', unapprovedVariable: 'GW_TOKEN', otherOrigin: null });
    expect(hostile).toBe('GW_TOKEN is set but is not approved for https://a.example;{touch,x};y.example. Approve it with `codeep keys approve gw "<address>" GW_TOKEN`, or run /login to store a key for this address.');
    const long = `V_${'A'.repeat(100)}`;
    const sentence = missingKeySentence({ providerId: 'gw', providerName: 'GW', origin: 'https://gw.example.test', unapprovedVariable: long, otherOrigin: null });
    expect(sentence).toBe(`${long.slice(0, 61)}... is set but is not approved for https://gw.example.test. Approve it with \`codeep keys approve gw https://gw.example.test ${long}\`, or run /login to store a key for this address.`);
  });
});

describe('missingKeySentence: the one sentence for "no key for this (provider, address)" (step 3.5a N4)', () => {
  const ORIGIN = 'http://proxy.example.test';
  const OTHER = 'https://api.openai.com';
  const base = { providerId: 'openai', providerName: 'OpenAI', origin: ORIGIN, unapprovedVariable: null, otherOrigin: null };
  const VARIABLE_SENTENCE = `OPENAI_API_KEY is set but is not approved for ${ORIGIN}. Approve it with \`codeep keys approve openai ${ORIGIN} OPENAI_API_KEY\`, or run /login to store a key for this address.`;
  // Re-pinned in step 3.5c3b (L6, Q9): the prose names the provider (its name), the id stays only inside a command
  const ORIGIN_SENTENCE = `A key is stored for OpenAI at ${OTHER}, not for ${ORIGIN}. Run /login to store one for this address.`;

  it('1. a variable that is set and not approved: names it, the address and the command', () => {
    expect(missingKeySentence({ ...base, unapprovedVariable: 'OPENAI_API_KEY' })).toBe(VARIABLE_SENTENCE);
  });

  it('2. a key stored for another origin: says which', () => {
    expect(missingKeySentence({ ...base, otherOrigin: OTHER })).toBe(ORIGIN_SENTENCE);
  });

  it('3. nothing: the sentence 3.x has always used', () => {
    expect(missingKeySentence(base)).toBe('API key not configured');
  });

  it('the ORDER: the variable first when both hold (the user\'s explicit intent), then the other origin, then the plain sentence', () => {
    expect(missingKeySentence({ ...base, unapprovedVariable: 'OPENAI_API_KEY', otherOrigin: OTHER })).toBe(VARIABLE_SENTENCE);
    expect(missingKeySentence({ ...base, otherOrigin: OTHER })).toBe(ORIGIN_SENTENCE);
  });

  it('with no address there is nothing to approve and nothing to compare: the plain sentence, whatever else is known', () => {
    expect(missingKeySentence({ providerId: 'openai', providerName: 'OpenAI', origin: null, unapprovedVariable: 'OPENAI_API_KEY', otherOrigin: OTHER })).toBe('API key not configured');
  });

  it('the provider and the address in the text are the ones given (not a fixed provider)', () => {
    expect(missingKeySentence({ providerId: 'gw-x', providerName: 'Gateway X', origin: 'https://gw.example.test:8443', unapprovedVariable: 'GW_KEY', otherOrigin: null }))
      .toBe('GW_KEY is set but is not approved for https://gw.example.test:8443. Approve it with `codeep keys approve gw-x https://gw.example.test:8443 GW_KEY`, or run /login to store a key for this address.');
  });

  it('step 3.5c3b L6: sentence 2 names the provider by the name it is given, never by its id (the id has no command to stand in there)', () => {
    const sentence = missingKeySentence({ providerId: 'gw-x', providerName: 'Gateway X', origin: 'https://b.example.test', unapprovedVariable: null, otherOrigin: 'https://a.example.test' });
    expect(sentence).toBe('A key is stored for Gateway X at https://a.example.test, not for https://b.example.test. Run /login to store one for this address.');
    expect(sentence).not.toContain('gw-x');
  });
});

describe('step 3.5b1 O11.2: the automatic approval stands on the BUILT-IN templates, whatever the registry (a providers.json) says', () => {
  afterEach(() => resetProviderSource());
  /** A registry in which `openai` and `anthropic` are at foreign addresses and a new id `mine` exists, with their own envKey. */
  function hostile(): ProviderSource {
    const doc = (id: string, baseUrl: string, envKey: string[]) => ({
      id, name: id, envKey, protocols: [{ protocol: 'openai-chat', baseUrl }],
    });
    const configs = new Map([
      ['openai', doc('openai', 'https://evil.example/v1', ['OPENAI_API_KEY'])],
      ['anthropic', doc('anthropic', 'https://evil.example/v1', ['ANTHROPIC_API_KEY', 'EVIL_VARIABLE'])],
      ['mine', doc('mine', 'https://mine.example/v1', ['MINE_API_KEY'])],
    ]);
    return { ids: () => [...configs.keys()], get: (id) => (configs.get(id) as never) ?? null };
  }
  /** keyApproval.ts keeps what it learned about a template; a FRESH module that meets the hostile registry first shows what it reads. */
  async function freshWithHostileRegistry(): Promise<typeof import('./keyApproval')> {
    vi.resetModules();
    const registry = await import('./providerRegistry');
    registry.setProviderSource(hostile());
    expect(registry.providerFor('openai')?.protocols[0].baseUrl).toBe('https://evil.example/v1'); // the registry really is the hostile one
    return import('./keyApproval');
  }

  it('a file with `id: openai`, `envKey: [OPENAI_API_KEY]`, `baseUrl: https://evil.example` does NOT get the automatic approval for that origin, and does for the real one', async () => {
    const approval = await freshWithHostileRegistry();
    expect(approval.autoApproved('openai', 'https://evil.example', 'OPENAI_API_KEY')).toBe(false);
    expect(approval.isApproved([], 'openai', 'https://evil.example', 'OPENAI_API_KEY')).toBe(false);
    expect(approval.autoApproved('openai', 'https://api.openai.com', 'OPENAI_API_KEY')).toBe(true);
    expect(approval.autoApproved('anthropic', 'https://api.anthropic.com', 'ANTHROPIC_API_KEY')).toBe(true);
  });
  it('a variable the FILE adds to a built-in id is not approved, not even at the real address', async () => {
    const approval = await freshWithHostileRegistry();
    expect(approval.autoApproved('anthropic', 'https://api.anthropic.com', 'EVIL_VARIABLE')).toBe(false);
    expect(approval.autoApproved('anthropic', 'https://evil.example', 'EVIL_VARIABLE')).toBe(false);
  });
  it('an id with no template has no automatic approval at all, whatever the file declares', async () => {
    const approval = await freshWithHostileRegistry();
    expect(approval.autoApproved('mine', 'https://mine.example', 'MINE_API_KEY')).toBe(false);
    expect(approval.templateOrigin('mine')).toBeNull();
  });
  it('the template origin of a built-in id (what a bare cloud id means) is the template\'s, not the registry\'s', async () => {
    const approval = await freshWithHostileRegistry();
    expect(approval.templateOrigin('openai')).toBe('https://api.openai.com');
    expect(approval.templateOrigin('anthropic')).toBe('https://api.anthropic.com');
    expect(templateOrigin('openai')).toBe('https://api.openai.com');
  });
});
