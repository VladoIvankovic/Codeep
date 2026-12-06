import * as http from 'node:http';
import * as https from 'node:https';
import { Message, config, resolveBaseUrl, describeUnsendableKey, isEnvReadable } from '../config/index';
import { identityModelFor, identityNameFor } from '../config/identityName';
import { originOf } from '../config/keyOrigin';
import { withRetry, isNetworkError } from '../utils/retry';
import { checkApiRateLimit } from '../utils/ratelimit';
import { trackRun, type RunRoute } from '../config/runTracker';
import { unavailableProviderSentence } from '../config/providerFile';
import { ProjectContext } from '../utils/project';
import { defaultStoredProtocol, outputLimitFor, protocolIdOf, providerFor, providerInfo, providerKind, resolveFor } from '../config/providerRegistry';
import { keyMissing, requestHeadersFor, withRequestBody } from '../config/providerRequest';
import type { AuthMode } from '../providers/index';
import { reasoningFields, requestTimeoutMs } from '../providers/index';
import type { TierRequest } from '../providers/index';
import { logApiRequest, logApiResponse } from '../utils/logger';
import { loadProjectIntelligence, generateContextFromIntelligence, ProjectIntelligence } from '../utils/projectIntelligence';
import { loadProjectRules } from '../utils/agent';
import { recordTokenUsage, extractOpenAIUsage, extractAnthropicUsage } from '../utils/tokenTracker';
import { completionWithGap, openRouterBodyFields, reportedCostFor } from '../utils/kindRules';
import { anthropicText, anthropicRefusalNotice } from './anthropicContent';
import { assertAuthHeaderSent, keyNotConfigured, snapshotRequestTarget, ollamaNativeBase, redirectRefusedError, redirectSubject, requestHeaders, targetRedirectRefused, warnOmittedOnce, type RequestTarget } from './requestTarget';
import { ApiError, RedirectRefusedError } from './apiError';
import { sameOriginFetch, unfollowedRedirect } from '../config/sameOriginFetch';
import type { RedirectSubject } from '../config/sameOriginFetch';
import { bodyForRetry, newCorrectionRun, type CorrectionRun } from './selfCorrection';
import { requestSampling } from './sampling';

import { getTaskContextPrompt } from '../utils/taskContext';

// Error messages by language
const ERROR_MESSAGES: Record<string, Record<string, string>> = {
  en: {
    noInternet: 'No internet connection. Please check your network.',
    timeout: 'Request timed out. Please try again.',
    retrying: 'Connection failed, retrying...',
    apiError: 'API error',
  },
  zh: {
    noInternet: '没有网络连接。请检查您的网络。',
    timeout: '请求超时。请重试。',
    retrying: '连接失败，正在重试...',
    apiError: 'API 错误',
  },
  es: {
    noInternet: 'Sin conexión a internet. Verifique su red.',
    timeout: 'La solicitud ha expirado. Inténtelo de nuevo.',
    retrying: 'Conexión fallida, reintentando...',
    apiError: 'Error de API',
  },
  hi: {
    noInternet: 'इंटरनेट कनेक्शन नहीं है। कृपया अपना नेटवर्क जाँचें।',
    timeout: 'अनुरोध का समय समाप्त हो गया। कृपया पुनः प्रयास करें।',
    retrying: 'कनेक्शन विफल, पुनः प्रयास हो रहा है...',
    apiError: 'API त्रुटि',
  },
  ar: {
    noInternet: 'لا يوجد اتصال بالإنترنت. يرجى التحقق من شبكتك.',
    timeout: 'انتهت مهلة الطلب. يرجى المحاولة مرة أخرى.',
    retrying: 'فشل الاتصال، جارٍ إعادة المحاولة...',
    apiError: 'خطأ في API',
  },
  pt: {
    noInternet: 'Sem conexão com a internet. Verifique sua rede.',
    timeout: 'A solicitação expirou. Tente novamente.',
    retrying: 'Conexão falhou, tentando novamente...',
    apiError: 'Erro de API',
  },
  fr: {
    noInternet: 'Pas de connexion internet. Vérifiez votre réseau.',
    timeout: 'La requête a expiré. Veuillez réessayer.',
    retrying: 'Connexion échouée, nouvelle tentative...',
    apiError: 'Erreur API',
  },
  de: {
    noInternet: 'Keine Internetverbindung. Überprüfen Sie Ihr Netzwerk.',
    timeout: 'Zeitüberschreitung der Anfrage. Bitte versuchen Sie es erneut.',
    retrying: 'Verbindung fehlgeschlagen, erneuter Versuch...',
    apiError: 'API-Fehler',
  },
  ja: {
    noInternet: 'インターネット接続がありません。ネットワークを確認してください。',
    timeout: 'リクエストがタイムアウトしました。もう一度お試しください。',
    retrying: '接続に失敗しました。再試行中...',
    apiError: 'APIエラー',
  },
  ru: {
    noInternet: 'Нет подключения к интернету. Проверьте сеть.',
    timeout: 'Время запроса истекло. Попробуйте снова.',
    retrying: 'Сбой подключения, повторная попытка...',
    apiError: 'Ошибка API',
  },
  hr: {
    noInternet: 'Nema internet konekcije. Provjerite mrežu.',
    timeout: 'Zahtjev je istekao. Pokušajte ponovo.',
    retrying: 'Konekcija nije uspjela, pokušavam ponovo...',
    apiError: 'API greška',
  },
};

function getErrorMessage(key: string): string {
  const lang = config.get('language');
  const messages = ERROR_MESSAGES[lang] || ERROR_MESSAGES['en'];
  return messages[key] || ERROR_MESSAGES['en'][key];
}

