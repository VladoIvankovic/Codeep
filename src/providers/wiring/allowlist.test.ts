/**
 * Negative controls for allowlist.ts (review of step 3.3a, T-1). The corpus holds no difference that a WIDER allowance would
 * newly accept, so widening one (drop `old > cap`, let a non-Anthropic provider have 128000, let an agent turn be capped)
 * survived every other test. These synthetic differences must NOT be explained.
 */
import { describe, expect, it } from 'vitest';
import { ALLOWANCES, classify, isToolsOnChatModel, MODEL_CAP, PROVIDER_CAPS } from './allowlist';
import type { FieldDifference } from './corpus';

const diff = (path: string, provider: string, model: string, field: string, old: number, now: number): FieldDifference => ({
  key: 'k', spec: { path, provider, model, tier: 'auto', tools: 0, maxTokens: 1, temperature: 0.7, variant: '' } as never, field, old: String(old), new: String(now),
});
const raw = (path: string, provider: string, model: string, variant: string, field: string, old: string, now: string): FieldDifference => ({
  key: 'k', spec: { path, provider, model, tier: 'auto', tools: 1, maxTokens: 1, temperature: 0.7, variant } as never, field, old, new: now,
});
describe('the allowances stay narrow (negative controls)', () => {
  it('#7 explains a cut to the provider cap, never a rise to it, never on an agent turn', () => {
    const cap = PROVIDER_CAPS['z.ai'];
    expect(classify(diff('chat-openai', 'z.ai', 'glm-5.3', 'r[0].body.max_tokens', cap + 1, cap))).toBe('7-cap-on-plain-chat');
    expect(classify(diff('chat-openai', 'z.ai', 'glm-5.3', 'r[0].body.max_tokens', cap - 1, cap))).toBeNull();
    expect(classify(diff('agent-openai', 'z.ai', 'glm-5.3', 'r[0].body.max_tokens', cap + 1, cap))).toBeNull();
    expect(classify(diff('chat-openai', 'z.ai', 'glm-5.3', 'r[0].body.max_tokens', cap + 1, cap - 1))).toBeNull();
  });
  it('#2 explains a cut to 128000 on the three ids of anthropic only', () => {
    expect(classify(diff('chat-anthropic', 'anthropic', 'claude-opus-5-5', 'r[0].body.max_tokens', MODEL_CAP + 1, MODEL_CAP))).toBe('2-model-cap-128000');
    expect(classify(diff('chat-anthropic', 'openrouter', 'claude-opus-5-5', 'r[0].body.max_tokens', MODEL_CAP + 1, MODEL_CAP))).toBeNull();
    expect(classify(diff('chat-anthropic', 'anthropic', 'claude-sonnet-4-6', 'r[0].body.max_tokens', MODEL_CAP + 1, MODEL_CAP))).toBeNull();
    expect(classify(diff('chat-anthropic', 'anthropic', 'claude-opus-5-5', 'r[0].body.max_tokens', MODEL_CAP - 1, MODEL_CAP))).toBeNull();
  });
});

