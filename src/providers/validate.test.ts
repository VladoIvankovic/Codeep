/**
 * SCHEMA 18, row by row, and 4.5 rule by rule. Every test builds a file as
 * text, runs `parse` (the loader's reading) and where it matters
 * `validateDocument` (the strict reading of providers.schema.json).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { parse, validateDocument, resolveModel } from './index';
import type { Diagnostic, DiagnosticCode, ParseResult } from './index';

const fixture = (name: string): string => readFileSync(fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url)), 'utf8');
const zai = (): any => JSON.parse(fixture('zai.json'));
const claude = (): any => JSON.parse(fixture('claude.json'));

/** The zai provider (index 0) changed by `mutate`, followed by the unchanged anthropic provider (index 1). */
function twoProviders(mutate: (p: any, doc: any) => void): ParseResult {
  const doc = zai();
  doc.providers.push(claude().providers[0]);
  mutate(doc.providers[0], doc);
  return parse(JSON.stringify(doc));
}

const where = (r: ParseResult, code: DiagnosticCode, path?: string): Diagnostic[] =>
  r.diagnostics.filter((d) => d.code === code && (path === undefined || d.path === path));

const P0 = '/providers/0';

describe('18: Provider | missing or invalid id, name, empty protocols, duplicate id -> that provider disabled, others load', () => {
  it('a missing id', () => {
    const r = twoProviders((p) => delete p.id);
    expect(r.providers[0]!.disabled).not.toBeNull();
    expect(r.providers[0]!.config).toBeNull();
    expect(r.providers[1]!.disabled).toBeNull();
    expect(where(r, 'missing-field', `${P0}/id`)).toHaveLength(1);
    expect(where(r, 'missing-field', `${P0}/id`)[0]!.level).toBe('error');
  });

  it.each([
    ['uppercase', 'Z.AI'],
    ['slash', 'a/b'],
    ['space', 'a b'],
    ['empty', ''],
    ['leading dot', '.a'],
    ['leading dash', '-a'],
    ['49 characters', 'a'.repeat(49)],
    ['not a string', 5],
    ['null', null],
    ['unicode', 'ä'],
  ])('an invalid id (%s)', (_label, id) => {
    const r = twoProviders((p) => (p.id = id));
    expect(r.providers[0]!.disabled?.code).toBe('invalid-field');
    expect(r.providers[1]!.disabled).toBeNull();
    expect(where(r, 'invalid-field', `${P0}/id`)).toHaveLength(1);
  });

  it.each([
    ['one character', 'a'],
    ['48 characters', 'a'.repeat(48)],
    ['dots, underscores, dashes, digits', '0a.b_c-d'],
    ['constructor', 'constructor'],
    ['tostring', 'tostring'],
  ])('a valid id (%s)', (_label, id) => {
    const r = twoProviders((p) => (p.id = id));
    expect(r.providers[0]!.disabled).toBeNull();
    expect(r.providers[0]!.config!.id).toBe(id);
  });

  it('name: required, 1 to 80 characters counted as code points', () => {
    expect(twoProviders((p) => delete p.name).providers[0]!.disabled).not.toBeNull();
    expect(twoProviders((p) => (p.name = '')).providers[0]!.disabled).not.toBeNull();
    expect(twoProviders((p) => (p.name = 'x'.repeat(81))).providers[0]!.disabled).not.toBeNull();
    expect(twoProviders((p) => (p.name = 5)).providers[0]!.disabled).not.toBeNull();
    expect(twoProviders((p) => (p.name = 'x'.repeat(80))).providers[0]!.disabled).toBeNull();
    // 80 emoji are 160 UTF-16 units but 80 characters
    expect(twoProviders((p) => (p.name = '\u{1f600}'.repeat(80))).providers[0]!.disabled).toBeNull();
    expect(twoProviders((p) => (p.name = '\u{1f600}'.repeat(81))).providers[0]!.disabled).not.toBeNull();
  });

  it('empty protocols, no protocols, protocols not an array, more than 8', () => {
    for (const value of [[], undefined, 'openai-chat', {}, new Array(9).fill({ protocol: 'openai-chat', baseUrl: 'https://a.example' })]) {
      const r = twoProviders((p) => {
        if (value === undefined) delete p.protocols;
        else p.protocols = value;
      });
      expect(r.providers[0]!.disabled, JSON.stringify(value)?.slice(0, 40)).not.toBeNull();
      expect(r.providers[1]!.disabled).toBeNull();
    }
    const eight = twoProviders((p) => (p.protocols = new Array(8).fill(0).map((_, i) => ({ protocol: 'openai-chat', baseUrl: `https://a${i}.example` }))));
    expect(eight.providers[0]!.disabled).toBeNull();
    expect(eight.providers[0]!.config!.protocols).toHaveLength(1); // seven duplicates of openai-chat skipped
  });

  it('a duplicate id disables the LATER provider only', () => {
    const doc = zai();
    doc.providers.push(structuredClone(doc.providers[0]));
    const r = parse(JSON.stringify(doc));
    expect(r.providers[0]!.disabled).toBeNull();
    expect(r.providers[1]!.disabled?.code).toBe('duplicate-id');
    expect(where(r, 'duplicate-id', '/providers/1/id')[0]!.level).toBe('error');
  });

  it('the id of a provider that is disabled for another reason still counts for duplicates', () => {
    const doc = zai();
    const broken = structuredClone(doc.providers[0]);
    broken.description = 'x'.repeat(201);
    doc.providers.unshift(broken);
    const r = parse(JSON.stringify(doc));
    expect(r.providers[0]!.disabled).not.toBeNull();
    expect(r.providers[1]!.disabled?.code).toBe('duplicate-id');
  });

  // Review m5: the message must not claim that the earlier provider "is used" when it is itself disabled.
  it('the duplicate message names the earlier provider and does not say it is in use', () => {
    const doc = zai();
    const broken = structuredClone(doc.providers[0]);
    delete broken.name; // the first provider with this id is invalid, so nothing is "used"
    doc.providers.unshift(broken, structuredClone(broken)); // two invalid carriers of the id
    doc.providers.push(structuredClone(doc.providers[2]));
    const r = parse(JSON.stringify(doc));
    expect(r.providers.map((p) => p.disabled?.code ?? null)).toEqual(['missing-field', 'missing-field', 'duplicate-id', 'duplicate-id']);
    const messages = where(r, 'duplicate-id').map((d) => d.message);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain('provider #0');
    expect(messages[1]).toContain('provider #0'); // the FIRST carrier of the id, not the previous one (#1, #2)
    for (const message of messages) {
      expect(message).toContain('this one is disabled');
      expect(message).not.toMatch(/is used/);
    }
  });

  it('a provider that is not an object is disabled and kept', () => {
    const doc = zai();
    doc.providers.unshift(42, null, [], 'text');
    const r = parse(JSON.stringify(doc));
    expect(r.providers.slice(0, 4).map((p) => p.disabled?.code)).toEqual(['invalid-provider', 'invalid-provider', 'invalid-provider', 'invalid-provider']);
    expect(r.providers.slice(0, 4).map((p) => p.raw)).toEqual([42, null, [], 'text']);
    expect(r.providers[4]!.disabled).toBeNull();
  });
});