interface OpenAIResponse {
  choices: Array<{
    message: {
      content: string;
    };
    delta?: {
      content?: string;
    };
  }>;
}

interface AnthropicResponse {
  // Typed blocks — `thinking` first on any model that thinks by default.
  content: Array<{
    type: string;
    text?: string;
  }>;
  stop_reason?: string | null;
  stop_details?: { category?: string | null } | null;
  delta?: {
    text?: string;
  };
}

// Its own file (apiError.ts) so that requestTarget.ts can throw it; every importer keeps this path.
export { ApiError, RedirectRefusedError };

export class TimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TimeoutError';
  }
}

// Store project context for use in system prompt
let currentProjectContext: ProjectContext | null = null;
let cachedIntelligence: ProjectIntelligence | null = null;

export function setProjectContext(ctx: ProjectContext | null): void {
  currentProjectContext = ctx;
  // Try to load cached intelligence when project context is set
  if (ctx) {
    cachedIntelligence = loadProjectIntelligence(ctx.root);
  } else {
    cachedIntelligence = null;
  }
}

/**
 * Parse API error response body into a human-readable message.
 * Handles JSON error responses from OpenAI, Anthropic, and other providers.
 */
function parseApiError(status: number, body: string): string {
  try {
    const json = JSON.parse(body);
    // OpenAI format: { error: { message: "..." } }
    if (json.error?.message) return `${status} - ${json.error.message}`;
    // Anthropic format: { error: { type: "...", message: "..." } }
    if (json.message) return `${status} - ${json.message}`;
    // Other: { detail: "..." }
    if (json.detail) return `${status} - ${json.detail}`;
  } catch {
    // Not JSON — use raw body but truncate
  }
  // Truncate long raw error bodies
  const truncated = body.length > 200 ? body.slice(0, 200) + '...' : body;
  return `${status} - ${truncated}`;
}

/**
 * Refuse early a key that cannot be sent.
 *
 * `fetch` throws "Cannot convert argument to a ByteString because the character
 * at index N…" for a header value outside Latin-1, counting from the start of
 * `Bearer <key>` — so the index points four characters left of where anyone
 * would look, and the message never mentions the key at all. Worse, the caller
 * treats it as a transient API error and retries twice more, which cannot
 * possibly help.
 *
 * The header itself is not built here any more: the snapshot of the request carries
 * the headers (src/api/requestTarget.ts, built once by buildRequestHeaders), and
 * `requestHeaders(target)` hands them over.
 */
function refuseUnsendableKey(apiKey: string, auth: AuthMode): void {
  // An entry that sends no key (`auth: none`, Ollama) is not refused for the key that is stored: nothing of it leaves (step 3.3f K8; the planner and the
  // agent turns never refused it). `bearer-optional` sends the key when there is one, so it is refused like `bearer`.
  if (auth === 'none') return;
  const problem = describeUnsendableKey(apiKey);
  if (problem) {
    throw new ApiError(`This API key cannot be used: ${problem}. Re-copy it and run /login to set it again.`, 400);
  }
}

/**
 * One chat request with its retries. A TRACKED run (config/runTracker.ts, step 3.5b1 O5): while it is going the source of the providers is not replaced, because everything
 * below reads the registry from the identity sentence to the error text.
 */
export async function chat(
  message: string,
  history: Message[] = [],
  onChunk?: (chunk: string) => void,
  onRetry?: (attempt: number) => void,
  projectContext?: ProjectContext | null,
  abortSignal?: AbortSignal
): Promise<string> {
  // `async` on purpose: rateLimitWiring.test.ts reads the source text between the declaration of this function and the one of the OpenAI request, which now holds chatRequest too
  return trackRun(route => chatRequest(message, history, onChunk, onRetry, projectContext, abortSignal, route));
}