// Step 3.3d, W4: the #5 entry (Astra and 6.1 Sol on Chat Completions), with the controls written WITH it
describe('#5 explains a tools request that became the text-tool request, for Astra and 6.1 Sol on Chat Completions only', () => {
  const ok = (model: string, variant: string, field: string, old: string, now: string, path = 'agent-openai', provider = 'openai') =>
    classify(raw(path, provider, model, variant, field, old, now));
  const FIELDS: Array<[string, string, string]> = [
    ['r[0].body.messages[0].content', '"SYS"', '"SYS\\n\\nTOOLS"'],
    ['r[0].body.tool_choice', '"auto"', '<absent>'],
    ['r[0].body.tools[0].function.name', '"tool_a"', '<absent>'],
    ['r[0].body.tools[0].function.description', '"d"', '<absent>'],
    ['r[0].body.tools[0].function.parameters.type', '"object"', '<absent>'],
    ['r[0].body.tools[0].type', '"function"', '<absent>'],
    ['r[0].body.tools', '[]', '<absent>'],
  ];

  it('accepts exactly the fields of the real difference, for the two raw ids under the variants that put them on chat, and for the canonical ids on the default', () => {
    for (const [field, old, now] of FIELDS) {
      for (const [model, variant] of [['gpt-6-astra', 'proxy'], ['gpt-6-astra', 'wire:chat'], ['gpt-6.1-sol', 'proxy'], ['gpt-6.1-sol', 'wire:chat'], ['gpt-6-1-sol', ''], ['gpt-6-1-sol--v2', '']]) {
        expect(ok(model, variant, field, old, now), `${model} ${variant} ${field}`).toBe('5-tools-on-chat');
      }
    }
  });
  it('does not touch Responses: a raw id on the default switch (Responses) is not excused, nor is any other variant', () => {
    for (const [field, old, now] of FIELDS) {
      for (const variant of ['', 'stream', 'wire:responses', 'xai', 'native']) {
        expect(ok('gpt-6-astra', variant, field, old, now), `${variant} ${field}`).toBeNull();
        expect(ok('gpt-6.1-sol', variant, field, old, now), `${variant} ${field}`).toBeNull();
      }
    }
  });
  it('is about direct OpenAI and the agent path only: another provider (OpenRouter has the ids too), a plain chat and a fallback are not excused', () => {
    const [field, old, now] = FIELDS[1];
    expect(ok('gpt-6-astra', 'proxy', field, old, now, 'agent-openai', 'openrouter')).toBeNull();
    expect(ok('openai/gpt-6.1-sol', 'proxy', field, old, now, 'agent-openai', 'openrouter')).toBeNull();
    expect(ok('gpt-6-astra', 'proxy', field, old, now, 'chat-openai')).toBeNull();
    expect(ok('gpt-6-astra', 'proxy', field, old, now, 'fallback-openai')).toBeNull();
    expect(ok('gpt-6-astra', 'proxy', field, old, now, 'agent-anthropic')).toBeNull();
  });
  it('is about the two model families only: Sol, Luna, 5.6 and unknown ids are not excused', () => {
    const [field, old, now] = FIELDS[1];
    for (const model of ['gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-4.1', 'gpt-6', 'gpt-6-solar', 'gpt-6-astronaut', 'zzz']) {
      expect(ok(model, 'proxy', field, old, now), model).toBeNull();
    }
    expect(isToolsOnChatModel('GPT-6-ASTRA-2026-09-01')).toBe(true);
    expect(isToolsOnChatModel('openai/gpt-6.1-sol')).toBe(true);
    expect(isToolsOnChatModel('gpt-6-astra2')).toBe(false);
  });
  it('wants the values of the real difference: the system text, the tool choice and a vanished field, nothing else', () => {
    expect(ok('gpt-6-astra', 'proxy', 'r[0].body.messages[0].content', '"SYS"', '"something else"')).toBeNull();
    expect(ok('gpt-6-astra', 'proxy', 'r[0].body.messages[0].content', '"other"', '"SYS\\n\\nTOOLS"')).toBeNull();
    expect(ok('gpt-6-astra', 'proxy', 'r[0].body.tool_choice', '"auto"', '"none"')).toBeNull();
    expect(ok('gpt-6-astra', 'proxy', 'r[0].body.tool_choice', '"none"', '<absent>')).toBeNull();
    expect(ok('gpt-6-astra', 'proxy', 'r[0].body.tools', '[1]', '<absent>')).toBeNull();
    expect(ok('gpt-6-astra', 'proxy', 'r[0].body.tools[0].function.name', '"tool_a"', '"tool_b"')).toBeNull();
    expect(ok('gpt-6-astra', 'proxy', 'r[0].body.tools[0].function.name', '<absent>', '"tool_a"')).toBeNull(); // tools APPEARING is not #5
  });
  it('does not excuse a field of any other part of the request: the token field, the reasoning field, the temperature, the URL, the Responses tool shape', () => {
    for (const field of ['r[0].body.max_completion_tokens', 'r[0].body.reasoning_effort', 'r[0].body.temperature', 'r[0].url', 'r[0].body.stream', 'r[0].body.tools[0].name', 'r[0].body.tools[0].strict', 'r[0].body.input[0].content', 'r[0].body.instructions', 'r[0].body.parallel_tool_calls']) {
      expect(ok('gpt-6-astra', 'proxy', field, '"x"', '<absent>'), field).toBeNull();
    }
  });
  it('is one entry among fourteen (step 3.5a added the identity name, step 3.6b the six of #8), each difference has at most one explanation', () => {
    expect(ALLOWANCES.map((a) => a.id)).toEqual([
      '8-default-temperature', '8-default-temperature-responses', '8-default-temperature-native', '8-planner-temperature', '8-clamp-anthropic', '8-planner-completion-tokens',
      'N6-identity-name', '6-native-system', '7-cap-on-plain-chat', '2-model-cap-128000', '5-tools-on-chat', '12-no-stand-in-key', '4-zai-anthropic-bearer', '18-openrouter-attribution',
    ]);
  });
});

