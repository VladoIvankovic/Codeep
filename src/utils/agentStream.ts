/**
 * Agent streaming handlers for OpenAI and Anthropic protocols.
 *
 * Parses SSE streams and accumulates tool calls from deltas.
 */

import { recordTokenUsage, extractOpenAIUsage, extractAnthropicUsage } from './tokenTracker';
import { completionWithGap, reportedCostFor } from './kindRules';
import { providerKind } from '../config/providerRegistry';
import { parseOpenAIToolCalls, parseAnthropicToolCalls, parseToolCalls } from './toolParsing';
import { ToolCall } from './tools';
import type { NativeTurn } from '../api/responses';
import { anthropicRefusalNotice } from '../api/anthropicContent';
import { logger } from './logger';

// Debug logging helper - writes to log file when CODEEP_DEBUG=1
const debug = (...args: unknown[]) => {
  if (process.env.CODEEP_DEBUG === '1') {
    logger.debug(args.map(String).join(' '));
  }
};

// Response from agent chat - includes both content and tool calls
export interface AgentChatResponse {
  content: string;
  toolCalls: ToolCall[];
  usedNativeTools: boolean;
  /** Responses API turns only: the output items to replay within this run,
   *  and the calls the agent could not run but must still answer. */
  native?: NativeTurn;
  /** Responses API turns only: why the reply stopped short
   *  ("max_output_tokens", "content_filter", …). */
  incompleteReason?: string;
}

function tryParseJSON(str: string): Record<string, unknown> {
  try {
    return JSON.parse(str);
  } catch {
    return {};
  }
}

/**
 * Handle streaming response (text-based fallback, no native tools)
 */
export async function handleStream(
  body: ReadableStream<Uint8Array>,
  protocol: string,
  onChunk: (chunk: string) => void
): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let buffer = '';
  let refusal: string | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      if (line.startsWith('data: ')) {
        const data = line.slice(6);
        if (data === '[DONE]') continue;

        try {
          const parsed = JSON.parse(data);
          let content: string | undefined;

          if (protocol === 'openai') {
            content = parsed.choices?.[0]?.delta?.content;
          } else if (parsed.type === 'content_block_delta') {
            // `thinking_delta` carries `thinking`, not `text`, so only the
            // reply's own text gets here.
            content = parsed.delta?.text;
          } else if (parsed.type === 'message_delta') {
            refusal = anthropicRefusalNotice(parsed.delta?.stop_reason, parsed.delta?.stop_details) ?? refusal;
          }

          if (content) {
            chunks.push(content);
            onChunk(content);
          }
        } catch {
          // Skip parse errors
        }
      }
    }
  }

  // An Anthropic decline (HTTP 200, stop_reason "refusal"): the notice is the
  // reply, so the agent loop ends on it instead of re-sending the request.
  if (refusal) {
    onChunk(chunks.length > 0 ? `\n\n${refusal}` : refusal);
    return refusal;
  }

  return chunks.join('');
}

/**
 * Handle OpenAI streaming response with tool call accumulation
 */
export async function handleOpenAIAgentStream(
  body: ReadableStream<Uint8Array>,
  onChunk: (chunk: string) => void,
  model: string,
  providerId: string
): Promise<AgentChatResponse> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';

  const toolCallMap: Map<number, { id: string; name: string; arguments: string }> = new Map();
  let usageData: Record<string, unknown> | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const data = line.slice(6);
      if (data === '[DONE]') continue;

      try {
        const parsed = JSON.parse(data);

        if (parsed.usage) {
          usageData = parsed;
        }

        const delta = parsed.choices?.[0]?.delta;
        if (!delta) continue;

        if (delta.content) {
          content += delta.content;
          onChunk(delta.content);
        }

        if (delta.tool_calls) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            if (!toolCallMap.has(idx)) {
              toolCallMap.set(idx, { id: tc.id || '', name: tc.function?.name || '', arguments: '' });
            }
            const entry = toolCallMap.get(idx)!;
            if (tc.id) entry.id = tc.id;
            if (tc.function?.name) entry.name = tc.function.name;
            if (tc.function?.arguments) entry.arguments += tc.function.arguments;
          }
        }
      } catch {
        // Ignore parse errors
      }
    }
  }

  if (usageData) {
    // The kind of the provider matters: Google's compat usage leaves thinking out of
    // completion_tokens (see completionWithGap in kindRules.ts).
    const kind = providerKind(providerId);
    const usage = completionWithGap(kind, extractOpenAIUsage(usageData));
    if (usage) {
      recordTokenUsage(usage, model, providerId, reportedCostFor(kind, usageData));
    }
  }

  const rawToolCalls = Array.from(toolCallMap.values()).map(tc => ({
    id: tc.id,
    type: 'function' as const,
    function: { name: tc.name, arguments: tc.arguments },
  }));

  const toolCalls = parseOpenAIToolCalls(rawToolCalls);

  debug('Stream parsed tool calls:', toolCalls.length, toolCalls.map(t => t.tool));

  if (toolCalls.length === 0 && content) {
    const textToolCalls = parseToolCalls(content);
    if (textToolCalls.length > 0) {
      return { content, toolCalls: textToolCalls, usedNativeTools: false };
    }
  }

  return { content, toolCalls, usedNativeTools: true };
}