async function chatRequest(
  message: string,
  history: Message[],
  onChunk?: (chunk: string) => void,
  onRetry?: (attempt: number) => void,
  projectContext?: ProjectContext | null,
  abortSignal?: AbortSignal,
  route?: RunRoute,
): Promise<string> {
  // Update project context if provided
  if (projectContext !== undefined) {
    currentProjectContext = projectContext;
  }

  // Everything an attempt needs to know about WHERE the request goes is read
  // here, once, and carried in `target` (api/requestTarget.ts): a /provider
  // switch while an attempt is failing must not move the next one to another
  // address with this one's key.
  const protocol = route?.protocol ?? config.get('protocol');
  const model = config.get('model');
  const providerId = route?.providerId ?? config.get('provider');

  // Global API throttle — the single choke point every surface funnels
  // through (TUI chat, agent loop, sub-agents, session
  // titles). Without this, a runaway agent loop burns provider quota and
  // hits provider-side 429s with nothing on our side slowing it down.
  const rateCheck = checkApiRateLimit();
  if (!rateCheck.allowed) {
    throw new ApiError(rateCheck.message || 'API rate limit exceeded', 429);
  }

  // resolveBaseUrl is the address of the provider's entry in the providers file
  // for the stored protocol (since step 3.6a no setting moves it). Anything that
  // is not `anthropic` is the OpenAI protocol (a stray value in the settings).
  const stored = protocol === 'anthropic' ? 'anthropic' : 'openai';
  const baseUrl = resolveBaseUrl(providerId, stored);
  // The registry comes from providers.json and does not hold the stored provider: say that (and which file), not "API key not configured" (step 3.5b1 review E-2)
  if (!baseUrl) {
    const unavailable = unavailableProviderSentence(providerId);
    if (unavailable !== null) throw new ApiError(unavailable, 400);
  }
  const target = snapshotRequestTarget(providerId, stored, baseUrl ?? '');

  // A key is needed only where the entry asks for one (Ollama and a custom endpoint send none: SCHEMA 21 #12) and no header of the file stands in for it (N3)
  if (keyMissing(target, target.apiKey)) {
    throw keyNotConfigured(target);
  }
  if (!baseUrl) {
    // an ApiError 400, like the one in resolveAgentRequestTarget (review B-2): the sentence is unchanged
    throw new ApiError(`Provider ${providerId} does not support ${protocol === 'anthropic' ? 'Anthropic' : 'OpenAI'} protocol`, 400);
  }

  // Log API request
  logApiRequest(providerId, model, history.length + 1);

  // The system prompt names the provider and model: built once, from the same
  // snapshot, not again inside every attempt.
  const systemPrompt = getSystemPrompt({ providerId, model });

  // One correction per chat() call, however many times withRetry runs the attempt (SCHEMA 14.1: one retry, no loop).
  const correction = newCorrectionRun();
  const chatFn = protocol === 'anthropic' 
    ? () => chatAnthropic(target, message, history, model, systemPrompt, onChunk, abortSignal, correction)
    : () => chatOpenAI(target, message, history, model, systemPrompt, onChunk, abortSignal, correction);

  try {
    const response = await withRetry(chatFn, {
      maxAttempts: 3,
      baseDelay: 1000,
      onRetry: (attempt, error) => {
        if (onRetry) {
          onRetry(attempt);
        }
      },
      shouldRetry: (error) => {
        // Don't retry on user abort or timeout
        if (error.name === 'AbortError' || error instanceof TimeoutError) return false;
        // Never a redirect Codeep did not follow (step 3.5c2 O2): the same request would get the same answer, so ONE attempt, and the sentence says why
        if (error instanceof RedirectRefusedError) return false;
        // Don't retry on 4xx client errors (except 429 rate limit)
        if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 429) return false;
        // Retry on network errors, 5xx, and rate limits
        return true;
      },
    });

    // Log successful response
    logApiResponse(providerId, true, response.length);
    return response;
  } catch (error: unknown) {
    const err = error as Error;

    // Timeout errors (from chatOpenAI/chatAnthropic) — show user-friendly message
    if (error instanceof TimeoutError) {
      logApiResponse(providerId, false, undefined, 'timeout');
      throw error;
    }

    // User cancel (Escape key) — re-throw silently without logging. A refused redirect is logged whatever its sentence names (a host called "aborted"; review N-1).
    if (err.name === 'AbortError' || (!(error instanceof RedirectRefusedError) && err.message?.includes('aborted'))) {
      throw error;
    }

    // Log error
    const e = error as any;
    const errDetail = [
      err.message || '(no message)',
      e?.code ? `code=${e.code}` : '',
      e?.cause ? `cause=${e.cause?.message || e.cause?.code || String(e.cause)}` : '',
      e?.errors ? `errors=${JSON.stringify(e.errors?.map((x: any) => x?.message || x?.code))}` : '',
    ].filter(Boolean).join(' | ');
    logApiResponse(providerId, false, undefined, errDetail);
    
    // Translate errors to user-friendly messages
    if (isNetworkError(error)) {
      if (providerKind(providerId) === 'ollama') {
        const ollamaUrl = ollamaNativeBase(target);
        throw new Error(`Cannot connect to Ollama at ${ollamaUrl}. Make sure Ollama is running and OLLAMA_HOST=0.0.0.0 is set.`);
      }
      throw new Error(getErrorMessage('noInternet'));
    }
    throw error;
  }
}

const LANGUAGE_NAMES: Record<string, string> = {
  'en': 'English',
  'zh': 'Chinese (中文)',
  'es': 'Spanish (Español)',
  'hi': 'Hindi (हिन्दी)',
  'ar': 'Arabic (العربية)',
  'pt': 'Portuguese (Português)',
  'fr': 'French (Français)',
  'de': 'German (Deutsch)',
  'ja': 'Japanese (日本語)',
  'ru': 'Russian (Русский)',
  'hr': 'Croatian (Hrvatski)',
};

/**
 * Build the agent's identity sentence from the active provider + model.
 * Codeep is the product; the model underneath varies. Stating it
 * explicitly stops models from guessing their own identity (GLM and
 * others often claim to be Claude because their training data includes
 * Claude transcripts).
 */
function buildIdentityLine(who: { providerId: string; model: string }): string {
  // The model id is on one line too (review F-1): it can come from a provider file's `defaultModel`, and it is put into a prompt
  const model = identityModelFor(who.model);
  const providerId = String(who.providerId || '');
  // The name is the one the provider's file gives (the registry), on one line (step 3.5a N6: it goes into a prompt); a table keyed by id lived here until 3.5a
  const providerName = identityNameFor(providerId, providerInfo(providerId)?.name);
  if (model) {
    return `You are Codeep, an AI coding assistant. You are running on the \`${model}\` model via ${providerName}. If asked which model or provider you are, answer truthfully with these details — do not claim to be a different model.`;
  }
  return `You are Codeep, an AI coding assistant.`;
}

