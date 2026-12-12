/**
 * Which protocol a request uses and which tools go out (step 3.3d, W2): the wire choice, native tools, the no-stream quirk, the two
 * predicates and the two notes, each proven against the 3.x function it replaced (the oracle, kept in src/config/providers.ts until
 * step 3.7) and, where the 3.x answer was an accident, against the rule of the spec.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  agentToolsNoteFor, agentTurnReasoningNoteFor, chatCompletionsCannotCallToolsFor, noStreamWithToolsFor, selectAgentWire, toolsForceReasoningOffFor,
} from './providerWire';
import type { WireInput } from './providerWire';
import { providerFor, resetProviderSource, setProviderSource } from './providerRegistry';
import type { ProviderSource } from './providerRegistry';
import { LEGACY_PROVIDER_IDS } from '../providers/__fixtures__/legacyTemplates/generate';
import * as legacy from '../providers/__fixtures__/legacyCatalogue';
import { usesNativeTools } from '../providers/index';
import type { ProtocolEntry, ProviderConfig } from '../providers/index';

afterEach(() => resetProviderSource());

const probes = (JSON.parse(readFileSync(fileURLToPath(new URL('../providers/__fixtures__/probe-ids.json', import.meta.url)), 'utf8')) as { ids: Array<{ id: string }> }).ids.map((p) => p.id);

const OFFICIAL = 'https://api.openai.com/v1';
const entry = (protocol: ProtocolEntry['protocol'], baseUrl: string, extra: Partial<ProtocolEntry> = {}): ProtocolEntry => ({ protocol, baseUrl, ...extra });

/** A provider only the registry knows, built from a template and a patch. */
function inject(id: string, base: string, patch: Partial<ProviderConfig>): void {
  resetProviderSource();
  const template = providerFor(base)!; // read before the source is replaced: afterwards the registry no longer knows the template
  const source: ProviderSource = {
    ids: () => [id],
    get: (asked) => (asked === id ? ({ ...template, ...patch, id } as ProviderConfig) : null),
  };
  setProviderSource(source);
}

const BASES: Array<[string, string | null | undefined]> = [
  ['official', OFFICIAL], ['slash', `${OFFICIAL}/`], ['two slashes', `${OFFICIAL}//`], ['padded', `  ${OFFICIAL} `], ['caps', OFFICIAL.toUpperCase()],
  ['same origin, other path', 'https://api.openai.com/v9'], ['foreign', 'https://proxy.example.test/v1'], ['empty', ''], ['null', null], ['undefined', undefined],
];
const SETTINGS: unknown[] = ['auto', 'chat', 'responses', undefined, 'garbage'];