// Step 3.3e: the three entries about the headers (#12, #4, #18 proposed), with the controls written WITH them. A difference is accepted only when the
// HEADERS of the whole case became exactly what the entry says, so each control is a case that is nearly right.
describe('the header entries state what the whole case becomes (negative controls)', () => {
  type Headers = Record<string, string>;
  const KEY = '<KEY>';
  const shape = (...requests: Headers[]) => ({ r: requests.map((headers) => ({ via: 'fetch', method: 'POST', url: 'https://x.test/v1/chat/completions', headers, body: { model: 'm' } })), t: [30000], x: 'ok' });
  const hdr = (path: string, provider: string, before: Headers[], after: Headers[], field = 'r[0].headers.authorization'): FieldDifference => ({
    key: 'k', spec: { path, provider, model: 'm', tier: 'auto', tools: 0, maxTokens: 1, temperature: 0.7, variant: '' } as never, field, old: '"x"', new: '<absent>',
    oldShape: shape(...before), newShape: shape(...after),
  });
  const JSON_CT = { 'content-type': 'application/json' };
  const BRAND = { 'http-referer': 'https://codeep.dev', 'x-title': 'Codeep' };

  it('#12 explains the Authorization header of Ollama going away, on every request of the case, and nothing else', () => {
    const ok = (path: string) => classify(hdr(path, 'ollama', [{ ...JSON_CT, authorization: 'Bearer ollama' }], [JSON_CT]));
    for (const path of ['chat-openai', 'agent-openai', 'fallback-openai', 'planner-openai', 'validate']) expect(ok(path), path).toBe('12-no-stand-in-key');
    expect(classify(hdr('agent-openai', 'ollama', [{ ...JSON_CT, authorization: 'Bearer ollama' }, { ...JSON_CT, authorization: 'Bearer ollama' }], [JSON_CT, JSON_CT]))).toBe('12-no-stand-in-key');
    // only one of two requests lost it
    expect(classify(hdr('agent-openai', 'ollama', [{ ...JSON_CT, authorization: 'Bearer ollama' }, { ...JSON_CT, authorization: 'Bearer ollama' }], [JSON_CT, { ...JSON_CT, authorization: 'Bearer ollama' }]))).toBeNull();
    // another header went with it, or one was added
    expect(classify(hdr('chat-openai', 'ollama', [{ ...JSON_CT, authorization: 'Bearer ollama' }], [{}]))).toBeNull();
    expect(classify(hdr('chat-openai', 'ollama', [{ ...JSON_CT, authorization: 'Bearer ollama' }], [{ ...JSON_CT, 'x-api-key': KEY }]))).toBeNull();
    // any other provider, and the Anthropic paths (Ollama has none)
    for (const provider of ['custom', 'z.ai', 'openai', 'no-such-provider']) expect(classify(hdr('chat-openai', provider, [{ ...JSON_CT, authorization: 'Bearer ollama' }], [JSON_CT])), provider).toBeNull();
    expect(classify(hdr('chat-anthropic', 'ollama', [{ ...JSON_CT, authorization: 'Bearer ollama' }], [JSON_CT]))).toBeNull();
    // a request that never had the header is not a difference this entry knows
    expect(classify(hdr('chat-openai', 'ollama', [JSON_CT], [JSON_CT]))).toBeNull();
    // only header fields, not a body field
    expect(classify({ ...hdr('chat-openai', 'ollama', [{ ...JSON_CT, authorization: 'Bearer ollama' }], [JSON_CT]), field: 'r[0].body.model' })).toBeNull();
    // no whole case at all: a synthetic field difference alone explains nothing
    expect(classify({ ...hdr('chat-openai', 'ollama', [], []), oldShape: undefined, newShape: undefined })).toBeNull();
  });

  it('#4 explains x-api-key becoming Authorization: Bearer with the same key, for z.ai and z.ai-cn on the Anthropic paths only', () => {
    const before = { ...JSON_CT, 'anthropic-version': '2023-06-01', 'x-api-key': KEY };
    const after = { ...JSON_CT, 'anthropic-version': '2023-06-01', authorization: `Bearer ${KEY}` };
    for (const provider of ['z.ai', 'z.ai-cn']) {
      for (const path of ['chat-anthropic', 'agent-anthropic', 'fallback-anthropic', 'planner-anthropic']) expect(classify(hdr(path, provider, [before], [after], 'r[0].headers.x-api-key')), `${provider} ${path}`).toBe('4-zai-anthropic-bearer');
    }
    // the providers that must KEEP x-api-key, and the OpenAI paths of Z.AI
    for (const provider of ['minimax', 'minimax-cn', 'deepseek', 'anthropic', 'openai', 'no-such-provider']) expect(classify(hdr('chat-anthropic', provider, [before], [after], 'r[0].headers.x-api-key')), provider).toBeNull();
    expect(classify(hdr('chat-openai', 'z.ai', [before], [after], 'r[0].headers.x-api-key'))).toBeNull();
    expect(classify(hdr('validate', 'z.ai', [before], [after], 'r[0].headers.x-api-key'))).toBeNull();
    // both auth headers at once, the key changed, the bearer without a key, the wrong scheme
    expect(classify(hdr('chat-anthropic', 'z.ai', [before], [{ ...after, 'x-api-key': KEY }], 'r[0].headers.x-api-key'))).toBeNull();
    expect(classify(hdr('chat-anthropic', 'z.ai', [before], [{ ...after, authorization: 'Bearer other' }], 'r[0].headers.x-api-key'))).toBeNull();
    expect(classify(hdr('chat-anthropic', 'z.ai', [before], [{ ...after, authorization: KEY }], 'r[0].headers.x-api-key'))).toBeNull();
    expect(classify(hdr('chat-anthropic', 'z.ai', [before], [{ ...JSON_CT, authorization: `Bearer ${KEY}` }], 'r[0].headers.x-api-key'))).toBeNull(); // anthropic-version dropped
    // one of two requests moved only
    expect(classify(hdr('agent-anthropic', 'z.ai', [before, before], [after, before], 'r[0].headers.x-api-key'))).toBeNull();
  });

  it('#18 explains the two attribution headers appearing on the requests of OpenRouter that had none, with exactly these values', () => {
    const plain = { ...JSON_CT, authorization: `Bearer ${KEY}` };
    const branded = { ...plain, ...BRAND };
    for (const path of ['planner-openai', 'fallback-openai', 'agent-openai', 'validate']) expect(classify(hdr(path, 'openrouter', [plain], [branded], 'r[0].headers.http-referer')), path).toBe('18-openrouter-attribution');
    // the second request of an agent turn (the text-tool fallback after a refused tools request) gains them, the first has them already
    expect(classify(hdr('agent-openai', 'openrouter', [branded, plain], [branded, branded], 'r[1].headers.http-referer'))).toBe('18-openrouter-attribution');
    // not another provider, not one header, not other values, not renamed
    for (const provider of ['z.ai', 'openai', 'ollama', 'custom', 'no-such-provider']) expect(classify(hdr('planner-openai', provider, [plain], [branded], 'r[0].headers.http-referer')), provider).toBeNull();
    expect(classify(hdr('planner-openai', 'openrouter', [plain], [{ ...plain, 'x-title': 'Codeep' }], 'r[0].headers.x-title'))).toBeNull();
    expect(classify(hdr('planner-openai', 'openrouter', [plain], [{ ...plain, ...BRAND, 'x-title': 'Other' }], 'r[0].headers.x-title'))).toBeNull();
    expect(classify(hdr('planner-openai', 'openrouter', [plain], [{ ...plain, ...BRAND, 'x-extra': '1' }], 'r[0].headers.x-extra'))).toBeNull();
    // chat() already sends them: the entry does not excuse a change to a request that had them
    expect(classify(hdr('chat-openai', 'openrouter', [branded], [{ ...branded, 'http-referer': 'https://other.test' }], 'r[0].headers.http-referer'))).toBeNull();
    // the Anthropic paths do not exist for OpenRouter
    expect(classify(hdr('chat-anthropic', 'openrouter', [plain], [branded], 'r[0].headers.http-referer'))).toBeNull();
  });
});