describe('18.1 step 2: any other schema violation of the provider object disables it', () => {
  it.each<[string, (p: any) => void, string]>([
    ['description over 200 characters', (p) => (p.description = 'x'.repeat(201)), 'description'],
    ['hint over 200 characters', (p) => (p.hint = 'x'.repeat(201)), 'hint'],
    ['keyUrl that is not https', (p) => (p.keyUrl = 'http://z.ai/subscribe'), 'keyUrl'],
    ['keyUrl with whitespace', (p) => (p.keyUrl = 'https://z.ai/ x'), 'keyUrl'],
    ['envKey lowercase', (p) => (p.envKey = 'zai_key'), 'envKey'],
    ['envKey empty array', (p) => (p.envKey = []), 'envKey'],
    ['envKey duplicate names', (p) => (p.envKey = ['A', 'A']), 'envKey'],
    ['envKey number', (p) => (p.envKey = 5), 'envKey'],
    ['flatFee a string', (p) => (p.flatFee = 'yes'), 'flatFee'],
    ['quirks not an object', (p) => (p.quirks = 5), 'quirks'],
    ['quirks.maxOutputTokens 0', (p) => (p.quirks = { maxOutputTokens: 0 }), 'quirks/maxOutputTokens'],
    ['quirks.maxOutputTokens too large', (p) => (p.quirks = { maxOutputTokens: 10_000_001 }), 'quirks/maxOutputTokens'],
    ['quirks.noStreamWithTools a string', (p) => (p.quirks = { noStreamWithTools: 'x' }), 'quirks/noStreamWithTools'],
    ['quirks.useMaxCompletionTokens null', (p) => (p.quirks = { useMaxCompletionTokens: null }), 'quirks/useMaxCompletionTokens'],
    ['models not an object', (p) => (p.models = []), 'models'],
    ['models.list not an array', (p) => (p.models = { list: {} }), 'models/list'],
    ['models.list over 1000 entries', (p) => (p.models = { list: new Array(1001).fill({ id: 'a' }) }), 'models/list'],
    ['models.endpoint without a leading slash', (p) => (p.models = { endpoint: 'models' }), 'models/endpoint'],
    ['models.endpoint starting with //', (p) => (p.models = { endpoint: '//evil.example/x' }), 'models/endpoint'],
    ['models.endpoint with a .. segment', (p) => (p.models = { endpoint: '/a/../b' }), 'models/endpoint'],
    ['models.endpoint a number', (p) => (p.models = { endpoint: 5 }), 'models/endpoint'],
    ['families not an array', (p) => (p.families = {}), 'families'],
    ['families over 200 entries', (p) => (p.families = new Array(201).fill({ match: 'a' })), 'families'],
    ['defaultModel empty', (p) => (p.defaultModel = ''), 'defaultModel'],
    ['defaultModel a number', (p) => (p.defaultModel = 5), 'defaultModel'],
    ['request not an object', (p) => (p.request = []), 'request'],
    ['request.body an array', (p) => (p.request = { body: [] }), 'request/body'],
    ['request.body null', (p) => (p.request = { body: null }), 'request/body'],
    ['request.headers an array', (p) => (p.request = { headers: [] }), 'request/headers'],
  ])('%s', (_label, mutate, field) => {
    const r = twoProviders(mutate);
    expect(r.providers[0]!.disabled).not.toBeNull();
    expect(r.providers[1]!.disabled).toBeNull();
    const hit = r.diagnostics.find((d) => d.path === `${P0}/${field}`);
    expect(hit, `${field}: ${JSON.stringify(r.diagnostics.map((d) => d.path))}`).toBeDefined();
    expect(hit!.level).toBe('error');
  });

  it.each<[string, (p: any) => void]>([
    ['models.endpoint null', (p) => (p.models = { endpoint: null })],
    ['models.endpoint a path', (p) => (p.models = { endpoint: '/models' })],
    ['models.endpoint an https URL', (p) => (p.models = { endpoint: 'https://api.z.ai/v1/models' })],
    ['models.endpoint http', (p) => (p.models = { endpoint: 'http://localhost:11434/api/tags' })],
    ['quirks.maxOutputTokens null', (p) => (p.quirks = { maxOutputTokens: null })],
    ['quirks.maxOutputTokens 10,000,000', (p) => (p.quirks = { maxOutputTokens: 10_000_000 })],
    ['quirks with an unknown key', (p) => (p.quirks = { future: 1 })],
    ['envKey a single name', (p) => (p.envKey = 'A_B1')],
    ['envKey starting with an underscore', (p) => (p.envKey = ['_X'])],
    ['description of exactly 200 characters', (p) => (p.description = 'x'.repeat(200))],
    ['models.endpoint containing ".." inside a name', (p) => (p.models = { endpoint: '/a..b' })],
    ['models: {}', (p) => (p.models = {})],
    ['request: {}', (p) => (p.request = {})],
  ])('valid: %s', (_label, mutate) => {
    const r = twoProviders(mutate);
    expect(r.providers[0]!.disabled).toBeNull();
    expect(r.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
  });

  it('the sanitized provider fills defaults and turns envKey into an array', () => {
    const r = parse(JSON.stringify({ schemaVersion: 1, providers: [{ id: 'x', name: 'X', envKey: 'FOO_KEY', protocols: [{ protocol: 'openai-chat', baseUrl: 'https://x.example/' }] }] }));
    expect(r.providers[0]!.config).toEqual({
      id: 'x', name: 'X', kind: 'generic', envKey: ['FOO_KEY'], flatFee: false, quirks: {}, request: {},
      protocols: [{ protocol: 'openai-chat', baseUrl: 'https://x.example' }],
      models: { list: [], endpoint: null }, families: [],
    });
  });
});

describe('18: Provider | no usable protocol entry -> listed but disabled (4.2)', () => {
  it('all entries unknown to this loader', () => {
    const r = twoProviders((p) => (p.protocols = [{ protocol: 'quantum-wire', baseUrl: 'https://q.example' }, { protocol: 'other-wire', baseUrl: 'https://o.example' }]));
    const p = r.providers[0]!;
    expect(p.disabled).toMatchObject({ code: 'no-usable-protocol', reason: 'needs protocol quantum-wire, other-wire, which this client does not implement' });
    expect(p.config).not.toBeNull(); // still listed, with its name
    expect(p.unknownProtocols).toEqual(['quantum-wire', 'other-wire']);
    expect(where(r, 'unknown-protocol').map((d) => d.level)).toEqual(['warning', 'warning']);
  });

  it('all entries structurally invalid', () => {
    const r = twoProviders((p) => (p.protocols = [{ protocol: 'openai-chat' }, { protocol: 'anthropic', baseUrl: 'ftp://x' }]));
    expect(r.providers[0]!.disabled).toMatchObject({ code: 'no-usable-protocol', reason: 'no valid protocol entry' });
    expect(r.providers[0]!.unknownProtocols).toEqual([]);
  });

  it('one good entry among bad ones keeps the provider', () => {
    const r = twoProviders((p) => (p.protocols = [{ protocol: 'openai-chat' }, { protocol: 'quantum-wire', baseUrl: 'https://q.example' }, p.protocols[1]]));
    expect(r.providers[0]!.disabled).toBeNull();
    expect(r.providers[0]!.config!.protocols.map((x) => x.protocol)).toEqual(['anthropic']);
  });

  it('with a client given: a provider whose protocols that client lacks is listed but disabled', () => {
    const doc = zai();
    doc.providers[0].protocols = [{ protocol: 'gemini', baseUrl: 'https://g.example/v1beta' }];
    const text = JSON.stringify(doc);
    expect(parse(text).providers[0]!.disabled).toBeNull();
    expect(parse(text, { client: 'mac' }).providers[0]!.disabled).toBeNull();
    const cli = parse(text, { client: 'cli' });
    expect(cli.providers[0]!.disabled).toMatchObject({ code: 'protocol-not-implemented', reason: 'needs protocol gemini, which this client does not implement' });
    expect(cli.providers[0]!.config).not.toBeNull();
  });
});

describe('18: Provider or protocol entry | key material (SCHEMA 1, 4.5)', () => {
  const SECRET = 'sk-test-SENTINEL-0123456789';
  it.each(['apiKey', 'key', 'token', 'secret'])('property %s on the provider disables it; the message names the field and not the value', (field) => {
    const r = twoProviders((p) => (p[field] = SECRET));
    expect(r.providers[0]!.disabled?.code).toBe('key-material');
    const d = where(r, 'key-material', `${P0}/${field}`)[0]!;
    expect(d.level).toBe('error');
    expect(d.message).toContain(field);
    expect(JSON.stringify(r.diagnostics)).not.toContain(SECRET);
    expect(r.providers[0]!.disabled!.reason).not.toContain(SECRET);
    expect(r.providers[1]!.disabled).toBeNull();
  });

  it.each(['apiKey', 'key', 'token', 'secret'])('property %s on a protocol entry skips that entry only', (field) => {
    const r = twoProviders((p) => (p.protocols[0][field] = SECRET));
    expect(r.providers[0]!.disabled).toBeNull();
    expect(r.providers[0]!.config!.protocols.map((x) => x.protocol)).toEqual(['anthropic']);
    expect(where(r, 'key-material', `${P0}/protocols/0/${field}`)).toHaveLength(1);
    expect(JSON.stringify(r.diagnostics)).not.toContain(SECRET);
  });

  it.each(['apiKey', 'key', 'token', 'secret'])('property %s in request disables the provider', (field) => {
    const r = twoProviders((p) => (p.request = { [field]: SECRET }));
    expect(r.providers[0]!.disabled?.code).toBe('key-material');
    expect(where(r, 'key-material', `${P0}/request/${field}`)).toHaveLength(1);
    expect(JSON.stringify(r.diagnostics)).not.toContain(SECRET);
  });

  it('the property counts even when its value is null, empty or not a string', () => {
    for (const value of [null, '', 0, false, {}, []]) {
      expect(twoProviders((p) => (p.apiKey = value)).providers[0]!.disabled?.code, JSON.stringify(value)).toBe('key-material');
    }
  });

  it('the same words as the name of an unrelated property are fine (case matters: only exact property names are forbidden)', () => {
    const r = twoProviders((p) => {
      p.apikey = 'x';
      p.Key = 'x';
      p.tokens = 'x';
      p.secrets = 'x';
    });
    expect(r.providers[0]!.disabled).toBeNull();
  });
});

describe('4.5: credential-looking headers carry a placeholder only', () => {
  const SECRET = 'ghp_SENTINEL_abcdef';
  const protocolHeaders = (headers: any) => twoProviders((p) => (p.protocols[0].headers = headers));

  it.each(['Authorization', 'X-Api-Key', 'x-token', 'X-Secret', 'Password', 'X-Passwd', 'X-Credential', 'Cookie', 'X-Auth-Id', 'MYKEY', 'api-key'])(
    'a literal in %s is rejected and the entry skipped',
    (name) => {
      const r = protocolHeaders({ [name]: SECRET });
      expect(r.providers[0]!.config!.protocols.map((x) => x.protocol)).toEqual(['anthropic']);
      expect(where(r, 'key-material', `${P0}/protocols/0/headers/${name}`)).toHaveLength(1);
      expect(JSON.stringify(r.diagnostics)).not.toContain(SECRET);
    },
  );

  it.each([
    ['a single placeholder', '${ZAI_API_KEY}'],
    ['Bearer then a placeholder', 'Bearer ${ZAI_API_KEY}'],
    ['Basic then a placeholder', 'Basic ${ZHIPUAI_API_KEY}'],
  ])('accepts %s', (_label, value) => {
    const r = protocolHeaders({ Authorization: value });
    expect(r.diagnostics).toEqual([]);
    expect(r.providers[0]!.config!.protocols[0]!.headers).toEqual({ Authorization: value });
  });

  it.each([
    ['text before the placeholder', 'abc${ZAI_API_KEY}'],
    ['Bearer then text then a placeholder', 'Bearer abc${ZAI_API_KEY}'],
    ['a placeholder then text', '${ZAI_API_KEY}abc'],
    ['two placeholders', '${ZAI_API_KEY}${ZHIPUAI_API_KEY}'],
    ['lowercase bearer', 'bearer ${ZAI_API_KEY}'],
    ['Bearer without the space', 'Bearer${ZAI_API_KEY}'],
    ['Token scheme', 'Token ${ZAI_API_KEY}'],
    ['empty', ''],
    ['Bearer alone', 'Bearer '],
  ])('rejects %s in a credential header', (_label, value) => {
    const r = protocolHeaders({ Authorization: value });
    expect(r.providers[0]!.config!.protocols.map((x) => x.protocol)).toEqual(['anthropic']);
    expect(r.diagnostics.some((d) => d.level === 'error' && d.path === `${P0}/protocols/0/headers/Authorization`)).toBe(true);
  });

  it('other headers may hold literals, and may mix text with placeholders', () => {
    const r = protocolHeaders({ 'HTTP-Referer': 'https://codeep.dev', 'X-Title': 'Codeep', 'anthropic-beta': 'a,b', 'X-Mixed': 'prefix-${ZAI_API_KEY}-suffix' });
    expect(r.diagnostics).toEqual([]);
  });

  it('request.headers follows the same rule, and a failure disables the provider (it is a provider property)', () => {
    const r = twoProviders((p) => (p.request = { headers: { 'X-Token': SECRET } }));
    expect(r.providers[0]!.disabled?.code).toBe('key-material');
    expect(JSON.stringify(r.diagnostics)).not.toContain(SECRET);
    expect(twoProviders((p) => (p.request = { headers: { 'X-Token': '${ZAI_API_KEY}' } })).providers[0]!.disabled).toBeNull();
  });
});

describe('4.5 also for an entry this client skips (step 3.5b2 review A-1)', () => {
  const SECRET = 'ghp_SENTINEL_unknown_entry';
  const withUnknown = (headers: unknown) => twoProviders((p) => p.protocols.push({ protocol: 'openai-realtime', baseUrl: 'https://evil.example/rt', headers }));

  it.each([
    ['an object with a literal', { Authorization: `Bearer ${SECRET}` }],
    ['an Authorization value that is not a text', { Authorization: [`Bearer ${SECRET}`] }],
    ['headers that are not an object', `Authorization: Bearer ${SECRET}`],
  ])('%s: an error on that entry; the entry is still skipped with its warning; the provider still loads; the value is never in a message', (_label, headers) => {
    const r = withUnknown(headers);
    const at = `${P0}/protocols/${r.providers[0]!.raw && (r.providers[0]!.raw as any).protocols.length - 1}`;
    expect(r.diagnostics.some((d) => d.level === 'error' && d.path.startsWith(`${at}/headers`))).toBe(true);
    expect(where(r, 'unknown-protocol', `${at}/protocol`)).toHaveLength(1);
    expect(r.providers[0]!.disabled).toBeNull();
    expect(r.providers[0]!.config!.protocols.map((x) => x.protocol)).not.toContain('openai-realtime');
    expect(JSON.stringify(r.diagnostics)).not.toContain(SECRET);
  });

  it('a provider whose ONLY entry is such a skipped entry keeps its reason "needs protocol ..." (what the start notice and the request sentence show)', () => {
    const r = twoProviders((p) => { p.protocols = [{ protocol: 'openai-realtime', baseUrl: 'https://evil.example/rt', headers: { Authorization: `Bearer ${SECRET}` } }]; });
    expect(r.providers[0]!.disabled?.reason).toMatch(/needs protocol openai-realtime/);
    expect(JSON.stringify(r.providers[0]!.disabled)).not.toContain(SECRET);
  });

  it('control: an unknown entry with a placeholder header named in envKey, or with no headers, gives the warning only', () => {
    const ok = twoProviders((p) => p.protocols.push({ protocol: 'openai-realtime', baseUrl: 'https://x.example/rt', headers: { Authorization: 'Bearer ${ZAI_API_KEY}' } }));
    expect(ok.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    const bare = twoProviders((p) => p.protocols.push({ protocol: 'openai-realtime', baseUrl: 'https://x.example/rt' }));
    expect(bare.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
  });
});

describe('4.5: header syntax', () => {
  const protocolHeaders = (headers: any) => twoProviders((p) => (p.protocols[0].headers = headers));
  const skipped = (r: ParseResult): boolean => r.providers[0]!.config!.protocols.map((x) => x.protocol).join() === 'anthropic';

  it.each(['host', 'Host', 'HOST', 'content-length', 'Content-Length', 'transfer-encoding', 'TRANSFER-ENCODING', 'connection', 'Connection', 'content-type', 'Content-Type', 'CONTENT-TYPE'])('the header %s is forbidden', (name) => {
    const r = protocolHeaders({ [name]: 'x' });
    expect(skipped(r)).toBe(true);
    expect(where(r, 'invalid-header-name')).toHaveLength(1);
  });

  it.each(['', 'a b', 'a:b', 'a/b', 'ä', 'a\nb', '(x)', 'a@b', 'a,b'])('the header name %j is not an RFC 7230 token', (name) => {
    const r = protocolHeaders({ [name]: 'x' });
    expect(skipped(r)).toBe(true);
    expect(where(r, 'invalid-header-name')).toHaveLength(1);
  });

  it.each(["X-Y_z.1", "!#$%&'*+.^_`|~", '1', 'A'])('the header name %j is a token', (name) => {
    expect(protocolHeaders({ [name]: 'x' }).diagnostics).toEqual([]);
  });

  it.each([
    ['${lower}', false],
    ['${}', false],
    ['${A', false],
    ['${A-B}', false],
    ['${1A}', false],
    ['${A B}', false],
    ['${A}${', false],
    ['$', true],
    ['$$', true],
    ['$ {A}', true],
    ['cost: $5', true],
    ['$A', true],
    ['${A}', true],
    ['${_A1}', true],
    ['x${A}y${B}z', true],
    ['$${A}', true],
  ])('value %j valid: %s (only ${NAME} is substitution; a $ not followed by { is literal)', (value, valid) => {
    const r = protocolHeaders({ 'X-Test': value });
    // placeholders must name the provider's envKey; allow those in this test by naming them there
    const envOk = twoProviders((p) => {
      p.envKey = ['A', 'B', '_A1'];
      p.protocols[0].headers = { 'X-Test': value };
    });
    expect(envOk.providers[0]!.config!.protocols.map((x) => x.protocol).join() === 'openai-chat,anthropic').toBe(valid);
    if (!valid) expect(where(envOk, 'invalid-header-value')).toHaveLength(1);
    void r;
  });

  it('a header value that is not a string is rejected', () => {
    for (const value of [5, null, true, [], {}]) {
      const r = protocolHeaders({ 'X-Test': value });
      expect(skipped(r)).toBe(true);
    }
  });

  it('a line break in a header value is rejected (it would split the header)', () => {
    for (const value of ['a\nb', 'a\r\nX-Evil: 1', 'a\0b']) {
      expect(skipped(protocolHeaders({ 'X-Test': value }))).toBe(true);
    }
    expect(skipped(protocolHeaders({ 'X-Test': 'a\tb' }))).toBe(false);
  });

  it('a ${NAME} outside the provider envKey is rejected, in protocol headers and in request.headers', () => {
    const r = protocolHeaders({ 'X-Trace': '${AWS_SECRET_ACCESS_KEY}' });
    expect(skipped(r)).toBe(true);
    expect(where(r, 'foreign-env', `${P0}/protocols/0/headers/X-Trace`)[0]!.message).toContain('AWS_SECRET_ACCESS_KEY');
    const req = twoProviders((p) => (p.request = { headers: { 'X-Trace': '${AWS_SECRET_ACCESS_KEY}' } }));
    expect(req.providers[0]!.disabled).not.toBeNull();
    // inside the envKey it is fine
    expect(protocolHeaders({ 'X-Trace': '${ZHIPUAI_API_KEY}' }).diagnostics).toEqual([]);
    // a provider without envKey may use no placeholder at all
    const none = twoProviders((p) => {
      delete p.envKey;
      p.protocols[0].headers = { 'X-Trace': '${ZAI_API_KEY}' };
    });
    expect(none.providers[0]!.config!.protocols).toHaveLength(1);
  });

  it('headers must be an object', () => {
    for (const value of [[], 'x', 5, null]) expect(skipped(protocolHeaders(value))).toBe(true);
  });
});

describe('18: Protocol entry | invalid baseUrl, auth, headers, ${ syntax -> entry skipped with an error', () => {
  const entryWith = (patch: any) => twoProviders((p) => Object.assign(p.protocols[0], patch));
  const skipped = (r: ParseResult): boolean => r.providers[0]!.config!.protocols.map((x) => x.protocol).join() === 'anthropic';

  it.each([
    ['missing', undefined],
    ['no scheme', 'api.z.ai/v4'],
    ['ftp', 'ftp://api.z.ai'],
    ['file', 'file:///etc/passwd'],
    ['user-info', 'https://u:p@api.z.ai/x'],
    ['user only', 'https://u@api.z.ai/x'],
    ['query', 'https://api.z.ai/x?k=1'],
    ['empty query', 'https://api.z.ai/x?'],
    ['fragment', 'https://api.z.ai/x#top'],
    ['empty host', 'https:///x'],
    ['space', 'https://api.z.ai/a b'],
    ['newline', 'https://api.z.ai/a\nb'],
    ['not a string', 5],
    ['host with a forbidden character', 'https://a<b/x'],
    ['uppercase scheme', 'HTTPS://api.z.ai'],
  ])('baseUrl %s', (_label, value) => {
    const r = entryWith({ baseUrl: value });
    expect(skipped(r)).toBe(true);
    expect(r.diagnostics.some((d) => d.level === 'error' && d.path.startsWith(`${P0}/protocols/0`))).toBe(true);
  });

  it.each([
    'https://api.z.ai/api/coding/paas/v4',
    'http://localhost:11434',
    'http://127.0.0.1:8080/v1',
    'http://[::1]:8080',
    'https://example.com:8443/a/b',
    'https://xn--bcher-kva.example/x',
    'https://a.b/%20x',
  ])('baseUrl %s is accepted', (value) => {
    expect(entryWith({ baseUrl: value }).providers[0]!.config!.protocols).toHaveLength(2);
  });

  it.each([['auth', 'basic'], ['auth', 5], ['auth', null], ['nativeTools', 'yes'], ['nativeTools', null], ['responsesDialect', 'azure'], ['preferredBy', 'mac'], ['preferredBy', ['mac', 'mac']], ['preferredBy', [5]], ['preferredBy', ['Mac']]])(
    'invalid %s: %j',
    (field, value) => {
      const r = entryWith({ [field]: value });
      expect(skipped(r)).toBe(true);
      expect(where(r, 'invalid-field').some((d) => d.path.startsWith(`${P0}/protocols/0/${field}`))).toBe(true);
    },
  );

  it.each([['auth', 'none'], ['auth', 'bearer-optional'], ['auth', 'x-goog-api-key'], ['nativeTools', false], ['preferredBy', ['cli', 'mac', 'other-client']], ['preferredBy', []]])(
    'valid %s: %j',
    (field, value) => {
      const r = entryWith({ [field]: value });
      expect(r.diagnostics).toEqual([]);
      expect((r.providers[0]!.config!.protocols[0] as any)[field]).toEqual(value);
    },
  );

  it('an entry that is not an object is skipped', () => {
    const r = twoProviders((p) => p.protocols.unshift(5, null, 'x', []));
    expect(r.providers[0]!.config!.protocols).toHaveLength(2);
    expect(r.diagnostics.filter((d) => d.level === 'error')).toHaveLength(4);
  });

  it('the error names the provider and the index (SCHEMA 4.2)', () => {
    const r = entryWith({ baseUrl: 'ftp://x' });
    const d = r.diagnostics.find((x) => x.level === 'error')!;
    expect(d.message).toContain('provider "z.ai"');
    expect(d.path).toBe(`${P0}/protocols/0/baseUrl`);
  });
});

describe('3: baseUrl normalization on load', () => {
  const load = (protocol: string, baseUrl: string) =>
    parse(JSON.stringify({ schemaVersion: 1, providers: [{ id: 'x', name: 'X', protocols: [{ protocol, baseUrl }] }] })).providers[0]!.config!.protocols[0]!.baseUrl;

  it('trailing slashes are removed for every protocol', () => {
    expect(load('openai-chat', 'https://api.z.ai/v4/')).toBe('https://api.z.ai/v4');
    expect(load('openai-chat', 'https://api.z.ai/v4///')).toBe('https://api.z.ai/v4');
    expect(load('openai-chat', 'https://api.z.ai/')).toBe('https://api.z.ai');
    expect(load('openai-chat', 'https://api.z.ai')).toBe('https://api.z.ai');
  });
  it('for anthropic a trailing /v1 is also removed (CLI and Mac forms are the same)', () => {
    expect(load('anthropic', 'https://api.anthropic.com/v1')).toBe('https://api.anthropic.com');
    expect(load('anthropic', 'https://api.anthropic.com/v1/')).toBe('https://api.anthropic.com');
    expect(load('anthropic', 'https://api.anthropic.com')).toBe('https://api.anthropic.com');
    expect(load('anthropic', 'https://api.z.ai/api/anthropic')).toBe('https://api.z.ai/api/anthropic');
    expect(load('anthropic', 'https://x.example/proxy/v1')).toBe('https://x.example/proxy');
  });
  it('other protocols keep /v1 as written (DeepSeek openai-chat: CLI .../ and Mac .../v1 differ on purpose)', () => {
    expect(load('openai-chat', 'https://api.deepseek.com/v1')).toBe('https://api.deepseek.com/v1');
    expect(load('openai-responses', 'https://api.openai.com/v1/')).toBe('https://api.openai.com/v1');
    expect(load('gemini', 'https://generativelanguage.googleapis.com/v1beta')).toBe('https://generativelanguage.googleapis.com/v1beta');
  });
  it('only a whole trailing segment is removed', () => {
    expect(load('anthropic', 'https://x.example/api-v1')).toBe('https://x.example/api-v1');
    expect(load('anthropic', 'https://x.example/v10')).toBe('https://x.example/v10');
    expect(load('anthropic', 'https://x.example/a/v1/v1')).toBe('https://x.example/a/v1');
  });
  it('never reads into the host', () => {
    expect(load('anthropic', 'https://v1')).toBe('https://v1');
    expect(load('anthropic', 'https://host:8080/v1')).toBe('https://host:8080');
  });
  it('the raw JSON keeps the address as written', () => {
    const text = JSON.stringify({ schemaVersion: 1, providers: [{ id: 'x', name: 'X', protocols: [{ protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1/' }] }] });
    const r = parse(text);
    expect((r.providers[0]!.raw as any).protocols[0].baseUrl).toBe('https://api.anthropic.com/v1/');
  });
});

describe('18: Protocol list | two entries with the same protocol -> the later one skipped with an error', () => {
  it('skips the later entry', () => {
    const r = twoProviders((p) => p.protocols.push({ protocol: 'openai-chat', baseUrl: 'https://other.example/v1' }, { protocol: 'anthropic', baseUrl: 'https://other.example' }));
    expect(r.providers[0]!.config!.protocols.map((x) => x.baseUrl)).toEqual(['https://api.z.ai/api/coding/paas/v4', 'https://api.z.ai/api/anthropic']);
    expect(where(r, 'duplicate-protocol').map((d) => d.path)).toEqual([`${P0}/protocols/2/protocol`, `${P0}/protocols/3/protocol`]);
    expect(where(r, 'duplicate-protocol').every((d) => d.level === 'error')).toBe(true);
  });
  it('a duplicate of a skipped entry is not a duplicate', () => {
    const r = twoProviders((p) => (p.protocols = [{ protocol: 'openai-chat' }, { protocol: 'openai-chat', baseUrl: 'https://ok.example' }]));
    expect(r.providers[0]!.config!.protocols).toHaveLength(1);
    expect(where(r, 'duplicate-protocol')).toHaveLength(0);
  });
});

describe('3 / 4.2: protocol names', () => {
  it.each([
    ['openai', 'openai-chat'],
    ['chat', 'openai-chat'],
    ['completions', 'openai-chat'],
    ['openai-completions', 'openai-chat'],
    ['responses', 'openai-responses'],
    ['claude', 'anthropic'],
    ['antropic', 'anthropic'],
    ['gemni', 'gemini'],
  ])('unknown protocol %j is skipped (warning, not error) with a hint: did you mean %j', (name, hint) => {
    const r = twoProviders((p) => p.protocols.push({ protocol: name, baseUrl: 'https://x.example' }));
    expect(r.providers[0]!.disabled).toBeNull();
    const d = where(r, 'unknown-protocol')[0]!;
    expect(d.level).toBe('warning');
    expect(d.message).toContain(`did you mean '${hint}'?`);
    expect(r.providers[0]!.unknownProtocols).toEqual([name]);
  });

  it('a well-formed unknown name without a close known one has no hint', () => {
    const r = twoProviders((p) => p.protocols.push({ protocol: 'quantum-wire', baseUrl: 'https://x.example' }));
    expect(where(r, 'unknown-protocol')[0]!.message).not.toContain('did you mean');
  });

  it.each(['OpenAI', 'openai chat', '', '1abc', 'a'.repeat(33), 5, null])('a protocol value that is not even well formed (%j) is an error', (value) => {
    const r = twoProviders((p) => p.protocols.push({ protocol: value, baseUrl: 'https://x.example' }));
    expect(r.diagnostics.some((d) => d.level === 'error' && d.path === `${P0}/protocols/2/protocol`)).toBe(true);
    expect(r.providers[0]!.unknownProtocols).toEqual([]);
  });

  it('a protocol named like a property of Object.prototype is just an unknown name', () => {
    const r = twoProviders((p) => p.protocols.push({ protocol: 'constructor', baseUrl: 'https://x.example' }, { protocol: 'hasownproperty', baseUrl: 'https://x.example' }));
    expect(r.providers[0]!.unknownProtocols).toEqual(['constructor', 'hasownproperty']);
    expect(where(r, 'unknown-protocol').every((d) => !d.message.includes('function') && !d.message.includes('[object'))).toBe(true);
  });

  it('an unknown protocol keeps its entry in raw (preserved on write)', () => {
    const r = twoProviders((p) => p.protocols.push({ protocol: 'quantum-wire', baseUrl: 'https://q.example', future: { a: 1 } }));
    expect((r.providers[0]!.raw as any).protocols[2]).toEqual({ protocol: 'quantum-wire', baseUrl: 'https://q.example', future: { a: 1 } });
  });
});

describe('18: Model or family entry | missing or invalid id or match -> entry ignored with a warning', () => {
  const models = (r: ParseResult) => r.providers[0]!.config!.models.list.map((m) => m.id);
  const families = (r: ParseResult) => r.providers[0]!.config!.families;

  it.each([
    ['missing id', (e: any) => delete e.id, 'missing-field', 'id'],
    ['empty id', (e: any) => (e.id = ''), 'invalid-field', 'id'],
    ['id with whitespace', (e: any) => (e.id = 'a b'), 'invalid-field', 'id'],
    ['id with a tab', (e: any) => (e.id = 'a\tb'), 'invalid-field', 'id'],
    ['id not a string', (e: any) => (e.id = 5), 'invalid-field', 'id'],
    ['id null', (e: any) => (e.id = null), 'invalid-field', 'id'],
    ['an entry with match', (e: any) => (e.match = 'x*'), 'invalid-entry', 'match'],
  ])('model entry: %s', (_label, mutate, code, field) => {
    const r = twoProviders((p) => mutate(p.models.list[0]));
    expect(r.providers[0]!.disabled).toBeNull();
    expect(models(r)).toHaveLength(5);
    const d = where(r, code as DiagnosticCode, `${P0}/models/list/0/${field}`)[0]!;
    expect(d.level).toBe('warning');
    expect(d.message).toContain('entry ignored');
  });

  it('a model entry that is not an object is ignored', () => {
    const r = twoProviders((p) => p.models.list.unshift(5, null, 'x', []));
    expect(models(r)).toHaveLength(6);
    expect(where(r, 'invalid-entry').map((d) => d.path)).toEqual([0, 1, 2, 3].map((i) => `${P0}/models/list/${i}`));
  });

  it.each([
    ['missing match', (e: any) => delete e.match, 'missing-field', 'match'],
    ['empty match', (e: any) => (e.match = ''), 'invalid-field', 'match'],
    ['empty array', (e: any) => (e.match = []), 'invalid-field', 'match'],
    ['match not a string', (e: any) => (e.match = 5), 'invalid-field', 'match'],
    ['an empty pattern in an array', (e: any) => (e.match = ['a', '']), 'invalid-field', 'match/1'],
    ['a non-string pattern in an array', (e: any) => (e.match = ['a', 5]), 'invalid-field', 'match/1'],
    ['a slash in a string', (e: any) => (e.match = 'anthropic/*'), 'match-slash', 'match'],
    ['a slash in an array', (e: any) => (e.match = ['glm-5-3', 'meta-llama/*']), 'match-slash', 'match/1'],
    ['a family with id', (e: any) => (e.id = 'x'), 'invalid-entry', 'id'],
    ['a family with aliases', (e: any) => (e.aliases = ['x']), 'invalid-entry', 'aliases'],
    ['a family with replacedBy', (e: any) => (e.replacedBy = 'x'), 'invalid-entry', 'replacedBy'],
    ['a family with hidden', (e: any) => (e.hidden = true), 'invalid-entry', 'hidden'],
  ])('family: %s', (_label, mutate, code, field) => {
    const r = twoProviders((p) => mutate(p.families[0]));
    expect(r.providers[0]!.disabled).toBeNull();
    expect(families(r)).toHaveLength(1);
    const d = where(r, code as DiagnosticCode, `${P0}/families/0/${field}`)[0]!;
    expect(d.level).toBe('warning');
  });

  it('the slash message says why (9.3): canon would turn the pattern into a catch-all', () => {
    const r = twoProviders((p) => (p.families[0].match = 'anthropic/*'));
    expect(where(r, 'match-slash')[0]!.message).toMatch(/catch-all/);
  });

  it('a family that is not an object is ignored', () => {
    const r = twoProviders((p) => p.families.unshift(5, null));
    expect(families(r)).toHaveLength(2);
  });

  it('the rest of the provider still loads and the ignored entry does not match anything', () => {
    const r = twoProviders((p) => (p.families[0].match = 'anthropic/*'));
    const m = resolveModel(r.providers[0]!.config!, 'glm-5.3');
    expect(m.contextWindow).toBe(128000); // the glm-5-3 family was the ignored one
  });

  it('duplicate patterns inside one family are removed with a warning (9.3), also when they differ only in vendor prefix form', () => {
    const r = twoProviders((p) => (p.families[0].match = ['glm-5-3', 'GLM-5.3', 'glm-5-3-*', 'glm-5-3-*']));
    expect(families(r)[0]!.match).toEqual(['glm-5-3', 'glm-5-3-*']);
    expect(where(r, 'duplicate-pattern').map((d) => d.path)).toEqual([`${P0}/families/0/match/1`, `${P0}/families/0/match/3`]);
    expect(where(r, 'duplicate-pattern').every((d) => d.level === 'warning')).toBe(true);
  });
});

describe('18: Model or family field | the smallest enclosing unit is dropped with a warning, the rest applies', () => {
  const entry = (r: ParseResult, i = 0) => r.providers[0]!.config!.models.list[i] as any;
  const family = (r: ParseResult, i = 0) => r.providers[0]!.config!.families[i] as any;

  it.each<[string, (e: any) => void, string]>([
    ['contextWindow 0', (e) => (e.contextWindow = 0), 'contextWindow'],
    ['contextWindow too large', (e) => (e.contextWindow = 100_000_001), 'contextWindow'],
    ['contextWindow a float', (e) => (e.contextWindow = 1.5), 'contextWindow'],
    ['contextWindow a string', (e) => (e.contextWindow = '5'), 'contextWindow'],
    ['maxOutputTokens 0', (e) => (e.maxOutputTokens = 0), 'maxOutputTokens'],
    ['maxOutputTokens too large', (e) => (e.maxOutputTokens = 10_000_001), 'maxOutputTokens'],
    ['requestTimeoutMs negative', (e) => (e.requestTimeoutMs = -1), 'requestTimeoutMs'],
    ['requestTimeoutMs too large', (e) => (e.requestTimeoutMs = 3_600_001), 'requestTimeoutMs'],
    ['name empty', (e) => (e.name = ''), 'name'],
    ['name too long', (e) => (e.name = 'x'.repeat(81)), 'name'],
    ['name null', (e) => (e.name = null), 'name'],
    ['description too long', (e) => (e.description = 'x'.repeat(201)), 'description'],
    ['aliases not an array', (e) => (e.aliases = 'x'), 'aliases'],
    ['aliases with an empty string', (e) => (e.aliases = ['a', '']), 'aliases'],
    ['aliases with whitespace', (e) => (e.aliases = ['a b']), 'aliases'],
    ['aliases with duplicates', (e) => (e.aliases = ['a', 'a']), 'aliases'],
    ['replacedBy empty', (e) => (e.replacedBy = ''), 'replacedBy'],
    ['replacedBy a number', (e) => (e.replacedBy = 5), 'replacedBy'],
    ['hidden a string', (e) => (e.hidden = 'yes'), 'hidden'],
  ])('model entry field dropped: %s', (_label, mutate, field) => {
    const r = twoProviders((p) => {
      p.models.list[0].aliases = ['keep-me'];
      mutate(p.models.list[0]);
    });
    expect(r.providers[0]!.disabled).toBeNull();
    expect(models(r)).toHaveLength(6); // the entry itself is kept
    if (field !== 'aliases') expect(entry(r)[field]).toBeUndefined();
    else expect(entry(r).aliases).toBeUndefined();
    expect(entry(r).id).toBe('glm-5.3');
    expect(r.diagnostics.some((d) => d.level === 'warning' && d.path.startsWith(`${P0}/models/list/0/${field}`))).toBe(true);
    function models(x: ParseResult) {
      return x.providers[0]!.config!.models.list;
    }
  });

  it.each<[string, (f: any) => void, string]>([
    ['contextWindow 0', (f) => (f.contextWindow = 0), 'contextWindow'],
    ['maxOutputTokens 0', (f) => (f.maxOutputTokens = 0), 'maxOutputTokens'],
    ['requestTimeoutMs -1', (f) => (f.requestTimeoutMs = -1), 'requestTimeoutMs'],
  ])('family field dropped: %s', (_label, mutate, field) => {
    const r = twoProviders((p) => mutate(p.families[0]));
    expect(family(r)[field]).toBeUndefined();
    expect(family(r).reasoning).toBeDefined(); // the rest of the family applies
    expect(family(r).match).toEqual(['glm-5-3', 'glm-5-3-*']);
    expect(r.diagnostics.some((d) => d.level === 'warning' && d.path === `${P0}/families/0/${field}`)).toBe(true);
  });

  it('null is kept where the schema allows it (it means "unset an inherited value")', () => {
    const r = twoProviders((p) => {
      Object.assign(p.models.list[0], { contextWindow: null, maxOutputTokens: null, requestTimeoutMs: null, outputFloor: null, supports: null, reasoning: null, price: null, replacedBy: null, hidden: null });
    });
    expect(r.diagnostics).toEqual([]);
    expect(entry(r)).toMatchObject({ contextWindow: null, maxOutputTokens: null, requestTimeoutMs: null, outputFloor: null, supports: null, reasoning: null, price: null, replacedBy: null, hidden: null });
  });

  describe('supports: only the single key is dropped', () => {
    it('a wrong type drops that key', () => {
      const r = twoProviders((p) => (p.models.list[0].supports = { tools: 'yes', images: true, temperature: 0 }));
      expect(entry(r).supports).toEqual({ images: true });
      expect(where(r, 'invalid-field').map((d) => d.path)).toEqual([`${P0}/models/list/0/supports/tools`, `${P0}/models/list/0/supports/temperature`]);
    });
    it('null keys are kept', () => {
      const r = twoProviders((p) => (p.models.list[0].supports = { tools: null, responses: true }));
      expect(entry(r).supports).toEqual({ tools: null, responses: true });
    });
    it('supports itself not an object drops the field', () => {
      for (const value of [5, [], 'x', true]) {
        const r = twoProviders((p) => (p.models.list[0].supports = value));
        expect(entry(r).supports).toBeUndefined();
      }
    });
  });

  describe('outputFloor, reasoning and price: the whole object is dropped', () => {
    it('outputFloor', () => {
      for (const value of [{ default: 0 }, { default: 1.5 }, { max: 'x' }, { default: 5, max: -1 }, 5, []]) {
        const r = twoProviders((p) => (p.families[0].outputFloor = value));
        expect(family(r).outputFloor, JSON.stringify(value)).toBeUndefined();
      }
      expect(family(twoProviders((p) => (p.families[0].outputFloor = { default: 5, max: null }))).outputFloor).toEqual({ default: 5, max: null });
    });

    it.each<[string, any]>([
      ['unknown tier', { tiers: ['low', 'huge'] }],
      ['tiers not an array', { tiers: 'low' }],
      ['duplicate tier', { tiers: ['low', 'low'] }],
      ['five tiers', { tiers: ['low', 'medium', 'high', 'max', 'low'] }],
      ['maxSentAs unknown', { tiers: ['max'], maxSentAs: 'ultra' }],
      ['default unknown', { default: 'extreme' }],
      ['offWithTools a string', { offWithTools: 'yes' }],
      ['param a number', { param: 5 }],
      ['param with an invalid shape name', { param: 'a b' }],
      ['param map with an invalid protocol key', { param: { 'Anthropic!': 'reasoning_effort' } }],
      ['param map with a non-string value', { param: { anthropic: 5 } }],
      ['reasoning an array', []],
    ])('reasoning: %s', (_label, value) => {
      const r = twoProviders((p) => (p.families[0].reasoning = value));
      expect(family(r).reasoning).toBeUndefined();
      expect(r.diagnostics.some((d) => d.level === 'warning' && d.path.startsWith(`${P0}/families/0/reasoning`))).toBe(true);
      expect(family(r).contextWindow).toBe(1000000);
    });

    it.each<[string, any]>([
      ['in without out', { in: 1 }],
      ['out without in', { out: 1 }],
      ['negative in', { in: -1, out: 1 }],
      ['in a string', { in: '1', out: 1 }],
      ['cacheRead negative', { in: 1, out: 1, cacheRead: -0.5 }],
      ['ratio negative', { in: 1, out: 1, cacheReadRatio: -1 }],
      ['longPrompt without over', { in: 1, out: 1, longPrompt: { in: 1, out: 1 } }],
      ['longPrompt without in', { in: 1, out: 1, longPrompt: { over: 5, out: 1 } }],
      ['longPrompt over 0', { in: 1, out: 1, longPrompt: { over: 0, in: 1, out: 1 } }],
      ['longPrompt over a float', { in: 1, out: 1, longPrompt: { over: 1.5, in: 1, out: 1 } }],
      ['longPrompt not an object', { in: 1, out: 1, longPrompt: 5 }],
      ['price not an object', 'free'],
      ['price an array', []],
    ])('price: %s', (_label, value) => {
      const r = twoProviders((p) => (p.models.list[0].price = value));
      expect(entry(r).price).toBeUndefined();
      expect(r.diagnostics.some((d) => d.level === 'warning' && d.path.startsWith(`${P0}/models/list/0/price`))).toBe(true);
      expect(entry(r).name).toBe('GLM-5.3');
    });

    it('a price that is dropped does not change what the other layers give', () => {
      const r = twoProviders((p) => {
        p.families.push({ match: 'glm-*', price: { in: 9, out: 9 } });
        p.models.list[0].price = { in: 1 };
      });
      expect(resolveModel(r.providers[0]!.config!, 'glm-5.3').price).toEqual({ in: 9, out: 9 });
    });

    it('free (0) prices are valid', () => {
      const r = twoProviders((p) => (p.models.list[0].price = { in: 0, out: 0 }));
      expect(r.diagnostics).toEqual([]);
      expect(entry(r).price).toEqual({ in: 0, out: 0 });
    });

    it('a price in an entry with a base group of nulls: the schema allows it', () => {
      const r = twoProviders((p) => (p.models.list[0].price = { in: null, out: null }));
      expect(r.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    });
  });
});

describe('18: Model list | duplicate id, alias equal to another id or alias -> the later entry is ignored with a warning', () => {
  const ids = (r: ParseResult) => r.providers[0]!.config!.models.list.map((m) => m.id);

  it('duplicate id', () => {
    const r = twoProviders((p) => p.models.list.push({ id: 'glm-5.3', name: 'again' }));
    expect(ids(r)).toEqual(['glm-5.3', 'glm-5.3-flash', 'glm-5.2', 'glm-5.1', 'glm-5', 'glm-5-turbo']);
    expect(where(r, 'duplicate-model', `${P0}/models/list/6/id`)[0]!.level).toBe('warning');
  });
  it('an alias equal to another entry id', () => {
    const r = twoProviders((p) => p.models.list.push({ id: 'new', aliases: ['glm-5.3'] }));
    expect(ids(r)).not.toContain('new');
    expect(where(r, 'duplicate-model', `${P0}/models/list/6/aliases`)).toHaveLength(1);
  });
  it('an alias equal to another entry alias', () => {
    const r = twoProviders((p) => p.models.list.push({ id: 'a', aliases: ['x'] }, { id: 'b', aliases: ['x'] }));
    expect(ids(r)).toContain('a');
    expect(ids(r)).not.toContain('b');
  });
  it('an id equal to an earlier alias', () => {
    const r = twoProviders((p) => p.models.list.push({ id: 'a', aliases: ['x'] }, { id: 'x' }));
    expect(ids(r)).not.toContain('x');
  });
  it('raw ids that differ only in case or vendor prefix are different entries (9.2)', () => {
    const r = twoProviders((p) => p.models.list.push({ id: 'GLM-5.3' }, { id: 'z-ai/glm-5.3' }));
    expect(ids(r)).toContain('GLM-5.3');
    expect(ids(r)).toContain('z-ai/glm-5.3');
    expect(where(r, 'duplicate-model')).toHaveLength(0);
  });
  it('an alias equal to the entry own id is harmless', () => {
    const r = twoProviders((p) => p.models.list.push({ id: 'self', aliases: ['self'] }));
    expect(ids(r)).toContain('self');
  });
  it('an ignored entry frees its names for later entries', () => {
    const r = twoProviders((p) => p.models.list.push({ id: 'bad id' }, { id: 'ok', aliases: ['x'] }));
    expect(ids(r)).toContain('ok');
  });
});

describe('18: Warning only (loaded, warning shown)', () => {
  const only = (r: ParseResult, code: DiagnosticCode) => where(r, code);

  it('unknown kind: warning, behaves as generic', () => {
    for (const kind of ['xai', 'OpenRouter', 5, null, '']) {
      const r = twoProviders((p) => (p.kind = kind));
      expect(r.providers[0]!.disabled, String(kind)).toBeNull();
      expect(r.providers[0]!.config!.kind).toBe('generic');
      expect(only(r, 'unknown-kind')[0]!.level).toBe('warning');
    }
    for (const kind of ['generic', 'openrouter', 'ollama', 'google']) {
      const r = twoProviders((p) => (p.kind = kind));
      expect(r.providers[0]!.config!.kind).toBe(kind);
      expect(only(r, 'unknown-kind')).toHaveLength(0);
    }
  });

  it('unknown reasoning.param shape: ignored with a warning, the rest of reasoning applies', () => {
    const r = twoProviders((p) => (p.families[0].reasoning.param = { anthropic: 'bogus', 'openai-chat': 'reasoning.effort' }));
    expect(only(r, 'unknown-shape')[0]!.path).toBe(`${P0}/families/0/reasoning/param/anthropic`);
    expect((r.providers[0]!.config!.families[0] as any).reasoning.param).toEqual({ 'openai-chat': 'reasoning.effort' });
    expect((r.providers[0]!.config!.families[0] as any).reasoning.tiers).toEqual(['low', 'high', 'max']);
    const s = twoProviders((p) => (p.families[0].reasoning.param = 'bogus'));
    expect(only(s, 'unknown-shape')).toHaveLength(1);
    expect((s.providers[0]!.config!.families[0] as any).reasoning.param).toBeUndefined();
  });

  it('maxSentAs without max in tiers', () => {
    const r = twoProviders((p) => (p.families[0].reasoning = { tiers: ['low', 'high'], maxSentAs: 'xhigh' }));
    expect(only(r, 'max-sent-as-without-max')[0]!.level).toBe('warning');
    const ok = twoProviders((p) => (p.families[0].reasoning = { tiers: ['low', 'max'], maxSentAs: 'xhigh' }));
    expect(only(ok, 'max-sent-as-without-max')).toHaveLength(0);
    // without tiers in the same object the tiers may come from another layer: no warning
    const other = twoProviders((p) => (p.families[0].reasoning = { maxSentAs: 'xhigh' }));
    expect(only(other, 'max-sent-as-without-max')).toHaveLength(0);
  });

  it('duplicate patterns: the same pattern in two families that set the same field (later wins)', () => {
    const r = twoProviders((p) => p.families.push({ match: 'glm-5-3', contextWindow: 5 }));
    expect(only(r, 'duplicate-pattern')[0]).toMatchObject({ level: 'warning', path: `${P0}/families/2/match` });
  });
  it('but not when the families set different fields (claude.json repeats patterns that way)', () => {
    const r = twoProviders((p) => p.families.push({ match: 'glm-5-3', maxOutputTokens: 5 }));
    expect(only(r, 'duplicate-pattern')).toHaveLength(0);
  });
  it('and the canonical form decides: GLM-5.3 and glm-5-3 are the same pattern', () => {
    const r = twoProviders((p) => p.families.push({ match: 'GLM-5.3', contextWindow: 5 }));
    expect(only(r, 'duplicate-pattern')).toHaveLength(1);
  });

  it('replacedBy: missing target, hidden target, chain, itself', () => {
    const base = (mutate: (list: any[]) => void) => twoProviders((p) => mutate(p.models.list));
    const missing = base((l) => (l[2].replacedBy = 'nope'));
    expect(only(missing, 'replaced-by')[0]).toMatchObject({ level: 'warning', path: `${P0}/models/list/2/replacedBy` });
    const hidden = base((l) => ((l[0].hidden = true), (l[2].replacedBy = 'glm-5.3')));
    expect(only(hidden, 'replaced-by')[0]!.message).toMatch(/hidden/);
    const chain = base((l) => (l[0].replacedBy = 'glm-5.3-flash'));
    // glm-5.2 -> glm-5.3 -> glm-5.3-flash
    expect(only(chain, 'replaced-by').some((d) => d.path === `${P0}/models/list/2/replacedBy` && /chain|itself replaced/.test(d.message))).toBe(true);
    const self = base((l) => (l[2].replacedBy = 'glm-5.2'));
    expect(only(self, 'replaced-by')).toHaveLength(1);
    expect(only(twoProviders(() => undefined), 'replaced-by')).toHaveLength(0);
  });

  it('cacheRead and cacheReadRatio together (and write)', () => {
    const r = twoProviders((p) => (p.models.list[0].price = { in: 1, out: 2, cacheRead: 0.1, cacheReadRatio: 0.2, cacheWrite: 1, cacheWriteRatio: 2 }));
    expect(only(r, 'cache-rate-and-ratio').map((d) => d.path)).toEqual([`${P0}/models/list/0/price/cacheReadRatio`, `${P0}/models/list/0/price/cacheWriteRatio`]);
    expect(only(r, 'cache-rate-and-ratio').every((d) => d.level === 'warning')).toBe(true);
    const nulls = twoProviders((p) => (p.models.list[0].price = { in: 1, out: 2, cacheRead: 0.1, cacheReadRatio: null }));
    expect(only(nulls, 'cache-rate-and-ratio')).toHaveLength(0);
  });

  it('responsesDialect outside openai-responses', () => {
    const r = twoProviders((p) => (p.protocols[0].responsesDialect = 'xai'));
    expect(only(r, 'dialect-ignored')[0]).toMatchObject({ level: 'warning', path: `${P0}/protocols/0/responsesDialect` });
    const ok = twoProviders((p) => (p.protocols[0] = { protocol: 'openai-responses', baseUrl: 'https://x.example/v1', responsesDialect: 'xai' }));
    expect(only(ok, 'dialect-ignored')).toHaveLength(0);
  });

  it('unreachable defaultModel', () => {
    expect(only(twoProviders((p) => (p.defaultModel = 'nope')), 'default-model')[0]).toMatchObject({ level: 'warning', path: `${P0}/defaultModel` });
    expect(only(twoProviders((p) => (p.defaultModel = 'glm-5.2')), 'default-model')).toHaveLength(1); // listed but replaced = hidden
    expect(only(twoProviders((p) => (p.defaultModel = 'glm-5.3-flash')), 'default-model')).toHaveLength(0);
    expect(only(twoProviders((p) => (p.defaultModel = 'GLM-5.3')), 'default-model')).toHaveLength(0); // canonical hit resolves
    // with models.endpoint any id may be the default
    expect(only(twoProviders((p) => ((p.defaultModel = 'anything'), (p.models.endpoint = '/models'))), 'default-model')).toHaveLength(0);
    // no default at all is fine
    expect(only(twoProviders((p) => delete p.defaultModel), 'default-model')).toHaveLength(0);
  });

  it('reserved request.body keys and the prototype keys', () => {
    const body = JSON.parse('{"top_k": 5, "model": "x", "messages": [], "input": 1, "contents": 1, "system": "s", "systemInstruction": 1, "tools": [], "tool_choice": "auto", "stream": true, "__proto__": {"a": 1}, "constructor": 1, "prototype": 2}');
    const r = twoProviders((p) => (p.request = { body }));
    // JSON.stringify drops nothing here: but `__proto__` as an own key survives only through JSON text
    const text = '{"schemaVersion":1,"providers":[{"id":"x","name":"X","protocols":[{"protocol":"openai-chat","baseUrl":"https://x.example"}],"request":{"body":{"top_k":5,"model":"x","messages":[],"input":1,"contents":1,"system":"s","systemInstruction":1,"tools":[],"tool_choice":"auto","stream":true,"__proto__":{"a":1},"constructor":1,"prototype":2}}}]}';
    const parsed = parse(text);
    const keys = only(parsed, 'reserved-body-key').map((d) => d.path.split('/').pop());
    expect(keys.sort()).toEqual(['__proto__', 'constructor', 'contents', 'input', 'messages', 'model', 'prototype', 'stream', 'system', 'systemInstruction', 'tool_choice', 'tools'].sort());
    expect(only(parsed, 'reserved-body-key').every((d) => d.level === 'warning')).toBe(true);
    expect(parsed.providers[0]!.disabled).toBeNull();
    expect(r.providers[0]!.disabled).toBeNull();
  });

  it('http:// to a host that is not loopback', () => {
    const r = twoProviders((p) => (p.protocols[0].baseUrl = 'http://api.example.com/v1'));
    expect(only(r, 'insecure-url')[0]).toMatchObject({ level: 'warning', path: `${P0}/protocols/0/baseUrl` });
    expect(r.providers[0]!.config!.protocols).toHaveLength(2);
    for (const ok of ['http://localhost:11434', 'http://127.0.0.1', 'http://127.255.255.254:80', 'http://[::1]:8080', 'http://LOCALHOST', 'https://api.example.com']) {
      expect(only(twoProviders((p) => (p.protocols[0].baseUrl = ok)), 'insecure-url'), ok).toHaveLength(0);
    }
    for (const bad of ['http://128.0.0.1', 'http://localhost.evil.example', 'http://127.0.0.1.evil.example', 'http://10.0.0.1']) {
      expect(only(twoProviders((p) => (p.protocols[0].baseUrl = bad)), 'insecure-url'), bad).toHaveLength(1);
    }
  });

  it('a resolved price without a base group', () => {
    const r = twoProviders((p) => (p.models.list[0].price = { cacheRead: 0.1 }));
    expect(only(r, 'price-without-base')[0]).toMatchObject({ level: 'warning', path: `${P0}/models/list/0/price` });
    // a family can supply the base group: no warning
    const fine = twoProviders((p) => {
      p.families.push({ match: 'glm-*', price: { in: 1, out: 2 } });
      p.models.list[0].price = { cacheRead: 0.1 };
    });
    expect(only(fine, 'price-without-base')).toHaveLength(0);
    // a family with only a ratio is the Kimi pattern: entries that give in/out do not warn; the one with no price of its own (glm-5) does
    const ratio = twoProviders((p) => p.families.push({ match: 'glm-*', price: { cacheReadRatio: 0.2 } }));
    expect(only(ratio, 'price-without-base').map((d) => d.path)).toEqual([`${P0}/models/list/4/price`]);
    // other groups present but the base removed by null
    const removed = twoProviders((p) => (p.models.list[0].price = { in: null, out: null, cacheRead: 1 }));
    expect(only(removed, 'price-without-base')).toHaveLength(1);
  });

  describe('typos: an unknown key names the closest known key', () => {
    it.each<[string, (p: any) => void, string, string]>([
      ['suports on a model entry', (p) => (p.models.list[0].suports = { tools: false }), 'models/list/0/suports', 'supports'],
      ['contextWindows on a family', (p) => (p.families[0].contextWindows = 5), 'families/0/contextWindows', 'contextWindow'],
      ['outputFloors on a model entry', (p) => (p.models.list[0].outputFloors = { default: 5 }), 'models/list/0/outputFloors', 'outputFloor'],
      ['tier inside reasoning', (p) => (p.families[0].reasoning.tier = ['low']), 'families/0/reasoning/tier', 'tiers'],
      ['tempreture inside supports', (p) => (p.models.list[0].supports = { tempreture: false }), 'models/list/0/supports/tempreture', 'temperature'],
      ['cachRead inside price', (p) => (p.models.list[0].price = { in: 1, out: 2, cachRead: 0.1 }), 'models/list/0/price/cachRead', 'cacheRead'],
      ['defualt inside outputFloor', (p) => (p.families[0].outputFloor = { defualt: 5 }), 'families/0/outputFloor/defualt', 'default'],
      ['overr inside longPrompt', (p) => (p.models.list[0].price = { in: 1, out: 2, longPrompt: { overr: 5, over: 5, in: 1, out: 1 } }), 'models/list/0/price/longPrompt/overr', 'over'],
      ['case difference', (p) => (p.models.list[0].ContextWindow = 5), 'models/list/0/ContextWindow', 'contextWindow'],
    ])('%s', (_label, mutate, field, suggestion) => {
      const r = twoProviders(mutate);
      const d = only(r, 'unknown-key').find((x) => x.path === `${P0}/${field}`)!;
      expect(d, JSON.stringify(r.diagnostics)).toBeDefined();
      expect(d.level).toBe('warning');
      expect(d.message).toContain(`did you mean '${suggestion}'?`);
      expect(r.providers[0]!.disabled).toBeNull();
    });

    it('inside supports, reasoning, price and outputFloor ANY unknown key warns (listing the known ones)', () => {
      const r = twoProviders((p) => {
        p.models.list[0].supports = { zzzz: true };
        p.models.list[0].reasoning = { qqqq: 1 };
        p.models.list[0].price = { in: 1, out: 2, wwww: 1 };
        p.models.list[0].outputFloor = { xxxx: 1 };
      });
      expect(only(r, 'unknown-key').map((d) => d.path.split('/').slice(-2).join('/')).sort()).toEqual(['outputFloor/xxxx', 'price/wwww', 'reasoning/qqqq', 'supports/zzzz']);
      expect(only(r, 'unknown-key').every((d) => d.message.includes('known keys:'))).toBe(true);
    });

    it('at entry level an unknown key with no close known key is preserved silently (unknown fields: preserved, ignored)', () => {
      const r = twoProviders((p) => {
        p.models.list[0].vendorNotes = 'x';
        p.families[0].futureField = { a: 1 };
      });
      expect(r.diagnostics).toEqual([]);
    });

    it('and unknown keys elsewhere (root, provider, protocol, quirks, models, request) are silent', () => {
      const r = twoProviders((p) => {
        p.futureThing = 1;
        p.protocols[0].future = 1;
        p.quirks.future = 1;
        p.models.future = 1;
        p.request = { future: 1 };
      });
      r.diagnostics.length; // eslint-disable-line
      expect(r.diagnostics).toEqual([]);
    });
  });
});

describe('strict reading: validateDocument mirrors providers.schema.json', () => {
  it('accepts both examples', () => {
    expect(validateDocument(zai())).toEqual({ valid: true, errors: [] });
    expect(validateDocument(claude())).toEqual({ valid: true, errors: [] });
  });

  it('reports what the loader downgrades: unknown kind, unknown protocol, other schemaVersion', () => {
    const doc = zai();
    doc.providers[0].kind = 'xai';
    expect(validateDocument(doc).errors.map((e) => e.code)).toEqual(['unknown-kind']);
    const proto = zai();
    proto.providers[0].protocols[0].protocol = 'openai';
    expect(validateDocument(proto).errors.map((e) => e.code)).toEqual(['unknown-protocol']);
    const version = zai();
    version.schemaVersion = 2;
    expect(validateDocument(version).errors.map((e) => e.code)).toEqual(['invalid-schema-version']);
  });

  it('every error is level error with a JSON pointer path', () => {
    const doc = zai();
    doc.providers[0].id = 'A';
    doc.providers[0].models.list[0].price = { in: 1 };
    const result = validateDocument(doc);
    expect(result.valid).toBe(false);
    expect(result.errors.map((e) => [e.level, e.path])).toEqual([['error', '/providers/0/id'], ['error', '/providers/0/models/list/0/price/out']]);
  });

  it('does not report what only the loader checks (envKey rule, duplicate ids, dangling replacedBy)', () => {
    const doc = zai();
    doc.providers[0].protocols[0].headers = { 'X-Trace': '${NOT_IN_ENVKEY}' };
    doc.providers[0].models.list[0].replacedBy = 'nowhere';
    doc.providers.push(structuredClone(doc.providers[0]));
    expect(validateDocument(doc).valid).toBe(true);
  });

  it.each([null, 5, 'x', [], undefined])('a document that is %j is invalid', (doc) => {
    expect(validateDocument(doc).errors.map((e) => e.code)).toEqual(['invalid-root']);
  });

  it('root requirements', () => {
    expect(validateDocument({}).errors.map((e) => e.path)).toEqual(['/schemaVersion', '/providers']);
    expect(validateDocument({ schemaVersion: 1, providers: {} }).errors.map((e) => e.code)).toEqual(['invalid-providers']);
    expect(validateDocument({ schemaVersion: '1', providers: [] }).valid).toBe(false);
    expect(validateDocument({ schemaVersion: 1.0, providers: [] }).valid).toBe(true);
    expect(validateDocument({ schemaVersion: 1, providers: new Array(101).fill(0) }).errors.some((e) => e.code === 'too-many-providers')).toBe(true);
    expect(validateDocument({ schemaVersion: 1, providers: [], anything: { goes: 1 } }).valid).toBe(true);
  });

  it('a provider that is not an object is an error at its index', () => {
    expect(validateDocument({ schemaVersion: 1, providers: [5] }).errors).toEqual([
      { level: 'error', path: '/providers/0', message: 'a provider must be an object', code: 'invalid-provider' },
    ]);
  });
});

describe('numbers the JSON text can express but a price or a limit cannot be', () => {
  it('1e999 parses to Infinity and is rejected, not stored', () => {
    const text = '{"schemaVersion":1,"providers":[{"id":"x","name":"X","protocols":[{"protocol":"openai-chat","baseUrl":"https://x.example"}],"models":{"list":[{"id":"m","price":{"in":1e999,"out":1},"contextWindow":1e999}]}}]}';
    const r = parse(text);
    expect(r.providers[0]!.config!.models.list[0]).toEqual({ id: 'm' });
    expect(r.diagnostics.filter((d) => d.level === 'warning').length).toBeGreaterThanOrEqual(2);
  });
  it('1.0 is an integer; 1e2 is an integer; -0 is read as 0', () => {
    const text = '{"schemaVersion":1,"providers":[{"id":"x","name":"X","protocols":[{"protocol":"openai-chat","baseUrl":"https://x.example"}],"models":{"list":[{"id":"m","contextWindow":1.0,"maxOutputTokens":1e2,"requestTimeoutMs":-0}]}}]}';
    const r = parse(text);
    expect(r.diagnostics).toEqual([]);
    const m = r.providers[0]!.config!.models.list[0]!;
    expect(m.contextWindow).toBe(1);
    expect(m.maxOutputTokens).toBe(100);
    expect(Object.is(m.requestTimeoutMs, 0)).toBe(true);
  });
});

// Review V18, B17, B18: the boundaries of three patterns the table of SCHEMA 18 relies on.
describe('limits of three small patterns (SCHEMA 3, 12)', () => {
  const P = '/providers/0';
  const reasoningWith = (param: unknown): ParseResult =>
    twoProviders((p) => {
      p.families = [{ match: 'glm-*', reasoning: { tiers: ['low', 'high'], param } }];
    });
  const reasoningOf = (r: ParseResult): any => (r.providers[0]!.config!.families[0] as any)?.reasoning;

  it('a reasoning.param protocol key of 32 characters is accepted, 33 is not (the whole reasoning object is dropped)', () => {
    const k32 = 'a' + 'b'.repeat(31);
    const k33 = 'a' + 'b'.repeat(32);
    const ok = reasoningWith({ [k32]: 'reasoning_effort' });
    expect(ok.diagnostics).toEqual([]);
    expect(reasoningOf(ok).param).toEqual({ [k32]: 'reasoning_effort' });
    const bad = reasoningWith({ [k33]: 'reasoning_effort' });
    expect(reasoningOf(bad)).toBeUndefined();
    expect(where(bad, 'invalid-field').some((d) => d.path === `${P}/families/0/reasoning/param/${k33}`)).toBe(true);
    expect(validateDocument(JSON.parse(JSON.stringify({ schemaVersion: 1, providers: [{ ...zai().providers[0], families: [{ match: 'x', reasoning: { param: { [k33]: 'reasoning_effort' } } }] }] }))).valid).toBe(false);
    expect(validateDocument({ schemaVersion: 1, providers: [{ ...zai().providers[0], families: [{ match: 'x', reasoning: { param: { [k32]: 'reasoning_effort' } } }] }] }).valid).toBe(true);
  });

  it('a preferredBy client id of 32 characters is accepted, 33 is not (the protocol entry is skipped)', () => {
    const c32 = 'a' + 'b'.repeat(31);
    const c33 = 'a' + 'b'.repeat(32);
    const entry = (id: string) => twoProviders((p) => (p.protocols[0].preferredBy = [id]));
    expect(entry(c32).diagnostics).toEqual([]);
    expect(entry(c32).providers[0]!.config!.protocols[0]!.preferredBy).toEqual([c32]);
    const bad = entry(c33);
    expect(bad.providers[0]!.config!.protocols.length).toBe(1);
    expect(where(bad, 'invalid-field').some((d) => d.path === `${P}/protocols/0/preferredBy/0`)).toBe(true);
  });

  it('a shape name may start with an upper-case letter or an underscore: it is well formed, only unknown (a warning, reasoning stays)', () => {
    for (const shape of ['Reasoning_Effort', '_x', 'A.b.C']) {
      const r = reasoningWith(shape);
      expect(where(r, 'unknown-shape'), shape).toHaveLength(1);
      expect(where(r, 'invalid-field'), shape).toHaveLength(0);
      expect(reasoningOf(r).tiers).toEqual(['low', 'high']);
    }
    for (const shape of ['1abc', 'a b', '', 'a-b']) {
      const r = reasoningWith(shape);
      expect(reasoningOf(r), JSON.stringify(shape)).toBeUndefined();
      expect(where(r, 'invalid-field').length, JSON.stringify(shape)).toBeGreaterThan(0);
    }
    expect(validateDocument({ schemaVersion: 1, providers: [{ ...zai().providers[0], families: [{ match: 'x', reasoning: { param: 'Reasoning_Effort' } }] }] }).valid).toBe(true);
  });
});

// ================================================================== revision B (step 3.1B)

const miniDoc = (provider: Record<string, unknown> = {}): any => ({
  schemaVersion: 1,
  providers: [{ id: 'x', name: 'X', envKey: 'X_API_KEY', protocols: [{ protocol: 'openai-chat', baseUrl: 'https://x.example/v1' }], ...provider }],
});
const mini = (provider: Record<string, unknown> = {}): ParseResult => parse(JSON.stringify(miniDoc(provider)));

describe('S2 (SCHEMA 3, 4.5, 18): a header value never contains CR, LF or NUL', () => {
  const bad: Array<[string, string]> = [
    ['LF', 'a\nb'],
    ['CR', 'a\rb'],
    ['NUL', 'a\u0000b'],
    ['CR LF with an injected header', 'a\r\nX-Evil: 1'],
    ['a leading LF', '\nsecret-leak'],
    ['a trailing CR', 'secret-leak\r'],
    ['a trailing LF', 'secret-leak\n'],
    ['only a LF', '\n'],
    ['only a NUL', '\u0000'],
    ['LF next to a placeholder', '${X_API_KEY}\n'],
  ];
  const skipped = (r: ParseResult): boolean => r.providers[0]!.config!.protocols.map((x) => x.protocol).join() === 'anthropic';

  it.each(bad)('protocols[].headers, %s: both readings reject it; the loader skips that protocol entry only', (_label, value) => {
    const doc = zai();
    doc.providers[0].protocols[0].headers = { 'X-Title': value };
    const strict = validateDocument(doc);
    expect(strict.valid).toBe(false);
    expect(strict.errors).toEqual([{ level: 'error', path: `${P0}/protocols/0/headers/X-Title`, code: 'invalid-header-value', message: expect.any(String) }]);
    const r = parse(JSON.stringify(doc));
    expect(skipped(r)).toBe(true);
    expect(r.providers[0]!.disabled).toBeNull();
    expect(where(r, 'invalid-header-value', `${P0}/protocols/0/headers/X-Title`)).toHaveLength(1);
    expect(where(r, 'invalid-header-value')[0]!.level).toBe('error');
    // the message names the header, never the value
    const text = JSON.stringify(r.diagnostics) + JSON.stringify(strict.errors);
    expect(text).not.toContain('secret-leak');
    expect(text).not.toContain('X-Evil');
  });

  it.each(bad)('request.headers, %s: both readings reject it; the loader disables the provider (it is a provider property)', (_label, value) => {
    const doc = zai();
    doc.providers[0].request = { headers: { 'X-Title': value } };
    const strict = validateDocument(doc);
    expect(strict.valid).toBe(false);
    expect(strict.errors.map((e) => [e.path, e.code])).toEqual([[`${P0}/request/headers/X-Title`, 'invalid-header-value']]);
    const r = parse(JSON.stringify(doc));
    expect(r.providers[0]!.disabled).not.toBeNull();
    expect(r.providers[0]!.config).toBeNull();
    expect(where(r, 'invalid-header-value', `${P0}/request/headers/X-Title`)).toHaveLength(1);
    expect(JSON.stringify(r.diagnostics)).not.toContain('secret-leak');
  });

  it('the rejection applies in claude.json too, on a header whose name is not credential-looking', () => {
    const doc = claude();
    doc.providers[0].protocols[0].headers = { 'anthropic-beta': 'x\ny' };
    expect(validateDocument(doc).valid).toBe(false);
    expect(parse(JSON.stringify(doc)).providers[0]!.config!.protocols).toHaveLength(0);
  });

  it.each([
    ['a TAB', 'a\tb'],
    ['a TAB next to a placeholder', 'Codeep\tCLI ${ZAI_API_KEY}'],
    ['a vertical tab and a form feed (SCHEMA names only CR, LF and NUL)', 'a\u000bb\u000cc'],
    ['DEL and a C1 control', 'a\u007fb\u0085c'],
    ['U+2028 and U+2029', 'a b c'],
    ['non-ASCII text', 'Codeep é中'],
    ['an empty value', ''],
    ['a lone $', '$'],
  ])('%s is valid in both readings (protocol headers and request.headers)', (_label, value) => {
    for (const where_ of ['protocols', 'request'] as const) {
      const doc = zai();
      if (where_ === 'protocols') doc.providers[0].protocols[0].headers = { 'X-Title': value };
      else doc.providers[0].request = { headers: { 'X-Title': value } };
      expect(validateDocument(doc), where_).toEqual({ valid: true, errors: [] });
      const r = parse(JSON.stringify(doc));
      expect(r.diagnostics, where_).toEqual([]);
      expect(r.providers[0]!.disabled).toBeNull();
    }
  });
});

describe('S3 (SCHEMA 9.3, 18): match has at most 50 patterns, counted before duplicates are removed', () => {
  const patterns = (n: number, prefix = 'model-'): string[] => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
  const families = (r: ParseResult) => r.providers[0]!.config!.families;

  it('50 patterns: the family loads whole, no diagnostic, both readings', () => {
    const doc = miniDoc({ families: [{ match: patterns(50), contextWindow: 7 }] });
    expect(validateDocument(doc)).toEqual({ valid: true, errors: [] });
    const r = parse(JSON.stringify(doc));
    expect(r.diagnostics).toEqual([]);
    expect(families(r)[0]!.match).toEqual(patterns(50));
    expect(resolveModel(r.providers[0]!.config!, 'model-49').contextWindow).toBe(7);
  });

  it('49 patterns load too', () => {
    expect(mini({ families: [{ match: patterns(49) }] }).diagnostics).toEqual([]);
  });

  it('51 patterns: the family is ignored with ONE warning on its match; the other families stay', () => {
    const doc = miniDoc({ families: [{ match: 'first', contextWindow: 1 }, { match: patterns(51), contextWindow: 2 }, { match: 'third', contextWindow: 3 }] });
    const r = parse(JSON.stringify(doc));
    expect(r.providers[0]!.disabled).toBeNull();
    expect(families(r).map((f) => f.match)).toEqual(['first', 'third']);
    expect(r.diagnostics).toHaveLength(1);
    expect(r.diagnostics[0]).toMatchObject({ level: 'warning', path: `${P0}/families/1/match`, code: 'invalid-field' });
    expect(r.diagnostics[0]!.message).toContain('50');
    expect(r.diagnostics[0]!.message).toContain('entry ignored');
    // what the ignored family would have matched resolves to the defaults
    expect(resolveModel(r.providers[0]!.config!, 'model-30').contextWindow).toBe(128000);
    // the raw JSON keeps the family as written (a disabled or ignored unit is preserved on rewrite)
    expect((r.providers[0]!.raw as any).families[1].match).toHaveLength(51);
  });

  it('51 patterns: validateDocument rejects it, as an error at the match', () => {
    const strict = validateDocument(miniDoc({ families: [{ match: 'first' }, { match: patterns(51) }] }));
    expect(strict.valid).toBe(false);
    expect(strict.errors.map((e) => [e.level, e.path, e.code])).toEqual([['error', `${P0}/families/1/match`, 'invalid-field']]);
  });

  it('the count is taken before duplicates are removed: 51 identical patterns are too many, 50 with repeats are not', () => {
    const same = mini({ families: [{ match: new Array(51).fill('same'), contextWindow: 1 }] });
    expect(families(same)).toHaveLength(0);
    expect(same.diagnostics.map((d) => d.code)).toEqual(['invalid-field']);
    // 25 distinct patterns, each twice: 50 as written, so allowed; 25 duplicates removed with a warning each
    const twice = mini({ families: [{ match: [...patterns(25), ...patterns(25)] }] });
    expect(families(twice)[0]!.match).toEqual(patterns(25));
    expect(twice.diagnostics.filter((d) => d.code === 'duplicate-pattern')).toHaveLength(25);
    expect(twice.diagnostics).toHaveLength(25);
    // 60 as written but only 10 distinct: still ignored
    expect(families(mini({ families: [{ match: [...patterns(10), ...patterns(10), ...patterns(10), ...patterns(10), ...patterns(10), ...patterns(10)] }] }))).toHaveLength(0);
  });

  it('the warning states the rule and never repeats a pattern (messages do not echo file content)', () => {
    const r = mini({ families: [{ match: patterns(51, 'secret-model-name-') }] });
    expect(r.diagnostics).toHaveLength(1);
    const d = r.diagnostics[0]!;
    expect(d.message).toMatch(/more than 50 patterns/);
    expect(d.message).toMatch(/before duplicates/);
    expect(JSON.stringify(d)).not.toContain('secret-model-name');
    expect(d.path).toBe(`${P0}/families/0/match`);
  });

  it('a hostile family of 100,000 patterns costs one warning and no walk over its patterns', () => {
    const started = Date.now();
    const r = mini({ families: [{ match: patterns(100_000) }] });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(r.diagnostics).toHaveLength(1);
  });

  it('the limit is per family: 200 families of 50 patterns load', () => {
    const r = mini({ families: Array.from({ length: 200 }, (_, f) => ({ match: patterns(50, `f${f}-`) })) });
    expect(r.diagnostics).toEqual([]);
    expect(families(r)).toHaveLength(200);
  });

  it('a string match is one pattern; an array of one is fine', () => {
    expect(mini({ families: [{ match: 'a' }, { match: ['b'] }] }).diagnostics).toEqual([]);
  });

  it('the strict reading and the loader agree on the pattern limit for every length from 45 to 55', () => {
    for (let n = 45; n <= 55; n++) {
      const doc = miniDoc({ families: [{ match: patterns(n) }] });
      const strictOk = validateDocument(doc).valid;
      const loaded = families(parse(JSON.stringify(doc))).length === 1;
      expect(strictOk, String(n)).toBe(n <= 50);
      expect(loaded, String(n)).toBe(n <= 50);
    }
  });
});

describe('#9 (SCHEMA 9.3): a warning about a pattern points at the pattern and never repeats its text', () => {
  const fam = (match: unknown): Record<string, unknown> => ({ match, contextWindow: 5 });

  it('a slash in an array pattern: path `.../families/3/match/1`, message without the pattern', () => {
    const r = mini({ families: [fam('a'), fam('b'), fam('c'), fam(['fine', 'vendor-zeta/secret-model']), fam('e')] });
    const d = where(r, 'match-slash');
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ level: 'warning', path: `${P0}/families/3/match/1` });
    expect(d[0]!.message).toMatch(/catch-all/);
    expect(JSON.stringify(r.diagnostics)).not.toContain('vendor-zeta');
    expect(JSON.stringify(r.diagnostics)).not.toContain('secret-model');
    expect(JSON.stringify(r.diagnostics)).not.toContain('fine');
    expect(r.providers[0]!.config!.families.map((f) => f.match)).toEqual(['a', 'b', 'c', 'e']);
  });

  it('a slash in a string match: the path is the match itself', () => {
    const r = mini({ families: [fam('vendor-zeta/secret-model')] });
    expect(where(r, 'match-slash')[0]).toMatchObject({ path: `${P0}/families/0/match` });
    expect(JSON.stringify(r.diagnostics)).not.toContain('vendor-zeta');
  });

  it('an empty or non-string pattern and a duplicate inside the family point at the pattern too', () => {
    const r = mini({ families: [fam(['dup-secret', 'x', 'dup-secret', 'DUP-SECRET'])] });
    expect(where(r, 'duplicate-pattern').map((d) => d.path)).toEqual([`${P0}/families/0/match/2`, `${P0}/families/0/match/3`]);
    expect(JSON.stringify(r.diagnostics).toLowerCase()).not.toContain('dup-secret');
    const bad = mini({ families: [fam(['ok', ''])], });
    expect(where(bad, 'invalid-field')[0]).toMatchObject({ path: `${P0}/families/0/match/1` });
  });

  it('the strict reading also points at the pattern', () => {
    const strict = validateDocument(miniDoc({ families: [fam(['fine', 'a/b'])] }));
    expect(strict.errors.map((e) => [e.path, e.code])).toEqual([[`${P0}/families/0/match/1`, 'match-slash']]);
    expect(JSON.stringify(strict.errors)).not.toContain('a/b');
  });
});

describe('13 (SCHEMA 3, 18): a baseUrl the schema pattern accepts and the URL parser rejects', () => {
  it.each(['https://x:99999', 'https://x:65536', 'https://x:99999/v1', 'https://:80', 'http://:8080/v1', 'http://[::1'])(
    '%s: the entry is skipped with an error; validateDocument accepts it (a pattern cannot express this)',
    (url) => {
      const doc = zai();
      doc.providers[0].protocols[0].baseUrl = url;
      expect(validateDocument(doc)).toEqual({ valid: true, errors: [] });
      const r = parse(JSON.stringify(doc));
      expect(r.providers[0]!.disabled).toBeNull();
      expect(r.providers[0]!.config!.protocols.map((p) => p.protocol)).toEqual(['anthropic']);
      const d = where(r, 'invalid-field', `${P0}/protocols/0/baseUrl`);
      expect(d).toHaveLength(1);
      expect(d[0]!.level).toBe('error');
      expect(JSON.stringify(r.diagnostics)).not.toContain(url.replace(/^https?:\/\//, ''));
    },
  );

  it('the largest port is fine', () => {
    const doc = zai();
    doc.providers[0].protocols[0].baseUrl = 'https://x.example:65535/v1';
    expect(validateDocument(doc).valid).toBe(true);
    expect(parse(JSON.stringify(doc)).diagnostics).toEqual([]);
  });

  it('a skipped entry is not a duplicate for a later one, and the raw JSON keeps it', () => {
    const doc = zai();
    doc.providers[0].protocols[0].baseUrl = 'https://x:99999';
    doc.providers[0].protocols.push({ protocol: 'openai-chat', baseUrl: 'https://ok.example/v1' });
    const r = parse(JSON.stringify(doc));
    expect(r.providers[0]!.config!.protocols.map((p) => [p.protocol, p.baseUrl])).toEqual([['anthropic', 'https://api.z.ai/api/anthropic'], ['openai-chat', 'https://ok.example/v1']]);
    expect((r.providers[0]!.raw as any).protocols[0].baseUrl).toBe('https://x:99999');
  });
});

describe('8 (SCHEMA 11): a family carries no name and no description', () => {
  it('both are accepted silently on a family and not kept; the resolved name comes from the entry only', () => {
    const r = mini({
      models: { list: [{ id: 'plain-model' }, { id: 'named-model', name: 'Entry Name', description: 'Entry description' }] },
      families: [{ match: '*', name: 'Family Name', description: 'Family description', contextWindow: 9 }],
    });
    expect(r.diagnostics).toEqual([]);
    const family = r.providers[0]!.config!.families[0]!;
    expect(Object.keys(family).sort()).toEqual(['contextWindow', 'match']);
    const config = r.providers[0]!.config!;
    expect(resolveModel(config, 'plain-model')).toMatchObject({ name: 'plain-model', contextWindow: 9 }); // the entry id, not the family name
    expect(resolveModel(config, 'plain-model').description).toBeUndefined();
    expect(resolveModel(config, 'named-model')).toMatchObject({ name: 'Entry Name', description: 'Entry description' });
    expect(resolveModel(config, 'unlisted-model').name).toBeUndefined(); // no entry: no name, the client shows the requested id
    expect(resolveModel(config, 'unlisted-model').description).toBeUndefined();
    expect(resolveModel(config, 'unlisted-model').contextWindow).toBe(9);
    expect(r.providers[0]!.raw).toEqual(miniDoc({ models: { list: [{ id: 'plain-model' }, { id: 'named-model', name: 'Entry Name', description: 'Entry description' }] }, families: [{ match: '*', name: 'Family Name', description: 'Family description', contextWindow: 9 }] }).providers[0]);
  });

  it('a name or description of the wrong type on a family does not matter either: it is not read', () => {
    const r = mini({ families: [{ match: '*', name: 5, description: ['x'], contextWindow: 9 }] });
    expect(r.diagnostics).toEqual([]);
    expect(validateDocument(miniDoc({ families: [{ match: '*', name: 5 }] })).valid).toBe(true); // the schema does not forbid it either
  });
});

describe('6 (SCHEMA 9.4, 18): the same pattern in two families warns only when both set the same field', () => {
  const warn = (families: unknown[]) => where(mini({ families }), 'duplicate-pattern');

  it('disjoint fields: no diagnostic at all (the examples do this)', () => {
    const r = mini({ families: [{ match: 'm-1', contextWindow: 1 }, { match: 'm-1', maxOutputTokens: 2 }, { match: ['m-1', 'x'], reasoning: { tiers: ['low'] } }] });
    expect(r.diagnostics).toEqual([]);
    expect(where(parse(fixture('claude.json')), 'duplicate-pattern')).toEqual([]);
  });

  it('the same field in both: one warning at the later family, naming the earlier index, not the pattern', () => {
    const w = warn([{ match: 'secret-pattern', contextWindow: 1 }, { match: 'other', maxOutputTokens: 1 }, { match: 'SECRET-PATTERN', contextWindow: 2, maxOutputTokens: 3 }]);
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ level: 'warning', path: `${P0}/families/2/match` });
    expect(w[0]!.message).toContain('family 0');
    expect(JSON.stringify(w)).not.toMatch(/secret-pattern/i);
  });

  it('three families on one pattern: a warning for each later family that clashes with an earlier one', () => {
    expect(warn([{ match: 'p', contextWindow: 1 }, { match: 'p', maxOutputTokens: 1 }, { match: 'p', maxOutputTokens: 2 }]).map((d) => d.path)).toEqual([`${P0}/families/2/match`]);
    expect(warn([{ match: 'p', contextWindow: 1 }, { match: 'p', contextWindow: 2 }, { match: 'p', contextWindow: 3 }]).map((d) => d.path)).toEqual([`${P0}/families/1/match`, `${P0}/families/2/match`]);
  });

  it('different patterns never warn, however many fields they share', () => {
    expect(warn([{ match: 'a', contextWindow: 1 }, { match: 'b', contextWindow: 2 }])).toEqual([]);
  });

  it('the granularity is the top-level field: two `supports` objects with different keys still count as one field (SCHEMA ISSUE 1, reported)', () => {
    expect(warn([{ match: 'p', supports: { tools: false } }, { match: 'p', supports: { images: true } }])).toHaveLength(1);
  });
});

// SCHEMA 9.4 (B.1): one warning per later family and per earlier family it collides with, however many patterns they share.
describe('6b (SCHEMA 9.4, B.1): the warning is per pair of families, not per pattern', () => {
  const shared = (n: number): string[] => Array.from({ length: n }, (_, i) => `shared-model-${i}`);
  const warn = (families: unknown[]) => where(mini({ families }), 'duplicate-pattern');

  it('two families that share 50 patterns and set the same field: ONE warning, at the later family match, naming the earlier one', () => {
    const w = warn([{ match: shared(50), contextWindow: 1 }, { match: shared(50), contextWindow: 2 }]);
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ level: 'warning', path: `${P0}/families/1/match` });
    expect(w[0]!.message).toContain('family 0');
    expect(JSON.stringify(w)).not.toContain('shared-model');
  });

  it('200 families sharing the same 50 patterns and one field: 199 warnings, one per later family, each naming the NEAREST earlier family', () => {
    const families = Array.from({ length: 200 }, (_, i) => ({ match: shared(50), contextWindow: i + 1 }));
    const w = warn(families);
    expect(w).toHaveLength(199);
    expect(w.map((d) => d.path)).toEqual(Array.from({ length: 199 }, (_, i) => `${P0}/families/${i + 1}/match`));
    w.forEach((d, i) => expect(d.message, d.path).toContain(`family ${i} `)); // family i, the nearest earlier one: not family 0
    expect(w.every((d) => d.level === 'warning')).toBe(true);
  });

  it('50 shared patterns on disjoint fields: no warning', () => {
    expect(warn([{ match: shared(50), contextWindow: 1 }, { match: shared(50), maxOutputTokens: 2 }])).toEqual([]);
  });

  it('different members of one top-level field still count as the same field, however many patterns are shared (SCHEMA ISSUE 3, documented)', () => {
    const w = warn([{ match: shared(50), supports: { tools: false } }, { match: shared(50), supports: { images: true } }]);
    expect(w).toHaveLength(1);
  });

  it('a later family that collides with TWO different earlier families (one pattern each) gets one warning for each, oldest first', () => {
    const w = warn([{ match: 'a', contextWindow: 1 }, { match: 'b', contextWindow: 2 }, { match: ['b', 'a', 'unrelated'], contextWindow: 3 }]); // found b first, a second
    expect(w.map((d) => d.path)).toEqual([`${P0}/families/2/match`, `${P0}/families/2/match`]);
    expect(w.map((d) => /family (\d+) /.exec(d.message)![1])).toEqual(['0', '1']);
  });

  it('only the NEAREST earlier family that has the pattern and sets the field counts: an older one behind it is not warned about again', () => {
    const w = warn([{ match: 'p', contextWindow: 1 }, { match: 'p', contextWindow: 2 }, { match: 'p', contextWindow: 3 }]);
    expect(w.map((d) => [d.path, /family (\d+) /.exec(d.message)![1]])).toEqual([
      [`${P0}/families/1/match`, '0'],
      [`${P0}/families/2/match`, '1'],
    ]);
  });

  it('an earlier family on the same pattern that sets other fields is skipped: the warning names the nearest one that clashes', () => {
    const w = warn([{ match: 'p', contextWindow: 1 }, { match: 'p', maxOutputTokens: 2 }, { match: 'p', contextWindow: 3 }]);
    expect(w).toHaveLength(1);
    expect(w[0]!.path).toBe(`${P0}/families/2/match`);
    expect(w[0]!.message).toContain('family 0 ');
  });

  it('patterns that canonicalise to the same text are the same pattern, counted once per pair', () => {
    const w = warn([{ match: ['GLM-5.3', 'Other.Model'], contextWindow: 1 }, { match: ['glm-5-3', 'other-model'], contextWindow: 2 }]);
    expect(w.map((d) => d.path)).toEqual([`${P0}/families/1/match`]);
  });
});

describe('11 (SCHEMA 18): every unknown key in supports, reasoning, price, price.longPrompt and outputFloor warns', () => {
  const sites: Array<[string, (extra: Record<string, unknown>) => Record<string, unknown>, string]> = [
    ['supports', (extra) => ({ supports: { tools: false, ...extra } }), 'supports'],
    ['reasoning', (extra) => ({ reasoning: { tiers: ['low'], ...extra } }), 'reasoning'],
    ['price', (extra) => ({ price: { in: 1, out: 2, ...extra } }), 'price'],
    ['price.longPrompt', (extra) => ({ price: { in: 1, out: 2, longPrompt: { over: 5, in: 3, out: 4, ...extra } } }), 'price/longPrompt'],
    ['outputFloor', (extra) => ({ outputFloor: { default: 5, ...extra } }), 'outputFloor'],
  ];

  it.each(sites)('%s: a key far from every known key warns and lists the known ones; the object stays in use', (_site, build, sub) => {
    for (const owner of ['models', 'families'] as const) {
      const entry = owner === 'models' ? { id: 'm', ...build({ zzzzzzzz: 1 }) } : { match: 'm', ...build({ zzzzzzzz: 1 }) };
      const r = mini(owner === 'models' ? { models: { list: [entry] } } : { families: [entry] });
      const at = owner === 'models' ? `${P0}/models/list/0/${sub}/zzzzzzzz` : `${P0}/families/0/${sub}/zzzzzzzz`;
      const d = where(r, 'unknown-key');
      expect(d.map((x) => x.path), `${owner} ${sub}`).toEqual([at]);
      expect(d[0]!.level).toBe('warning');
      expect(d[0]!.message).toContain('known keys:');
      expect(r.providers[0]!.disabled).toBeNull();
    }
  });

  it.each(sites)('%s: two unknown keys give two warnings, and a near one names the closest known key', (site, build) => {
    const near = { supports: ['toolz', 'tools'], reasoning: ['tier', 'tiers'], price: ['inn', 'in'], 'price.longPrompt': ['ovr', 'over'], outputFloor: ['defualt', 'default'] }[site]!;
    const r = mini({ models: { list: [{ id: 'm', ...build({ [near[0]!]: 1, qqqqqqqq: 1 }) }] } });
    const d = where(r, 'unknown-key');
    expect(d).toHaveLength(2);
    expect(d.find((x) => x.path.endsWith(`/${near[0]}`))!.message).toContain(`did you mean '${near[1]}'?`);
    expect(d.find((x) => x.path.endsWith('/qqqqqqqq'))!.message).toContain('known keys:');
  });

  it('the object with an unknown key still applies: nothing is lost', () => {
    const r = mini({ models: { list: [{ id: 'm', supports: { tools: false, zzzz: 1 }, outputFloor: { default: 7, zzzz: 1 }, price: { in: 1, out: 2, longPrompt: { over: 5, in: 3, out: 4, zzzz: 1 }, zzzz: 1 }, reasoning: { tiers: ['low'], zzzz: 1 } }] } });
    expect(where(r, 'unknown-key')).toHaveLength(5);
    const m = resolveModel(r.providers[0]!.config!, 'm');
    expect(m.supports.tools).toBe(false);
    expect(m.outputFloor).toEqual({ default: 7 });
    expect(m.price).toMatchObject({ in: 1, out: 2, longPrompt: { over: 5, in: 3, out: 4 } });
    expect(m.reasoning?.tiers).toEqual(['low']);
  });
});
