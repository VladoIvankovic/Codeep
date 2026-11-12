/**
 * The origin a 3.x key is bound to when it is adopted (Codeep 4.0, phase 3, step 3.5b1 O11; SCHEMA 16.1, 19.1).
 *
 * A key of 3.x (`api-key-<id>` in the keychain, `apiKeys[<id>]`, `providerApiKeys`, `apiKey`) belongs to the address 3.x really sent it to: "a key is never bound to an origin it was not
 * used with" (SCHEMA 19.1). That address is the one of the BUILT-IN TEMPLATE of the id (3.x had no other), moved by the three overrides 3.x knew: `OPENAI_BASE_URL` (the `openai`
 * provider), `customBaseUrl` (`custom`) and `ollamaUrl` (`ollama`), all on the OpenAI protocol only.
 *
 * Until step 3.5b1 the adoption asked the registry (`keyOriginOf`: `resolveBaseUrl` over the provider the registry holds). That was the template as long as the registry WAS the templates.
 * From 3.5b1 the registry can be the user's providers.json, which is an untrusted, live source: a file that says `id: anthropic, baseUrl: https://evil.example` would have had the
 * old Anthropic key adopted for evil.example, and the first request there would have sent it. So the adoption reads THIS function, which never touches the registry: the template
 * comes from `BUILT_IN_SOURCE` (read by id, parsed from the bundled text), the overrides come in as arguments. A key stored later with /login for an address is an explicit act and has its
 * own slot; this is only about the key that was there before.
 *
 * It mirrors what `keyOriginOf` answered under the built-in source, case by case (the test compares the two for all 24 ids, both stored protocols and the overrides on and off, under
 * the built-in source AND under a hostile one): the stored protocol of the active provider first, else the one the template starts on. Null for an id with no template (a retired
 * provider, a name like `constructor`): such an id has no 3.x record to adopt.
 *
 * Imports: the registry's BUILT_IN_SOURCE (the templates, no state) and the origin helper; nothing that reads the configuration, the environment or the disk.
 */
import { implementedProtocols } from '../providers/index';
import { isSlotId, originOf } from './keyOrigin';
import { BUILT_IN_SOURCE, protocolIdOf } from './providerRegistry';

/** What 3.x let the user move (raw values, as the configuration and the environment hold them). */
export interface AdoptionOverrides {
  /** `OPENAI_BASE_URL` of the environment (only the `openai` provider). */
  readonly openaiBaseUrl?: unknown;
  /** The setting `customBaseUrl` (only `custom`). */
  readonly customBaseUrl?: unknown;
  /** The setting `ollamaUrl` (only `ollama`). */
  readonly ollamaUrl?: unknown;
  /** The stored protocol of the ACTIVE provider when the id is the active provider (`openai` or `anthropic`), else undefined. */
  readonly activeProtocol?: unknown;
}

interface Template {
  /** The address of the template for each stored protocol it offers. */
  readonly addresses: Readonly<Partial<Record<'openai' | 'anthropic', string>>>;
  /** The stored protocols in the order of the template (the first is the one it starts on). */
  readonly order: readonly ('openai' | 'anthropic')[];
}
/** The template of a built-in id, read from the bundled text every time (a call per provider per start: no cache, so nothing can go stale or be read from anywhere else). */
function templateOf(id: string): Template | null {
  try {
    const provider = BUILT_IN_SOURCE.get(id);
    if (provider === null || provider.id !== id) return null;
    const addresses: Partial<Record<'openai' | 'anthropic', string>> = {};
    const order: ('openai' | 'anthropic')[] = [];
    for (const entry of implementedProtocols(provider.protocols, 'cli')) {
      for (const stored of ['openai', 'anthropic'] as const) {
        if (protocolIdOf(stored) === entry.protocol && addresses[stored] === undefined && entry.baseUrl) {
          addresses[stored] = entry.baseUrl;
          order.push(stored);
        }
      }
    }
    return { addresses, order };
  } catch {
    return null;
  }
}

const trimmedBase = (value: unknown): string => (typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '');

/** The address 3.x would have sent to for (id, stored protocol), overrides applied: `resolveBaseUrl` of 3.x, over the TEMPLATE. */
function addressOf(id: string, stored: 'openai' | 'anthropic', template: Template, overrides: AdoptionOverrides): string | null {
  const fallback = template.addresses[stored] ?? null;
  if (stored !== 'openai') return fallback;
  if (id === 'ollama') {
    const configured = typeof overrides.ollamaUrl === 'string' && overrides.ollamaUrl !== '' ? overrides.ollamaUrl : 'http://localhost:11434';
    return `${configured.replace(/\/+$/, '')}/v1`;
  }
  if (id === 'custom') {
    const configured = trimmedBase(overrides.customBaseUrl);
    return configured || fallback;
  }
  if (id === 'openai') {
    const env = trimmedBase(overrides.openaiBaseUrl);
    if (env) return env;
  }
  return fallback;
}

/**
 * The origin a 3.x key of `id` is adopted at, or null when there is none (no template for the id, or an address without an origin). Pure: no registry, no configuration, no environment.
 */
export function adoptionOriginOf(id: string, overrides: AdoptionOverrides = {}): string | null {
  if (!isSlotId(id)) return null;
  const template = templateOf(id);
  if (template === null) return null;
  const tries: Array<'openai' | 'anthropic'> = [];
  if (overrides.activeProtocol === 'openai' || overrides.activeProtocol === 'anthropic') tries.push(overrides.activeProtocol);
  if (template.order.length > 0) tries.push(template.order[0]);
  for (const stored of tries) {
    const origin = originOf(addressOf(id, stored, template, overrides));
    if (origin !== null) return origin;
  }
  return null;
}
