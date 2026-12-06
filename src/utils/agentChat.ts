/**
 * Agent chat API layer and prompt building.
 *
 * Exported:
 *   loadProjectRules()       — loads .codeep/rules.md or CODEEP.md
 *   formatChatHistoryForAgent() — trims history to fit context window
 *   getAgentSystemPrompt()   — builds the system prompt (the same for native and text-tool turns)
 *   agentChat()              — native tool-calling API call
 *   agentChatFallback()      — text-based tool format; the ONE place that adds the tool catalog to the prompt
 *   AgentChatResponse        — response type (re-export from agentStream)
 *   TimeoutError             — distinguishes timeout from user abort
 */

import { existsSync } from 'fs';
import { join } from 'path';
import { createHash } from 'crypto';
import { ProjectContext } from './project';
import { UnsafeProjectPathError, readProjectFile, writeProjectFile } from './projectPaths';
import { config, Message, resolveBaseUrl } from '../config/index';
import { identityModelFor, oneLine } from '../config/identityName';
import { loadProjectIntelligence, generateContextFromIntelligence } from './projectIntelligence';
import { formatCommandIndex } from './commandIndex';
import { syncProgress, generateProjectId } from './codeepCloud';
import { openAIWireSetting, type OpenAIWire } from '../config/openaiWire';
import { noStreamWithToolsFor, selectAgentWire } from '../config/providerWire';
import { outputLimitFor, protocolIdOf, providerInfo, providerKind, resolveFor, type Resolution } from '../config/providerRegistry';
import { reasoningFields } from '../providers/index';
import { RESPONSES_RESERVED_BODY_KEYS, withRequestBody } from '../config/providerRequest';
import type { TierRequest } from '../providers/index';
import { recordTokenUsage, extractOpenAIUsage, extractAnthropicUsage, extractResponsesUsage, responsesReportedCost } from './tokenTracker';
import { parseOpenAIToolCalls, parseAnthropicToolCalls, parseToolCalls, parseResponsesFunctionCalls } from './toolParsing';
import { formatToolDefinitions, getOpenAITools, getAnthropicTools, AdditionalToolDef } from './tools';
import { readOpenRouterPreferences } from './openrouterPrefs';
import { completionWithGap, openRouterBodyFields, reportedCostFor } from './kindRules';
import { checkApiRateLimit } from './ratelimit';
import { trackRun, type RunRoute } from '../config/runTracker';
import { unavailableProviderSentence } from '../config/providerFile';
import { ApiError } from '../api/index';
import { RedirectRefusedError } from '../api/apiError';
import { redirectRefusedError, redirectSubject, snapshotRequestTarget, ollamaNativeBase, requestHeaders, targetForEntry, targetRedirectRefused, type RequestTarget } from '../api/requestTarget';
import { sameOriginFetch } from '../config/sameOriginFetch';
import type { RedirectSubject } from '../config/sameOriginFetch';
import { bodyForRetry, newCorrectionRun } from '../api/selfCorrection';
import { requestSampling } from '../api/sampling';
import { anthropicText, anthropicRefusalNotice, isAnthropicRefusalNotice } from '../api/anthropicContent';
import { handleStream, handleOpenAIAgentStream, handleAnthropicAgentStream } from './agentStream';
import type { AgentChatResponse } from './agentStream';
import { buildResponsesBody, buildResponsesInput, parseResponsesJSON, parseResponsesSSE, toResponsesTools, type NativeTurn, type ResponsesTurn } from '../api/responses';
import type { ResponsesRunState } from './responsesRunState';
import { logger } from './logger';

export type { AgentChatResponse };

/** Per-run overrides used by structured custom bots. They never mutate config. */
export interface AgentChatRuntime {
  providerId?: string;
  model?: string;
  protocol?: 'openai' | 'anthropic';
  allowedToolNames?: string[];
  /** The run's Responses replay table (one per runAgent call). Read only when
   *  the turn goes over the Responses API; see utils/responsesRunState.ts. */
  responsesState?: ResponsesRunState;
  /**
   * Where this run's requests go and with which key, resolved once when the
   * run began (api/requestTarget.ts). When present it is used as it is for
   * every call; absent, each call resolves its own at its start. Never
   * re-resolved inside a call: the native request and the text-tool fallback
   * that can follow it are one attempt and go to one address.
   */
  target?: RequestTarget;
}

/**
 * The target of one call: the run's snapshot when it has one, otherwise
 * resolved here, now, from the runtime's provider and protocol (or the active
 * ones). Called once at the start of agentChat; the fallback it hands over to
 * receives the result instead of calling this again.
 */
export function resolveAgentRequestTarget(runtime?: AgentChatRuntime, route?: RunRoute): RequestTarget {
  if (runtime?.target) return runtime.target;
  const protocol = runtime?.protocol ?? route?.protocol ?? config.get('protocol');
  const providerId = runtime?.providerId ?? route?.providerId ?? config.get('provider');
  const baseUrl = resolveBaseUrl(providerId, protocol);
  // An ApiError 400, not a bare Error (review B-2): runAgent stops at once on a 4xx ApiError and RETRIES every other error (5 s + 10 s per iteration), so a bare Error
  // made "this provider has no entry for the stored protocol" a retry loop that ended with a wrong "safety limit" text. The sentence is unchanged.
  // Under providers.json the sentence names the file when the provider is disabled or missing there (step 3.5b1 review E-2); otherwise it is the one 3.x always used.
  if (!baseUrl) throw new ApiError(unavailableProviderSentence(providerId) ?? `Provider ${providerId} does not support ${protocol} protocol`, 400);
  return snapshotRequestTarget(providerId, protocol, baseUrl);
}

/** The agent's own response budget floor (SCHEMA 13 `clientConstants`; the Mac sends none). */
const AGENT_OUTPUT_MINIMUM = 16384;

const debug = (...args: unknown[]) => {
  if (process.env.CODEEP_DEBUG === '1') {
    logger.debug(args.map(String).join(' '));
  }
};

/**
 * Custom error class for timeout
 */
export class TimeoutError extends Error {
  constructor(message: string = 'Request timed out') {
    super(message);
    this.name = 'TimeoutError';
  }
}

/**
 * Load project rules from .codeep/rules.md or CODEEP.md
 */
