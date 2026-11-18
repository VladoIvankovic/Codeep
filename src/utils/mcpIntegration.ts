/**
 * MCP (Model Context Protocol) integration for Z.AI and MiniMax.
 *
 * Provides config discovery and API call helpers used by toolExecution.ts.
 */

import { config, getApiKey } from '../config/index';
import { originOf } from '../config/keyOrigin';
import { getProviderMcpEndpoints, PROVIDERS } from '../config/providers';
import { redirectRefusalSentence, sameOriginFetch } from '../config/sameOriginFetch';
import type { SameOriginInit, SameOriginResult } from '../config/sameOriginFetch';
import { RedirectRefusedError } from '../api/apiError';

/**
 * One request of a hosted tool through the helper of every provider request (step 3.5c2 O5, owner Q3): the body carries the user's prompt or image, so a redirect is
 * followed only within the address and a refused one is a RedirectRefusedError naming `service` and the origins. No way out: these addresses are Codeep's own
 * (the 3.x table), not the user's providers.json.
 */
async function hostedToolRequest(url: string, init: SameOriginInit, service: string): Promise<Response> {
  const sent: SameOriginResult = await sameOriginFetch(url, init);
  if (!sent.ok) throw new RedirectRefusedError(redirectRefusalSentence(sent.refused, { name: service, id: null, protocol: null, baseUrl: null, entries: 0 }), sent.refused);
  return sent.response;
}

// MCP API response shapes
export interface McpContentItem { text?: string }
export interface MinimaxApiResponse { content?: McpContentItem[] }
export interface ZaiMcpResponse {
  error?: { message?: string };
  result?: { content?: McpContentItem[] } | string;
}

// Z.AI MCP tool names (available when user has any Z.AI API key)
export const ZAI_MCP_TOOLS = ['web_search', 'web_read', 'github_read'];

// Z.AI Vision tool names (available when user has any Z.AI API key)
export const ZAI_VISION_TOOLS = ['zai_analyze_image'];

// Z.AI provider IDs that have MCP endpoints
export const ZAI_PROVIDER_IDS = ['z.ai', 'z.ai-cn'];

// All Z.AI provider IDs (including pay-per-use)
export const ZAI_ALL_PROVIDER_IDS = ['z.ai', 'z.ai-api', 'z.ai-cn', 'z.ai-cn-api'];

// MiniMax MCP tool names (available when user has any MiniMax API key)
export const MINIMAX_MCP_TOOLS = ['minimax_web_search', 'minimax_understand_image'];

// MiniMax provider IDs
export const MINIMAX_PROVIDER_IDS = ['minimax', 'minimax-cn'];

/**
 * Find a Z.AI provider that has an API key configured.
 * Returns the provider ID and API key, or null if none found.
 * Prefers the active provider if it's Z.AI, otherwise checks all Z.AI providers.
 */
export function getZaiMcpConfig(): { providerId: string; apiKey: string; endpoints: { webSearch: string; webReader: string; zread: string } } | null {
  // First check if active provider is Z.AI
  const activeProvider = config.get('provider');
  if (ZAI_PROVIDER_IDS.includes(activeProvider)) {
    const found = zaiMcpFor(activeProvider);
    if (found) return found;
  }

  // Otherwise check all Z.AI providers for a configured key
  for (const pid of ZAI_PROVIDER_IDS) {
    const found = zaiMcpFor(pid);
    if (found) return found;
  }

  return null;
}

/** The key of (provider, the origin the hosted tool is sent to): the three endpoints must share one origin, and the key is that origin's (SCHEMA 16.1, step 3.4 L14). */
function zaiMcpFor(pid: string): { providerId: string; apiKey: string; endpoints: { webSearch: string; webReader: string; zread: string } } | null {
  const endpoints = getProviderMcpEndpoints(pid);
  if (!(endpoints?.webSearch && endpoints?.webReader && endpoints?.zread)) return null;
  const origin = originOf(endpoints.webSearch);
  if (origin === null || originOf(endpoints.webReader) !== origin || originOf(endpoints.zread) !== origin) return null;
  const key = getApiKey(pid, origin);
  return key ? { providerId: pid, apiKey: key, endpoints: endpoints as { webSearch: string; webReader: string; zread: string } } : null;
}

/**
 * Check if Z.AI MCP tools are available (user has any Z.AI API key)
 */
export function hasZaiMcpAccess(): boolean {
  return getZaiMcpConfig() !== null;
}

/**
 * Find a MiniMax provider that has an API key configured.
 * Returns the base host URL and API key, or null if none found.
 */
