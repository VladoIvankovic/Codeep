/**
 * The route admitted by trackRun is the one the transport uses: another terminal can write the shared selection between the admission and the request, and a
 * second read of the configuration would then see it. The configuration answers `other`/anthropic here; admission returns `approved`/openai. resolveBaseUrl
 * stops each call before any network.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  values: { provider: 'other', protocol: 'anthropic', model: 'm-1' } as Record<string, unknown>,
  resolve: vi.fn((_id: string, _proto: string): string | null => { throw new Error('stop-before-network'); }),
}));

vi.mock('../config/index', async (importOriginal) => {
  const real = await importOriginal<typeof import('../config/index')>();
  const realGet = real.config.get.bind(real.config);
  const config = new Proxy(real.config, {
    get(target, prop, receiver) {
      if (prop === 'get') return (key: string) => (key in h.values ? h.values[key] : realGet(key as never));
      return Reflect.get(target, prop, receiver);
    },
  });
  return { ...real, config, resolveBaseUrl: h.resolve };
});

import { chat } from './index';
import { planTasks } from '../utils/taskPlanner';
import { resetRunTracker, setRunPreflight } from '../config/runTracker';

afterEach(() => { resetRunTracker(); h.resolve.mockClear(); });

describe('the transport sends to the admitted route, not to a later read of the shared selection', () => {
  it('chat(): config flips after admission, request still resolves the admitted provider and protocol', async () => {
    setRunPreflight(null, () => ({ providerId: 'approved', protocol: 'openai' }));
    await expect(chat('hi', [])).rejects.toThrow();
    expect(h.resolve).toHaveBeenCalled();
    expect(h.resolve.mock.calls[0]).toEqual(['approved', 'openai']);
  });
  it('planTasks() without a runtime pin: uses the admitted route', async () => {
    setRunPreflight(null, () => ({ providerId: 'approved', protocol: 'openai' }));
    await planTasks('build a thing with many words', { name: 'p', type: 'node', structure: '' }).catch(() => undefined);
    expect(h.resolve).toHaveBeenCalled();
    expect(h.resolve.mock.calls[0]).toEqual(['approved', 'openai']);
  });
});