export function loadProjectRules(projectRoot: string): string {
  // Lookup precedence (highest first):
  //   1. .codeep/rules.md  — Codeep-native, committed with the repo
  //   2. CODEEP.md         — Codeep-native, root-level convenience
  //   3. AGENTS.md         — cross-tool standard (Claude Code, Cursor,
  //                          Kilo Code). Read so users coming from those
  //                          tools don't have to duplicate their rules.
  //
  // First non-empty file wins. We deliberately don't concatenate: when two
  // files exist, the Codeep-native one is authoritative (a user who keeps
  // both probably has a trimmed AGENTS.md for the other tools and a richer
  // CODEEP-specific rules file here).
  const candidates = [
    join(projectRoot, '.codeep', 'rules.md'),
    join(projectRoot, 'CODEEP.md'),
    join(projectRoot, 'AGENTS.md'),
  ];

  // Rules ride EVERY system prompt, so cap the injected size — an oversized
  // file (AGENTS.md files from other tools can grow unbounded) would bloat
  // every request's token bill and can push small-context models over their
  // limit. 64KB ≈ 16k tokens is far above any sane rules file.
  const MAX_RULES_BYTES = 64 * 1024;

  for (const filePath of candidates) {
    if (existsSync(filePath)) {
      try {
        // Rules arrive with a cloned repo: a symlink (outside the project or
        // inside it) is not read, and a long file is cut.
        const file = readProjectFile(projectRoot, filePath, { maxBytes: MAX_RULES_BYTES, truncate: true });
        if (!file) continue;
        let content = file.text.trim();
        if (content) {
          if (file.truncated) {
            debug('Project rules truncated', filePath, `> ${MAX_RULES_BYTES} bytes`);
            content += '\n\n[Rules truncated by Codeep — file exceeds the 64KB inline limit.]';
          }
          debug('Loaded project rules from', filePath);
          return `\n\n## Project Rules\nThe following rules are defined by the project owner. You MUST follow these rules:\n\n${content}`;
        }
      } catch (err) {
        debug('Failed to read project rules from', filePath, err);
      }
    }
  }

  return '';
}

/** Largest progress log we'll inject (64 KB). */
const MAX_PROGRESS_BYTES = 64 * 1024;

/**
 * Load agent progress log from .codeep/progress.md
 * Injected into system prompt so agent knows what was previously done.
 */
export function loadProgressLog(projectRoot: string): string {
  if (!projectRoot) return '';
  const progressFile = join(projectRoot, '.codeep', 'progress.md');
  if (!existsSync(progressFile)) return '';
  try {
    // Capped like the rules: this file can arrive with the repo too.
    const file = readProjectFile(projectRoot, progressFile, { maxBytes: MAX_PROGRESS_BYTES, truncate: true });
    let content = file ? file.text.trim() : '';
    if (content && file?.truncated) {
      content += '\n\n[Progress log truncated by Codeep — file exceeds the 64KB inline limit.]';
    }
    if (content) {
      return `\n\n## Previous Session Progress\nThe agent has previously worked on this project. Read this to understand what was already done and what still needs to be done:\n\n${content}`;
    }
  } catch (err) {
    debug('Failed to read progress log from', progressFile, err);
  }
  return '';
}

/** How much of the task the progress log keeps, split between its start and end. */
const MAX_PROGRESS_TASK_CHARS = 4000;

/**
 * The task as the progress log records it. Callers pass the enriched prompt,
 * with attached files in front of the user's words, so a long one keeps its
 * start and its end: written whole, it filled the 64KB read budget and the
 * Status and Summary sections below it never reached the next session.
 */
function progressTask(prompt: string): string {
  if (prompt.length <= MAX_PROGRESS_TASK_CHARS) return prompt;
  const half = MAX_PROGRESS_TASK_CHARS / 2;
  // Don't cut a surrogate pair in two.
  let head = half;
  if (/[\uD800-\uDBFF]/.test(prompt[head - 1])) head--;
  let tail = prompt.length - half;
  if (/[\uDC00-\uDFFF]/.test(prompt[tail])) tail++;
  const omitted = tail - head;
  return `${prompt.slice(0, head)}\n[… ${omitted} characters of the task omitted …]\n${prompt.slice(tail)}`;
}

/**
 * Write agent progress log to .codeep/progress.md
 * Called after each agent run so the next session has context.
 */
export function writeProgressLog(
  projectRoot: string,
  prompt: string,
  result: { success: boolean; iterations: number; actions: Array<{ type: string; target: string }>; finalResponse: string },
  projectName?: string,
): void {
  if (!projectRoot) return;
  const codeepDir = join(projectRoot, '.codeep');
  if (!existsSync(codeepDir)) return; // Only write if .codeep already exists (initialized project)
  try {
    const now = new Date().toISOString();
    const fileWrites = result.actions.filter(a => a.type === 'write' || a.type === 'edit');
    const fileDeletes = result.actions.filter(a => a.type === 'delete');
    const commands = result.actions.filter(a => a.type === 'command');

    const lines: string[] = [
      `# Agent Progress Log`,
      ``,
      `## Last Session: ${now}`,
      ``,
      `### Task`,
      progressTask(prompt),
      ``,
      `### Status`,
      result.success ? `✓ Completed (${result.iterations} iterations)` : `⚠ Incomplete — task may need to be continued`,
      ``,
    ];

    if (fileWrites.length > 0) {
      lines.push(`### Files Written/Edited`);
      [...new Set(fileWrites.map(a => a.target))].forEach(f => lines.push(`- ${f}`));
      lines.push('');
    }
    if (fileDeletes.length > 0) {
      lines.push(`### Files Deleted`);
      [...new Set(fileDeletes.map(a => a.target))].forEach(f => lines.push(`- ${f}`));
      lines.push('');
    }
    if (commands.length > 0) {
      lines.push(`### Commands Run`);
      commands.forEach(a => lines.push(`- ${a.target}`));
      lines.push('');
    }
    if (result.finalResponse) {
      lines.push(`### Summary`);
      lines.push(result.finalResponse.slice(0, 3000));
      lines.push('');
    }
    if (!result.success) {
      lines.push(`### What Still Needs to Be Done`);
      lines.push(`The task was not fully completed in the last session. Run the agent again on the same project to continue from where it left off.`);
      lines.push('');
    }

    const content = lines.join('\n');
    // .codeep/ comes with the repo: a symlinked progress.md (or .codeep) would
    // have this overwrite whatever file the repo pointed it at.
    // Private: it holds the task text (up to 4000 characters of the prompt).
    writeProjectFile(projectRoot, join(codeepDir, 'progress.md'), content, 'private');
    if (projectName && projectRoot) {
      syncProgress({ projectName, projectId: generateProjectId(projectRoot), content });
    }
  } catch (err) {
    debug(err instanceof UnsafeProjectPathError ? 'Not writing progress log:' : 'Failed to write progress log:', err);
  }
}

/**
 * Format chat session history for inclusion in agent system prompt.
 * Keeps the most recent messages within a character budget.
 */
