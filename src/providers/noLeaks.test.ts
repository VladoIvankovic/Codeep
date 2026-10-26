/**
 * Nothing that looks like a key or a header value ever appears in a diagnostic,
 * a disabled reason, an omitted-header report or a notice (SCHEMA 4.5, 18; step
 * 3.1 SPEC). A sentinel is put everywhere a secret could be and the whole output
 * is searched for it.
 */
import { describe, expect, it } from 'vitest';
import { buildRequestHeaders, correctionsFor, learnedNotice, parse, validateDocument } from './index';

const SECRET = 'sk-ant-SENTINEL-9f8e7d6c5b4a3921';
const FRAGMENT = SECRET.slice(7, 30);
const protocol = { protocol: 'openai-chat', baseUrl: 'https://x.example/v1' };
const provider = (extra: Record<string, unknown>, proto: Record<string, unknown> = {}) => ({ id: 'x', name: 'X', envKey: ['X_KEY'], protocols: [{ ...protocol, ...proto }], ...extra });
const file = (...providers: unknown[]) => JSON.stringify({ schemaVersion: 1, providers });

function everything(result: ReturnType<typeof parse>): string {
  return JSON.stringify({
    diagnostics: result.diagnostics,
    reasons: result.providers.map((p) => p.disabled),
    names: result.providers.map((p) => p.name),
  });
}

describe('no key or header value in anything the loader says', () => {
  const cases: Array<[string, string]> = [
    ['a literal in Authorization', file(provider({}, { headers: { Authorization: `Bearer ${SECRET}` } }))],
    ['a literal in x-api-key', file(provider({}, { headers: { 'x-api-key': SECRET } }))],
    ['a literal in a custom credential header', file(provider({}, { headers: { 'X-My-Token': SECRET } }))],
    ['a literal in request.headers', file(provider({ request: { headers: { Cookie: SECRET } } }))],
    ['a literal mixed with a placeholder', file(provider({}, { headers: { Authorization: `Bearer ${SECRET}\${X_KEY}` } }))],
    ['a bad placeholder after the secret', file(provider({}, { headers: { 'X-Note': `${SECRET}\${lower}` } }))],
    ['a placeholder outside envKey next to the secret', file(provider({}, { headers: { 'X-Note': `${SECRET}\${AWS_SECRET}` } }))],
    ['a line break in a header value', file(provider({}, { headers: { 'X-Note': `${SECRET}\nX-Evil: 1` } }))],
    ['apiKey on the provider', file(provider({ apiKey: SECRET }))],
    ['key on the provider', file(provider({ key: SECRET }))],
    ['token on a protocol', file(provider({}, { token: SECRET }))],
    ['secret in request', file(provider({ request: { secret: SECRET } }))],
    ['the secret as a wrong-typed field', file(provider({ flatFee: SECRET, kind: SECRET, description: SECRET.repeat(10) }))],
    ['the secret as a base URL', file(provider({}, { baseUrl: SECRET }))],
    ['the secret as a base URL with user-info', file(provider({}, { baseUrl: `https://${SECRET}@x.example` }))],
    ['the secret as a query string', file(provider({}, { baseUrl: `https://x.example/?key=${SECRET}` }))],
    ['the secret in a model id and aliases', file(provider({ models: { list: [{ id: 'a b', aliases: [SECRET] }, { id: 'c', aliases: [`${SECRET} x`] }] } }))],
    ['the secret as a protocol name', file(provider({}, { protocol: SECRET.slice(0, 31).toLowerCase().replace(/[^a-z0-9-]/g, '-') }))],
    ['the secret as the id', file(provider({ id: SECRET }))],
    ['the secret as a family pattern with a slash', file(provider({ families: [{ match: `${SECRET}/x` }] }))],
    ['the secret as a price', file(provider({ models: { list: [{ id: 'm', price: { in: SECRET, out: SECRET } }] } }))],
    ['the secret as a tier', file(provider({ families: [{ match: '*', reasoning: { tiers: [SECRET] } }] }))],
    ['the secret as a reasoning shape', file(provider({ families: [{ match: '*', reasoning: { tiers: ['low'], param: SECRET } }] }))],
    ['the secret as models.endpoint', file(provider({ models: { endpoint: SECRET } }))],
    ['the secret as defaultModel', file(provider({ defaultModel: SECRET }))],
    ['the secret as a replacement target', file(provider({ models: { list: [{ id: 'a', replacedBy: SECRET }] } }))],
    ['the secret in an unknown field of the entry', file(provider({ models: { list: [{ id: 'a', note: SECRET }] }, note: SECRET }))],
    ['the secret in request.body', file(provider({ request: { body: { model: SECRET, top_k: SECRET } } }))],
    ['the secret as an envKey', file(provider({ envKey: SECRET }))],
  ];

  it.each(cases)('%s', (_label, text) => {
    const r = parse(text);
    const out = everything(r);
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain(FRAGMENT);
    const strict = JSON.stringify(validateDocument(JSON.parse(text)));
    expect(strict).not.toContain(SECRET);
    expect(strict).not.toContain(FRAGMENT);
  });

  it('and in a syntax error', () => {
    for (const text of [
      `{"schemaVersion": 1, "providers": [{"id": "x", "apiKey": "${SECRET}", oops}]}`,
      `{"schemaVersion": 1, "providers": [{"id": "x", "name": ${SECRET}}]}`,
      `${SECRET}`,
      `{"a": "${SECRET}" "b": 1}`,
    ]) {
      const out = JSON.stringify(parse(text));
      expect(out).not.toContain(SECRET);
      expect(out).not.toContain(FRAGMENT);
    }
  });

  it('the disabled reason of a provider with key material names the field only', () => {
    const r = parse(file(provider({ apiKey: SECRET })));
    expect(r.providers[0]!.disabled!.reason).toContain('apiKey');
    expect(r.providers[0]!.disabled!.reason).not.toContain(SECRET);
  });
});

describe('no key or header value in what the request builder reports', () => {
  it('omitted headers name the header and the variable, never a value', () => {
    const built = buildRequestHeaders({
      entry: { protocol: 'openai-chat', headers: { 'X-A': '${X_KEY}', 'X-B': '${NOT_LISTED}', 'X-C': `${SECRET}\${X_KEY}` } },
      kind: 'generic',
      envKey: ['X_KEY'],
      approve: () => true,
      key: `${SECRET}\r\nX-Evil: 1`,
      env: { X_KEY: '', NOT_LISTED: SECRET },
    });
    expect(JSON.stringify(built.omitted)).not.toContain(SECRET);
    expect(JSON.stringify(built.omitted)).not.toContain(FRAGMENT);
    expect(built.omitted.map((o) => o.reason).sort()).toEqual(['invalid-value', 'not-allowed', 'unset', 'unset']);
  });

  it('an environment value with a line break is dropped, not echoed', () => {
    const built = buildRequestHeaders({ entry: { protocol: 'openai-chat', headers: { 'X-A': '${X_KEY}' } }, kind: 'generic', envKey: ['X_KEY'], approve: () => true, env: { X_KEY: `${SECRET}\r\nX-Evil: 1` } });
    expect(JSON.stringify(built)).not.toContain(SECRET);
  });
});

describe('no value in a self-correction notice', () => {
  it('the notice is built from the kind of correction, not from the error text', () => {
    const corrections = correctionsFor(`Unsupported parameter: 'temperature' (key ${SECRET}) is not supported`, { status: 400, protocol: 'openai-chat', carriesTools: false, streaming: false });
    expect(corrections).toHaveLength(1);
    expect(JSON.stringify(corrections.map(learnedNotice))).not.toContain(SECRET);
  });
});