function getSystemPrompt(who: { providerId: string; model: string }): string {
  const language = config.get('language');

  // Identity line so the model doesn't hallucinate its name when asked
  // "what model are you" — without it, models guess from their training
  // data (e.g. GLM claiming to be Claude). State the truth: the product
  // is Codeep, the underlying model + provider come from config.
  const identity = buildIdentityLine(who);

  let basePrompt: string;
  if (language === 'auto') {
    basePrompt = `${identity} Always respond in the same language as the user's message. Detect the language of the user's input and reply in that same language.`;
  } else {
    const langName = LANGUAGE_NAMES[language] || 'English';
    basePrompt = `${identity} Always respond in ${langName}, regardless of what language the user writes in.`;
  }
  
  // Important: This is CHAT mode, not agent mode
  // The model should NOT pretend to execute tools or create files
  basePrompt += `

IMPORTANT: You are in CHAT mode, NOT agent mode. You do NOT have the ability to:
- Create, edit, or delete files directly
- Execute shell commands
- Use tools or tool_calls

If the conversation history contains messages about file creation or tool execution, those were from a previous agent session. In chat mode, you can only provide advice, explanations, and code suggestions that the user must manually apply.`;

  // Add project context if available
  if (currentProjectContext) {
    const writeInfo = currentProjectContext.hasWriteAccess 
      ? `

**Write Access:** ENABLED - You can suggest file modifications. Format them as:
\`\`\`filepath:path/to/file.ts
// modified code here
\`\`\`
The user will review and approve changes before they are applied.`
      : `

**Write Access:** READ-ONLY - You can analyze code but cannot suggest file modifications.`;

    // Use cached intelligence if available (from /scan command)
    // This provides richer context than basic project structure
    if (cachedIntelligence) {
      const intelligenceContext = generateContextFromIntelligence(cachedIntelligence);
      const projectInfo = `

## Project Intelligence (cached)
${intelligenceContext}
${writeInfo}

When the user mentions a file path, the file content will be automatically attached to their message.
You can analyze, explain, or suggest improvements to the code.`;
      
      return basePrompt + projectInfo + loadProjectRules(currentProjectContext.root);
    }

    // Fallback to basic project context
    const projectInfo = `

## Project Context
You are working with a ${currentProjectContext.type} project called "${currentProjectContext.name}".

**Project Structure:**
\`\`\`
${currentProjectContext.structure}
\`\`\`

**Key Files:** ${currentProjectContext.keyFiles.join(', ')}${writeInfo}

When the user mentions a file path, the file content will be automatically attached to their message.
You can analyze, explain, or suggest improvements to the code.`;

    return basePrompt + projectInfo + loadProjectRules(currentProjectContext.root) + getTaskContextPrompt();
  }

  return basePrompt + getTaskContextPrompt();
}