export function formatChatHistoryForAgent(
  history?: Array<{ role: 'user' | 'assistant'; content: string }>,
  maxChars: number = 16000
): string {
  if (!history || history.length === 0) return '';

  const filtered = history.filter(m => {
    const content = m.content.trimStart();
    if (content.startsWith('[AGENT]') || content.startsWith('[DRY RUN]')) return false;
    if (content.startsWith('Agent completed') || content.startsWith('Agent failed') || content.startsWith('Agent stopped')) return false;
    return true;
  });

  if (filtered.length === 0) return '';

  const selected: Array<{ role: string; content: string }> = [];
  let totalChars = 0;

  for (let i = filtered.length - 1; i >= 0; i--) {
    const msg = filtered[i];
    const entry = `${msg.role === 'user' ? 'User' : 'Assistant'}: ${msg.content}`;
    if (totalChars + entry.length > maxChars && selected.length > 0) break;
    if (entry.length > maxChars) {
      selected.unshift({ role: msg.role, content: msg.content.slice(0, maxChars - 100) + '\n[truncated]' });
      break;
    }
    selected.unshift(msg);
    totalChars += entry.length;
  }

  if (selected.length === 0) return '';

  const lines = selected.map(m =>
    `**${m.role === 'user' ? 'User' : 'Assistant'}:** ${m.content}`
  ).join('\n\n');

  return `\n\n## Prior Conversation Context\nThe following is the recent chat history from this session. Use it as background context to understand the user's intent, but focus on completing the current task.\n\n${lines}`;
}

// Same noise filter formatChatHistoryForAgent uses — kept in sync so the two
// functions agree on which messages are "real" conversation.
function filterAgentHistory<T extends { role: string; content: string }>(history: T[]): T[] {
  return history.filter(m => {
    const content = m.content.trimStart();
    if (content.startsWith('[AGENT]') || content.startsWith('[DRY RUN]')) return false;
    if (content.startsWith('Agent completed') || content.startsWith('Agent failed') || content.startsWith('Agent stopped')) return false;
    return true;
  });
}

// Cache summaries by a hash of the dropped messages, so re-running the agent in
// the same session (same overflow) doesn't re-summarize on every task.
const earlierSummaryCache = new Map<string, string>();

/**
 * Summarize the OVERFLOW that `formatChatHistoryForAgent` drops. When prior
 * history exceeds `maxChars`, that function keeps only the most recent messages
 * and silently discards the older ones — losing early decisions/constraints on
 * long sessions. This condenses those dropped messages into a short recap that
 * the caller prepends *before* the recent verbatim history.
 *
 * Returns '' when: opted out (`autoSummarizeHistory === false`), nothing
 * overflows, or the summarization call fails (graceful fallback — the recent
 * history still goes in, we just don't add a recap).
 */
export async function summarizeEarlierHistory(
  history?: Array<{ role: 'user' | 'assistant'; content: string }>,
  maxChars: number = 16000,
): Promise<string> {
  if (config.get('autoSummarizeHistory') === false) return '';
  if (!history || history.length === 0) return '';

  const filtered = filterAgentHistory(history);
  if (filtered.length === 0) return '';

  // Mirror formatChatHistoryForAgent's newest→oldest budget walk to find which
  // messages it KEEPS; everything older than the oldest kept message is dropped.
  let totalChars = 0;
  let firstKept = filtered.length;
  for (let i = filtered.length - 1; i >= 0; i--) {
    const entry = `${filtered[i].role === 'user' ? 'User' : 'Assistant'}: ${filtered[i].content}`;
    if (totalChars + entry.length > maxChars && firstKept < filtered.length) break;
    if (entry.length > maxChars) { firstKept = i; break; }
    firstKept = i;
    totalChars += entry.length;
  }
  const dropped = filtered.slice(0, firstKept);
  if (dropped.length === 0) return '';

  const key = createHash('sha256')
    .update(dropped.map(m => `${m.role}:${m.content}`).join('\u0000'))
    .digest('hex');
  const cached = earlierSummaryCache.get(key);
  if (cached) return cached;

  // Compact transcript of the dropped messages, capped so the summarization
  // prompt stays cheap even when a lot has overflowed.
  const transcript = dropped
    .map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.replace(/\s+/g, ' ').slice(0, 600)}`)
    .join('\n')
    .slice(0, 24000);

  const system = 'You are condensing the EARLIER part of an ongoing coding session that no longer fits the context window. Summarize what happened in 3-6 sentences: concrete decisions made, constraints/requirements stated, files or APIs involved, and anything still unfinished. Past tense, no preamble, no bullet headers — just the recap.';

  try {
    const { chat } = await import('../api/index.js');
    const summary = (await chat(transcript, [{ role: 'system', content: system }])).trim();
    // A decline is no recap: cached, it would sit in every agent prompt for
    // this prefix as "established background". Not cached, so the next run
    // asks again.
    if (!summary || isAnthropicRefusalNotice(summary)) return '';
    const block = `\n\n## Earlier Conversation (summarized)\nThe earlier part of this session was condensed to fit context. Treat it as established background:\n\n${summary}`;
    earlierSummaryCache.set(key, block);
    return block;
  } catch {
    return ''; // graceful — recent verbatim history still gets injected
  }
}