/**
 * Handle Anthropic streaming response with tool call accumulation
 */
export async function handleAnthropicAgentStream(
  body: ReadableStream<Uint8Array>,
  onChunk: (chunk: string) => void,
  model: string,
  providerId: string
): Promise<AgentChatResponse> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';

  const contentBlocks: Array<{ type: string; id?: string; name?: string; input?: Record<string, unknown> }> = [];
  let currentBlockType = '';
  let currentToolName = '';
  let currentToolId = '';
  let currentToolInput = '';
  let usageData: Record<string, unknown> | null = null;
  let refusal: string | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const data = line.slice(6);

      try {
        const parsed = JSON.parse(data);

        // message_start has input tokens (incl. cache create/read fields if
        // prompt caching is in use); message_delta has output tokens —
        // merge both so extractAnthropicUsage sees the full picture.
        if (parsed.type === 'message_start' && parsed.message?.usage) {
          const u = parsed.message.usage;
          usageData = {
            usage: {
              input_tokens: u.input_tokens || 0,
              output_tokens: 0,
              cache_creation_input_tokens: u.cache_creation_input_tokens || 0,
              cache_read_input_tokens: u.cache_read_input_tokens || 0,
            },
          };
        } else if (parsed.type === 'message_delta' && parsed.usage) {
          const prev: Record<string, number> = (usageData as { usage?: Record<string, number> } | null)?.usage ?? {};
          usageData = {
            usage: {
              input_tokens: prev.input_tokens || 0,
              output_tokens: parsed.usage.output_tokens || 0,
              cache_creation_input_tokens: prev.cache_creation_input_tokens || 0,
              cache_read_input_tokens: prev.cache_read_input_tokens || 0,
            },
          };
        }

        // The stop reason arrives on message_delta too — a decline is HTTP 200
        // with stop_reason "refusal" (see anthropicRefusalNotice).
        if (parsed.type === 'message_delta') {
          refusal = anthropicRefusalNotice(parsed.delta?.stop_reason, parsed.delta?.stop_details) ?? refusal;
        }

        if (parsed.type === 'content_block_start') {
          const block = parsed.content_block;
          if (block.type === 'text') {
            currentBlockType = 'text';
          } else if (block.type === 'tool_use') {
            currentBlockType = 'tool_use';
            currentToolName = block.name || '';
            currentToolId = block.id || '';
            currentToolInput = '';
          }
        } else if (parsed.type === 'content_block_delta') {
          if (currentBlockType === 'text' && parsed.delta?.text) {
            content += parsed.delta.text;
            onChunk(parsed.delta.text);
          } else if (currentBlockType === 'tool_use' && parsed.delta?.partial_json) {
            currentToolInput += parsed.delta.partial_json;
          }
        } else if (parsed.type === 'content_block_stop') {
          if (currentBlockType === 'tool_use') {
            contentBlocks.push({
              type: 'tool_use',
              id: currentToolId,
              name: currentToolName,
              input: tryParseJSON(currentToolInput),
            });
          }
          currentBlockType = '';
        }
      } catch {
        // Ignore parse errors
      }
    }
  }

  if (usageData) {
    const usage = extractAnthropicUsage(usageData);
    if (usage) recordTokenUsage(usage, model, providerId);
  }

  // A refused turn runs no tools — "a refusal can cut a tool_use off
  // mid-input" (Anthropic) — and its notice, not the partial text, is the
  // reply. The notice ends a sentence, so runAgent takes it as final.
  if (refusal) {
    onChunk(content ? `\n\n${refusal}` : refusal);
    return { content: refusal, toolCalls: [], usedNativeTools: true };
  }

  const toolCalls = parseAnthropicToolCalls(contentBlocks);
  return { content, toolCalls, usedNativeTools: true };
}
