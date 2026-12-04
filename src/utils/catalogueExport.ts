/** The shipped catalogue for codeep.dev. Never use the active (possibly user-installed) provider source. */
import { BUILT_IN_SOURCE } from '../config/providerRegistry';
import { availableTiers, DEFAULT_CONTEXT_WINDOW, isHiddenEntry, resolveModel, type ResolvedPrice } from '../providers/index';
import { VERSION } from '../version';

// Group headings are site copy, not fields of a providers.json definition.
const GROUP_LABELS = new Map<string, string>([
  ['z.ai', 'Z.AI — Subscription (GLM Coding Plan)'],
  ['z.ai-api', 'Z.AI — API (pay-per-use)'],
  ['z.ai-cn', 'Z.AI China — Subscription (GLM Coding Plan)'],
  ['z.ai-cn-api', 'Z.AI China — API (pay-per-use)'],
  ['minimax', 'MiniMax — Subscription'],
  ['minimax-api', 'MiniMax — API (pay-per-use)'],
  ['minimax-cn', 'MiniMax China — Subscription'],
  ['deepseek', 'DeepSeek'],
  ['kimi', 'Kimi — Subscription (Kimi Code)'],
  ['kimi-api', 'Kimi — API (pay-per-use)'],
  ['kimi-cn', 'Kimi China — API (pay-per-use)'],
  ['grok', 'xAI Grok'],
  ['qwen', 'Qwen — Subscription (Coding Plan)'],
  ['qwen-api', 'Qwen — API (pay-per-use)'],
  ['qwen-token-plan', 'Qwen — Subscription (Token Plan)'],
  ['qwen-cn', 'Qwen China — Subscription (Coding Plan)'],
  ['qwen-cn-api', 'Qwen China — API (pay-per-use)'],
  ['modelscope', 'ModelScope — Free (Qwen)'],
  ['openai', 'OpenAI'],
  ['anthropic', 'Anthropic'],
  ['google', 'Google AI'],
  ['openrouter', 'OpenRouter — Aggregator'],
  ['ollama', 'Ollama (local)'],
  ['custom', 'Custom'],
]);

function webPrice(price: ResolvedPrice | undefined) {
  if (!price) return null;
  const tier = price.longPrompt;
  return {
    inputPer1M: price.in,
    outputPer1M: price.out,
    ...(tier ? { longPrompt: { overTokens: tier.over, inputPer1M: tier.in, outputPer1M: tier.out } } : {}),
  };
}

export function buildCatalogue() {
  const providers = BUILT_IN_SOURCE.ids().map(id => {
    const p = BUILT_IN_SOURCE.get(id);
    if (!p) throw new Error(`Cannot export bundled provider: ${id}`);
    const entries = p.models.list.filter(entry => !isHiddenEntry(entry));
    // The site shows this default as an example. Ollama discovers installed models at runtime, so its template list stays empty.
    if (id === 'ollama' && p.models.list.length === 0 && p.defaultModel === 'llama3.2') {
      entries.push({ id: p.defaultModel, name: 'Llama 3.2', description: 'Meta Llama 3.2' });
    }
    return {
      id,
      name: p.name,
      description: p.description ?? '',
      groupLabel: GROUP_LABELS.get(id) ?? null,
      hint: p.hint ?? null,
      flatFee: p.flatFee,
      dynamic: p.models.endpoint !== null,
      defaultModel: p.defaultModel ?? entries[0]?.id ?? '',
      models: entries.map(entry => {
        const model = resolveModel(p, entry.id);
        return {
          id: entry.id,
          name: entry.name ?? entry.id,
          description: entry.description ?? '',
          // The published JSON uses null rather than advertising the CLI fallback as a known limit.
          context: model.contextWindow === DEFAULT_CONTEXT_WINDOW ? null : model.contextWindow,
          pricing: p.flatFee ? null : webPrice(model.price),
          effortTiers: availableTiers(model),
        };
      }),
    };
  });
  return {
    generatedBy: `codeep@${VERSION}`,
    providerCount: providers.length,
    modelCount: providers.reduce((n, p) => n + p.models.length, 0),
    providers,
  };
}
