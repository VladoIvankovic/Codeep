/**
 * The one place where the address corpus (address.ts, step 3.3e V0) looks INSIDE a RequestTarget.
 *
 * The corpus is recorded from the code at HEAD cf65fa3 (before any caller moved) and compared with the code as it is now. The two
 * trees differ in the shape of the snapshot (3.14.0: `authHeader` + `apiKey`, the callers built the headers; now: `auth` + `headers`),
 * so this file exists twice: the PRE version (snapshots/v4/phase3/step33e/evidence/addressFacade.pre.ts) is copied over this one by
 * the recorder; this one names the fields of the snapshot today. Both project the snapshot onto the same WIRE-LEVEL facts: the key
 * it carries and the auth headers it implies (lower-case name -> value, the invented key masked). Everything else the corpus runs is
 * a real caller.
 */
import { snapshotRequestTarget } from '../../api/requestTarget';
import { FAKE_KEY } from './corpusMocks';

const show = (key: string): string => (key === '' ? '<empty>' : key.split(FAKE_KEY).join('<KEY>'));

export const facade = {
  snapshot: (provider: string, stored: 'openai' | 'anthropic', base: string): Record<string, unknown> => {
    const target = snapshotRequestTarget(provider, stored, base);
    const auth: Record<string, string> = {};
    for (const [name, value] of Object.entries(target.headers)) {
      const lower = name.toLowerCase();
      if (lower === 'authorization' || lower === 'x-api-key') auth[lower] = show(value);
    }
    return { providerId: target.providerId, protocol: target.protocol, baseUrl: target.baseUrl, key: show(target.apiKey), auth };
  },
};