async function chatOpenAI(
  target: RequestTarget,
  message: string,
  history: Message[],
  model: string,
  systemPrompt: string,
  onChunk?: (chunk: string)  => void,
  abortSignal?: AbortSignal,
  correction: CorrectionRun = newCorrectionRun(),
): Promise<string> {
  const messages = [
    { role: 'system' as const, content: systemPrompt },
    ...history,
    { role: 'user' as const, content: message },
  ];

  const stream = Boolean(onChunk);

  // Provider, address, header style and key all come from the snapshot taken
  // when chat() began (resolveBaseUrl gave the address of the provider's entry
  // there) — nothing here asks the configuration which provider is active now.
  const { providerId, baseUrl, apiKey } = target;
  // What the provider's entry and the model's rules say (src/config/providerRegistry.ts): sampling, floor, timeout,
  // token field name, thinking field. One resolution per request.
  const resolution = resolveFor(providerId, model);
  const resolved = resolution.model;
  const tier = config.get('reasoningEffort') as TierRequest;
  // Never below the model's request timeout either (Gemini 4 Argon: 300 s, because it can
  // take a minute at high effort).
  const timeout = requestTimeoutMs(config.get('apiTimeout'), resolved);
  // Never below the model's floor (Opus 5.5 / Sonnet 5.5 / Haiku 5.5 on OpenRouter).
  const maxTokens = outputLimitFor(resolution, { requested: config.get('maxTokens'), protocol: 'openai-chat', tier });
  const useCompletionTokens = resolution.provider.quirks.useMaxCompletionTokens === true;
  // The temperature the user set (none by default), at most the protocol's maximum, and none where the entry says `supports.temperature: false`
  // (OpenAI's `*` family, gemini-3.7-flash) or a 400 once told this (provider, origin, model) it does not take one (api/sampling.ts, step 3.6b).
  // The same fields go to Ollama's own API below (its `options.temperature`).
  const sampling = requestSampling({ providerId, baseUrl, model, resolved, protocol: 'openai-chat' });

  // The headers are the snapshot's: the auth header, and whatever the entry adds (OpenRouter's attribution headers are the entry's, not
  // a behaviour of the provider kind: SCHEMA 6). A key that cannot be sent is refused here, before any request AND before the request
  // timer and the abort listener exist: a refusal after them leaves both armed (3.3e review A-2).
  refuseUnsendableKey(apiKey, target.auth);
  const headers = requestHeaders(target);

  // Create abort controller with timeout flag to distinguish from user cancel
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);

  // Listen to external abort signal if provided (user cancel).
  // Named handler + explicit removal in `finally` — `{ once: true }` alone leaks
  // when the request completes normally, piling up listeners across agent iterations.
  const onExternalAbort = () => controller.abort();
  if (abortSignal) {
    abortSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  // Lazy-loaded preferences object — only attached for a provider of kind openrouter (SCHEMA 6) so we
  // never send the field to providers that don't understand it.
  const kind = providerKind(providerId);
  let openRouterProvider: unknown = undefined;
  if (kind === 'openrouter') {
    const { readOpenRouterPreferences } = await import('../utils/openrouterPrefs');
    openRouterProvider = readOpenRouterPreferences() ?? undefined;
  }

  const body: Record<string, unknown> = withRequestBody(resolution.provider, {
    model,
    messages,
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
    ...sampling,
    ...(useCompletionTokens ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
    ...reasoningFields(resolved, protocolIdOf('openai'), resolution.provider.kind, tier, false),
    ...openRouterBodyFields(kind, openRouterProvider),
  });
  const requestBody = JSON.stringify(body);

  try {
    // Opt-in native Ollama transport (plain chat). When `ollamaNativeApi` is on,
    // route through /api/chat so num_ctx + keep_alive apply and the real context
    // window is used. OFF by default → falls through to the /v1 shim below
    // unchanged. Plain chat sends no tools, so the native call is simple here.
    if (kind === 'ollama' && config.get('ollamaNativeApi') === true) {
      const { streamOllamaNativeChat, getOllamaContextLength } = await import('./ollamaNative.js');
      // The address of the snapshot, without its /v1 — not a second read of the setting.
      const ollamaUrl = ollamaNativeBase(target);
      const cfgCtx = Number(config.get('ollamaNumCtx')) || 0;
      const numCtx = cfgCtx > 0 ? cfgCtx : ((await getOllamaContextLength(model, ollamaUrl, headers)) ?? undefined);
      const result = await streamOllamaNativeChat({
        baseUrl: ollamaUrl,
        headers,
        model,
        messages,
        numCtx,
        keepAlive: (config.get('ollamaKeepAlive') as string) || undefined,
        temperature: sampling.temperature,
        timeoutMs: timeout,
        onChunk: stream ? onChunk : undefined,
        // Carries the user's Stop as well as this request's own timeout.
        signal: controller.signal,
        // The provider a 3xx names (step 3.5c2 O4): node:http follows no redirect, and a 3xx is a RedirectRefusedError with this provider's name and way out.
        subject: redirectSubject(providerId, null, target.protocol),
      });
      if (result.promptTokens != null && result.completionTokens != null) {
        recordTokenUsage(
          { promptTokens: result.promptTokens, completionTokens: result.completionTokens, totalTokens: result.promptTokens + result.completionTokens },
          model, providerId,
        );
      }
      return stripThinkTags(result.text);
    }

    // Use node:http for Ollama — bypasses undici connection pooling (AggregateError in Node v24)
    if (kind === 'ollama') {
      const nodeStream = await httpRequest(`${baseUrl}/chat/completions`, {
        method: 'POST', headers, body: requestBody, timeout, subject: redirectSubject(providerId, null, target.protocol),
      });
      if (stream) {
        return handleNodeStream(nodeStream, onChunk!, model, providerId);
      } else {
        const text = await new Promise<string>((resolve, reject) => {
          let data = '';
          nodeStream.on('data', (c: Buffer) => data += c.toString());
          nodeStream.on('end', () => resolve(data));
          nodeStream.on('error', reject);
        });
        const parsed = JSON.parse(text) as OpenAIResponse;
        const usage = completionWithGap(kind, extractOpenAIUsage(parsed));
        if (usage) recordTokenUsage(usage, model, providerId, reportedCostFor(kind, parsed));
        return stripThinkTags(parsed.choices[0]?.message?.content || '');
      }
    }

    // Through the helper of every provider request (config/sameOriginFetch.ts, step 3.5c2 O3): a redirect is followed only within the provider's origin, and a
    // refused one is a RedirectRefusedError (never retried) that names the provider, the origins and the way out.
    const sent = await sameOriginFetch(`${baseUrl}/chat/completions`, { method: 'POST', headers, body: requestBody, signal: controller.signal });
    if (!sent.ok) throw targetRedirectRefused(target, sent.refused);
    let response = sent.response;

    if (!response.ok) {
      const errorBody = await response.text();
      // A 400 that names a sampling parameter this request carried: ONE more request without exactly that parameter.
      const retry = bodyForRetry(correction, {
        providerId, baseUrl, model, protocol: 'openai-chat', status: response.status, text: errorBody, body, carriesTools: false, streaming: stream,
      });
      if (retry === null) {
        throw new ApiError(`${getErrorMessage('apiError')}: ${parseApiError(response.status, errorBody)}`, response.status);
      }
      const again = await sameOriginFetch(`${baseUrl}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(retry.body), signal: controller.signal });
      if (!again.ok) throw targetRedirectRefused(target, again.refused);
      response = again.response;
      if (!response.ok) {
        const retryError = await response.text();
        throw new ApiError(`${getErrorMessage('apiError')}: ${parseApiError(response.status, retryError)}`, response.status);
      }
      retry.confirm();
    }

    if (stream && response.body) {
      return handleOpenAIStream(response.body, onChunk!, providerId, model);
    } else {
      const data = await response.json() as OpenAIResponse;
      // The kind of the provider matters here: Google's compat usage leaves thinking
      // out of completion_tokens (see completionWithGap in utils/kindRules.ts).
      const usage = completionWithGap(kind, extractOpenAIUsage(data));
      if (usage) recordTokenUsage(usage, model, providerId, reportedCostFor(kind, data));
      const content = data.choices[0]?.message?.content || '';
      return stripThinkTags(content);
    }
  } catch (error) {
    if (timedOut) {
      throw new TimeoutError(getErrorMessage('timeout'));
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
    if (abortSignal) abortSignal.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * HTTP request using node:http/https — bypasses undici connection pooling.
 * Used for Ollama to avoid AggregateError in Node v24.
 */
function httpRequest(url: string, options: { method: string; headers: Record<string, string>; body: string; timeout: number; subject: RedirectSubject }): Promise<NodeJS.ReadableStream> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;
    const req = lib.request({
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: options.method,
      headers: { ...options.headers, 'Connection': 'close' },
      timeout: options.timeout,
    }, (res) => {
      // node:http follows no redirect, and 3.14.0 took a 3xx for an answer (an empty stream, or a JSON error). Any 3xx is a refused redirect now (step 3.5c2 O4):
      // nothing is followed, the body is drained, and the sentence names the provider, the origin the Location names and the way out.
      if (res.statusCode !== undefined && res.statusCode >= 300 && res.statusCode <= 399) {
        res.resume();
        reject(redirectRefusedError(options.subject, unfollowedRedirect(res.statusCode, options.method, url, res.headers?.location)));
        return;
      }
      if (res.statusCode && res.statusCode >= 400) {
        let body = '';
        res.on('data', (chunk) => body += chunk);
        res.on('end', () => reject(new ApiError(`${getErrorMessage('apiError')}: ${res.statusCode} ${body}`, res.statusCode!)));
        return;
      }
      resolve(res);
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.write(options.body);
    req.end();
  });
}

async function handleNodeStream(
  nodeStream: NodeJS.ReadableStream,
  onChunk: (chunk: string) => void,
  model: string,
  provider: string,
): Promise<string> {
  const chunks: string[] = [];
  let buffer = '';
  const kind = providerKind(provider);
  // Last usage seen, recorded once: see handleOpenAIStream.
  let finalUsage: {
    usage: NonNullable<ReturnType<typeof extractOpenAIUsage>>;
    model: string;
    provider: string;
    cost: number | undefined;
  } | null = null;
  const recordFinalUsage = (): void => {
    if (!finalUsage) return;
    const u = finalUsage;
    finalUsage = null;
    recordTokenUsage(u.usage, u.model, u.provider, u.cost);
  };

  return new Promise((resolve, reject) => {
    nodeStream.on('data', (raw: Buffer) => {
      buffer += raw.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const data = line.slice(6);
        if (data === '[DONE]') continue;
        try {
          const parsed = JSON.parse(data);
          const content = parsed.choices?.[0]?.delta?.content;
          if (content) { chunks.push(content); onChunk(content); }
          if (parsed.usage) {
            const usage = completionWithGap(kind, extractOpenAIUsage(parsed));
            if (usage) finalUsage = { usage, model: parsed.model || model, provider, cost: reportedCostFor(kind, parsed) };
          }
        } catch { /* ignore parse errors */ }
      }
    });
    nodeStream.on('end', () => { recordFinalUsage(); resolve(stripThinkTags(chunks.join(''))); });
    nodeStream.on('error', (err) => {
      if (chunks.length > 0) { recordFinalUsage(); resolve(stripThinkTags(chunks.join(''))); }
      else reject(err);
    });
  });
}

async function handleOpenAIStream(
  body: ReadableStream<Uint8Array>,
  onChunk: (chunk: string) => void,
  providerId: string,
  modelOverride?: string,
): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let buffer = '';
  const kind = providerKind(providerId);
  // The reply's usage, taken from the LAST chunk that carries one and recorded
  // once. OpenAI sends it on the final chunk only, but Google's compat stream
  // puts it on more than one (the owner's run of 2026-10-14: both chunks of a
  // two-chunk reply, with the same totals), each the running figure. Recording
  // every chunk that has it counted such a reply twice.
  let finalUsage: {
    usage: NonNullable<ReturnType<typeof extractOpenAIUsage>>;
    model: string;
    provider: string;
    cost: number | undefined;
  } | null = null;
  const recordFinalUsage = (): void => {
    if (!finalUsage) return;
    const u = finalUsage;
    finalUsage = null;
    recordTokenUsage(u.usage, u.model, u.provider, u.cost);
  };

  try {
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
            const content = parsed.choices?.[0]?.delta?.content;
            if (content) {
              chunks.push(content);
              onChunk(content);
            }
            // Usage rides on the final chunk (stream_options: include_usage);
            // keep the latest one and record it after the stream.
            if (parsed.usage) {
              const provider = providerId;
              const usage = completionWithGap(kind, extractOpenAIUsage(parsed));
              const m = parsed.model || modelOverride || 'unknown';
              if (usage) finalUsage = { usage, model: m, provider, cost: reportedCostFor(kind, parsed) };
            }
          } catch {
            // Ignore parse errors
          }
        }
      }
    }
  } catch (e: any) {
    // AggregateError / undici stream close — if we already have content, treat as complete
    if (chunks.length > 0) {
      recordFinalUsage();
      return stripThinkTags(chunks.join(''));
    }
    throw e;
  }

  recordFinalUsage();
  // Strip <think> tags from MiniMax and other providers
  return stripThinkTags(chunks.join(''));
}

/** The user turn put in front of a history that starts with the assistant (see chatAnthropic). Pinned by api/index.test.ts and, written out, by usageAllowlist.ts. */
export const LEADING_USER_TURN = '(continuing an earlier conversation)';

async function chatAnthropic(
  target: RequestTarget,
  message: string,
  history: Message[],
  model: string,
  systemPrompt: string,
  onChunk?: (chunk: string) => void,
  abortSignal?: AbortSignal,
  correction: CorrectionRun = newCorrectionRun(),
): Promise<string> {
  // From the snapshot taken when chat() began (see chatOpenAI).
  const { providerId, baseUrl, apiKey } = target;
  
  // The system prompt goes in the top-level `system` field of every Anthropic-protocol request, with a cache marker (SCHEMA 21 #6; 3.x did that for the
  // provider `anthropic` only and gave the others two made-up turns, "user: <prompt>" and "assistant: Understood."). The Messages API takes only `user`
  // and `assistant` in `messages`, so a `system` message of the history (the session-title and the earlier-summary calls pass one) is not a turn: it
  // moves to the `system` field as a further text block after the cached one, in the order it appeared (step 3.3f K6b); the other messages keep their order.
  // A system message without text (nothing, blanks, or a content that is not a string: a hand-edited session file) adds no block: the API refuses an empty one.
  const systemMessages = history.filter((m) => m.role === 'system' && typeof m.content === 'string' && m.content.trim() !== '');
  const messages: { role: 'user' | 'assistant'; content: string }[] = [
    ...history.filter((m): m is Message & { role: 'user' | 'assistant' } => m.role !== 'system'),
    { role: 'user' as const, content: message },
  ];
  // The conversation has to START with a `user` turn on this wire. The made-up first turn of 3.3e (the five providers of #6) always guaranteed it; without it a
  // history that starts with the assistant (the tail of `/compact` with an odd number of kept messages, or an MCP sampling request that opens with an
  // assistant turn) would go out as it is (step 3.3f review C-1). A short neutral user turn goes first then, for all six providers, so nothing in the
  // history is dropped and nothing depends on the name of the provider.
  if (messages[0].role === 'assistant') messages.unshift({ role: 'user', content: LEADING_USER_TURN });

  const stream = Boolean(onChunk);
  const resolution = resolveFor(providerId, model);
  const resolved = resolution.model;
  const tier = config.get('reasoningEffort') as TierRequest;
  // Same request-timeout floor as chatOpenAI.
  const timeout = requestTimeoutMs(config.get('apiTimeout'), resolved);
  // Never below the model's floor: Opus 5.5's, Sonnet 5.5's and Haiku 5.5's default-on
  // thinking spends the same limit as the answer.
  const maxTokens = outputLimitFor(resolution, { requested: config.get('maxTokens'), protocol: 'anthropic', tier });

  // The snapshot's headers: x-api-key (or the bearer of an entry that says so) and anthropic-version (see chatOpenAI). Refused here, before
  // the request timer and the abort listener exist (3.3e review A-2).
  refuseUnsendableKey(apiKey, target.auth);
  const headers = requestHeaders(target);

  // Create abort controller with timeout flag to distinguish from user cancel
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);

  // Listen to external abort signal if provided (user cancel).
  // Named handler + explicit removal in `finally` — `{ once: true }` alone leaks
  // when the request completes normally, piling up listeners across agent iterations.
  const onExternalAbort = () => controller.abort();
  if (abortSignal) {
    abortSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    // Anthropic prompt caching: wrap system as an array with a
    // `cache_control` marker so the static system prompt (typically large
    // and stable across a session) is cached. Below the model's minimum
    // cacheable prompt (it varies by model: 512 tokens on Sonnet 5.5, 1,024
    // on Sonnet 5 — Anthropic's Sonnet 5.5 migration guide) Anthropic
    // silently skips caching — no error.
    const system = [
      { type: 'text' as const, text: systemPrompt, cache_control: { type: 'ephemeral' as const } },
      ...systemMessages.map((m) => ({ type: 'text' as const, text: m.content })),
    ];
    const body: Record<string, unknown> = withRequestBody(resolution.provider, {
      model,
      messages,
      max_tokens: maxTokens,
      // The user's temperature, at most 1.0 on this protocol; none by default, none for Fable 5 / Opus 4.7+ (`supports.temperature: false`:
      // they reject it with a 400; omission means the API default on every Claude model) and none where a 400 taught it (api/sampling.ts).
      ...requestSampling({ providerId, baseUrl, model, resolved, protocol: 'anthropic' }),
      ...reasoningFields(resolved, protocolIdOf('anthropic'), resolution.provider.kind, tier, false),
      stream,
      system,
    });
    // Through the helper of every provider request (step 3.5c2 O3), as in chatOpenAI.
    const sent = await sameOriginFetch(`${baseUrl}/v1/messages`, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal });
    if (!sent.ok) throw targetRedirectRefused(target, sent.refused);
    let response = sent.response;

    if (!response.ok) {
      const errorBody = await response.text();
      // As in chatOpenAI: one more request, without exactly the sampling parameter the 400 named.
      const retry = bodyForRetry(correction, {
        providerId, baseUrl, model, protocol: 'anthropic', status: response.status, text: errorBody, body, carriesTools: false, streaming: stream,
      });
      if (retry === null) {
        throw new ApiError(`${getErrorMessage('apiError')}: ${parseApiError(response.status, errorBody)}`, response.status);
      }
      const again = await sameOriginFetch(`${baseUrl}/v1/messages`, { method: 'POST', headers, body: JSON.stringify(retry.body), signal: controller.signal });
      if (!again.ok) throw targetRedirectRefused(target, again.refused);
      response = again.response;
      if (!response.ok) {
        const retryError = await response.text();
        throw new ApiError(`${getErrorMessage('apiError')}: ${parseApiError(response.status, retryError)}`, response.status);
      }
      retry.confirm();
    }

    if (stream && response.body) {
      return handleAnthropicStream(response.body, onChunk!, providerId);
    } else {
      const data = await response.json() as AnthropicResponse;
      const usage = extractAnthropicUsage(data);
      if (usage) recordTokenUsage(usage, model, providerId);
      const refusal = anthropicRefusalNotice(data.stop_reason, data.stop_details);
      if (refusal) return refusal;
      // By type: `content[0]` is a thinking block on a model that thinks first.
      return stripThinkTags(anthropicText(data.content));
    }
  } catch (error) {
    if (timedOut) {
      throw new TimeoutError(getErrorMessage('timeout'));
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
    if (abortSignal) abortSignal.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * Remove <think>...</think> tags from response
 * Some providers (MiniMax, DeepSeek) include internal reasoning in these tags
 * which should not be shown to users
 */
function stripThinkTags(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

async function handleAnthropicStream(
  body: ReadableStream<Uint8Array>,
  onChunk: (chunk: string) => void,
  providerId: string,
): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let buffer = '';
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheCreationTokens = 0;
  let cacheReadTokens = 0;
  let streamModel = '';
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

        try {
          const parsed = JSON.parse(data);
          if (parsed.type === 'content_block_delta') {
            const text = parsed.delta?.text;
            if (text) {
              chunks.push(text);
              onChunk(text);
            }
          }
          // message_start contains input_tokens (and cache create/read
          // when prompt caching is in play).
          if (parsed.type === 'message_start' && parsed.message?.usage) {
            const u = parsed.message.usage;
            inputTokens = u.input_tokens || 0;
            cacheCreationTokens = u.cache_creation_input_tokens || 0;
            cacheReadTokens = u.cache_read_input_tokens || 0;
            streamModel = parsed.message.model || '';
          }
          // message_delta contains output_tokens
          if (parsed.type === 'message_delta' && parsed.usage) {
            outputTokens = parsed.usage.output_tokens || 0;
          }
          // ...and the stop reason, which is how a decline arrives (HTTP 200).
          if (parsed.type === 'message_delta') {
            refusal = anthropicRefusalNotice(parsed.delta?.stop_reason, parsed.delta?.stop_details) ?? refusal;
          }
        } catch {
          // Ignore parse errors
        }
      }
    }
  }

  // Record token usage
  if (inputTokens > 0 || outputTokens > 0 || cacheReadTokens > 0 || cacheCreationTokens > 0) {
    const totalPrompt = inputTokens + cacheCreationTokens + cacheReadTokens;
    recordTokenUsage(
      {
        promptTokens: totalPrompt,
        completionTokens: outputTokens,
        totalTokens: totalPrompt + outputTokens,
        cacheCreationTokens: cacheCreationTokens || undefined,
        cacheReadTokens: cacheReadTokens || undefined,
      },
      streamModel || 'unknown',
      providerId,
    );
  }

  // A decline: say so instead of ending on nothing. Any text streamed before
  // it is not an answer (Anthropic: discard it), so the notice is the reply.
  if (refusal) {
    onChunk(chunks.length > 0 ? `\n\n${refusal}` : refusal);
    return refusal;
  }

  // Strip <think> tags from MiniMax responses
  return stripThinkTags(chunks.join(''));
}

/**
 * Check a CANDIDATE key against the provider's own endpoint with one tiny request (E8). The key is the argument, never the stored one: the
 * headers are built from it through `requestHeadersFor` (the same builder every request uses), and the snapshot of a request (which looks up
 * the stored key) is not used. Everything else comes from the registry: the protocol the provider starts on, its address (`resolveBaseUrl`,
 * the entry in the providers file), the default model, the token field name.
 */
export async function validateApiKey(apiKey: string, providerId?: string): Promise<{ valid: boolean; error?: string }> {
  const provider = providerId || config.get('provider');
  const info = providerInfo(provider);
  // The protocol the request goes over is the one the provider starts on; a provider that offers none the CLI can store (and a name like
  // `constructor`, which is no provider) is unknown here.
  const protocol = defaultStoredProtocol(provider);

  if (!info || !protocol) {
    return { valid: false, error: `Unknown provider: ${provider}` };
  }

  const baseUrl = resolveBaseUrl(provider, protocol);
  const model = info.defaultModel;

  if (!baseUrl) {
    return { valid: false, error: `No endpoint configured for ${provider}` };
  }

  // Build headers: the key the caller wants checked, refused early if it cannot be sent AND the entry would send it (not for `auth: none`, K8)
  const origin = originOf(baseUrl);
  const signed = requestHeadersFor(provider, protocol, apiKey, { origin, env: process.env, approve: (variable) => isEnvReadable(provider, origin, variable) });
  refuseUnsendableKey(apiKey, signed.auth);
  if (keyMissing(signed, apiKey)) {
    return { valid: false, error: 'API key not configured' };
  }
  assertAuthHeaderSent(signed, { providerId: provider, origin });
  warnOmittedOnce(provider, origin, signed.auth, signed.omitted);
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...signed.headers };

  // Build request based on protocol
  const endpoint = protocol === 'openai' ? '/chat/completions' : '/v1/messages';
  const tokenParam = protocol === 'openai' && providerFor(provider)?.quirks.useMaxCompletionTokens === true
    ? { max_completion_tokens: 5 }
    : { max_tokens: 5 };
  const body = withRequestBody(providerFor(provider), {
    model,
    messages: [{ role: 'user', content: 'hi' }],
    ...tokenParam,
  });

  try {
    // Through the helper of every provider request (step 3.5c2 O3): a refused redirect is a failed check with its sentence, and the candidate key goes nowhere else.
    const sent = await sameOriginFetch(`${baseUrl}${endpoint}`, { method: 'POST', headers, body: JSON.stringify(body) });
    if (!sent.ok) return { valid: false, error: redirectRefusedError(redirectSubject(provider, null, protocol), sent.refused).message };
    const response = sent.response;

    if (response.ok) {
      return { valid: true };
    } else {
      const errorText = await response.text();
      return { valid: false, error: `${response.status}: ${errorText}` };
    }
  } catch (err: unknown) {
    return { valid: false, error: err instanceof Error ? err.message : String(err) };
  }
}
