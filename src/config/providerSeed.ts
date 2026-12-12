/**
 * The two provider entries Codeep 4 still knows by heart: `ollama` and `custom`, the providers of Codeep 3 whose address was the user's own.
 *
 * Codeep 4 ships no provider list: a providers.json holds only what the user put there. These two entries are not providers until they are written into a file. They are used
 * for two things only:
 *   - the move from Codeep 3 (config/providerMigration.ts): a 3.x user of Ollama or of a custom endpoint gets that entry, with the address 3.x used, in a new providers.json;
 *   - the reading of a Codeep 3 key for `custom` (config/adoptionOrigin.ts) and the address checks that compare with the entry's address (config/keyApproval.ts).
 * Pure: nothing here reads the configuration or the disk.
 */
import type { ProviderConfig } from '../providers/index';
import { parse } from '../providers/index';

const STARTERS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = Object.freeze({
  ollama: {
    id: 'ollama',
    name: 'Ollama (local)',
    kind: 'ollama',
    description: 'Models that run on this computer with Ollama',
    hint: 'Runs locally: no API key or account needed.',
    flatFee: false,
    protocols: [{ protocol: 'openai-chat', baseUrl: 'http://localhost:11434/v1', auth: 'none', nativeTools: true }],
    quirks: {},
    defaultModel: 'llama3.2',
    models: { list: [], endpoint: '/api/tags' },
    families: [],
  },
  custom: {
    id: 'custom',
    name: 'Custom (OpenAI-compatible)',
    kind: 'generic',
    description: 'Any OpenAI-compatible server: vLLM, LiteLLM, LM Studio',
    hint: 'Choose your model with /model.',
    flatFee: false,
    protocols: [{ protocol: 'openai-chat', baseUrl: 'http://localhost:8000/v1', auth: 'bearer-optional', nativeTools: true }],
    quirks: {},
    models: { list: [], endpoint: '/models' },
    families: [],
  },
});

/** The ids of the starter entries, in the order a migrated file lists them. */
export const STARTER_IDS: readonly string[] = Object.freeze(['ollama', 'custom']);

/** A fresh copy of the starter element of `id` (the element of `providers`, not the document), or undefined when `id` is not a starter (a name like `constructor` included). */
export function templateElement(id: string): unknown {
  if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(STARTERS, id)) return undefined;
  return JSON.parse(JSON.stringify(STARTERS[id])) as unknown;
}

/** The parsed starter entry of `id`, or null. */
export function starterConfig(id: string): ProviderConfig | null {
  const element = templateElement(id);
  if (element === undefined) return null;
  try {
    const loaded = parse(JSON.stringify({ schemaVersion: 1, providers: [element] }), { client: 'cli' }).providers[0];
    return loaded?.config && !loaded.disabled && loaded.config.id === id ? loaded.config : null;
  } catch {
    return null;
  }
}