describe('selectAgentWire: the wire of an agent turn is the 3.x wire (H2, H4, H5)', () => {
  it('equals openAIWireApi for `openai` on every model of the catalogue and the probe set, every address, every setting', () => {
    const models = ['gpt-6-astra', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.5', 'gpt-4.1', 'gpt-6-sol-2026-09-01', 'GPT-6-SOL', 'openai/gpt-6-sol', 'gpt-6-1-sol', '', ' ', 'zzz', ...probes.slice(0, 80)];
    let compared = 0;
    for (const model of models) {
      for (const [label, base] of BASES) {
        for (const setting of SETTINGS) {
          const now = selectAgentWire('openai', model, { storedProtocol: 'openai', resolvedBaseUrl: base, setting }).wire;
          expect(now, `${model} | ${label} | ${String(setting)}`).toBe(legacy.openAIWireApi('openai', model, base, setting as legacy.OpenAIWireSetting));
          compared += 1;
        }
      }
    }
    expect(compared).toBe(models.length * BASES.length * SETTINGS.length);
  });

  it('is chat for every provider that has no Responses entry, whatever the setting says, and for an unknown provider', () => {
    for (const id of [...LEGACY_PROVIDER_IDS.filter((p) => p !== 'openai'), 'no-such-provider', '', 'constructor', '__proto__', 'toString']) {
      for (const setting of SETTINGS) {
        const wire = selectAgentWire(id, 'gpt-6-sol', { storedProtocol: 'openai', resolvedBaseUrl: OFFICIAL, setting }).wire;
        expect(wire, `${id} ${String(setting)}`).toBe('chat');
        // the old catalogue answers for its own 24 ids only; for `constructor` & co. it throws (SCHEMA 21 #15)
        if (LEGACY_PROVIDER_IDS.includes(id)) expect(wire).toBe(legacy.openAIWireApi(id, 'gpt-6-sol', OFFICIAL, setting as legacy.OpenAIWireSetting));
      }
    }
  });

  it('auto: Responses at the official address for a model the file lists, chat for everything else', () => {
    const at = (model: string, base: string | null | undefined, setting: unknown = 'auto') => selectAgentWire('openai', model, { storedProtocol: 'openai', resolvedBaseUrl: base, setting });
    expect(at('gpt-6-sol', OFFICIAL).wire).toBe('responses');
    expect(at('gpt-6-sol', OFFICIAL).entry?.protocol).toBe('openai-responses');
    expect(at('gpt-4.1', OFFICIAL).wire).toBe('chat'); // an old config: not listed
    expect(at('gpt-6-sol-2026-09-01', OFFICIAL).wire).toBe('chat'); // a dated snapshot is not listed either
    expect(at('gpt-5.5', OFFICIAL).wire).toBe('chat'); // retired
    expect(at('gpt-6-sol', 'https://proxy.example.test/v1').wire).toBe('chat');
  });

  it('H4: the address rule is exact equality, not the same origin: another path of the official host stays on chat', () => {
    const at = (base: string) => selectAgentWire('openai', 'gpt-6-sol', { storedProtocol: 'openai', resolvedBaseUrl: base, setting: 'auto' }).wire;
    expect(at('https://api.openai.com/v9')).toBe('chat'); // same origin as the entry: selectProtocol alone would have upgraded
    expect(at('https://api.openai.com')).toBe('chat');
    expect(at(OFFICIAL.toUpperCase())).toBe('chat'); // the comparison is case sensitive, as in 3.x
    expect(at(`${OFFICIAL}/`)).toBe('responses');
    expect(at(`${OFFICIAL}///`)).toBe('responses');
    expect(at(`   ${OFFICIAL}\n`)).toBe('responses'); // blanks around the resolved address are ignored, as in 3.x
    expect(at('')).toBe('chat');
  });

  it('H4: with the user forcing Responses the address plays no part (an Azure or LiteLLM proxy), and the model need not be listed', () => {
    const forced = (model: string, base: string | null | undefined) => selectAgentWire('openai', model, { storedProtocol: 'openai', resolvedBaseUrl: base, setting: 'responses' });
    expect(forced('gpt-6-sol', 'https://proxy.example.test/v1').wire).toBe('responses');
    expect(forced('gpt-4.1', 'https://proxy.example.test/v1').wire).toBe('responses');
    expect(forced('zzz-no-such-model', undefined).wire).toBe('responses');
    expect(forced('gpt-6-sol', 'https://api.openai.com/v9').entry?.protocol).toBe('openai-responses');
  });

  it('H5: chat is the kill switch even for a listed model at the official address; garbage and undefined behave like auto', () => {
    const chat = selectAgentWire('openai', 'gpt-6-sol', { storedProtocol: 'openai', resolvedBaseUrl: OFFICIAL, setting: 'chat' });
    expect(chat.wire).toBe('chat');
    expect(chat.entry?.protocol).toBe('openai-chat');
    for (const setting of [undefined, 'garbage', 'AUTO', ' chat', null, 5]) {
      expect(selectAgentWire('openai', 'gpt-6-sol', { storedProtocol: 'openai', resolvedBaseUrl: OFFICIAL, setting }).wire, String(setting)).toBe('responses');
    }
  });

  it('H3: a stored protocol the provider does not offer is no entry, whatever selectProtocol would quietly pick instead', () => {
    // z.ai offers openai (chat) and anthropic; `anthropic` offers only the anthropic entry; `openai` offers openai (+ Responses) only
    for (const [provider, stored] of [['anthropic', 'openai'], ['openai', 'anthropic'], ['deepseek', 'garbage'], ['z.ai', 'openai-chat'], ['z.ai', 'responses'], ['z.ai', 'constructor'], ['z.ai', undefined], ['z.ai', null], ['z.ai', 5], ['z.ai', 'OPENAI']] as Array<[string, unknown]>) {
      const selection = selectAgentWire(provider, 'any-model', { storedProtocol: stored, resolvedBaseUrl: OFFICIAL, setting: 'responses' });
      expect(selection.entry, `${provider} ${String(stored)}`).toBeNull();
      expect(selection.wire).toBe('chat');
      expect(selection.nativeTools).toBe(false);
      expect(selection.dialect).toBe('openai');
      // 3.14.0 agreed: supportsNativeTools is false for a protocol the provider does not have
      if (LEGACY_PROVIDER_IDS.includes(provider) && typeof stored === 'string') {
        expect(legacy.supportsNativeTools(provider, stored as 'openai')).toBe(false);
      }
    }
  });

  it('a stored protocol the provider offers selects THAT entry, also where it is not the one the CLI starts on', () => {
    expect(selectAgentWire('z.ai', 'glm-5.3', { storedProtocol: 'openai' }).entry?.protocol).toBe('openai-chat');
    expect(selectAgentWire('z.ai', 'glm-5.3', { storedProtocol: 'anthropic' }).entry?.protocol).toBe('anthropic');
    expect(selectAgentWire('minimax', 'MiniMax-M3.1-Flash', { storedProtocol: 'openai' }).entry?.protocol).toBe('openai-chat');
    expect(selectAgentWire('minimax', 'MiniMax-M3.1-Flash', { storedProtocol: 'anthropic' }).entry?.protocol).toBe('anthropic');
    expect(selectAgentWire('minimax', 'MiniMax-M3.1-Flash', { storedProtocol: 'anthropic' }).wire).toBe('chat');
  });

  it('H10: an unknown provider and the names of Object.prototype members have no entry at all', () => {
    for (const id of ['no-such-provider', '', ' ', 'Z.AI', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', 'prototype']) {
      const selection = selectAgentWire(id, 'gpt-6-sol', { storedProtocol: 'openai', resolvedBaseUrl: OFFICIAL, setting: 'responses' });
      expect(selection.entry, id).toBeNull();
      expect(selection.wire).toBe('chat');
      expect(selection.nativeTools).toBe(false);
    }
  });

  it('never throws, for odd arguments either', () => {
    expect(() => selectAgentWire(undefined as unknown as string, 5 as unknown as string, undefined)).not.toThrow();
    expect(() => selectAgentWire('openai', {} as unknown as string, { storedProtocol: 'openai', resolvedBaseUrl: 5 as unknown as string, setting: 'responses' })).not.toThrow();
    expect(selectAgentWire('openai', null as unknown as string, { storedProtocol: 'openai', resolvedBaseUrl: OFFICIAL, setting: 'responses' }).wire).toBe('responses');
  });

  it('a provider only the registry knows (an injected file): the same rules, on ITS entries', () => {
    inject('proxy-x', 'openai', {
      protocols: [entry('openai-chat', 'https://gw.example.test/v1'), entry('openai-responses', 'https://gw.example.test/v1', { responsesDialect: 'xai' })],
    });
    const at = (base: string | null, setting: unknown = 'auto', model = 'gpt-6-sol') => selectAgentWire('proxy-x', model, { storedProtocol: 'openai', resolvedBaseUrl: base, setting });
    expect(at('https://gw.example.test/v1').wire).toBe('responses');
    expect(at('https://gw.example.test/v1').dialect).toBe('xai');
    expect(at('https://gw.example.test/v1/').wire).toBe('responses');
    expect(at(OFFICIAL).wire).toBe('chat'); // the official address of THIS provider is its own
    expect(at(OFFICIAL, 'responses').wire).toBe('responses');
    expect(at('https://gw.example.test/v1', 'chat').wire).toBe('chat');
    expect(at('https://gw.example.test/v1', 'auto', 'gpt-4.1').wire).toBe('chat');
  });

  it('the trailing slash of an injected chat address is ignored as well (parse() drops it from a file; a source that does not parse could keep it)', () => {
    inject('slash-x', 'openai', {
      protocols: [entry('openai-chat', 'https://gw.example.test/v1/'), entry('openai-responses', 'https://gw.example.test/v1/')],
    });
    for (const base of ['https://gw.example.test/v1', 'https://gw.example.test/v1/', 'https://gw.example.test/v1//']) {
      expect(selectAgentWire('slash-x', 'gpt-6-sol', { storedProtocol: 'openai', resolvedBaseUrl: base, setting: 'auto' }).wire, base).toBe('responses');
    }
    expect(selectAgentWire('slash-x', 'gpt-6-sol', { storedProtocol: 'openai', resolvedBaseUrl: 'https://gw.example.test/v2', setting: 'auto' }).wire).toBe('chat');
  });

  it('a Responses entry on another origin than the chat entry is never used, not even when forced (SCHEMA 5.4: another host is another provider)', () => {
    inject('split-x', 'openai', {
      protocols: [entry('openai-chat', 'https://chat.example.test/v1'), entry('openai-responses', 'https://responses.example.test/v1')],
    });
    for (const setting of ['auto', 'responses']) {
      expect(selectAgentWire('split-x', 'gpt-6-sol', { storedProtocol: 'openai', resolvedBaseUrl: 'https://chat.example.test/v1', setting }).wire).toBe('chat');
    }
  });

  it('a Responses entry at ANOTHER PATH of the same host is no upgrade either, not even when forced (review C-1 of 3.5a): the request is addressed by the chain and would be signed by the other entry', () => {
    inject('path-x', 'openai', {
      protocols: [entry('openai-chat', 'https://gw.example.test/v1'), entry('openai-responses', 'https://gw.example.test/other')],
    });
    for (const setting of ['auto', 'responses']) {
      for (const base of ['https://gw.example.test/v1', 'https://gw.example.test/other', 'https://gw.example.test']) {
        const s = selectAgentWire('path-x', 'gpt-6-sol', { storedProtocol: 'openai', resolvedBaseUrl: base, setting });
        expect(s.wire, `${setting} ${base}`).toBe('chat');
        expect(s.entry?.protocol, `${setting} ${base}`).toBe('openai-chat');
      }
    }
    // the control: the same address (trailing slashes ignored) is still an upgrade, and then it is the Responses entry that signs
    inject('same-x', 'openai', {
      protocols: [entry('openai-chat', 'https://gw.example.test/v1'), entry('openai-responses', 'https://gw.example.test/v1//')],
    });
    for (const setting of ['auto', 'responses']) {
      const s = selectAgentWire('same-x', 'gpt-6-sol', { storedProtocol: 'openai', resolvedBaseUrl: 'https://gw.example.test/v1', setting });
      expect(s.wire, setting).toBe('responses');
      expect(s.entry?.protocol, setting).toBe('openai-responses');
    }
  });

  it('every built-in template names the same address on its Responses entry as on its chat entry, so the C-1 rule changes nothing for the 24', () => {
    resetProviderSource();
    let responsesEntries = 0;
    for (const id of LEGACY_PROVIDER_IDS) {
      const provider = providerFor(id);
      const chat = provider?.protocols.find((p) => p.protocol === 'openai-chat');
      for (const p of provider?.protocols ?? []) {
        if (p.protocol !== 'openai-responses') continue;
        responsesEntries += 1;
        expect(chat, id).toBeDefined();
        expect(p.baseUrl.replace(/\/+$/, ''), id).toBe(chat!.baseUrl.replace(/\/+$/, ''));
      }
    }
    expect(responsesEntries).toBeGreaterThan(0);
  });

  it('H3 on a Responses-only provider: stored `openai` names a chat entry it does not have, so there is no entry', () => {
    inject('resp-only', 'openai', { protocols: [entry('openai-responses', OFFICIAL)] });
    const s = selectAgentWire('resp-only', 'gpt-6-sol', { storedProtocol: 'openai', resolvedBaseUrl: OFFICIAL, setting: 'auto' });
    expect(s.entry).toBeNull();
    expect(s.wire).toBe('chat');
  });

  it('H11: the dialect is the one of the Responses entry in use; `openai` when none is used', () => {
    expect(selectAgentWire('openai', 'gpt-6-sol', { storedProtocol: 'openai', resolvedBaseUrl: OFFICIAL }).dialect).toBe('openai');
    expect(selectAgentWire('openai', 'gpt-6-sol', { storedProtocol: 'openai', resolvedBaseUrl: OFFICIAL, setting: 'chat' }).dialect).toBe('openai');
    inject('xai-x', 'openai', { protocols: [entry('openai-chat', OFFICIAL), entry('openai-responses', OFFICIAL, { responsesDialect: 'xai' })] });
    expect(selectAgentWire('xai-x', 'gpt-6-sol', { storedProtocol: 'openai', resolvedBaseUrl: OFFICIAL }).dialect).toBe('xai');
    expect(selectAgentWire('xai-x', 'gpt-6-sol', { storedProtocol: 'openai', resolvedBaseUrl: OFFICIAL, setting: 'chat' }).dialect).toBe('openai');
    expect(selectAgentWire('xai-x', 'gpt-6-sol', { storedProtocol: 'anthropic', resolvedBaseUrl: OFFICIAL }).dialect).toBe('openai');
    inject('plain-x', 'openai', { protocols: [entry('openai-chat', OFFICIAL, { responsesDialect: 'xai' })] });
    expect(selectAgentWire('plain-x', 'gpt-6-sol', { storedProtocol: 'openai', resolvedBaseUrl: OFFICIAL }).dialect).toBe('openai'); // a dialect on a chat entry means nothing
  });
});

describe('selectAgentWire: native tools are decided on the entry in use (H6, SCHEMA 21 #5)', () => {
  const nativeOf = (provider: string, model: string, stored: unknown, base: string | null | undefined, setting?: unknown) =>
    selectAgentWire(provider, model, { storedProtocol: stored, resolvedBaseUrl: base, setting });

  it('equals supportsNativeTools for every catalogue provider and stored protocol, on a model nobody restricts', () => {
    for (const id of LEGACY_PROVIDER_IDS) {
      for (const stored of ['openai', 'anthropic'] as const) {
        expect(nativeOf(id, 'any-model', stored, undefined).nativeTools, `${id} ${stored}`).toBe(legacy.supportsNativeTools(id, stored));
      }
    }
  });
  it('MiniMax on its anthropic entry sends no native tools (the entry says so), on its chat entry it does', () => {
    expect(nativeOf('minimax', 'MiniMax-M3.1-Flash', 'anthropic', undefined).nativeTools).toBe(false);
    expect(nativeOf('minimax', 'MiniMax-M3.1-Flash', 'openai', undefined).nativeTools).toBe(true);
  });

  it('GPT-6 Astra and 6.1 Sol send NO native tools on Chat Completions: through a proxy, with the switch on chat, and as ids the file does not list', () => {
    for (const model of ['gpt-6-astra', 'gpt-6.1-sol', 'GPT-6-ASTRA', 'gpt-6-astra-2026-09-01', 'gpt-6.1-sol-2026-09-01', 'gpt-6-1-sol', 'openai/gpt-6.1-sol']) {
      expect(nativeOf('openai', model, 'openai', 'https://proxy.example.test/v1').nativeTools, `${model} proxy`).toBe(false);
      expect(nativeOf('openai', model, 'openai', OFFICIAL, 'chat').nativeTools, `${model} chat`).toBe(false);
    }
    // 3.14.0 said true for all of them
    expect(legacy.supportsNativeTools('openai', 'openai')).toBe(true);
  });

  it('H6: they KEEP their native tools over Responses, because the entry in use is the Responses one (not the chat entry the upgrade started from)', () => {
    for (const model of ['gpt-6-astra', 'gpt-6.1-sol']) {
      const upgraded = nativeOf('openai', model, 'openai', OFFICIAL);
      expect(upgraded.entry?.protocol, model).toBe('openai-responses');
      expect(upgraded.nativeTools, model).toBe(true);
      // the same model, forced to Responses through a proxy
      const forced = nativeOf('openai', model, 'openai', 'https://proxy.example.test/v1', 'responses');
      expect(forced.wire).toBe('responses');
      expect(forced.nativeTools, `${model} forced`).toBe(true);
    }
  });

  it('GPT-6 Sol, Luna and the 5.6 models keep their native tools on chat (they call tools there, Sol and Luna with reasoning off)', () => {
    for (const model of ['gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-4.1', 'zzz-no-such-model']) {
      expect(nativeOf('openai', model, 'openai', 'https://proxy.example.test/v1').nativeTools, model).toBe(true);
    }
  });

  it('the models of other providers are untouched, OpenRouter\'s ids of the same models included (the file says nothing there)', () => {
    expect(nativeOf('openrouter', 'openai/gpt-6.1-sol', 'openai', undefined).nativeTools).toBe(true);
    expect(nativeOf('openrouter', 'openai/gpt-6-astra', 'openai', undefined).nativeTools).toBe(true);
    expect(nativeOf('z.ai', 'gpt-6-astra', 'openai', undefined).nativeTools).toBe(true);
  });

  it('a model whose file says supports.tools false, and an entry that says nativeTools false, send none on any wire', () => {
    const base = providerFor('openai')!;
    const noTools = { ...base, id: 'nt-x', models: { ...base.models, list: [...base.models.list, { id: 'gpt-notools', supports: { tools: false, responses: true } }] } } as unknown as ProviderConfig;
    setProviderSource({ ids: () => ['nt-x'], get: (id) => (id === 'nt-x' ? noTools : null) });
    expect(nativeOf('nt-x', 'gpt-notools', 'openai', 'https://proxy.example.test/v1').nativeTools).toBe(false);
    expect(nativeOf('nt-x', 'gpt-notools', 'openai', 'https://proxy.example.test/v1', 'responses').nativeTools).toBe(false);
    expect(nativeOf('nt-x', 'gpt-6-sol', 'openai', 'https://proxy.example.test/v1').nativeTools).toBe(true);
    const noNative = { ...base, id: 'nn-x', protocols: [entry('openai-chat', OFFICIAL, { nativeTools: false }), entry('openai-responses', OFFICIAL)] } as unknown as ProviderConfig;
    setProviderSource({ ids: () => ['nn-x'], get: (id) => (id === 'nn-x' ? noNative : null) });
    expect(nativeOf('nn-x', 'gpt-6-sol', 'openai', 'https://proxy.example.test/v1').nativeTools).toBe(false); // chat entry: no
    expect(nativeOf('nn-x', 'gpt-6-sol', 'openai', OFFICIAL).nativeTools).toBe(true); // Responses entry: yes (its own flag)
  });
});

describe('noStreamWithToolsFor (H7)', () => {
  it('equals providerNoStreamWithTools for the 24 providers', () => {
    for (const id of LEGACY_PROVIDER_IDS) expect(noStreamWithToolsFor(id), id).toBe(legacy.providerNoStreamWithTools(id));
    expect(LEGACY_PROVIDER_IDS.filter((id) => noStreamWithToolsFor(id))).toEqual(
      expect.arrayContaining(['qwen', 'qwen-api', 'qwen-cn', 'qwen-cn-api', 'qwen-token-plan', 'modelscope']),
    );
  });
  it('is a property of the provider, never of the model', () => {
    // the function takes no model: the same provider answers the same for every model it will be asked about
    expect(noStreamWithToolsFor.length).toBe(1);
    expect(noStreamWithToolsFor('qwen')).toBe(true);
    expect(noStreamWithToolsFor('openai')).toBe(false);
  });
  it('is false for an unknown provider and for the names of Object.prototype members', () => {
    for (const id of ['no-such-provider', '', 'constructor', '__proto__', 'toString']) expect(noStreamWithToolsFor(id), id).toBe(false);
  });
  it('is decided by the quirk, not by what the id looks like: a provider called qwen-x without the quirk streams, one called slow-x with it does not', () => {
    inject('qwen-x', 'openai', { quirks: {} });
    expect(noStreamWithToolsFor('qwen-x')).toBe(false);
    inject('slow-x', 'openai', { quirks: { noStreamWithTools: true } });
    expect(noStreamWithToolsFor('slow-x')).toBe(true);
    // a quirk that is not exactly true (a string, 1) is not the quirk
    inject('odd-x', 'openai', { quirks: { noStreamWithTools: 'yes' as unknown as boolean } });
    expect(noStreamWithToolsFor('odd-x')).toBe(false);
  });
  it('reads the provider the registry holds: an injected provider with the quirk', () => {
    inject('slow-x', 'openai', { quirks: { noStreamWithTools: true } });
    expect(noStreamWithToolsFor('slow-x')).toBe(true);
    inject('fast-x', 'qwen', { quirks: {} });
    expect(noStreamWithToolsFor('fast-x')).toBe(false);
  });
});

describe('toolsForceReasoningOffFor and chatCompletionsCannotCallToolsFor (H8)', () => {
  const wires: unknown[] = ['chat', 'responses', undefined, 'x'];
  const models = [...probes, 'gpt-6-sol', 'gpt-6-luna', 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6-1-sol', 'GPT-6-SOL', 'openai/gpt-6-sol', 'openai/gpt-6.1-sol', 'openai/gpt-6-astra', 'openai/gpt-6-luna', 'gpt-6-sol-2026-09-01', 'gpt-6-solar', 'gpt-6', 'gpt-5.6-sol', '', ' ', 'constructor', '__proto__'];
  for (const [name, now, old] of [
    ['toolsForceReasoningOff', toolsForceReasoningOffFor, legacy.toolsForceReasoningOff],
    ['chatCompletionsCannotCallTools', chatCompletionsCannotCallToolsFor, legacy.chatCompletionsCannotCallTools],
  ] as const) {
    it(`${name} equals the 3.x function for all 24 providers, OpenRouter's OpenAI ids included, on every wire`, () => {
      let compared = 0;
      for (const id of [...LEGACY_PROVIDER_IDS, 'no-such-provider']) {
        for (const model of models) {
          for (const wire of wires) {
            expect(now(id, model, wire as legacy.OpenAIWire), `${id} | ${model} | ${String(wire)}`).toBe(old(id, model, wire as legacy.OpenAIWire));
            compared += 1;
          }
        }
      }
      expect(compared).toBe((LEGACY_PROVIDER_IDS.length + 1) * models.length * wires.length);
    });
  }

  it('Sol and Luna must send reasoning off on chat, Astra and 6.1 Sol cannot call tools on chat; neither applies on Responses', () => {
    expect(toolsForceReasoningOffFor('openai', 'gpt-6-sol')).toBe(true);
    expect(toolsForceReasoningOffFor('openai', 'gpt-6-luna', 'chat')).toBe(true);
    expect(toolsForceReasoningOffFor('openai', 'gpt-6-sol', 'responses')).toBe(false);
    expect(toolsForceReasoningOffFor('openai', 'gpt-6.1-sol')).toBe(false); // has no "none"
    expect(toolsForceReasoningOffFor('openai', 'gpt-6-astra')).toBe(false);
    expect(chatCompletionsCannotCallToolsFor('openai', 'gpt-6-astra')).toBe(true);
    expect(chatCompletionsCannotCallToolsFor('openai', 'gpt-6.1-sol')).toBe(true);
    expect(chatCompletionsCannotCallToolsFor('openai', 'gpt-6-sol')).toBe(false);
    expect(chatCompletionsCannotCallToolsFor('openai', 'gpt-6-astra', 'responses')).toBe(false);
  });

  it('is decided by the data of the provider, not by its name: OpenRouter\'s `openai/gpt-6-sol` is not direct OpenAI (the file says nothing there)', () => {
    expect(toolsForceReasoningOffFor('openrouter', 'openai/gpt-6-sol')).toBe(false);
    expect(chatCompletionsCannotCallToolsFor('openrouter', 'openai/gpt-6.1-sol')).toBe(false);
    // ... and a provider whose file DOES say it gets the answer, whatever its id is
    inject('gw-x', 'openai', { id: 'gw-x' });
    expect(toolsForceReasoningOffFor('gw-x', 'gpt-6-sol')).toBe(true);
    expect(chatCompletionsCannotCallToolsFor('gw-x', 'gpt-6-astra')).toBe(true);
  });

  it('an unknown provider and the names of Object.prototype members are never forced and never unable', () => {
    for (const id of ['no-such-provider', '', 'constructor', '__proto__', 'toString']) {
      expect(toolsForceReasoningOffFor(id, 'gpt-6-sol'), id).toBe(false);
      expect(chatCompletionsCannotCallToolsFor(id, 'gpt-6-astra'), id).toBe(false);
    }
  });

  it('the wire defaults to chat; anything that is not exactly `chat` is not the chat wire', () => {
    expect(toolsForceReasoningOffFor('openai', 'gpt-6-sol', undefined)).toBe(true);
    expect(toolsForceReasoningOffFor('openai', 'gpt-6-sol', 'CHAT' as unknown as 'chat')).toBe(false);
    expect(chatCompletionsCannotCallToolsFor('openai', 'gpt-6-astra', 'x' as unknown as 'chat')).toBe(false);
  });
});

describe('the two notes (H8): conditions from the data, text byte for byte', () => {
  const cases: Array<[string, string]> = [['openai', 'gpt-6-sol'], ['openai', 'gpt-6-luna'], ['openai', 'gpt-6-astra'], ['openai', 'gpt-6.1-sol'], ['openai', 'gpt-5.6-sol'], ['openai', 'zzz'], ['openrouter', 'openai/gpt-6-sol'], ['anthropic', 'claude-opus-5'], ['no-such-provider', 'gpt-6-sol']];
  it('agentTurnReasoningNote and agentToolsNote are the 3.x notes, or null, on every wire', () => {
    for (const [provider, model] of cases) {
      for (const wire of ['chat', 'responses', undefined] as const) {
        expect(agentTurnReasoningNoteFor(provider, model, wire), `${provider} ${model} ${String(wire)}`).toBe(legacy.agentTurnReasoningNote(provider, model, wire));
        expect(agentToolsNoteFor(provider, model, wire), `${provider} ${model} ${String(wire)}`).toBe(legacy.agentToolsNote(provider, model, wire));
      }
    }
  });
  it('the texts are what the user reads today (pinned literally, not only against the old function)', () => {
    expect(agentTurnReasoningNoteFor('openai', 'gpt-6-sol')).toBe(
      'Agent turns on gpt-6-sol send reasoning_effort "none" whatever the tier — OpenAI\'s Chat Completions API lets GPT-6 Sol and Luna call tools only with reasoning off. The tier applies to plain chat.',
    );
    expect(agentToolsNoteFor('openai', 'gpt-6.1-sol')).toBe(
      'gpt-6.1-sol cannot call tools over Chat Completions, and its agent turns go there (an OPENAI_BASE_URL proxy, or openaiWireApi / CODEEP_OPENAI_WIRE_API set to "chat"), so they use Codeep\'s text tool format instead. For native tool calls use the official base URL with the switch on auto, set it to "responses" if your proxy serves /v1/responses, or pick GPT-6 Sol (gpt-6-sol), which calls tools there with reasoning off.',
    );
  });
  it('the note names the model it was asked about, not a canonical form', () => {
    expect(agentToolsNoteFor('openai', 'GPT-6-ASTRA-2026-09-01')).toContain('GPT-6-ASTRA-2026-09-01 cannot call tools');
    expect(agentTurnReasoningNoteFor('openai', 'gpt-6-sol-2026-09-01')).toContain('Agent turns on gpt-6-sol-2026-09-01 send');
  });
  it('no note on Responses, none for a model that needs none', () => {
    expect(agentTurnReasoningNoteFor('openai', 'gpt-6-sol', 'responses')).toBeNull();
    expect(agentToolsNoteFor('openai', 'gpt-6-astra', 'responses')).toBeNull();
    expect(agentTurnReasoningNoteFor('openai', 'gpt-6.1-sol')).toBeNull();
    expect(agentToolsNoteFor('openai', 'gpt-6-sol')).toBeNull();
  });
});

describe('selectAgentWire is one selection: the wire, the entry and the dialect cannot disagree', () => {
  it('wire is `responses` exactly when the entry is the Responses one, over a grid', () => {
    for (const id of [...LEGACY_PROVIDER_IDS, 'no-such-provider']) {
      for (const model of ['gpt-6-sol', 'zzz', 'gpt-4.1']) {
        for (const stored of ['openai', 'anthropic', undefined, 'garbage']) {
          for (const setting of SETTINGS) {
            for (const [, base] of BASES) {
              const input: WireInput = { storedProtocol: stored, resolvedBaseUrl: base, setting };
              const s = selectAgentWire(id, model, input);
              expect(s.wire === 'responses').toBe(s.entry?.protocol === 'openai-responses');
              expect(s.nativeTools).toBe(s.entry !== null && usesNativeTools(s.entry, s.resolution.model));
            }
          }
        }
      }
    }
  });
});
