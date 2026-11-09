/**
 * The hosted tools (Z.AI MCP, MiniMax, Z.AI vision) ask for the key of (provider, the origin of the address they send to) and of no other origin
 * (step 3.4, L14; SCHEMA 16.1). Keys are stored through the real configuration (the fake keychain of vitest.setup.ts); only the endpoints of one provider are
 * overridden in the test that needs an address on two origins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const endpoints = vi.hoisted(() => ({ override: {} as Record<string, { webSearch: string; webReader: string; zread: string } | undefined> }));
vi.mock('../config/providers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../config/providers')>();
  return {
    ...actual,
    getProviderMcpEndpoints: vi.fn((id: string) => (Object.prototype.hasOwnProperty.call(endpoints.override, id) ? endpoints.override[id] : actual.getProviderMcpEndpoints(id))),
  };
});

import { clearApiKey, config, setApiKey } from '../config/index';
import { getMinimaxMcpConfig, getZaiMcpConfig, getZaiVisionConfig } from './mcpIntegration';

const IDS = ['z.ai', 'z.ai-api', 'z.ai-cn', 'z.ai-cn-api', 'minimax', 'minimax-cn'];
const ZAI = 'https://api.z.ai';
const ZAI_CN = 'https://open.bigmodel.cn';
const MINIMAX = 'https://api.minimax.io';
const saved = { provider: config.get('provider') };

beforeEach(async () => {
  endpoints.override = {};
  for (const id of IDS) await clearApiKey(id);
  config.set('provider', 'openai');
});
afterEach(async () => {
  for (const id of IDS) await clearApiKey(id);
  config.set('provider', saved.provider);
});

describe('getZaiMcpConfig', () => {
  it('finds a key stored for the origin of the endpoints, with the provider it belongs to', async () => {
    await setApiKey('zai-key-0123456789', 'z.ai', ZAI);
    const found = getZaiMcpConfig();
    expect(found?.providerId).toBe('z.ai');
    expect(found?.apiKey).toBe('zai-key-0123456789');
    expect(found?.endpoints.webSearch.startsWith(`${ZAI}/`)).toBe(true);
  });

  it('does not use a key bound to another origin of the same provider', async () => {
    await setApiKey('zai-key-ELSEWHERE-0123', 'z.ai', 'http://elsewhere.example.test');
    expect(getZaiMcpConfig()).toBeNull();
  });

  it('prefers the active provider, and otherwise the first Z.AI provider that has a key at its own origin', async () => {
    await setApiKey('zai-key-0123456789', 'z.ai', ZAI);
    await setApiKey('zai-cn-key-0123456789', 'z.ai-cn', ZAI_CN);
    config.set('provider', 'z.ai-cn');
    expect(getZaiMcpConfig()?.providerId).toBe('z.ai-cn');
    config.set('provider', 'openai');
    expect(getZaiMcpConfig()?.apiKey).toBeDefined();
    await clearApiKey('z.ai');
    expect(getZaiMcpConfig()).toMatchObject({ providerId: 'z.ai-cn', apiKey: 'zai-cn-key-0123456789' });
  });

  it('does not send a key to an endpoint on another origin than the one the key is bound to, and refuses endpoints on two origins', async () => {
    await setApiKey('zai-key-0123456789', 'z.ai', ZAI);
    endpoints.override['z.ai'] = { webSearch: 'https://tools.example.test/search', webReader: 'https://tools.example.test/read', zread: 'https://tools.example.test/zread' };
    expect(getZaiMcpConfig()).toBeNull();
    endpoints.override['z.ai'] = { webSearch: `${ZAI}/search`, webReader: `${ZAI}/read`, zread: 'https://tools.example.test/zread' };
    expect(getZaiMcpConfig()).toBeNull();
    endpoints.override['z.ai'] = { webSearch: `${ZAI}/search`, webReader: 'https://tools.example.test/read', zread: `${ZAI}/zread` };
    expect(getZaiMcpConfig()).toBeNull();
    endpoints.override['z.ai'] = { webSearch: `${ZAI}/search`, webReader: `${ZAI}/read`, zread: `${ZAI}/zread` };
    expect(getZaiMcpConfig()?.apiKey).toBe('zai-key-0123456789');
  });
});

describe('getMinimaxMcpConfig and getZaiVisionConfig', () => {
  it('MiniMax: the key of the origin of its OpenAI-protocol address, the host without /v1', async () => {
    await setApiKey('mm-key-0123456789', 'minimax', MINIMAX);
    expect(getMinimaxMcpConfig()).toEqual({ host: MINIMAX, apiKey: 'mm-key-0123456789' });
    await clearApiKey('minimax');
    await setApiKey('mm-key-ELSEWHERE-01234', 'minimax', 'http://elsewhere.example.test');
    expect(getMinimaxMcpConfig()).toBeNull();
  });

  it('MiniMax: the active provider is tried first, then the others; a key at the wrong origin of the active one falls through to nothing', async () => {
    await setApiKey('mm-cn-key-0123456789', 'minimax-cn', 'https://api.minimaxi.com');
    config.set('provider', 'minimax');
    expect(getMinimaxMcpConfig()).toEqual({ host: 'https://api.minimaxi.com', apiKey: 'mm-cn-key-0123456789' });
  });

  it('Z.AI vision: the key of the origin of the provider\'s OpenAI-protocol address, and not a key of another origin', async () => {
    await setApiKey('zai-key-0123456789', 'z.ai-api', ZAI);
    const found = getZaiVisionConfig();
    expect(found?.apiKey).toBe('zai-key-0123456789');
    expect(found?.baseUrl.startsWith(`${ZAI}/`)).toBe(true);
    await clearApiKey('z.ai-api');
    await setApiKey('zai-key-ELSEWHERE-0123', 'z.ai-api', 'http://elsewhere.example.test');
    expect(getZaiVisionConfig()).toBeNull();
  });

  it('Z.AI vision: the active provider is preferred when it has a key', async () => {
    await setApiKey('zai-key-0123456789', 'z.ai', ZAI);
    await setApiKey('zai-cn-key-0123456789', 'z.ai-cn-api', ZAI_CN);
    config.set('provider', 'z.ai-cn-api');
    expect(getZaiVisionConfig()?.apiKey).toBe('zai-cn-key-0123456789');
  });
});
