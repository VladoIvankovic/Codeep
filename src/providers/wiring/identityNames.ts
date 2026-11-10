/**
 * The names the identity sentence of a plain chat() gave to the 24 built-in providers before step 3.5a, and the names it gives now (step 3.5a N6), written out.
 *
 * Until 3.5a the sentence ("... via <name>. If asked which model or provider you are ...") took its name from a TABLE keyed by id inside api/index.ts
 * (`z.ai*` -> 'Z.AI', `openai` -> 'OpenAI', `ollama` -> 'Ollama (local)', ...) and printed the raw id for every provider not in it. Since 3.5a the name is the one the provider's file
 * gives (the registry, SCHEMA 2). For 18 of the 24 built-ins that is a different word, so the system prompt of every plain chat() of those providers is a different string: the
 * recorded corpora (corpus.json of 3.3a, usage.json of 3.3f) hold it as a token `<length:hash>`.
 *
 * `undoIdentityNames` is the proof that the difference is the NAME and nothing else: for a token of the live cells whose pieces were kept (corpusMocks.ts `identityParts`)
 * and whose name is the one written out here for that provider, it builds the token of the same text with the OLD name put back. The allowances compare THAT token with the
 * recorded one: the whole rest of the prompt (language, chat-mode text, project context) must hash the same. A prompt that differs in anything else, or carries a name other
 * than the expected one, is left alone and stays an unexplained difference.
 *
 * Both tables are written out here, not read from the registry or a template: a template that drifts cannot widen its own excuse. The OLD one is the `known` table of
 * api/index.ts `buildIdentityLine` at HEAD 901af00, plus the raw id for every provider it did not list.
 */
import { identityParts, tokenOf } from './corpusMocks';

/** The `known` table of buildIdentityLine at 3.4 (HEAD 901af00). */
const KNOWN_AT_3_4: Readonly<Record<string, string>> = {
  'z.ai': 'Z.AI', 'z.ai-api': 'Z.AI', 'z.ai-cn': 'Z.AI', 'z.ai-cn-api': 'Z.AI',
  openai: 'OpenAI', anthropic: 'Anthropic', deepseek: 'DeepSeek', google: 'Google',
  minimax: 'MiniMax', 'minimax-api': 'MiniMax', 'minimax-cn': 'MiniMax',
  openrouter: 'OpenRouter', ollama: 'Ollama (local)',
};

/** The name 3.4 put in the sentence for a built-in provider: the table, else the raw id. */
export const oldIdentityName = (provider: string): string => (Object.prototype.hasOwnProperty.call(KNOWN_AT_3_4, provider) ? KNOWN_AT_3_4[provider] : provider);

/** The `name` of each of the 24 templates (src/config/legacyTemplates), which is what the sentence says since 3.5a. */
export const NEW_IDENTITY_NAMES: Readonly<Record<string, string>> = {
  'z.ai': 'Z.AI (ZhipuAI)', 'z.ai-api': 'Z.AI API (pay-per-use)', 'z.ai-cn': 'Z.AI China (ZhipuAI)', 'z.ai-cn-api': 'Z.AI China API (pay-per-use)',
  minimax: 'MiniMax', 'minimax-api': 'MiniMax API (pay-per-use)', 'minimax-cn': 'MiniMax China',
  deepseek: 'DeepSeek', kimi: 'Kimi (Moonshot) — Coding Plan', 'kimi-api': 'Kimi (Moonshot) API (pay-per-use)', 'kimi-cn': 'Kimi China (Moonshot)', grok: 'Grok (xAI)',
  qwen: 'Qwen (Alibaba) — Coding Plan', 'qwen-api': 'Qwen (Alibaba) API (pay-per-use)', 'qwen-token-plan': 'Qwen (Alibaba) — Token Plan',
  'qwen-cn': 'Qwen China — Coding Plan', 'qwen-cn-api': 'Qwen China API (pay-per-use)', modelscope: 'ModelScope (free Qwen)',
  openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google AI', openrouter: 'OpenRouter', ollama: 'Ollama (local)', custom: 'Custom (OpenAI-compatible)',
};

/** Whether the sentence names this built-in provider differently since 3.5a (18 of the 24). */
export const nameChanged = (provider: string): boolean => Object.prototype.hasOwnProperty.call(NEW_IDENTITY_NAMES, provider) && NEW_IDENTITY_NAMES[provider] !== oldIdentityName(provider);

/** The built-in providers whose name in the sentence changed. */
export const CHANGED_PROVIDERS: readonly string[] = Object.keys(NEW_IDENTITY_NAMES).filter(nameChanged);

const TOKEN = /^<\d+:[0-9a-f]{8}>$/;

/**
 * The same value with every token that is the prompt of `provider` under its NEW name replaced by the token of that prompt under its OLD name. Every other value
 * (and every token whose pieces are unknown or whose name is not the expected one) is returned as it is. Pure over its input: a copy.
 */
export function undoIdentityNames<T>(value: T, provider: string): T {
  if (!nameChanged(provider)) return value;
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') {
      if (!TOKEN.test(node)) return node;
      const parts = identityParts.get(node);
      return parts !== undefined && parts.name === NEW_IDENTITY_NAMES[provider] ? tokenOf(`${parts.before}${oldIdentityName(provider)}${parts.after}`) : node;
    }
    if (Array.isArray(node)) return node.map(walk);
    if (node !== null && typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(node)) Object.defineProperty(out, key, { value: walk((node as Record<string, unknown>)[key]), enumerable: true, writable: true, configurable: true });
      return out;
    }
    return node;
  };
  return walk(value) as T;
}