export function getMinimaxMcpConfig(): { host: string; apiKey: string } | null {
  // First check if active provider is MiniMax
  const activeProvider = config.get('provider');
  if (MINIMAX_PROVIDER_IDS.includes(activeProvider)) {
    const baseUrl = PROVIDERS[activeProvider]?.protocols?.openai?.baseUrl;
    const key = baseUrl ? getApiKey(activeProvider, originOf(baseUrl)) : '';
    if (key && baseUrl) {
      const host = baseUrl.replace(/\/v1\/?$/, '');
      return { host, apiKey: key };
    }
  }

  // Otherwise check all MiniMax providers
  for (const pid of MINIMAX_PROVIDER_IDS) {
    const baseUrl = PROVIDERS[pid]?.protocols?.openai?.baseUrl;
    const key = baseUrl ? getApiKey(pid, originOf(baseUrl)) : '';
    if (key && baseUrl) {
      const host = baseUrl.replace(/\/v1\/?$/, '');
      return { host, apiKey: key };
    }
  }

  return null;
}

/**
 * Check if MiniMax MCP tools are available
 */
export function hasMinimaxMcpAccess(): boolean {
  return getMinimaxMcpConfig() !== null;
}

/**
 * Call a MiniMax MCP REST API endpoint
 */
export async function callMinimaxApi(host: string, path: string, body: Record<string, unknown>, apiKey: string, service = 'MiniMax'): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60000);

  try {
    const response = await hostedToolRequest(`${host}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    }, service);

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new Error(`MiniMax API error ${response.status}: ${errorText || response.statusText}`);
    }

    const data = await response.json() as MinimaxApiResponse;

    if (data.content && Array.isArray(data.content)) {
      return data.content.map((c) => c.text || '').join('\n');
    }
    return JSON.stringify(data);
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Find a Z.AI provider (any variant) that has an API key configured.
 * Used for vision tool access which works with all Z.AI providers.
 */
export function getZaiVisionConfig(): { baseUrl: string; apiKey: string } | null {
  const activeProvider = config.get('provider');
  if (ZAI_ALL_PROVIDER_IDS.includes(activeProvider)) {
    const baseUrl = PROVIDERS[activeProvider]?.protocols?.openai?.baseUrl;
    const key = baseUrl ? getApiKey(activeProvider, originOf(baseUrl)) : '';
    if (key && baseUrl) return { baseUrl, apiKey: key };
  }
  for (const pid of ZAI_ALL_PROVIDER_IDS) {
    const baseUrl = PROVIDERS[pid]?.protocols?.openai?.baseUrl;
    const key = baseUrl ? getApiKey(pid, originOf(baseUrl)) : '';
    if (key && baseUrl) return { baseUrl, apiKey: key };
  }
  return null;
}

/**
 * Check if Z.AI Vision tools are available
 */
export function hasZaiVisionAccess(): boolean {
  return getZaiVisionConfig() !== null;
}

/**
 * Call Z.AI vision API (OpenAI-compatible chat completions with image content)
 */
export async function callZaiVisionApi(baseUrl: string, apiKey: string, prompt: string, imageUrl: string, service = 'Z.AI'): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60000);

  try {
    const response = await hostedToolRequest(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: 'glm-4.6v-flash',
        messages: [{
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: imageUrl } },
            { type: 'text', text: prompt },
          ],
        }],
      }),
      signal: controller.signal,
    }, service);

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new Error(`Z.AI Vision API error ${response.status}: ${errorText || response.statusText}`);
    }

    const data = await response.json() as { choices?: { message?: { content?: string } }[] };
    return data.choices?.[0]?.message?.content || JSON.stringify(data);
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Call a Z.AI MCP endpoint via JSON-RPC 2.0
 */
export async function callZaiMcp(endpoint: string, toolName: string, args: Record<string, unknown>, apiKey: string, service = 'Z.AI'): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60000);

  try {
    const response = await hostedToolRequest(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now().toString(),
        method: 'tools/call',
        params: { name: toolName, arguments: args },
      }),
      signal: controller.signal,
    }, service);

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new Error(`MCP error ${response.status}: ${errorText || response.statusText}`);
    }

    const data = await response.json() as ZaiMcpResponse;
    if (data.error) {
      throw new Error(data.error.message || JSON.stringify(data.error));
    }

    const result = data.result;
    if (result && typeof result === 'object' && Array.isArray(result.content)) {
      return result.content.map((c) => c.text || '').join('\n');
    }
    return typeof result === 'string' ? result : JSON.stringify(result);
  } finally {
    clearTimeout(timeout);
  }
}