// Step 3.3f: #6, the native system field of a plain chat() on the Anthropic protocol, with the controls written WITH it. The entry states what `messages` and `system`
// of every request of the case become, so each control is a case that is nearly right.
describe('#6 explains the made-up turns turning into a cached system field, for the five providers and for a plain chat() only (negative controls)', () => {
  const PROMPT = '<708:da428460>';
  const fake = [{ content: PROMPT, role: 'user' }, { content: 'Understood.', role: 'assistant' }, { content: 'hello', role: 'user' }];
  const system = [{ cache_control: { type: 'ephemeral' }, text: PROMPT, type: 'text' }];
  const shape = (body: Record<string, unknown>[]) => ({ r: body.map((b) => ({ body: b, headers: {}, method: 'POST', url: 'https://x.test/v1/messages', via: 'fetch' })), t: [60000], x: 'ok' });
  const nativeBody = { max_tokens: 1, messages: [{ content: 'hello', role: 'user' }], model: 'm', stream: false, system };
  const diff6 = (provider: string, path: string, oldBodies: Record<string, unknown>[], newBodies: Record<string, unknown>[], field = 'r[0].body.messages[0].content'): FieldDifference => ({
    key: 'k', spec: { path, provider, model: 'm', tier: 'auto', tools: 0, maxTokens: 1, temperature: 0.7, variant: '' } as never, field, old: 'x', new: 'y',
    oldShape: shape(oldBodies), newShape: shape(newBodies),
  });
  const oldBody = { max_tokens: 1, messages: fake, model: 'm', stream: false };

  it('accepts the real shape for each of the five, on every field it changes', () => {
    for (const provider of ['deepseek', 'minimax', 'minimax-cn', 'z.ai', 'z.ai-cn']) {
      for (const field of ['r[0].body.messages[0].content', 'r[0].body.messages[1].role', 'r[0].body.messages[2]', 'r[0].body.system', 'r[0].body.system[0].text', 'r[0].body.system[0].cache_control.type']) {
        expect(classify(diff6(provider, 'chat-anthropic', [oldBody], [nativeBody], field)), `${provider} ${field}`).toBe('6-native-system');
      }
    }
  });

  it('does not accept another provider (anthropic had the field already; the others have no Anthropic protocol), another path, or another field', () => {
    for (const provider of ['anthropic', 'openai', 'google', 'openrouter', 'ollama', 'no-such-provider', 'constructor']) expect(classify(diff6(provider, 'chat-anthropic', [oldBody], [nativeBody])), provider).toBeNull();
    // the agent turn, the text-tool turn and the planner already sent the field: a difference there is a bug
    for (const path of ['agent-anthropic', 'fallback-anthropic', 'planner-anthropic', 'chat-openai', 'validate']) expect(classify(diff6('deepseek', path, [oldBody], [nativeBody])), path).toBeNull();
    expect(classify(diff6('deepseek', 'chat-anthropic', [oldBody], [nativeBody], 'r[0].body.max_tokens'))).toBeNull();
    expect(classify(diff6('deepseek', 'chat-anthropic', [oldBody], [nativeBody], 'r[0].headers.x-api-key'))).toBeNull();
  });

  it('does not accept the right change plus one more, or a wrong value', () => {
    const wrong = (patch: Record<string, unknown>) => classify(diff6('deepseek', 'chat-anthropic', [oldBody], [{ ...nativeBody, ...patch }]));
    expect(wrong({})).toBe('6-native-system');
    // the made-up turns kept, a second block, no cache marker, two markers, another text, the message changed, a message lost
    expect(wrong({ messages: fake })).toBeNull();
    expect(wrong({ system: [...system, { text: 'S', type: 'text' }] })).toBeNull();
    expect(wrong({ system: [{ text: PROMPT, type: 'text' }] })).toBeNull();
    expect(wrong({ system: [{ cache_control: { type: 'ephemeral' }, text: PROMPT, type: 'text', extra: 1 }] })).toBeNull();
    expect(wrong({ system: [{ cache_control: { type: 'ephemeral' }, text: 'other', type: 'text' }] })).toBeNull();
    expect(wrong({ system: [{ cache_control: { type: 'ephemeral' }, text: PROMPT, type: 'text' }, { cache_control: { type: 'ephemeral' }, text: PROMPT, type: 'text' }] })).toBeNull();
    expect(wrong({ messages: [{ content: 'other', role: 'user' }] })).toBeNull();
    expect(wrong({ messages: [] })).toBeNull();
    expect(wrong({ messages: [{ content: 'hello', role: 'user' }, { content: 'hello', role: 'user' }] })).toBeNull();
  });

  it('does not accept an old case that did not have the made-up turns, or already had a system field', () => {
    expect(classify(diff6('deepseek', 'chat-anthropic', [nativeBody], [nativeBody]))).toBeNull();
    expect(classify(diff6('deepseek', 'chat-anthropic', [{ ...oldBody, system }], [nativeBody]))).toBeNull();
    expect(classify(diff6('deepseek', 'chat-anthropic', [{ ...oldBody, messages: [{ content: PROMPT, role: 'assistant' }, ...fake.slice(1)] }], [nativeBody]))).toBeNull();
    expect(classify(diff6('deepseek', 'chat-anthropic', [{ ...oldBody, messages: [fake[0], { content: 'OK', role: 'assistant' }, fake[2]] }], [nativeBody]))).toBeNull();
  });

  it('with two requests (a retry) both must have moved', () => {
    expect(classify(diff6('deepseek', 'chat-anthropic', [oldBody, oldBody], [nativeBody, nativeBody]))).toBe('6-native-system');
    expect(classify(diff6('deepseek', 'chat-anthropic', [oldBody, oldBody], [nativeBody, oldBody]))).toBeNull();
  });
});

