/**
 * TEST FIXTURE. The 24 providers of the Codeep 3.14.0 catalogue as providers.json v1 entries (legacyTemplates/), as one provider source.
 *
 * Codeep 4 ships no providers: with no providers.json the registry is empty. Most tests were written against a registry that held these 24, and they test the request
 * paths (wires, kinds, addresses, prices) on real shapes. vitest.setup.ts installs this set as the registry's "built-in" set for every test (providerRegistry.ts
 * `setBuiltInProvidersForTests`); a test of the empty start puts `null` back. Never imported by code that ships.
 */
import { LEGACY_TEMPLATE_TEXTS } from './legacyTemplates/bundle';
import { parse } from '../index';
import type { ProviderConfig } from '../index';
import type { EnumerableProviderSource } from '../../config/providerRegistry';

/** The order the 3.14.0 catalogue declared them in. */
export const DECLARATION_ORDER: readonly string[] = Object.freeze([
  'z.ai', 'z.ai-api', 'z.ai-cn', 'z.ai-cn-api', 'minimax', 'minimax-api', 'minimax-cn', 'deepseek', 'kimi', 'kimi-api', 'kimi-cn', 'grok',
  'qwen', 'qwen-api', 'qwen-token-plan', 'qwen-cn', 'qwen-cn-api', 'modelscope', 'openai', 'anthropic', 'google', 'openrouter', 'ollama', 'custom',
]);

/** The order the 3.14.0 pickers listed them in. */
export const DISPLAY_ORDER: readonly string[] = Object.freeze([
  'anthropic', 'openai', 'openrouter', 'z.ai', 'z.ai-api', 'kimi', 'kimi-api', 'qwen', 'qwen-token-plan', 'qwen-api', 'grok', 'deepseek',
  'google', 'minimax', 'minimax-api', 'modelscope', 'ollama', 'custom', 'z.ai-cn', 'z.ai-cn-api', 'kimi-cn', 'qwen-cn', 'qwen-cn-api', 'minimax-cn',
]);

/** The 24 as a source: each parsed from its text, exactly like a user's file (client `cli`). */
export const LEGACY_SOURCE: EnumerableProviderSource = Object.freeze({
  ids: () => DECLARATION_ORDER,
  displayOrder: () => DISPLAY_ORDER,
  get(id: string): ProviderConfig | null {
    if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(LEGACY_TEMPLATE_TEXTS, id)) return null;
    try {
      const loaded = parse(LEGACY_TEMPLATE_TEXTS[id], { client: 'cli' }).providers[0];
      return loaded?.config && !loaded.disabled && loaded.config.id === id ? loaded.config : null;
    } catch {
      return null;
    }
  },
});

/** A fresh copy of the template element of a legacy id (the element of `providers`), or undefined. */
export function legacyTemplateElement(id: string): unknown {
  const text = Object.prototype.hasOwnProperty.call(LEGACY_TEMPLATE_TEXTS, id) ? LEGACY_TEMPLATE_TEXTS[id] : undefined;
  return text === undefined ? undefined : (JSON.parse(text) as { providers: unknown[] }).providers[0];
}

/** The raw elements of all 24, in the declaration order: a providers.json a 3.x migration used to write. */
export function allTemplateElements(): unknown[] {
  return DECLARATION_ORDER.map(legacyTemplateElement).filter((e) => e !== undefined);
}

/** The raw elements of the given legacy ids (a slot `<id>@<origin>` counts as its id) and `activeId`, each once, in the declaration order. */
export function seedElements(configuredIds: readonly string[], activeId?: string): unknown[] {
  const wanted = new Set(configuredIds.map((entry) => entry.split('@')[0]));
  if (typeof activeId === 'string' && activeId !== '') wanted.add(activeId);
  return DECLARATION_ORDER.filter((id) => wanted.has(id)).map(legacyTemplateElement).filter((e) => e !== undefined);
}

/**
 * The 24 legacy templates with the openai-chat entry of `id` at `address` (a file a person wrote with a proxy, which a 3.x migration used to produce). Only that entry moves:
 * an openai-responses entry keeps its own address. For tests of request routing; Codeep 4 itself never writes this.
 */
export function legacyWithChatAddress(id: string, address: string): unknown[] {
  return allTemplateElements().map((element) => {
    const e = element as { id?: string; protocols?: Array<{ protocol: string; baseUrl: string }> };
    if (e.id !== id || !Array.isArray(e.protocols)) return element;
    return { ...e, protocols: e.protocols.map((p) => (p.protocol === 'openai-chat' ? { ...p, baseUrl: address } : p)) };
  });
}