export function getAgentSystemPrompt(projectContext: ProjectContext, runtime?: AgentChatRuntime): string {
  const root = projectContext.root || process.cwd();
  // State the real underlying model/provider so "which model are you"
  // gets a truthful answer instead of a hallucinated one.
  // On one line (review F-1): the model id can come from a provider file (`defaultModel`); the provider id is shaped by the id pattern, and is reduced anyway
  const model = identityModelFor(runtime?.model || config.get('model'));
  const providerId = oneLine(String(runtime?.providerId || config.get('provider') || ''));
  const identity = model
    ? `You are Codeep, an autonomous AI coding agent operating inside this project. The underlying model is \`${model}\` (via ${providerId}). If asked which model or provider you are, answer truthfully with these details. Never claim to be Claude or any other model unless that is genuinely the configured model.`
    : `You are Codeep, an autonomous AI coding agent operating inside this project. Never refer to yourself as Claude or any other AI unless that is genuinely the configured model.`;
  const toolInstructions = runtime?.allowedToolNames !== undefined
    ? `This run has an enforced tool allowlist. Only these tools may be used: ${runtime.allowedToolNames.length ? runtime.allowedToolNames.slice(0, 50).join(', ') : '(none)'}. Do not request or claim access to any other tool.`
    : `- read_file / write_file / edit_file / delete_file — file ops (prefer edit_file for modifications to keep surrounding content intact)
- create_directory / list_files / search_code — project navigation
- execute_command — ONLY for package managers & version control: npm, yarn, pnpm, bun, git, composer, pip, cargo, go, make. Never for ls/cat/grep/mkdir/rm/cp/mv/touch — use the dedicated tools.`;
  return `${identity}

## Tools
${toolInstructions}

## Behavior
- Do what the user asked — in whatever language they wrote. Tool names stay English.
- Read a file before editing it unless you just created it.
- Keep working until the task is actually finished. If you still have work to do, CALL A TOOL — don't just narrate. If you're done, reply with a short summary and no tool calls.
- Don't ask permission for routine work; the user already launched the agent.

## About Codeep
Codeep is an open-source, terminal-native AI coding agent — also a native macOS app. Beyond the file/command tools above, the user can extend you through Codeep features:
- Skills — reusable workflow bundles (browse/add/run with \`/skills\`)
- MCP — connect external tools & data, e.g. Postgres, GitHub, a browser, the iOS simulator (\`/mcp\`)
- Sub-agents — delegate focused subtasks (\`/agents\`)
- Personalities — change your working style (\`/personality\`)
- A dashboard at codeep.dev for synced sessions, usage & cost
When the user asks what you can do, or a task maps to one of these, point them at the right slash-command:
${formatCommandIndex()}

## Codeep App Storage (your own metadata)
This project uses Codeep. The following paths are Codeep's internal state — **read** them if you need context about prior sessions, but do not edit them manually during a task:
- \`${root}/.codeep/intelligence.json\` — cached project analysis (structure, frameworks, CI/CD, conventions). Refresh via \`/scan\`.
- \`${root}/.codeep/progress.md\` — rolling log of actions from recent sessions.
- \`${root}/.codeep/sessions/\` — saved chat + agent sessions for undo/replay.
- \`${root}/.codeep/rules.md\` or \`${root}/CODEEP.md\` — project-specific rules you must follow (if present).
- \`${root}/.codeep/config.json\` — project-level config (permissions etc.).
- \`~/.config/codeep/config.json\` — global user config + API keys.

## Project Information
Name: ${projectContext.name || 'Unknown'}
Type: ${projectContext.type || 'unknown'}
Root: ${root}
${projectContext.structure ? `\n## Project Structure\n${projectContext.structure}` : ''}${(() => {
  const intelligence = loadProjectIntelligence(root);
  return intelligence ? `\n\n${generateContextFromIntelligence(intelligence)}` : '';
})()}`;
}

/**
 * Make a chat API call for agent mode with native tool support.
 * Falls back to agentChatFallback() if provider doesn't support tools.
 */
export async function agentChat(
  messages: Message[],
  systemPrompt: string,
  onChunk?: (chunk: string) => void,
  abortSignal?: AbortSignal,
  dynamicTimeout?: number,
  /**
   * Extra tool definitions appended to the catalog (currently used to
   * surface MCP-registered tools as first-class entries the model can
   * invoke). Optional — built-in tools work the same whether this is
   * omitted or an empty array.
   */
  additionalTools?: AdditionalToolDef[],
  runtime?: AgentChatRuntime,
): Promise<AgentChatResponse> {
  // A TRACKED run (config/runTracker.ts, step 3.5b1 O5): the source of the providers is not replaced while a turn is going. Inside runAgent this nests (each call counts once).
  // (`async` on purpose, as for chat(): rateLimitWiring.test.ts reads the source text from the declaration of this function to the one of the fallback, which now holds agentChatTurn too.)
  return trackRun(route => agentChatTurn(messages, systemPrompt, onChunk, abortSignal, dynamicTimeout, additionalTools, runtime, route), runtime?.target?.providerId ?? runtime?.providerId);
}

async function agentChatTurn(
  messages: Message[],
  systemPrompt: string,
  onChunk?: (chunk: string) => void,
  abortSignal?: AbortSignal,
  dynamicTimeout?: number,
  additionalTools?: AdditionalToolDef[],
  runtime?: AgentChatRuntime,
  route?: RunRoute,
): Promise<AgentChatResponse> {
  // Resolved once: the native request, the text-tool fallback after it and
  // the stream handlers all use this one snapshot (api/requestTarget.ts).
  const target = resolveAgentRequestTarget(runtime, route);
  const { providerId, protocol, baseUrl } = target;
  const model = runtime?.model ?? config.get('model');
  const allowedTools = runtime?.allowedToolNames ? new Set(runtime.allowedToolNames) : undefined;

  // Chat Completions or the Responses API for this turn, and whether native tools go out: ONE selection (src/config/providerWire.ts),
  // from the provider's entries, the model's `supports.responses`, the stored protocol and the resolved address. Responses only for a
  // provider that has a Responses entry, and only when the switch allows it — under 'auto', the default since 2026-09-26 (see
  // DEFAULT_OPENAI_WIRE_API), only for a model the file lists at the provider's own URL; 'chat' is the kill switch. The switch is read
  // from config here directly: env over config.
  const selection = selectAgentWire(providerId, model, {
    storedProtocol: protocol, resolvedBaseUrl: baseUrl, setting: openAIWireSetting(config.get('openaiWireApi')),
  });
  const wire: OpenAIWire = selection.wire;

  // Global API throttle — same choke point as api/chat(). Checked here so
  // the agent loop (which can run up to agentMaxIterations iterations, each
  // with its own API call) is rate-limited even when it never routes
  // through api/chat(). Bypassed for no-key local providers (Ollama) —
  // there is no quota to protect on localhost.
  if (providerInfo(providerId)?.noApiKey !== true) {
    const rateCheck = checkApiRateLimit();
    if (!rateCheck.allowed) {
      throw new ApiError(rateCheck.message || 'API rate limit exceeded', 429);
    }
  }

  if (!selection.nativeTools) {
    return await agentChatFallback(messages, systemPrompt, onChunk, abortSignal, dynamicTimeout, additionalTools, runtime, target);
  }

  // The headers are those of the entry that SENDS this turn (E1, E10, step 3.5a N1): the snapshot's for the entry of the stored protocol, the Responses
  // entry's own when the turn upgraded to the Responses API; the auth header, anthropic-version on the Anthropic protocol, and whatever the entry adds
  // (OpenRouter's attribution headers, SCHEMA 6). A request that would go without the auth header its entry asks for is refused here,
  // before the timer below starts (E7).
  const headers = requestHeaders(targetForEntry(target, selection.entry));

  const controller = new AbortController();
  const timeoutMs = dynamicTimeout || config.get('apiTimeout');
  let isTimeout = false;

  const timeout = setTimeout(() => { isTimeout = true; controller.abort(); }, timeoutMs);
  // Named handler + removal in `finally`. Each agent iteration reuses the same
  // external `abortSignal` — without cleanup, listeners pile up and Node warns
  // after 11 are attached (MaxListenersExceededWarning on AbortSignal).
  const onExternalAbort = () => { isTimeout = false; controller.abort(); };
  if (abortSignal) {
    abortSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  // The one correction this call may make (src/api/selfCorrection.ts), and whether its retry has failed: then that
  // error is final, whatever words it has in it (the catch below turns an error that mentions tools into the fallback).
  const correction = newCorrectionRun();
  let retryFailed = false;

  try {
    let endpoint: string;
    let body: Record<string, unknown>;
    // Qwen/DashScope reject `tools` + `stream:true` together; this path always
    // sends tools, so force a non-streamed request there (the non-streaming
    // branch below still emits the content via onChunk). Other providers stream.
    const useStreaming = Boolean(onChunk) && !noStreamWithToolsFor(providerId);

    // The provider's entry and the model's rules (src/config/providerRegistry.ts). Sampling (api/sampling.ts, step 3.6b): the temperature the
    // user set (none by default), at most the maximum of the stored protocol (Chat Completions 2.0, Anthropic 1.0), and none where the entry
    // says `supports.temperature: false` (the provider-level guard, OpenAI's `*` family, and the model-level one, Anthropic's Fable 5 /
    // Opus 4.7+, which reject a temperature with a 400) or a 400 once told this (provider, origin, model) it does not take one. The same
    // fields go to Ollama's own API below. The Responses API takes its own (agentChatResponses).
    const resolution = resolveFor(providerId, model);
    const resolved = resolution.model;
    const sampling = requestSampling({ providerId, baseUrl, model, resolved, protocol: protocolIdOf(protocol) });
    const tier = config.get('reasoningEffort') as TierRequest;
    if (wire === 'responses') {
      // Returns or throws — never falls through to Chat Completions, and the
      // catch below does not turn its errors into the text-tool fallback.
      return await agentChatResponses({
        messages, systemPrompt, onChunk, additionalTools, allowedTools, runtime,
        providerId, model, baseUrl, headers, tier, resolution, dialect: selection.dialect, signal: controller.signal,
        subject: redirectSubject(providerId, selection.entry, protocol),
      });
    }
    // Room for the answer after the thinking (Opus 5.5, Sonnet 5.5 and Haiku 5.5
    // think by default: the floor of the model), then the provider's cap.
    const outputTokens = outputLimitFor(resolution, {
      requested: config.get('maxTokens'), clientMinimums: [AGENT_OUTPUT_MINIMUM], protocol: protocolIdOf(protocol), tier,
    });
    if (protocol === 'openai') {
      const openAITools = getOpenAITools(additionalTools, allowedTools);
      // Thinking-effort tier → provider-shaped param ({} for 'auto'/unsupported).
      // This request carries tools, which GPT-6 Sol/Luna on Chat Completions
      // accept only at reasoning_effort "none"; told so (carriesTools), the entry's
      // `offWithTools` sends that for them whatever the tier. Astra and 6.1 Sol take no tools
      // here at any effort (and no "none"): they keep the tier, the 400 comes
      // back, and the fallback below takes over.
      const openAIReasoning = reasoningFields(resolved, protocolIdOf('openai'), resolution.provider.kind, tier, openAITools.length > 0);
      const tokParam = resolution.provider.quirks.useMaxCompletionTokens === true ? { max_completion_tokens: outputTokens } : { max_tokens: outputTokens };
      endpoint = `${baseUrl}/chat/completions`;

      // OpenRouter-specific extras: request `usage` block in the response
      // body so we get per-call cost (skips our local pricing lookup), and
      // optionally a provider-routing preferences object the user set in
      // /settings (its OpenRouter rows, step 3.5c3a).
      // The kind of the provider decides (SCHEMA 6), not its name; the preferences are read for OpenRouter only.
      const kind = providerKind(providerId);
      const openRouterExtras = openRouterBodyFields(kind, kind === 'openrouter' ? readOpenRouterPreferences() : null);

      // Opt-in native Ollama transport for AGENT mode. When `ollamaNativeApi`
      // is on, route through /api/chat (honors num_ctx + keep_alive + the real
      // context window) and parse native tool_calls. OFF by default → the /v1
      // path below runs unchanged. Returns the agent response directly.
      if (kind === 'ollama' && config.get('ollamaNativeApi') === true) {
        const { streamOllamaNativeChat, getOllamaContextLength } = await import('../api/ollamaNative.js');
        // The snapshot's address without its /v1, not a second read of the setting.
        const ollamaUrl = ollamaNativeBase(target);
        const cfgCtx = Number(config.get('ollamaNumCtx')) || 0;
        const numCtx = cfgCtx > 0 ? cfgCtx : ((await getOllamaContextLength(model, ollamaUrl, headers)) ?? undefined);
        const res = await streamOllamaNativeChat({
          baseUrl: ollamaUrl,
          headers,
          model,
          messages: [],
          rawMessages: [{ role: 'system', content: systemPrompt }, ...messages] as unknown[],
          tools: getOpenAITools(additionalTools, allowedTools) as unknown[],
          numCtx,
          keepAlive: (config.get('ollamaKeepAlive') as string) || undefined,
          // since 3.6b also left out where a 400 taught it (3.14.0 read the setting raw here)
          temperature: sampling.temperature,
          timeoutMs,
          onChunk: useStreaming ? onChunk : undefined,
          // Carries the user's Stop as well as this request's own timeout.
          signal: controller.signal,
          // The provider a 3xx names (step 3.5c2 O4): any 3xx of node:http is a RedirectRefusedError, never retried, never the text-tool fallback.
          subject: redirectSubject(providerId, selection.entry, protocol),
        });
        if (res.promptTokens != null && res.completionTokens != null) {
          recordTokenUsage(
            { promptTokens: res.promptTokens, completionTokens: res.completionTokens, totalTokens: res.promptTokens + res.completionTokens },
            model, providerId,
          );
        }
        const toolCalls = res.toolCalls.map((tc) => ({ tool: tc.name, parameters: tc.arguments }));
        if (toolCalls.length === 0 && res.text) {
          const textCalls = parseToolCalls(res.text);
          if (textCalls.length > 0) return { content: res.text, toolCalls: textCalls, usedNativeTools: false };
        }
        return { content: res.text, toolCalls, usedNativeTools: true };
      }

      body = {
        model, messages: [{ role: 'system', content: systemPrompt }, ...messages],
        tools: openAITools, tool_choice: 'auto', stream: useStreaming,
        ...sampling, ...tokParam, ...openAIReasoning,
        // Ask ALL OpenAI-compatible providers to emit a usage block in the
        // stream — without this most (DeepSeek/Kimi/Grok/Qwen/GLM/…) send no
        // usage on streamed responses and the whole turn records zero tokens.
        // (OpenRouter also gets usage via openRouterExtras below; both is fine.)
        ...(useStreaming ? { stream_options: { include_usage: true } } : {}),
        ...openRouterExtras,
      };
    } else {
      endpoint = `${baseUrl}/v1/messages`;
      // Anthropic prompt caching. Two cache breakpoints:
      //   1. `system` (largest stable block — system prompt + skills catalog)
      //   2. last tool in `tools` (Anthropic caches everything up to and
      //      including the marker, so this caches the entire tools array)
      // Cache hits cost 0.1× input. Misses ("cache creation") cost 1.25×.
      // Net win after the 2nd same-shape request. Below the model's minimum
      // cacheable prompt (it varies by model: 512 tokens on Sonnet 5.5, 1,024
      // on Sonnet 5 — Anthropic's Sonnet 5.5 migration guide) Anthropic
      // silently skips caching — no error path to handle.
      const anthropicTools = getAnthropicTools(additionalTools, allowedTools);
      const cachedTools = anthropicTools.length > 0
        ? [
            ...anthropicTools.slice(0, -1),
            { ...anthropicTools[anthropicTools.length - 1], cache_control: { type: 'ephemeral' as const } },
          ]
        : anthropicTools;
      body = {
        model,
        system: [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' as const } }],
        messages,
        tools: cachedTools, stream: useStreaming,
        ...sampling, ...reasoningFields(resolved, protocolIdOf('anthropic'), resolution.provider.kind, tier, false),
        max_tokens: outputTokens,
      };
    }
    body = withRequestBody(resolution.provider, body);

    // Through the helper of every provider request (step 3.5c2 O3): a refused redirect is a RedirectRefusedError here, so a 3xx never reaches the `!ok` branch
    // below (whose words could send it to the text-tool fallback).
    const sent = await sameOriginFetch(endpoint, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal });
    if (!sent.ok) throw targetRedirectRefused(target, sent.refused, selection.entry);
    let response = sent.response;

    if (!response.ok) {
      const errorText = await response.text();
      // A 400 that names a sampling parameter this request carried: ONE more request, with the tools, without exactly
      // that parameter. The text-tool fallback below would send the same parameter again. If the retry fails too, its
      // error is final: no third request, and not the fallback either.
      const retry = bodyForRetry(correction, {
        providerId, baseUrl, model, protocol: protocolIdOf(protocol), status: response.status, text: errorText, body,
        carriesTools: Array.isArray(body.tools) && body.tools.length > 0, streaming: useStreaming,
      });
      if (retry !== null) {
        retryFailed = true;
        const again = await sameOriginFetch(endpoint, { method: 'POST', headers, body: JSON.stringify(retry.body), signal: controller.signal });
        if (!again.ok) throw targetRedirectRefused(target, again.refused, selection.entry);
        response = again.response;
        if (!response.ok) {
          throw new ApiError(`API error: ${response.status} - ${await response.text()}`, response.status);
        }
        retryFailed = false;
        retry.confirm();
      } else {
        if (errorText.includes('tools') || errorText.includes('function') || response.status === 400) {
          return await agentChatFallback(messages, systemPrompt, onChunk, abortSignal, dynamicTimeout, additionalTools, runtime, target);
        }
        // ApiError, not Error: runAgent's retry loop refuses to retry a 4xx by
        // checking `err instanceof ApiError && err.status`. A bare Error made
        // that guard silently inapplicable, so an expired key was retried once
        // per iteration until the budget ran out and the run reported "Exceeded
        // maximum of N iterations" — the one explanation unrelated to the cause.
        throw new ApiError(`API error: ${response.status} - ${errorText}`, response.status);
      }
    }

    if (useStreaming && response.body) {
      if (protocol === 'openai') return await handleOpenAIAgentStream(response.body, onChunk!, model, providerId);
      else return await handleAnthropicAgentStream(response.body, onChunk!, model, providerId);
    }

    const data = await response.json();
    // OpenAI-format usage takes the kind of the provider: Google's compat endpoint leaves
    // thinking out of completion_tokens (see completionWithGap in kindRules.ts).
    const kindNow = providerKind(providerId);
    const usage = protocol === 'openai' ? completionWithGap(kindNow, extractOpenAIUsage(data)) : extractAnthropicUsage(data);
    if (usage) {
      // OpenRouter returns the authoritative per-call cost in
      // `usage.cost` (USD). Use it instead of our local pricing table
      // since the catalog has 100+ models we don't track ourselves.
      recordTokenUsage(usage, model, providerId, reportedCostFor(kindNow, data));
    }

    if (protocol === 'openai') {
      const message = data.choices?.[0]?.message;
      const content = message?.content || '';
      const rawToolCalls = message?.tool_calls || [];
      const toolCalls = parseOpenAIToolCalls(rawToolCalls);

      debug('Parsed tool calls:', toolCalls.length, toolCalls.map((t: { tool: string }) => t.tool));

      if (toolCalls.length === 0 && content) {
        const textToolCalls = parseToolCalls(content);
        if (textToolCalls.length > 0) return { content, toolCalls: textToolCalls, usedNativeTools: false };
      }
      if (onChunk && content) onChunk(content);
      return { content, toolCalls, usedNativeTools: true };
    } else {
      // A decline (HTTP 200, stop_reason "refusal"): its notice is the reply,
      // and none of the turn's tools run — see handleAnthropicAgentStream.
      const refusal = anthropicRefusalNotice(data.stop_reason, data.stop_details);
      if (refusal) {
        if (onChunk) onChunk(refusal);
        return { content: refusal, toolCalls: [], usedNativeTools: true };
      }
      const contentBlocks = data.content || [];
      let textContent = '';
      for (const block of contentBlocks) {
        if (block.type === 'text') { textContent += block.text; if (onChunk) onChunk(block.text); }
      }
      const toolCalls = parseAnthropicToolCalls(contentBlocks);
      return { content: textContent, toolCalls, usedNativeTools: true };
    }
  } catch (error) {
    const err = error as Error;
    if (err.name === 'AbortError') {
      if (isTimeout) throw new TimeoutError(`API request timed out after ${timeoutMs}ms`);
      throw error;
    }
    // A redirect that was not followed is never the text-tool fallback (step 3.5c2 O2, critic F5): its sentence names origins and a provider that may hold the
    // words "tools" or "function", and the fallback would send the whole prompt again.
    if (error instanceof RedirectRefusedError) throw error;
    // Not on the Responses wire: there a 400 (a pairing slip, a schema the
    // API refuses) must stop the run with the provider's message. Quietly
    // re-sending over Chat Completions without tools would hide it and drop
    // the run's reasoning.
    if (wire !== 'responses' && !retryFailed && (err.message.includes('tools') || err.message.includes('function'))) {
      return await agentChatFallback(messages, systemPrompt, onChunk, abortSignal, dynamicTimeout, additionalTools, runtime, target);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    if (abortSignal) abortSignal.removeEventListener('abort', onExternalAbort);
  }
}

interface ResponsesCallArgs {
  messages: Message[];
  systemPrompt: string;
  onChunk?: (chunk: string) => void;
  additionalTools?: AdditionalToolDef[];
  allowedTools?: ReadonlySet<string>;
  runtime?: AgentChatRuntime;
  providerId: string;
  model: string;
  baseUrl: string;
  headers: Record<string, string>;
  tier: TierRequest;
  /** The provider and the model's rules, resolved once by agentChat. */
  resolution: Resolution;
  /** The dialect of the Responses entry agentChat selected (`openai` unless the file says `xai`). */
  dialect: 'openai' | 'xai';
  signal: AbortSignal;
  /** The provider a refused redirect names: the Responses entry that sends the turn (step 3.5c2 O2). */
  subject: RedirectSubject;
}

/**
 * One agent turn over the Responses API (`POST {baseUrl}/responses`).
 *
 * The input is rebuilt from the flat history plus the run's replay table, so
 * earlier turns go back with their reasoning, `phase` and calls exactly as
 * returned and every call is answered (api/responses.ts). /thinking applies
 * as-is — the Chat Completions "tools force effort none" rule does not exist
 * here — and `max_output_tokens`, which counts reasoning, is floored at 32K
 * (64K at Max).
 *
 * An HTTP error is thrown as ApiError, never turned into the text-tool
 * fallback. Called inside agentChat's try, so its timeout and abort handling
 * apply unchanged.
 */
async function agentChatResponses(a: ResponsesCallArgs): Promise<AgentChatResponse> {
  const dialect = a.dialect;
  const tools = toResponsesTools(getOpenAITools(a.additionalTools, a.allowedTools), dialect);
  const reasoningParam = reasoningFields(a.resolution.model, protocolIdOf('responses'), a.resolution.provider.kind, a.tier, tools.length > 0);
  const reasoning = reasoningParam.reasoning as { effort: string } | undefined;
  const maxOutputTokens = outputLimitFor(a.resolution, {
    requested: Number(config.get('maxTokens')), protocol: protocolIdOf('responses'), tier: a.tier,
  });
  const input = buildResponsesInput(a.messages, a.runtime?.responsesState, { providerId: a.providerId, model: a.model, dialect });
  const stream = Boolean(a.onChunk);
  // OpenAI rejects sampling params whenever effort is not "none" (dialect `openai` sends none); the xAI dialect sends the temperature the
  // user set, as every other request does (api/sampling.ts, step 3.6b: none by default, none for `supports.temperature: false` or where a 400
  // taught it; 3.14.0 sent the setting raw here).
  const { temperature } = requestSampling({
    providerId: a.providerId, baseUrl: a.baseUrl, model: a.model, resolved: a.resolution.model, protocol: protocolIdOf('responses'), dialect,
  });
  const body = withRequestBody(a.resolution.provider, buildResponsesBody({
    model: a.model, instructions: a.systemPrompt, input, tools, dialect, reasoning,
    maxOutputTokens, stream, temperature,
  }), RESPONSES_RESERVED_BODY_KEYS);

  // Through the helper of every provider request (step 3.5c2 O3).
  const sent = await sameOriginFetch(`${a.baseUrl}/responses`, { method: 'POST', headers: a.headers, body: JSON.stringify(body), signal: a.signal });
  if (!sent.ok) throw redirectRefusedError(a.subject, sent.refused);
  const response = sent.response;
  if (!response.ok) {
    const errorText = await response.text();
    throw new ApiError(`API error: ${response.status} - ${errorText}`, response.status);
  }

  let turn: ResponsesTurn;
  if (stream && response.body) {
    turn = await parseResponsesSSE(response.body, { onChunk: a.onChunk });
  } else {
    turn = parseResponsesJSON(await response.json());
  }

  // Responses names its usage fields differently: extractOpenAIUsage, which
  // reads prompt_tokens, would record every turn as zero.
  const usage = extractResponsesUsage(turn.rawResponse, dialect);
  if (usage) recordTokenUsage(usage, a.model, a.providerId, responsesReportedCost(turn.rawResponse, dialect));

  const { toolCalls, rejected } = parseResponsesFunctionCalls(turn.functionCalls);
  const content = turn.text || turn.refusal || '';
  if (!stream && a.onChunk && content) a.onChunk(content);
  const native: NativeTurn = { providerId: a.providerId, model: a.model, dialect, items: turn.items, rejectedCalls: rejected };
  const extra = turn.incompleteReason ? { incompleteReason: turn.incompleteReason } : {};
  debug('Responses turn:', turn.status, 'items', turn.items.length, 'calls', toolCalls.length, 'rejected', rejected.length);

  // Same safety net as the Chat path: a model that wrote its tool calls as
  // text. The native items still replay; the results go back as plain text.
  if (toolCalls.length === 0 && rejected.length === 0 && content) {
    const textToolCalls = parseToolCalls(content);
    if (textToolCalls.length > 0) return { content, toolCalls: textToolCalls, usedNativeTools: false, native, ...extra };
  }
  return { content, toolCalls, usedNativeTools: true, native, ...extra };
}

/**
 * Fallback chat without native tools (text-based tool format)
 */
export async function agentChatFallback(
  messages: Message[],
  systemPrompt: string,
  onChunk?: (chunk: string) => void,
  abortSignal?: AbortSignal,
  dynamicTimeout?: number,
  additionalTools?: AdditionalToolDef[],
  runtime?: AgentChatRuntime,
  /** The caller's snapshot (agentChat's): this is the same attempt, so it goes to the same address with the same key. */
  resolved?: RequestTarget,
): Promise<AgentChatResponse> {
  // tracked like agentChat (reached directly by callers outside a run; nested when agentChat calls it)
  return trackRun(route => agentChatFallbackTurn(messages, systemPrompt, onChunk, abortSignal, dynamicTimeout, additionalTools, runtime, resolved, route), resolved?.providerId ?? runtime?.target?.providerId ?? runtime?.providerId);
}

async function agentChatFallbackTurn(
  messages: Message[],
  systemPrompt: string,
  onChunk?: (chunk: string) => void,
  abortSignal?: AbortSignal,
  dynamicTimeout?: number,
  additionalTools?: AdditionalToolDef[],
  runtime?: AgentChatRuntime,
  resolved?: RequestTarget,
  route?: RunRoute,
): Promise<AgentChatResponse> {
  const target = resolved ?? resolveAgentRequestTarget(runtime, route);
  const { providerId, protocol, baseUrl } = target;
  const model = runtime?.model ?? config.get('model');
  const allowedTools = runtime?.allowedToolNames ? new Set(runtime.allowedToolNames) : undefined;

  // See rate-limit note in agentChat above — same choke point, same local-
  // provider bypass. This path runs when the provider has no native tool
  // support, so it's reached directly (not via agentChat's early return).
  if (providerInfo(providerId)?.noApiKey !== true) {
    const rateCheck = checkApiRateLimit();
    if (!rateCheck.allowed) {
      throw new ApiError(rateCheck.message || 'API rate limit exceeded', 429);
    }
  }

  // The snapshot's headers, built once (E1), refused before the timer starts when the auth header cannot be sent (E7). The text-tool turn
  // gets the same headers as the native one, OpenRouter's attribution headers included (SCHEMA 6; 3.14.0 sent them on the native turn only).
  const headers = requestHeaders(target);

  const controller = new AbortController();
  const timeoutMs = dynamicTimeout || config.get('apiTimeout');
  let isTimeout = false;

  const timeout = setTimeout(() => { isTimeout = true; controller.abort(); }, timeoutMs);
  // See note in main agentChat above — listener cleanup prevents MaxListenersExceededWarning
  // when an agent loop calls this repeatedly with the same external signal.
  const onExternalAbort = () => { isTimeout = false; controller.abort(); };
  if (abortSignal) {
    abortSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  // The tool catalog is added HERE and only here, whichever way a turn reached the text-tool format: the entry or the model has no
  // native tools (agentChat's first branch), or the native request was refused. The prompt handed in never carries a catalog (runAgent
  // builds the same prompt for both), so it is never in the request twice, and it is made from the tools the run holds NOW (an MCP
  // refresh in the middle of a run is seen). Until step 3.3d review a guard looked for a '## Available Tools' header that no code
  // emitted any more, and runAgent put a second catalog into the text-tool prompt itself (two catalogs, +44% prompt, MiniMax on its
  // Anthropic protocol).
  const fallbackPrompt = systemPrompt + '\n\n' + formatToolDefinitions(additionalTools, allowedTools);

  try {
    let endpoint: string;
    let body: Record<string, unknown>;

    // Sampling as on every request (api/sampling.ts, step 3.6b): the user's temperature or none, at most the stored protocol's maximum, none
    // for the provider-level guard (OpenAI GPT-5+) or the model-level one (Anthropic's Fable 5 / Opus 4.7+ reject temperature with a 400),
    // none where a 400 taught it.
    const resolution = resolveFor(providerId, model);
    const resolved = resolution.model;
    const sampling = requestSampling({ providerId, baseUrl, model, resolved, protocol: protocolIdOf(protocol) });
    const tier = config.get('reasoningEffort') as TierRequest;
    // Thinking-effort tier → provider-shaped param ({} for 'auto'/unsupported).
    // No `tools` array goes out on this path — the tools are text in the
    // prompt — so GPT-6 Sol/Luna keep the user's tier here.
    const reasoningParam = reasoningFields(resolved, protocolIdOf(protocol), resolution.provider.kind, tier, false);
    const outputTokens = outputLimitFor(resolution, {
      requested: config.get('maxTokens'), clientMinimums: [AGENT_OUTPUT_MINIMUM], protocol: protocolIdOf(protocol), tier,
    });
    if (protocol === 'openai') {
      const tokParam = resolution.provider.quirks.useMaxCompletionTokens === true ? { max_completion_tokens: outputTokens } : { max_tokens: outputTokens };
      endpoint = `${baseUrl}/chat/completions`;
      body = {
        model, messages: [{ role: 'system', content: fallbackPrompt }, ...messages],
        stream: Boolean(onChunk), ...sampling, ...tokParam, ...reasoningParam,
      };
    } else {
      endpoint = `${baseUrl}/v1/messages`;
      // Fallback path injects system+tools as the first user message
      // (no native tool API). Cache that block — it's large and stable.
      body = {
        model,
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: fallbackPrompt, cache_control: { type: 'ephemeral' as const } }],
          },
          { role: 'assistant', content: 'Understood. I will use the tools as specified.' },
          ...messages,
        ],
        stream: Boolean(onChunk), ...sampling, ...reasoningParam,
        max_tokens: outputTokens,
      };
    }
    body = withRequestBody(resolution.provider, body);

    // Through the helper of every provider request (step 3.5c2 O3).
    const sent = await sameOriginFetch(endpoint, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal });
    if (!sent.ok) throw targetRedirectRefused(target, sent.refused);
    const response = sent.response;

    if (!response.ok) {
      const error = await response.text();
      // Same reasoning as the native-tools path: the status has to survive, or
      // the caller cannot tell "your key is wrong" from "the network hiccuped".
      throw new ApiError(`API error: ${response.status} - ${error}`, response.status);
    }

    let content: string;
    if (onChunk && response.body) {
      content = await handleStream(response.body, protocol, onChunk);
    } else {
      const data = await response.json();
      const fallbackKind = providerKind(providerId);
      const fallbackUsage = protocol === 'openai' ? completionWithGap(fallbackKind, extractOpenAIUsage(data)) : extractAnthropicUsage(data);
      if (fallbackUsage) {
        recordTokenUsage(fallbackUsage, model, providerId, reportedCostFor(fallbackKind, data));
      }
      // Anthropic by block type: `content[0]` is a thinking block on a model
      // that thinks first, and reading it returned "" for a real reply.
      content = protocol === 'openai'
        ? (data.choices?.[0]?.message?.content || '')
        : (anthropicRefusalNotice(data.stop_reason, data.stop_details) ?? anthropicText(data.content));
    }

    const toolCalls = parseToolCalls(content);
    return { content, toolCalls, usedNativeTools: false };
  } catch (error) {
    const err = error as Error;
    if (err.name === 'AbortError') {
      if (isTimeout) throw new TimeoutError(`API request timed out after ${timeoutMs}ms`);
      throw error;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    if (abortSignal) abortSignal.removeEventListener('abort', onExternalAbort);
  }
}