// Step 3.6b: the six entries of SCHEMA 21 #8, with the controls written WITH them. Each accepts one field kind with one old and one new value, in the same
// request of a case of the right path, provider and variant; each control below is nearly right.
describe('#8: the temperature only when the user set one (step 3.6b, negative controls)', () => {
  type Body = Record<string, unknown>;
  const shapeOf = (url: string, body: Body, headers: Record<string, string> = {}) => ({ r: [{ via: 'fetch', method: 'POST', url, headers, body }], t: [30000], x: 'ok' });
  const COMPLETIONS = 'https://x.test/v1/chat/completions';
  const MESSAGES = 'https://x.test/v1/messages';
  const RESPONSES = 'https://x.test/v1/responses';
  const NATIVE = 'http://localhost:11434/api/chat';
  interface Cell { path?: string; provider?: string; variant?: string; temperature?: number; field?: string; old?: string; now?: string; url?: string; nowUrl?: string; before?: Body; after?: Body; headersBefore?: Record<string, string>; headersAfter?: Record<string, string> }
  const d = (c: Cell): FieldDifference => ({
    key: 'k',
    spec: { path: c.path ?? 'chat-openai', provider: c.provider ?? 'z.ai', model: 'm', tier: 'auto', tools: 0, maxTokens: 1, temperature: c.temperature ?? 0.7, variant: c.variant ?? '' } as never,
    field: c.field ?? 'r[0].body.temperature', old: c.old ?? '0.7', new: c.now ?? '<absent>',
    oldShape: shapeOf(c.url ?? COMPLETIONS, c.before ?? { model: 'm', temperature: 0.7 }, c.headersBefore),
    newShape: shapeOf(c.nowUrl ?? c.url ?? COMPLETIONS, c.after ?? { model: 'm' }, c.headersAfter),
  });

  it('8-default-temperature: 0.7 gone from chat(), the agent turn and the text-tool turn of a case recorded with the 3.x default, on both protocols', () => {
    for (const path of ['chat-openai', 'agent-openai', 'fallback-openai']) expect(classify(d({ path })), path).toBe('8-default-temperature');
    for (const path of ['chat-anthropic', 'agent-anthropic', 'fallback-anthropic']) expect(classify(d({ path, url: MESSAGES })), path).toBe('8-default-temperature');
  });
  it('8-default-temperature: not a user value, not another value, not a temperature that appears, not the planner, not another request or field', () => {
    expect(classify(d({ temperature: 1.5 }))).toBeNull(); // the case is a user's 1.5, not the 3.x default
    expect(classify(d({ old: '0.5' }))).toBeNull();
    expect(classify(d({ now: '0.5' }))).toBeNull();
    expect(classify(d({ old: '<absent>', now: '0.7', before: { model: 'm' }, after: { model: 'm', temperature: 0.7 } }))).toBeNull();
    expect(classify(d({ path: 'planner-openai' }))).toBeNull();
    expect(classify(d({ path: 'validate' }))).toBeNull();
    expect(classify(d({ path: 'thinking' }))).toBeNull();
    expect(classify(d({ nowUrl: 'https://x.test/v1/other' }))).toBeNull(); // another request at the same index
    expect(classify(d({ url: 'https://x.test/v1/models' }))).toBeNull();
    expect(classify(d({ field: 'r[1].body.temperature' }))).toBeNull(); // no such request
    for (const field of ['r[0].body.top_p', 'r[0].body.top_k', 'r[0].body.options.temperature', 'r[0].body.temperature.x', 'r[0].body.max_tokens']) expect(classify(d({ field })), field).toBeNull();
  });
  it('8-default-temperature-responses: only the agent turn of grok in the xAI variant on /responses, and the chat entry never takes a /responses request', () => {
    const ok = { path: 'agent-openai', provider: 'grok', variant: 'xai', url: RESPONSES };
    expect(classify(d(ok))).toBe('8-default-temperature-responses');
    expect(classify(d({ ...ok, provider: 'openai' }))).toBeNull();
    expect(classify(d({ ...ok, variant: '' }))).toBeNull();
    expect(classify(d({ ...ok, variant: 'xai-forced' }))).toBeNull();
    expect(classify(d({ ...ok, path: 'chat-openai' }))).toBeNull();
    expect(classify(d({ ...ok, temperature: 1.5 }))).toBeNull();
    expect(classify(d({ ...ok, url: COMPLETIONS }))).toBe('8-default-temperature'); // the xai variant on Chat Completions (a model without Responses) is the other entry's
    expect(classify(d({ path: 'agent-openai', url: RESPONSES }))).toBeNull(); // /responses is never the chat entry's
  });
  it('8-default-temperature-native: options {temperature: 0.7} gone on Ollama\'s own API, with exactly those bytes of the body, and nothing else', () => {
    const base = { provider: 'ollama', variant: 'native', url: NATIVE, before: { model: 'm', stream: true, options: { temperature: 0.7 }, keep_alive: '30m' }, after: { model: 'm', stream: true, keep_alive: '30m' } };
    for (const path of ['chat-openai', 'agent-openai']) {
      expect(classify(d({ ...base, path, field: 'r[0].body.options.temperature' })), path).toBe('8-default-temperature-native');
      expect(classify(d({ ...base, path, field: 'r[0].headers.content-length', old: '"896"', now: '"866"' })), path).toBe('8-default-temperature-native');
    }
    const ok = { ...base, field: 'r[0].body.options.temperature' };
    expect(classify(d({ ...ok, field: 'r[0].headers.content-length', old: '"896"', now: '"865"' }))).toBeNull(); // one byte more went
    expect(classify(d({ ...ok, field: 'r[0].headers.content-length', old: '"896"', now: '"896"' }))).toBeNull();
    expect(classify(d({ ...ok, before: { model: 'm', options: { temperature: 0.7, num_ctx: 8 } }, after: { model: 'm', options: { num_ctx: 8 } } }))).toBeNull(); // options held more
    expect(classify(d({ ...ok, after: { model: 'm', options: {} } }))).toBeNull(); // options must be gone
    expect(classify(d({ ...ok, provider: 'custom' }))).toBeNull();
    expect(classify(d({ ...ok, variant: '' }))).toBeNull();
    expect(classify(d({ ...ok, temperature: 1.5 }))).toBeNull();
    expect(classify(d({ ...ok, path: 'fallback-openai' }))).toBeNull();
    expect(classify(d({ ...ok, url: COMPLETIONS }))).toBeNull();
    expect(classify(d({ ...ok, now: '0.5' }))).toBeNull();
  });
  it('8-planner-temperature: the planner\'s own 0.3 gone on its Chat Completions branch, nothing else', () => {
    const ok = { path: 'planner-openai', provider: 'deepseek', old: '0.3', before: { model: 'm', temperature: 0.3 } };
    expect(classify(d(ok))).toBe('8-planner-temperature');
    expect(classify(d({ ...ok, path: 'chat-openai' }))).toBeNull();
    expect(classify(d({ ...ok, path: 'planner-anthropic', url: MESSAGES }))).toBeNull();
    expect(classify(d({ ...ok, old: '0.7', before: { model: 'm', temperature: 0.7 } }))).toBeNull(); // the default was never the planner's
    expect(classify(d({ ...ok, now: '0.5' }))).toBeNull();
    expect(classify(d({ ...ok, url: MESSAGES }))).toBeNull();
    expect(classify(d({ ...ok, temperature: 1.5 }))).toBeNull();
  });
  it('8-clamp-anthropic: a user\'s 1.5 sent as 1 on the Anthropic protocol only', () => {
    const ok = { temperature: 1.5, old: '1.5', now: '1', url: MESSAGES, before: { model: 'm', temperature: 1.5 }, after: { model: 'm', temperature: 1 } };
    for (const path of ['chat-anthropic', 'agent-anthropic', 'fallback-anthropic']) expect(classify(d({ ...ok, path })), path).toBe('8-clamp-anthropic');
    const at = { ...ok, path: 'chat-anthropic' };
    expect(classify(d({ ...at, path: 'chat-openai', url: COMPLETIONS }))).toBeNull(); // 2.0 is the maximum there
    expect(classify(d({ ...at, path: 'planner-anthropic' }))).toBeNull();
    expect(classify(d({ ...at, now: '<absent>' }))).toBeNull();
    expect(classify(d({ ...at, now: '0.9' }))).toBeNull();
    expect(classify(d({ ...at, old: '2' }))).toBeNull();
    expect(classify(d({ ...at, temperature: 0.7 }))).toBeNull();
    expect(classify(d({ ...at, url: COMPLETIONS }))).toBeNull();
  });
  it('8-planner-completion-tokens: the planner\'s max_tokens under the name max_completion_tokens, the same value, for openai and grok only', () => {
    const before = { model: 'm', max_tokens: 2048 };
    const after = { model: 'm', max_completion_tokens: 2048 };
    for (const provider of ['openai', 'grok']) {
      expect(classify(d({ path: 'planner-openai', provider, field: 'r[0].body.max_tokens', old: '2048', now: '<absent>', before, after })), provider).toBe('8-planner-completion-tokens');
      expect(classify(d({ path: 'planner-openai', provider, field: 'r[0].body.max_completion_tokens', old: '<absent>', now: '2048', before, after })), provider).toBe('8-planner-completion-tokens');
    }
    const ok = { path: 'planner-openai', provider: 'openai', field: 'r[0].body.max_tokens', old: '2048', now: '<absent>', before, after };
    expect(classify(d({ ...ok, after: { model: 'm', max_completion_tokens: 4096 } }))).toBeNull(); // another value
    expect(classify(d({ ...ok, after: { model: 'm', max_tokens: 2048, max_completion_tokens: 2048 } }))).toBeNull(); // both names
    expect(classify(d({ ...ok, before: { model: 'm', max_tokens: 2048, max_completion_tokens: 2048 } }))).toBeNull();
    expect(classify(d({ ...ok, provider: 'deepseek' }))).toBeNull();
    expect(classify(d({ ...ok, provider: 'openrouter' }))).toBeNull();
    expect(classify(d({ ...ok, path: 'chat-openai' }))).toBeNull();
    expect(classify(d({ ...ok, path: 'planner-anthropic', url: MESSAGES }))).toBeNull();
    expect(classify(d({ ...ok, field: 'r[0].body.max_output_tokens' }))).toBeNull();
    expect(classify(d({ ...ok, now: '2048' }))).toBeNull(); // max_tokens is GONE, not kept
  });
  it('each entry names the places it must reach (provider|path|variant): every sending place of #8 is one cell', () => {
    const cells = (id: string) => ALLOWANCES.find((a) => a.id === id)!.mustHitCells ?? [];
    expect(cells('8-default-temperature')).toEqual(expect.arrayContaining(['deepseek|chat-openai|', 'deepseek|chat-anthropic|', 'deepseek|agent-openai|', 'deepseek|agent-anthropic|', 'deepseek|fallback-openai|', 'deepseek|fallback-anthropic|', 'ollama|chat-openai|', 'grok|agent-openai|xai']));
    expect(cells('8-default-temperature-responses')).toEqual(['grok|agent-openai|xai']);
    expect(cells('8-default-temperature-native')).toEqual(['ollama|chat-openai|native', 'ollama|agent-openai|native']);
    expect(cells('8-planner-temperature')).toContain('grok|planner-openai|');
    expect(cells('8-clamp-anthropic')).toHaveLength(18);
    expect(cells('8-planner-completion-tokens')).toEqual(['openai|planner-openai|', 'grok|planner-openai|']);
  });
});
