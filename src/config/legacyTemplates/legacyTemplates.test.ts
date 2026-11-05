/**
 * The 24 legacy templates (step 3.2): they cannot drift from the generator, they load and validate through the real
 * loader without a warning, they respect the schema limits, and they carry no key, no referral and no line break in a
 * header. The same files are also checked against providers.schema.json itself by evidence/check_templates_schema.py
 * (Python jsonschema, the validator of examples/check_examples.py); `validateDocument` below is the strict reading
 * of that schema in code (SCHEMA 18.1), so a template that fails one fails the other.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { generateLegacyTemplates, LEGACY_PROVIDER_IDS } from './generate';
import { LEGACY_TEMPLATE_TEXTS } from './bundle';
import { getProvider } from '../providers';
import { loadProvidersFile, parse, validateDocument } from '../../providers';

const dirUrl = new URL('./', import.meta.url);
const dirPath = fileURLToPath(dirUrl);
const stored = (name: string): string => readFileSync(`${dirPath}${name}`, 'utf8');
const names = readdirSync(dirPath).filter((n) => n.endsWith('.json')).sort();

describe('the stored templates are what the generator writes', () => {
  const generated = generateLegacyTemplates();

  it('are exactly 24 files, one per legacy provider id (z.ai keeps its dot)', () => {
    expect(LEGACY_PROVIDER_IDS).toHaveLength(24);
    expect(names).toEqual(LEGACY_PROVIDER_IDS.map((id) => `${id}.json`).sort());
    expect(generated.files.map((f) => f.name).sort()).toEqual(names);
  });

  it('have exactly the bytes the generator returns (a template cannot be edited by hand or skip a change of the 3.14.0 catalogue)', () => {
    for (const file of generated.files) expect(stored(file.name), file.name).toBe(file.text);
  });

  it('are deterministic: a second run gives the same bytes in the same order', () => {
    const again = generateLegacyTemplates();
    expect(again.files.map((f) => [f.name, f.text])).toEqual(generated.files.map((f) => [f.name, f.text]));
  });

  it('end with exactly one newline and use two-space JSON', () => {
    for (const name of names) {
      const text = stored(name);
      expect(text.endsWith('\n') && !text.endsWith('\n\n'), name).toBe(true);
      expect(text, name).toBe(`${JSON.stringify(JSON.parse(text), null, 2)}\n`);
    }
  });

  it('report the sizes against the schema limits (200 families, 50 patterns per family, 1000 models) with room to spare', () => {
    for (const s of generated.stats) {
      expect(s.families, s.id).toBeLessThanOrEqual(200);
      expect(s.maxPatternsInFamily, s.id).toBeLessThanOrEqual(50);
      expect(s.models, s.id).toBeLessThanOrEqual(1000);
    }
    const open = generated.stats.find((s) => s.id === 'openrouter')!;
    const scope = generated.stats.find((s) => s.id === 'modelscope')!;
    expect(open.models).toBeGreaterThan(60);
    expect(scope.models).toBeGreaterThan(60);
  });

  it('name the approximation the schema cannot express (Opus 4.x two-digit minors) and nothing else', () => {
    expect(generated.approximations.map((a) => a.rule)).toEqual(['Opus 4.x effort control for a two-digit or longer numeric minor']);
  });
});

describe('bundle.ts carries the same bytes as the .json files (the compiled package has only bundle.ts)', () => {
  const generated = generateLegacyTemplates();

  it('is exactly what the generator writes', () => {
    expect(generated.bundle.name).toBe('bundle.ts');
    expect(stored('bundle.ts')).toBe(generated.bundle.text);
  });

  it('has one entry per template, in the generator order, and each text equals the file byte for byte', () => {
    expect(Object.keys(LEGACY_TEMPLATE_TEXTS)).toEqual(LEGACY_PROVIDER_IDS);
    for (const id of LEGACY_PROVIDER_IDS) expect(LEGACY_TEMPLATE_TEXTS[id], id).toBe(stored(`${id}.json`));
  });

  it('is frozen and imports nothing (it must load in a bare directory)', () => {
    expect(Object.isFrozen(LEGACY_TEMPLATE_TEXTS)).toBe(true);
    expect(/^\s*import\s/m.test(stored('bundle.ts'))).toBe(false);
    expect(/\brequire\(/.test(stored('bundle.ts'))).toBe(false);
  });
});

describe('every template loads and validates', () => {
  it.each(names)('%s: loader (cli and mac), strict schema reading and loadProvidersFile give no diagnostic', (name) => {
    const text = stored(name);
    for (const client of ['cli', 'mac'] as const) {
      const result = parse(text, { client });
      expect(result.fileValid, `${name} ${client}`).toBe(true);
      expect(result.readOnly).toBe(false);
      expect(result.diagnostics, `${name} ${client}`).toEqual([]);
      expect(result.providers).toHaveLength(1);
      expect(result.providers[0]!.disabled).toBeNull();
    }
    expect(validateDocument(JSON.parse(text))).toEqual({ valid: true, errors: [] });
    const viaFile = loadProvidersFile(`${dirPath}${name}`);
    if (viaFile.status !== 'loaded') throw new Error(`${name}: loadProvidersFile says ${viaFile.status}`);
    expect(viaFile.result.diagnostics, name).toEqual([]);
    expect(viaFile.result.providers[0]!.config!.id).toBe(name.replace(/\.json$/, ''));
  });

  it('keeps id, name, description, hint, addresses, flat fee and default model of the old catalogue', () => {
    for (const id of LEGACY_PROVIDER_IDS) {
      const old = getProvider(id)!;
      const p = parse(stored(`${id}.json`)).providers[0]!.config!;
      expect(p.name, id).toBe(old.name);
      expect(p.description, id).toBe(old.description);
      expect(p.hint, id).toBe(old.hint);
      expect(p.flatFee, id).toBe(old.flatFee === true);
      expect(p.defaultModel, id).toBe(old.defaultModel === '' ? undefined : old.defaultModel);
      expect(p.protocols.find((x) => x.protocol === 'openai-chat')?.baseUrl, id).toBe(old.protocols.openai?.baseUrl);
      expect(p.protocols.find((x) => x.protocol === 'anthropic')?.baseUrl, id).toBe(old.protocols.anthropic?.baseUrl);
      // the first protocol of the file is the old default (SCHEMA 19)
      expect(p.protocols[0]!.protocol, id).toBe(old.defaultProtocol === 'anthropic' ? 'anthropic' : 'openai-chat');
    }
  });
});

describe('what a template must not contain', () => {
  const all = names.map((n) => [n, stored(n)] as const);

  it('has no referral or tracking parameter anywhere, and keyUrl has no query (owner decision, SCHEMA 20 Q11)', () => {
    for (const [name, text] of all) {
      expect(/[?&](ic|code|ref|referral|aff|utm_\w+|source|invite)=/i.test(text), name).toBe(false);
      const url = (JSON.parse(text) as { providers: Array<{ keyUrl?: string }> }).providers[0]!.keyUrl;
      if (url !== undefined) expect(/[?#]/.test(url), `${name} ${url}`).toBe(false);
    }
    expect(JSON.parse(stored('z.ai.json')).providers[0].keyUrl).toBe('https://z.ai/subscribe');
    expect(JSON.parse(stored('minimax.json')).providers[0].keyUrl).toBe('https://platform.minimax.io/subscribe/coding-plan');
  });

  it('has no CR, LF or NUL in a string value, and no header value other than the two OpenRouter attribution headers', () => {
    for (const [name, text] of all) {
      const doc = JSON.parse(text) as { providers: Array<{ protocols: Array<{ headers?: Record<string, string> }> }> };
      const walk = (node: unknown): void => {
        if (typeof node === 'string') expect(/[\r\n\u0000]/.test(node), name).toBe(false);
        else if (Array.isArray(node)) node.forEach(walk);
        else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) (walk(k), walk(v));
      };
      walk(doc);
      for (const proto of doc.providers[0]!.protocols) {
        const headers = proto.headers ?? {};
        if (name === 'openrouter.json' && proto.headers) {
          expect(headers).toEqual({ 'HTTP-Referer': 'https://codeep.dev', 'X-Title': 'Codeep' });
        } else {
          expect(Object.keys(headers), name).toEqual([]);
        }
      }
    }
  });

  it('has no key, token or secret: no forbidden property and no secret-looking string', () => {
    const secret = /(sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{10,}|ghp_[A-Za-z0-9]{10,}|xai-[A-Za-z0-9]{10,}|Bearer\s+[A-Za-z0-9._-]{12,}|-----BEGIN|[A-Fa-f0-9]{40,})/;
    for (const [name, text] of all) {
      expect(secret.test(text), name).toBe(false);
      const p = (JSON.parse(text) as { providers: Array<Record<string, unknown> & { protocols: Array<Record<string, unknown>> }> }).providers[0]!;
      for (const bad of ['apiKey', 'key', 'token', 'secret']) {
        expect(bad in p, `${name} ${bad}`).toBe(false);
        for (const proto of p.protocols) expect(bad in proto, `${name} protocol ${bad}`).toBe(false);
      }
      // the only environment names are the legacy ones (names, not values)
      const env = p.envKey;
      for (const e of Array.isArray(env) ? env : env === undefined ? [] : [env]) expect(String(e)).toMatch(/^[A-Z_][A-Z0-9_]*$/);
    }
  });

  it('keeps ollama and custom without models, rules and families (SCHEMA 21 #12), and with the right auth', () => {
    for (const id of ['ollama', 'custom']) {
      const p = parse(stored(`${id}.json`)).providers[0]!.config!;
      expect(p.models.list, id).toEqual([]);
      expect(p.families, id).toEqual([]);
    }
    expect(parse(stored('ollama.json')).providers[0]!.config!.protocols[0]!.auth).toBe('none');
    expect(parse(stored('custom.json')).providers[0]!.config!.protocols[0]!.auth).toBe('bearer-optional');
  });
});

describe('the hand-carried fields are pinned', () => {
  // Written out here on purpose and not read from the generator: nothing in the 3.x code says these values (the generator
  // carries them by hand), and when the generator and the golden test are deleted in step 3.7 these 24 frozen files are
  // protected by this table. Sources: kind, models.endpoint and auth SCHEMA 3, 6 and 8.3; envKey config/index.ts and
  // SCHEMA 2; supports.images SCHEMA 20 Q14; preferredBy and the gemini entry SCHEMA 19; the OpenRouter headers api/index.ts.
  interface Pin {
    kind: string;
    env: string[];
    endpoint?: string;
    images?: true;
    protocols: Array<[string, string, string[]?]>;
  }
  const PINS: Record<string, Pin> = {
    anthropic: { kind: 'generic', env: ['ANTHROPIC_API_KEY'], images: true, protocols: [['anthropic', 'x-api-key']] },
    custom: { kind: 'generic', env: [], endpoint: '/models', protocols: [['openai-chat', 'bearer-optional']] },
    deepseek: { kind: 'generic', env: ['DEEPSEEK_API_KEY'], protocols: [['openai-chat', 'bearer'], ['anthropic', 'x-api-key']] },
    google: { kind: 'google', env: ['GOOGLE_API_KEY'], images: true, protocols: [['openai-chat', 'bearer'], ['gemini', 'x-goog-api-key', ['mac']]] },
    grok: { kind: 'generic', env: ['XAI_API_KEY'], protocols: [['openai-chat', 'bearer']] },
    'kimi-api': { kind: 'generic', env: ['MOONSHOT_API_KEY'], protocols: [['openai-chat', 'bearer']] },
    'kimi-cn': { kind: 'generic', env: ['MOONSHOT_CN_API_KEY'], protocols: [['openai-chat', 'bearer']] },
    kimi: { kind: 'generic', env: ['KIMI_CODE_API_KEY'], protocols: [['openai-chat', 'bearer']] },
    'minimax-api': { kind: 'generic', env: ['MINIMAX_API_KEY'], protocols: [['openai-chat', 'bearer']] },
    'minimax-cn': { kind: 'generic', env: ['MINIMAX_CN_API_KEY'], protocols: [['anthropic', 'x-api-key'], ['openai-chat', 'bearer', ['mac']]] },
    minimax: { kind: 'generic', env: ['MINIMAX_API_KEY'], protocols: [['anthropic', 'x-api-key'], ['openai-chat', 'bearer', ['mac']]] },
    modelscope: { kind: 'generic', env: ['MODELSCOPE_API_KEY'], endpoint: '/models', protocols: [['openai-chat', 'bearer']] },
    ollama: { kind: 'ollama', env: [], endpoint: '/api/tags', protocols: [['openai-chat', 'none']] },
    openai: { kind: 'generic', env: ['OPENAI_API_KEY'], images: true, protocols: [['openai-chat', 'bearer'], ['openai-responses', 'bearer']] },
    openrouter: { kind: 'openrouter', env: ['OPENROUTER_API_KEY'], endpoint: '/models', images: true, protocols: [['openai-chat', 'bearer']] },
    'qwen-api': { kind: 'generic', env: ['DASHSCOPE_API_KEY'], protocols: [['openai-chat', 'bearer']] },
    'qwen-cn-api': { kind: 'generic', env: ['DASHSCOPE_CN_API_KEY'], protocols: [['openai-chat', 'bearer']] },
    'qwen-cn': { kind: 'generic', env: ['BAILIAN_CODING_PLAN_CN_API_KEY'], protocols: [['openai-chat', 'bearer']] },
    'qwen-token-plan': { kind: 'generic', env: ['BAILIAN_TOKEN_PLAN_API_KEY'], protocols: [['openai-chat', 'bearer']] },
    qwen: { kind: 'generic', env: ['BAILIAN_CODING_PLAN_API_KEY'], protocols: [['openai-chat', 'bearer']] },
    'z.ai-api': { kind: 'generic', env: ['ZAI_API_KEY'], protocols: [['openai-chat', 'bearer']] },
    'z.ai-cn-api': { kind: 'generic', env: ['ZAI_CN_API_KEY'], protocols: [['openai-chat', 'bearer']] },
    'z.ai-cn': { kind: 'generic', env: ['ZAI_CN_API_KEY'], protocols: [['openai-chat', 'bearer'], ['anthropic', 'bearer', ['mac']]] },
    'z.ai': { kind: 'generic', env: ['ZAI_API_KEY', 'ZHIPUAI_API_KEY'], protocols: [['openai-chat', 'bearer'], ['anthropic', 'bearer', ['mac']]] },
  };
  const OPENROUTER_HEADERS = { 'HTTP-Referer': 'https://codeep.dev', 'X-Title': 'Codeep' };

  it('names exactly the 24 legacy providers', () => {
    expect(Object.keys(PINS).sort()).toEqual([...LEGACY_PROVIDER_IDS].sort());
  });

  it.each(Object.keys(PINS))('%s: kind, key names, model-list endpoint, image support, protocols (order, auth, Mac preference) and headers', (id) => {
    const pin = PINS[id]!;
    const p = JSON.parse(stored(`${id}.json`)).providers[0] as {
      kind: string;
      envKey?: string | string[];
      models?: { endpoint?: string | null };
      families: Array<{ supports?: { images?: boolean } }>;
      protocols: Array<{ protocol: string; auth: string; preferredBy?: string[]; headers?: Record<string, string> }>;
    };
    expect(p.kind).toBe(pin.kind);
    expect(p.envKey === undefined ? [] : Array.isArray(p.envKey) ? p.envKey : [p.envKey]).toEqual(pin.env);
    expect(p.models?.endpoint ?? undefined).toBe(pin.endpoint);
    expect(p.families.some((f) => f.supports?.images === true)).toBe(pin.images === true);
    expect(p.protocols.map((x) => (x.preferredBy ? [x.protocol, x.auth, x.preferredBy] : [x.protocol, x.auth]))).toEqual(pin.protocols);
    p.protocols.forEach((x, i) => {
      expect(x.headers, `protocol ${i}`).toEqual(id === 'openrouter' && i === 0 ? OPENROUTER_HEADERS : undefined);
    });
  });
});
