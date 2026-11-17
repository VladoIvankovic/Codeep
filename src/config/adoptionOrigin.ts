/**
 * The origin a 3.x key is bound to when it is adopted (Codeep 4.0, phase 3, step 3.5b1 O11; SCHEMA 16.1, 19.1).
 *
 * A key of 3.x (`api-key-<id>` in the keychain, `apiKeys[<id>]`, `providerApiKeys`, `apiKey`) belongs to the address 3.x really sent it to: "a key is never bound to an origin it was not
 * used with" (SCHEMA 19.1). That address is the one of the BUILT-IN TEMPLATE of the id (3.x had no other), moved by the three overrides 3.x knew: `OPENAI_BASE_URL` (the `openai`
 * provider), `customBaseUrl` (`custom`) and `ollamaUrl` (`ollama`), all on the OpenAI protocol only.
 *
 * Since step 3.6a (decision O4) those three are NOT read here or by the caller as they are now: the migration (config/providerMigration.ts) wrote them into providers.json once and
 * RECORDED what it wrote (`migratedAddresses`), and the caller (config/index.ts `adoptionOriginFor`) hands in that recorded address as `chatAddress`. So the key is bound to
 * the address the requests go to, whatever the shell of the adopting process exports. When there is NO record (a file from before the migration, a lost record) the caller hands in
 * the address 3.x would use now (the live settings through the migration's rule), never the address the file gives: the file is untrusted (review C-1 of 3.6a). A setting the
 * migration refused (`'rejected'`), recorded or live, adopts nothing (`rejected`): the key stays in its 3.x record until the user sets an address.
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

/** The ids whose OpenAI-chat address 3.x let the user move (the migration carries it into the file: config/providerMigration.ts). */
const MOVABLE: readonly string[] = ['openai', 'custom', 'ollama'];

/** What moves the address of a 3.x key away from its template (step 3.6a O4). */
export interface AdoptionOverrides {
  /**
   * For `openai`, `custom` and `ollama` only (ignored for any other id): the address of the id's OpenAI-chat entry the migration WROTE (its record), or, when there is no record,
   * the one it WOULD write from the live 3.x settings (never the file's). Not a string or empty: the template's address.
   */
  readonly chatAddress?: unknown;
  /** For `openai`, `custom` and `ollama` only: the migration refused (or would refuse) the 3.x setting of this id. Nothing is adopted (SCHEMA 19.1: never bound to an address it was not used with). */
  readonly rejected?: boolean;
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

/** The address 3.x sent to for (id, stored protocol): the TEMPLATE's, except the OpenAI-chat address of `openai`, `custom` and `ollama`, which the migration carried (O4). */
function addressOf(id: string, stored: 'openai' | 'anthropic', template: Template, overrides: AdoptionOverrides): string | null {
  const fallback = template.addresses[stored] ?? null;
  if (stored !== 'openai' || !MOVABLE.includes(id)) return fallback;
  return typeof overrides.chatAddress === 'string' && overrides.chatAddress !== '' ? overrides.chatAddress : fallback;
}

/**
 * The origin a 3.x key of `id` is adopted at, or null when there is none (no template for the id, or an address without an origin). Pure: no registry, no configuration, no environment.
 */
export function adoptionOriginOf(id: string, overrides: AdoptionOverrides = {}): string | null {
  if (!isSlotId(id)) return null;
  if (overrides.rejected === true && MOVABLE.includes(id)) return null;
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
