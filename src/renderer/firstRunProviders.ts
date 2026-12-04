import { originOf } from '../config/keyOrigin';
import { defaultStoredProtocol, listProviders, type StoredProtocol } from '../config/providerRegistry';
import { authModeFor, defaultBaseUrlFor } from '../config/providerRequest';

export interface LoginTarget {
  readonly protocol: StoredProtocol;
  readonly origin: string;
  readonly keyMode: 'required' | 'optional' | 'none';
}

export type LoginFlowProvider = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly subscribeUrl?: string;
} & ({ readonly target: LoginTarget; readonly refusal?: never } | { readonly target: null; readonly refusal: string });

/** A read of the installed registry, not a catalogue or a config/keychain initialiser.
 * Keeping the active provider keeps its protocol and model; switching starts on the new provider's default protocol. */
export function firstRunProviders(activeId: string, activeProtocol: unknown): LoginFlowProvider[] {
  return listProviders().map(({ id, name, description, keyUrl, unusable }) => {
    const item = { id, name, description, subscribeUrl: keyUrl };
    const protocol = id === activeId ? activeProtocol : defaultStoredProtocol(id);
    if (unusable || (protocol !== 'openai' && protocol !== 'anthropic')) {
      return { ...item, target: null, refusal: unusable ?? 'No usable protocol selected.' };
    }
    // keyOriginOf can fall back to a different entry. Only the entry we will actually select counts here.
    const origin = originOf(defaultBaseUrlFor(id, protocol));
    if (origin === null) return { ...item, target: null, refusal: 'No usable address for this protocol. Fix providers.json.' };
    const auth = authModeFor(id, protocol);
    return { ...item, target: { protocol, origin, keyMode: auth === 'none' ? 'none' : auth === 'bearer-optional' ? 'optional' : 'required' } };
  });
}
