/**
 * The names of headers a file may not set (SCHEMA 4.5; `content-type` joined `host`, `content-length`, `transfer-encoding` and `connection` in step 3.5a).
 *
 * The client puts `Content-Type: application/json` on every request itself. A file that also said `content-type` would give the request two keys that differ only
 * in the case of the name, and `fetch` folds those into "application/json, text/plain": the server would read a content type nobody wrote.
 */
import { describe, expect, it } from 'vitest';
import { FORBIDDEN_HEADER_NAMES, buildRequestHeaders, parse } from './index';
import { isForbiddenHeaderName } from './headers';

describe('forbidden header names', () => {
  it('are exactly these five, in lower case', () => {
    expect([...FORBIDDEN_HEADER_NAMES].sort()).toEqual(['connection', 'content-length', 'content-type', 'host', 'transfer-encoding']);
  });

  it.each(['content-type', 'Content-Type', 'CONTENT-TYPE', 'cOnTeNt-TyPe', 'host', 'Content-Length', 'Transfer-Encoding', 'CONNECTION'])('%s is forbidden', (name) => {
    expect(isForbiddenHeaderName(name)).toBe(true);
  });

  it.each(['content-type-x', 'x-content-type', 'content-types', 'content_type', 'content-language', 'content-encoding', 'content-disposition', 'accept', 'X-Title', 'ontent-type', 'content-type '])(
    '%j is not',
    (name) => {
      expect(isForbiddenHeaderName(name)).toBe(false);
    },
  );
});

const FILE = (extra: Record<string, unknown>, protocolHeaders?: Record<string, string>): string => JSON.stringify({
  schemaVersion: 1,
  providers: [{
    id: 'ct', name: 'CT',
    protocols: [
      { protocol: 'openai-chat', baseUrl: 'https://ct.example.test/v1', ...(protocolHeaders ? { headers: protocolHeaders } : {}) },
      { protocol: 'anthropic', baseUrl: 'https://ct.example.test' },
    ],
    ...extra,
  }],
});

describe('a file that sets content-type', () => {
  it.each(['content-type', 'Content-Type', 'CONTENT-TYPE'])('%s in the headers of a protocol entry: that entry is skipped with an error, the other entry stays', (name) => {
    const result = parse(FILE({}, { [name]: 'text/plain' }), { client: 'cli' });
    const loaded = result.providers[0]!;
    expect(loaded.disabled).toBeNull();
    expect(loaded.config!.protocols.map((p) => p.protocol)).toEqual(['anthropic']);
    const errors = result.diagnostics.filter((d) => d.level === 'error');
    expect(errors.map((d) => d.code)).toEqual(['invalid-header-name']);
    expect(errors[0].message).toContain('cannot be set from the file');
    // the value is never shown
    expect(JSON.stringify(result.diagnostics)).not.toContain('text/plain');
  });

  it('in request.headers: no header of the provider reaches any protocol', () => {
    const result = parse(FILE({ request: { headers: { 'Content-Type': 'text/plain' } } }), { client: 'cli' });
    const loaded = result.providers[0]!;
    expect(result.diagnostics.some((d) => d.level === 'error' && d.code === 'invalid-header-name')).toBe(true);
    expect(loaded.config?.request.headers ?? {}).toEqual({});
  });

  it('a header of the file other than the forbidden names is kept, and the request builder does not add a content type of its own (the caller does)', () => {
    const result = parse(FILE({}, { 'X-Title': 'Codeep' }), { client: 'cli' });
    expect(result.diagnostics.filter((d) => d.level === 'error')).toEqual([]);
    const entry = result.providers[0]!.config!.protocols[0];
    const built = buildRequestHeaders({ entry, kind: 'generic', envKey: [], env: {}, approve: () => false, key: 'k' });
    expect(Object.keys(built.headers).map((name) => name.toLowerCase()).sort()).toEqual(['authorization', 'x-title']);
  });
});
