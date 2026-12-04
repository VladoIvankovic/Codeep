#!/usr/bin/env node
/**
 * Codeep — entry point.
 *
 * This file contains only startup/init logic. Command dispatch lives in
 * commands.ts and agent execution in agentExecution.ts.
 */

import { App, Message } from './App';
import { StatusInfo } from './components/Status';
import { runLoginFlow } from './loginFlow';
import { firstRunProviders } from './firstRunProviders';
import { setRunPreflight } from '../config/runTracker';
import { hasPendingProviderChange } from './commands/providerCommandState';
import { resetModelListCache } from '../config/modelList';
import { chat, setProjectContext } from '../api/index';
import { getZaiVisionConfig, getMinimaxMcpConfig, callZaiVisionApi, callMinimaxApi } from '../utils/mcpIntegration';
import {
  config,

  loadApiKey,
  loadAllApiKeys,
  getCurrentProvider,
  autoSaveSession,
  flushAutoSave,
  startNewSession,
  getCurrentSessionId,
  loadSession,
  listSessionsWithInfo,
  deleteSession,
  hasReadPermission,
  hasWritePermission,
  setProjectPermission,
  initializeAsProject,
  isManuallyInitializedProject,
  setApiKey,
  setProvider,
  getSyncToken,
} from '../config/index';
import {
  isProjectDirectory,
  getProjectContext,
  ProjectContext,
} from '../utils/project';
import { getCurrentVersion, checkForUpdates, getUpdateInstructions } from '../utils/update';
import { providerInfo, resolveFor } from '../config/providerRegistry';
import { OLLAMA_HEALTH_INTERVAL_MS, shouldCheckOllamaHealth, shouldOfferOllama } from './ollamaWatch';
import { onLearnedNotice } from '../api/selfCorrection';
import { displayTier } from '../providers/index';
import { getRecordCount } from '../utils/tokenTracker';
import { getSessionStats, getCostBreakdown } from '../utils/costReport';
import { getGitStatus, isGitRepository, type GitStatus } from '../utils/git';
import { reportStats, syncSession, syncSessionAsync, generateProjectId, ensureDeviceRegistered } from '../utils/codeepCloud';
import { expandPromptMentions } from '../utils/promptMentions';
import { handleCommand as dispatchCommand, AppCommandContext } from './commands';
import { logAppError } from '../utils/logger';
import { forgetSessionPermissions } from '../utils/permissionScope';
import { loadTelegramInboxCredentials } from '../utils/telegramCredentials';
import { attachTelegramInbox } from '../utils/telegramInbox';
import { sharedUpdates } from '../utils/telegramUpdates';
import { sendTelegramNotice } from '../utils/telegramNotify';
import {
  executeAgentTask,
  runAgentTask,
  isDangerousTask,
  PendingInteractiveContext,
} from './agentExecution';
import type { McpServer } from '../utils/mcpTypes';
import { symlinkedCodeepNotice } from '../utils/projectPaths';
import { parseLaunchArgs } from './cliArgs';
import { readLaunchPromptFile } from './promptFile';
import { agentConfirmationMode, pinAgentConfirmation, pinAgentInteractive, isAgentConfirmationPinned } from './agentConfirmation';
import { followOmarchyTheme, type OmarchyThemeWatch } from './omarchyTheme';
import { keepOmarchyAgentRecord } from './omarchyAgents';
import { startOmarchyLiveStatus } from './omarchyStatus';
import * as desktopAttention from './desktopAttention';
import { recordPromptInLedger } from '../utils/usageLedger';
import { welcomeContent } from './welcome';
import { watchConfig, type ConfigWatch } from './configWatch';
import { syncKeysLoginHint } from '../utils/accountSync';
import { envApprovalNotice } from '../utils/keysCommand';
import { takeConfigStoreNotice } from '../config/configStore';
import { migrateProviders, migrationAnnouncedOpenaiBaseUrl, reloadProviders } from '../config/providerReload';

// ─── Global state ─────────────────────────────────────────────────────────────

let projectPath = process.cwd();
/** Cached header branch. Resolved on first use so `--version`/`--help` never
 *  shell out to git, and cached because getStatus runs on every render frame.
 *  `refusal` is the message getGitStatus carries back when git would not run
 *  here at all — see reportGitRefusal(). */
let gitBranchCache: { path: string; branch?: string; refusal?: string } | null = null;
/** Projects whose refusal has already been put in the transcript, so a cache
 *  dropped after every agent run does not repeat it once a minute. */
const gitRefusalReported = new Set<string>();
let projectContext: ProjectContext | null = null;
let hasWriteAccess = false;
/** Rewrites the welcome block from the current state; set once the App is up. */
let refreshWelcome: () => void = () => {};
let refreshProviderFile: AppCommandContext['refreshProviderFile'];
let selectedInTui: string;
let sessionId = getCurrentSessionId();
let app: App;
/** Human-readable session name derived from the first user message */
let sessionDisplayName: string | null = null;

/** Switch the conversation this terminal is on. The config copy is kept in
 *  step because the next launch resumes from it, and anything still reading
 *  the global id would otherwise save into the conversation left behind. */
function setSessionId(id: string): void {
  sessionId = id;
  config.set('currentSessionId', id);
}

/** Branch shown in the persistent header, re-read whenever the project moved
 *  or an agent run finished (an agent can check out a different branch). */
function getHeaderBranch(): string | undefined {
  if (!gitBranchCache || gitBranchCache.path !== projectPath) {
    const status = getGitStatus(projectPath);
    const refusal = gitRefusalNotice(status);
    gitBranchCache = { path: projectPath, branch: status.branch, refusal: refusal ?? undefined };
    reportGitRefusal(projectPath, refusal);
  }
  return gitBranchCache.branch;
}

/**
 * What to tell the user when git would not run in this project, or null when
 * there is nothing to tell them.
 *
 * Without it the only symptom is the branch quietly missing from the header,
 * which reads as "not a repository" — so a repository whose own `.git/config`
 * names a program git would run looks like an ordinary folder, and the one
 * thing the user has to do (remove that key) is never said anywhere. The
 * refusal names the key and the `git config --unset` that clears it, so it is
 * passed through verbatim rather than summarised into "git failed".
 *
 * Read off `refusal` and NOT off `error`, which is the field an earlier cut
 * of this used. `error` is every way git can fail in a repository, and the
 * commonest of them is a brand-new `git init` with no commit yet: `git
 * rev-parse --abbrev-ref HEAD` answers `fatal: ambiguous argument 'HEAD'`
 * there (git 2.54), so the first thing a user does in a new project met a
 * warning made of git internals telling them to remove a config key that does
 * not exist. `refusal` is filled on the hardening path and nowhere else, so
 * an ordinary git failure stays as silent as it was before this notice
 * existed — the branch is simply missing from the header, which is what it
 * has always done.
 */
export function gitRefusalNotice(status: GitStatus): string | null {
  const refusal = status.isRepo ? status.refusal : undefined;
  if (!refusal) return null;
  return `⚠️  ${refusal}\n\nUntil then the header shows no branch, and everything Codeep does with git here — the status line, \`@git\`, \`/commit\`, the review hook — is off.`;
}

/**
 * Put that message in the transcript once per project.
 *
 * A transcript message and not notify(): a toast is gone in three seconds,
 * and this is a thing to act on, not a thing to glance at. Once per project
 * because the cache it rides on is dropped after every agent run, and a
 * warning repeated after each run is one the user learns to scroll past.
 *
 * Queued rather than added inline because the only caller runs inside
 * getStatus(), which the render loop calls — pushing a message onto the list
 * the frame is reading would tear that frame. The microtask lands before the
 * next one.
 */
function reportGitRefusal(path: string, notice: string | null | undefined): void {
  if (!notice || gitRefusalReported.has(path)) return;
  gitRefusalReported.add(path);
  queueMicrotask(() => { app?.addMessage({ role: 'system', content: notice }); });
}

/** Derive a short display name from a user message (first ~5 words, max 48 chars). */
export function deriveSessionName(message: string): string {
  const clean = message.replace(/\s+/g, ' ').trim();
  const words = clean.split(' ').slice(0, 5).join(' ');
  return words.length > 48 ? words.slice(0, 45) + '…' : words;
}

/**
 * Start the MCP servers this terminal may run, under the fixed session id
 * `codeep-tui`: the global servers (~/.codeep, the user's own) plus the
 * workspace ones once the workspace is trusted. Registering replaces the
 * session's whole set, so they go in one call; starting the global list and
 * then the workspace list stopped the global servers. Returns the workspace
 * servers left out because the workspace is not trusted yet.
 *
 * A trusted workspace entry named like a global server does not start — the
 * global one keeps the name — and a one-line notice names it.
 */
export async function startTuiMcpServers(
  root: string,
  ui: Pick<App, 'notify' | 'notifyWarn'>,
): Promise<McpServer[]> {
  const { selectSessionMcpServers, shadowedServerNotice } = await import('../utils/mcpConfig');
  const { registerSessionServers } = await import('../utils/mcpRegistry');
  const { servers, skipped, shadowed } = selectSessionMcpServers(root);
  for (const s of shadowed) ui.notify(shadowedServerNotice(s.name));
  if (servers.length > 0) {
    const { registered, errors } = await registerSessionServers('codeep-tui', servers, { workspaceRoot: root });
    if (registered.length > 0) {
      ui.notify(`MCP: ${registered.length} tool(s) from ${servers.length} server(s) ready. Type /mcp.`);
    }
    for (const e of errors) {
      ui.notifyWarn(`MCP server "${e.server}" failed: ${e.error}`);
    }
  }
  return skipped;
}

/** Start the servers of a workspace the user has just trusted. A failure is
 *  shown, not swallowed: the user asked for these servers. */
export function startTrustedWorkspaceMcp(
  root: string,
  ui: Pick<App, 'notify' | 'notifyWarn'>,
): Promise<void> {
  return startTuiMcpServers(root, ui).then(
    () => {},
    (err) => ui.notifyWarn(`MCP: could not start workspace servers: ${(err as Error).message}`),
  );
}

let isAgentRunningFlag = false;
/** Set once the phone is allowed to send instructions; null when it is not. */
let telegramInbox: { stop: () => void; drain: () => void } | null = null;
/** Following the Omarchy desktop theme; null when this is not Omarchy. */
let omarchyTheme: OmarchyThemeWatch | null = null;
/** Following the config for the welcome block; null until the TUI is up. */
let welcomeWatch: ConfigWatch | null = null;
let agentAbortController: AbortController | null = null;
let pendingInteractiveContext: PendingInteractiveContext | null = null;
/** Ends the desktop's wait on the question that is open; null when none is. */
let endQuestionWait: (() => void) | null = null;

/**
 * The clarifying questions the agent put before a run, or none. Kept here so
 * the desktop is told in one place when one opens — a toast if it goes
 * unanswered for ten seconds, a "question" in the status file — and when it
 * is answered or dropped.
 */
function setPendingInteractive(pending: PendingInteractiveContext | null): void {
  pendingInteractiveContext = pending;
  endQuestionWait?.();
  endQuestionWait = pending ? desktopAttention.waiting('question', { task: pending.originalTask }) : null;
}

// ─── Context factory ──────────────────────────────────────────────────────────

function makeCtx(): AppCommandContext {
  return {
    app,
    refreshProviderFile,
    providerSelected: id => { selectedInTui = id; },
    projectPath,
    projectContext,
    hasWriteAccess,
    sessionId,
    sessionDisplayName: sessionDisplayName ?? undefined,
    abortController: agentAbortController,
    isAgentRunning: () => isAgentRunningFlag,
    // A finished run may have switched branches — drop the cache so the next
    // header render re-reads it.
    setAgentRunning: (v) => {
      isAgentRunningFlag = v;
      if (!v) {
        gitBranchCache = null;
        // A run just ended: hand over anything the phone sent while it was busy.
        telegramInbox?.drain();
      }
    },
    setAbortController: (ctrl) => { agentAbortController = ctrl; },
    handleCommand: (cmd, args) => dispatchCommand(cmd, args, makeCtx()),
    setSessionId,
    getSessionId: () => sessionId,
    setSessionDisplayName: (name) => { sessionDisplayName = name; },
    setProjectContext: (ctx) => {
      projectContext = ctx;
      if (ctx) setProjectContext(ctx);
      refreshWelcome();
    },
    setHasWriteAccess: (v) => { hasWriteAccess = v; refreshWelcome(); },
  };
}

// ─── Status ───────────────────────────────────────────────────────────────────

function getStatus(): StatusInfo {
  const provider = getCurrentProvider();
  const stats = getSessionStats();
  // Show the thinking-effort tier beside the model. Resolve the (global) tier
  // to what THIS model actually runs — e.g. a global 'low' shows as 'high' on
  // Kimi K3, where the global medium tier resolves to high. 'auto'/unsupported → hidden.
  const resolved = displayTier(resolveFor(provider.id, config.get('model')).model, config.get('reasoningEffort'));
  const reasoningEffort = resolved !== 'auto' ? resolved : undefined;
  return {
    version: getCurrentVersion(),
    provider: providerInfo(provider.id)?.name || 'Unknown',
    model: config.get('model'),
    agentMode: config.get('agentMode') || 'off',
    reasoningEffort,
    projectPath,
    branch: getHeaderBranch(),
    hasWriteAccess,
    sessionId,
    messageCount: app ? app.getMessages().length : 0,
    tokenStats: {
      totalTokens: stats.totalTokens,
      promptTokens: stats.totalPromptTokens,
      completionTokens: stats.totalCompletionTokens,
      requestCount: stats.requestCount,
      estimatedCost: stats.estimatedCost,
      billableCost: stats.billableCost,
      hasFlatFeeUsage: stats.hasFlatFeeUsage,
    },
  };
}

// ─── Message submission ───────────────────────────────────────────────────────

async function handleSubmit(message: string): Promise<void> {
  const ctx = makeCtx();

  // Handle interactive mode follow-up answers
  if (pendingInteractiveContext) {
    const { parseAnswers, enhancePromptWithAnswers } = await import('../utils/interactive');
    const answers = parseAnswers(message, pendingInteractiveContext.context);
    const enhancedTask = enhancePromptWithAnswers(pendingInteractiveContext.context, answers);
    const dryRun = pendingInteractiveContext.dryRun;
    setPendingInteractive(null);

    const confirmationMode = agentConfirmationMode();
    if (confirmationMode === 'never' || dryRun) {
      executeAgentTask(enhancedTask, dryRun, ctx);
      return;
    }
    if (confirmationMode === 'always') {
      const shortTask = enhancedTask.length > 60 ? enhancedTask.slice(0, 57) + '...' : enhancedTask;
      app.showConfirm({
        title: '⚠️  Confirm Agent Task',
        message: ['Run agent with enhanced task?', '', `  "${shortTask}"`],
        // As in runAgentTask: one key, unless the task reads as dangerous.
        quickAnswer: !isDangerousTask(enhancedTask),
        confirmLabel: 'Run Agent',
        cancelLabel: 'Cancel',
        onConfirm: () => executeAgentTask(enhancedTask, dryRun, ctx),
        onCancel: () => app.notify('Agent task cancelled'),
      });
      return;
    }
    if (isDangerousTask(enhancedTask)) {
      const shortTask = enhancedTask.length > 60 ? enhancedTask.slice(0, 57) + '...' : enhancedTask;
      app.showConfirm({
        title: '⚠️  Potentially Dangerous Task',
        message: ['This task contains potentially dangerous operations:', '', `  "${shortTask}"`],
        confirmLabel: 'Proceed',
        cancelLabel: 'Cancel',
        // No quickAnswer: a task flagged dangerous starts on Enter.
        onConfirm: () => executeAgentTask(enhancedTask, dryRun, ctx),
        onCancel: () => app.notify('Agent task cancelled'),
      });
      return;
    }
    executeAgentTask(enhancedTask, dryRun, ctx);
    return;
  }

  // API rate limiting now lives at the transport layer (api/index.ts chat()
  // + utils/agentChat.ts agentChat/agentChatFallback) — the single choke
  // point shared by the TUI and sub-agents. Checking here too would count
  // the same request against the window twice.

  // Auto agent mode
  const agentMode = config.get('agentMode') || 'off';
  if (agentMode === 'on' && projectContext && hasWriteAccess && !isAgentRunningFlag) {
    runAgentTask(message, false, ctx,
      () => pendingInteractiveContext,
      setPendingInteractive,
    );
    return;
  }

  // Captured before the turn starts so the delta can be reported from both the
  // success path and the catch. An aborted or failed turn has still burned
  // tokens, and gracefulShutdown no longer sends a cumulative catch-all that
  // would have swept them up later.
  const tokenReportStart = getRecordCount();

  // Cloud stats are append-only events, so report only this prompt's delta.
  // Sending the full session accumulator after every prompt makes totals grow
  // 1× + 2× + 3× and is the source of the inflated dashboard token count.
  // pingWhenEmpty sends a bare session event when nothing was spent — wanted on
  // the success path, not when the turn failed before reaching the model.
  const reportTurnStats = (pingWhenEmpty: boolean) => {
    const sharedFields = {
      sessionId,
      sessionName: sessionDisplayName || sessionId,
      messageCount: app.getMessages().length,
      cliVersion: getCurrentVersion(),
      projectName: projectContext?.name,
      projectId: projectPath ? generateProjectId(projectPath) : undefined,
      language: projectContext?.type,
      isGit: isGitRepository(process.cwd()),
    };
    const costBreakdown = getCostBreakdown(tokenReportStart);
    if (costBreakdown.length === 0) {
      if (pingWhenEmpty) {
        reportStats({ ...sharedFields, model: config.get('model'), provider: config.get('provider') });
      }
      return;
    }
    for (const entry of costBreakdown) {
      reportStats({
        ...sharedFields,
        model: entry.model,
        provider: entry.provider,
        inputTokens: entry.promptTokens || undefined,
        outputTokens: entry.completionTokens || undefined,
        cacheCreationTokens: entry.cacheCreationTokens || undefined,
        cacheReadTokens: entry.cacheReadTokens || undefined,
        estimatedCost: entry.estimatedCost || undefined,
      });
    }
  };

  try {
    app.startStreaming();
    const history = app.getChatHistory();

    // Expand inline @-mentions (@src/file.ts) into the prompt's context.
    // Done after history capture (mentions are per-message) but before
    // deriveSessionName so the title reflects what the user typed, not the
    // expanded path.
    const mentionRoot = projectContext?.root || projectPath || process.cwd();
    // @file, @folder, @git and @web are found in what the user TYPED and
    // nowhere else, then put in front of it as [files] [git] [web] <text>.
    // They used to run one after another over each other's output, so a file
    // that held "@web http://127.0.0.1:8080/x" made Codeep fetch it the moment
    // it was attached (utils/promptMentions.ts).
    const mentions = await expandPromptMentions(message, { root: mentionRoot });
    if (mentions.loadedFiles.length > 0) {
      app.notify(`Loaded ${mentions.loadedFiles.length} file(s) from @mentions/@folder`);
    }
    for (const f of mentions.fileFailures) {
      app.notify(`${f.mention}: ${f.reason}`);
    }
    for (const f of mentions.gitFailures) {
      app.notify(`${f.mention}: ${f.reason}`);
    }
    if (mentions.loadedPages.length > 0) {
      app.notify(`Fetched ${mentions.loadedPages.length} page(s) from @web`);
    }
    for (const f of mentions.webFailures) {
      app.notify(`${f.mention}: ${f.reason}`);
    }
    const webExpanded = mentions.prompt;

    if (!sessionDisplayName && history.filter(m => m.role === 'user').length === 0) {
      sessionDisplayName = deriveSessionName(message);
    }
    // The message goes to the model now: one prompt for the usage ledger. A
    // message for Agent Mode went to runAgentTask above instead, and counts
    // in executeAgentTask once its run starts.
    recordPromptInLedger(sessionId, 'tui');
    await chat(webExpanded, history, (chunk) => app.addStreamChunk(chunk), undefined, projectContext, undefined);
    app.endStreaming();
    autoSaveSession(app.getMessages(), projectPath, sessionId);

    // Sync to dashboard after every successful manual chat (not just on shutdown).
    // Mirrors the agent-mode behaviour in agentExecution.ts so dashboard stays
    // in sync regardless of Agent Mode setting.
    const messagesNow = app.getMessages();
    const projectId = projectPath ? generateProjectId(projectPath) : undefined;
    const displayName = sessionDisplayName || sessionId;
    syncSession({
      sessionId,
      sessionName: displayName,
      projectName: projectContext?.name,
      projectId,
      messages: messagesNow,
    });
    reportTurnStats(true);
  } catch (error) {
    app.endStreaming();
    // The turn still consumed tokens even though it failed or was aborted, so
    // report the delta before returning — gracefulShutdown no longer sends a
    // cumulative catch-all that would have swept them up later.
    reportTurnStats(false);
    const err = error as Error & { name: string };
    if (err.name === 'AbortError') return;
    app.notify(`Error: ${err.message}`, 5000);
  }
}

/**
 * Submit `text` as if it had been typed into the input box: in the transcript
 * as the user's message, with the loading state on, and a failure shown
 * rather than swallowed. App.submitInput does the same for the input box; the
 * phone and a launch prompt come through here, so neither is a different,
 * quieter path into the same run. It is a message, not a command line: unlike
 * the input box, a leading "/" is not run as a slash command, which suits an
 * unattended launch — `codeep -- /commit` asks the model, it does not commit.
 */
function submitAsTyped(text: string): void {
  app.addMessage({ role: 'user', content: text });
  app.setLoading(true);
  void handleSubmit(text).catch(err => {
    app.notify(`Error: ${err.message}`);
    app.setLoading(false);
  });
}

// ─── Command bridge ───────────────────────────────────────────────────────────

async function handleCommand(command: string, args: string[]): Promise<void> {
  return dispatchCommand(command, args, makeCtx());
}

// ─── Login flow (full-screen, pre-app) ───────────────────────────────────────

const setupProviders = () => firstRunProviders(config.get('provider'), config.get('protocol'));

async function showLoginFlow() {
  return runLoginFlow({
    providers: setupProviders(),
    rereadProviders: async () => {
      const { status } = await reloadProviders(undefined, { onlyIfChanged: true, reconcile: false });
      if (status !== 'applied' && status !== 'unchanged') throw new Error('Provider selection is not ready');
      return setupProviders();
    },
    setProvider: id => config.get('provider') === id || setProvider(id),
    setApiKey,
    hint: syncKeysLoginHint(),
  });
}

// ─── Session picker ───────────────────────────────────────────────────────────

function showSessionPickerInline(): void {
  const sessions = listSessionsWithInfo(projectPath);
  if (sessions.length === 0) {
    sessionId = startNewSession();
    return;
  }
  app.showSessionPicker(
    sessions,
    (selectedName) => {
      if (selectedName === null) {
        sessionId = startNewSession();
        app.notify('New session started');
      } else {
        const messages = loadSession(selectedName, projectPath);
        if (messages) {
          setSessionId(selectedName);
          app.setMessages(messages as Message[]);
          app.notify(`Loaded: ${selectedName}`);
        } else {
          sessionId = startNewSession();
          app.notify('Session not found, started new');
        }
      }
    },
    (sessionName) => { deleteSession(sessionName, projectPath); forgetSessionPermissions(sessionName); },
  );
}

// ─── Main ─────────────────────────────────────────────────────────────────────

/** The CLI entry point. Exported so tests can drive a command without the
 *  module starting the app on import. */
export async function main(): Promise<void> {
  // Which of these runs is decided in one pure place (cliArgs.ts), so a
  // prompt that happens to say `review` or start with `-v` stays a prompt.
  const launch = parseLaunchArgs(process.argv.slice(2));

  // The settings of this session cannot be saved (the configuration folder is not writable and a throw-away one is used: config/configStore.ts, step 3.4 L10):
  // said once. A launch that has no TUI says it on stderr; the TUI says it when it is up (and before its login screen).
  const configNotice = takeConfigStoreNotice();
  if (configNotice !== null && launch.kind !== 'chat') process.stderr.write(`${configNotice}\n`);

  // THE SOURCE OF THE PROVIDERS is chosen here, once, before the command is told apart and before any key is loaded (step 3.5b1 O1, O12): `~/.codeep/providers.json` when it exists,
  // else the built-in set (config/providerReload.ts). Every command that asks the registry which providers exist or where one sends its requests needs it, and the key of a provider is asked
  // for at the address the file gives it. `hook`, `--version`, `--help`, a command line that is an error and `acp` (which only prints that it was removed) never ask, and read no file.
  // `provider` (step 3.5b2) reads it here like `keys` (the notice once, on stderr) and reads it AGAIN itself before a change: what it shows and writes is its own read.
  // The saved provider, model and protocol are put right against the new source only for a launch that SENDS a request with them: the TUI, and `review --ai` / `--fix`. `usage`, `keys`,
  // `account` and `review` without an AI pass read the file and leave the shared configuration alone (review F-2). The notice about the file goes to stderr for a command without a TUI
  // (stdout stays what the command prints: `usage --json`, `review --json`), once; the TUI shows it itself below.
  // FIRST, for the same launches and only for them (step 3.6a O1): a MISSING providers.json is created from the 24 templates with the addresses Codeep 3 used (OPENAI_BASE_URL,
  // customBaseUrl, ollamaUrl), before the source is chosen and before `provider` can write the file itself (3.5b2 review C-CV7). Its notice joins the one about the file, on the same channel.
  let providerNotice: string | null = null;
  let providerNoticeShown = false;
  if (launch.kind === 'chat' || launch.kind === 'review' || launch.kind === 'usage' || launch.kind === 'keys' || launch.kind === 'account' || launch.kind === 'provider') {
    const usesSelection = launch.kind === 'chat' || (launch.kind === 'review' && (launch.args.includes('--ai') || launch.args.includes('--fix')));
    const migration = migrateProviders();
    const migrationNotice = migration.notice;
    try {
      // a migration that refused OPENAI_BASE_URL has said so with the command: the start does not say it a second time (review I-2)
      providerNotice = (await reloadProviders(undefined, { reconcile: usesSelection, envNotice: !migrationAnnouncedOpenaiBaseUrl(migration) })).notice;
    } catch {
      // reloadProviders reports a file it cannot read as a state, not as an error; if it throws anyway the program carries on with the built-in set rather than not start
    }
    if (migrationNotice !== null) providerNotice = providerNotice === null ? migrationNotice : `${migrationNotice}\n${providerNotice}`;
    if (providerNotice !== null && launch.kind !== 'chat') process.stderr.write(`${providerNotice}\n`);
  }

  // On Omarchy, keep Codeep's record in the bar's Agents panel current
  // (omarchyAgents.ts). Before any mode returns: the TUI and
  // `review --ai` both spend tokens, and each refreshes the record from the
  // usage ledger it adds to. Anywhere else this does nothing.
  keepOmarchyAgentRecord({ enabled: () => config.get('omarchyAgentsPanel') !== false });

  // Headless, deterministic code review for CI (no API key, no TUI). The
  // parser takes it before the global --help/--version checks so
  // `codeep review --help` shows the review usage rather than the top-level help.
  if (launch.kind === 'review') {
    const { runHeadlessReview } = await import('../utils/headlessReview.js');
    process.exit(await runHeadlessReview(launch.args));
  }

  if (launch.kind === 'hook') {
    const { runHookCommand } = await import('../utils/gitHookInstaller.js');
    process.exit(runHookCommand(launch.args));
  }

  // What Codeep used, from the ledger alone: no API key, no keychain, no
  // network, and nothing but the table or the JSON on stdout.
  if (launch.kind === 'usage') {
    const { runUsageCommand } = await import('../utils/usageReport.js');
    process.exit(await runUsageCommand(launch.args));
  }

  // Which environment variables may supply a key for which address (SCHEMA 16.3): no TUI, no network, no key printed.
  if (launch.kind === 'keys') {
    const { runKeysCommand } = await import('../utils/keysCommand.js');
    process.exit(await runKeysCommand(launch.args));
  }

  // The providers of providers.json (step 3.5b2): list and show read; add, import, remove and set-url show the change, ask (or take --yes) and write. No TUI, no network, no key printed.
  if (launch.kind === 'provider') {
    const { runProviderCommand } = await import('../utils/providerCommand.js');
    process.exit(await runProviderCommand(launch.args));
  }

  if (launch.kind === 'version') {
    console.log(`Codeep v${getCurrentVersion()}`);
    process.exit(0);
  }
  if (launch.kind === 'help') {
    console.log(`
Codeep - AI-powered coding assistant TUI

Usage:
  codeep              Start interactive chat
  codeep -- <prompt>  Start a new session and send <prompt> as its first message
  codeep -p <prompt>  The same, with the prompt as one argument (also --prompt)
  codeep --prompt-file <path>  The same, from a file; a launcher's codeep-prompt-* temp file is deleted once read
  codeep --yolo       Start without stopping to ask, for this launch only (see below)
  codeep account        Link CLI to your codeep.dev dashboard
  codeep account sync   Pull personalities + commands + profile (+ keys if cloud key sync is on)
  codeep account sync --keys  The same, turning cloud key sync on to pull your API keys too
  codeep account push   Push personalities + commands + profile (+ keys if cloud key sync is on)
  codeep account purge-keys  Delete all your API keys stored on codeep.dev (cloud only; local keychain untouched)
  codeep review       Offline code review for CI (--json, --fail-on, --rules, --ai)
  codeep hook install   Install a git pre-commit hook running \`codeep review\`
  codeep hook uninstall Remove the Codeep git hook
  codeep usage        What Codeep used: today, 7 days, all time, by model (--json, --days N)
  codeep keys list    Which environment variables may supply a key, for which address (approve | revoke)
  codeep provider list  The providers of providers.json (show | add | import | remove | set-url; codeep provider --help)
  codeep --version    Show version
  codeep --help       Show this help

With --yolo (e.g. codeep --yolo -- <prompt>):
  Agent actions run without asking (Agent Confirmation: Never) and without
  clarifying questions first (Agent Interactive Mode: Off), the folder is
  used as the project with read & write access, and a new session starts.
  Neither the access nor these settings are saved: the next plain \`codeep\`
  asks as before (the conversation is saved as a session, as usual), and
  changing either setting in /settings ends --yolo's hold on it. Writes the
  agent makes with its file tools to files that decide what runs later
  (.git/config, git hooks, MCP server lists) are still confirmed, but a
  shell command is not checked that way: it runs without asking and can
  write those same files. A workspace's own MCP servers still ask to be
  trusted the first time, before the prompt is sent.

Commands (in chat):
  /help      Show all available commands
  /status    Show current status
  /version   Show version and current model
  /exit      Quit application
    `);
    process.exit(0);
  }

  // Account / dashboard link flow
  if (launch.kind === 'account') {
    const sub = launch.args[0];

    if (sub === 'sync' || sub === 'pull') {
      // In utils/accountSync.ts, which the offer after linking (below) runs too.
      const { runAccountSync } = await import('../utils/accountSync.js');
      process.exit(await runAccountSync({ keys: launch.args.includes('--keys') }));
    }

    if (sub === 'push') {
      // In utils/accountSync.ts too, which decides which keys may go up.
      const { runAccountPush } = await import('../utils/accountSync.js');
      process.exit(await runAccountPush());
    }

    if (sub === 'purge-keys') {
      const { getSyncToken } = await import('../config/index.js');
      if (!getSyncToken()) {
        console.log('\n  Not linked to codeep.dev. Run: codeep account\n');
        process.exit(1);
      }
      const { purgeKeys } = await import('../utils/codeepCloud.js');
      const { cloudRefusalClause, isCloudRefused } = await import('../utils/cloudRequest.js');
      process.stdout.write('  Deleting all your API keys from codeep.dev...');
      const purged = await purgeKeys();
      // a refused redirect first: it is a truthy object, and neither " done." nor exit 0
      const refused = isCloudRefused(purged) ? purged.refused : null;
      const ok = refused === null && purged === true;
      console.log(refused !== null ? ` failed — ${cloudRefusalClause(refused)}.` : ok ? ' done. (Local keychain keys are untouched.)' : ' failed.');
      console.log('');
      process.exit(ok ? 0 : 1);
    }

    const { runAccountFlow } = await import('../utils/codeepCloud.js');
    // Once linked, offer the sync that comes next anyway (utils/accountSync.ts)
    // rather than leave it to be guessed: on a new machine it is what brings
    // the keys, before the TUI can start without them.
    let code = 0;
    if (await runAccountFlow()) {
      const { offerSyncAfterLink } = await import('../utils/accountSync.js');
      code = await offerSyncAfterLink();
    }
    process.exit(code);
  }

  // `codeep acp` was how VS Code and Zed started Codeep. It is gone, but the
  // command stays as a message: an editor still configured with it would
  // otherwise get the terminal UI on its JSON-RPC pipe and hang there.
  if (launch.kind === 'acp') {
    process.stderr.write('codeep acp was removed in Codeep 4.0. VS Code and Zed need Codeep 3: npm install -g codeep@3\n');
    process.exit(2);
  }

  if (launch.kind === 'error') {
    console.error(`${launch.message}\nRun codeep --help for usage.`);
    process.exit(1);
  }

  // The launch prompt, from wherever it was given. `--prompt-file` is how a
  // launcher hands one over without putting it in the process list (see
  // promptFile.ts): read here, before anything else starts, so a launcher's
  // temp file is gone from disk as soon as the prompt is in memory, and a file
  // that cannot be taken ends the launch like a malformed command line does —
  // not by opening a session that looks as if nothing had been asked. From
  // here on it is exactly `-- <prompt>`: a leading "/" is text, and --yolo
  // means what it always did. That includes what @file, @git and @web do with
  // it: the text of the file is treated as TYPED text (submitAsTyped ->
  // handleSubmit expands the mentions in it), so a launcher must only ever
  // write the user's own words into this file, never text it assembled from
  // attachments, fetched pages or command output.
  let launchPrompt: string | null = launch.prompt;
  if (launch.promptFile !== null) {
    const read = readLaunchPromptFile(launch.promptFile);
    if (!read.ok) {
      console.error(`${read.message}\nRun codeep --help for usage.`);
      process.exit(1);
    }
    launchPrompt = read.prompt;
  }

  // Pinned before anything can read it, and pinned rather than written to the
  // config: see agentConfirmation.ts for why --yolo must never outlive this
  // process. Clarifying questions are pinned off with the confirmations: a
  // run that stops to ask what was meant is stopped all the same.
  if (launch.yolo) {
    pinAgentConfirmation('never');
    pinAgentInteractive(false);
  }

  // On Omarchy, paint in the desktop theme's colours and follow it when it
  // changes (omarchyTheme.ts). Only here, where the TUI starts: review,
  // hook and account have all returned by now, and a server or a CI run has
  // no business holding a watch on the desktop's theme. Before the login
  // screen, so a first run is in the theme from its first frame.
  omarchyTheme = followOmarchyTheme({ enabled: () => config.get('followOmarchyTheme') !== false });
  if (omarchyTheme) process.on('exit', () => omarchyTheme?.stop());

  // And say what this terminal is doing, for a bar plugin to read
  // (omarchyStatus.ts): idle now, and working / approval / question as the
  // run goes. Removed when the process ends.
  startOmarchyLiveStatus({
    kind: 'tui',
    enabled: () => config.get('omarchyLiveStatus') !== false,
    info: () => ({ cwd: projectPath, provider: config.get('provider'), model: config.get('model') }),
  });

  // A SIGINT ends the TUI as /exit does: the terminal restored, the
  // conversation saved, "Goodbye!". Registered here, where the TUI starts, and
  // not for the whole process: for account, review and hook that cleanup
  // was wrong — it wiped the screen and the scrollback and printed "Goodbye!"
  // over a `codeep account` waiting for the browser. They end on Ctrl+C as
  // any program does now (130, nothing written). Not under Vitest, where main() runs once per launch test and
  // each handler would end the worker.
  if (!process.env.VITEST) {
    process.on('SIGINT', () => {
      gracefulShutdown().finally(() => process.exit(0));
    });
  }

  await loadAllApiKeys();
  // Re-announce this device to the dashboard. Cheap, fire-and-forget, and it
  // repairs a machine whose one registration at link time happened to fail —
  // which until now left it syncing, unlisted, and impossible to revoke.
  ensureDeviceRegistered();
  const activeProvider = config.get('provider');
  const choices = setupProviders();
  const target = choices.find(p => p.id === activeProvider)?.target;
  const hasKey = !!(target && await loadApiKey(activeProvider, target.origin));
  // A variable of the provider that is set but not approved for the address it sends to (SCHEMA 16.3): said once, with the command that approves it (step 3.4 L8, L16)
  const envNotice = envApprovalNotice(activeProvider);

  if (!choices.some(p => p.target)) {
    providerNotice ??= 'No usable provider. Use /provider add or fix providers.json and reopen /provider.';
  } else if (!target || (target.keyMode === 'required' && !hasKey)) {
    if (configNotice !== null) console.log(`\n${configNotice}`);
    if (envNotice !== null) console.log(`\n${envNotice}`);
    if (providerNotice !== null) { console.log(`\n${providerNotice}`); providerNoticeShown = true; }
    const result = await showLoginFlow();
    if (result === 'cancelled') { console.log('\nSetup cancelled.'); process.exit(0); }
    if (result === 'unavailable') {
      providerNotice = 'No usable provider. Fix providers.json and reopen /provider.';
      providerNoticeShown = false;
    }
  }

  const isProject = isProjectDirectory(projectPath);
  const hasRead = hasReadPermission(projectPath);
  // --yolo answers the access dialog itself: there is nobody at the terminal
  // to answer it, and a launcher started from $HOME lands in a folder (~/Work)
  // that is usually not a repository and would also ask "Set as Project?".
  const needsPermissionDialog = !hasRead && !launch.yolo;

  if (launch.yolo) {
    // Read & write for this process only. Nothing is saved — no
    // setProjectPermission, no .codeep/project.json marker — so the next
    // plain `codeep` here asks exactly as it would have.
    hasWriteAccess = true;
    projectContext = getProjectContext(projectPath);
    if (projectContext) {
      projectContext.hasWriteAccess = true;
      setProjectContext(projectContext);
    }
  } else if (hasRead) {
    hasWriteAccess = hasWritePermission(projectPath);
    projectContext = getProjectContext(projectPath);
    if (projectContext) {
      projectContext.hasWriteAccess = hasWriteAccess;
      setProjectContext(projectContext);
    }
  }

  app = new App({
    onSubmit: handleSubmit,
    onCommand: handleCommand,
    onExit: () => { gracefulShutdown().finally(() => process.exit(0)); },
    onStopAgent: () => {
      if (isAgentRunningFlag && agentAbortController) {
        agentAbortController.abort();
        app.notify('Stopping agent...');
      }
    },
    onImagePaste: async (imageData: string) => {
      const prompt = 'Describe this image in detail.';
      const zaiConfig = getZaiVisionConfig();
      const mmConfig = getMinimaxMcpConfig();
      let result: string;
      if (zaiConfig) {
        result = await callZaiVisionApi(zaiConfig.baseUrl, zaiConfig.apiKey, prompt, imageData);
      } else if (mmConfig) {
        result = await callMinimaxApi(mmConfig.host, '/v1/coding_plan/vlm', { prompt, image_url: imageData }, mmConfig.apiKey);
      } else {
        app.notify('Image paste requires Z.AI or MiniMax API key');
        return;
      }
      app.addMessage({ role: 'user', content: '[Image pasted from clipboard]' } as Message);
      app.addMessage({ role: 'assistant', content: result } as Message);
    },
    getStatus,
    hasWriteAccess: () => hasWriteAccess,
    hasProjectContext: () => projectContext !== null,
    getProjectRoot: () => projectContext?.root || projectPath || process.cwd(),
    yolo: isAgentConfirmationPinned,
  });

  const version = getCurrentVersion();

  // Workspace notices, under the access lines. Warn before first use if this
  // workspace defines project-scoped custom slash commands. They run as user
  // prompts — a hostile or unfamiliar repo could ship
  // `.codeep/commands/refactor.md` whose body silently sends something the
  // user didn't intend. The banner is informed-consent; the files in
  // `.codeep/commands/` hold the full bodies.
  const notices: string[][] = [];
  // About providers.json (step 3.5b1 O1): unreadable, read only, providers that are not used, errors; since step 3.6a also the migration that created it (or could not), and an
  // OPENAI_BASE_URL that the file does not follow. One notice, not repeated when the login screen above has shown it already.
  let providerLines: string[] | null = null;
  if (providerNotice !== null && !providerNoticeShown) {
    const [first, ...more] = providerNotice.split('\n');
    providerLines = [`  ⚠  ${first}`, ...more.map((line) => `     ${line}`)];
  }
  if (projectPath) {
    try {
      const { loadCustomCommands } = await import('../utils/customCommands');
      const projectCustom = loadCustomCommands(projectPath).filter(c => c.scope === 'project');
      if (projectCustom.length > 0) {
        const list = projectCustom.slice(0, 6).map(c => `/${c.name}`).join(', ');
        const more = projectCustom.length > 6 ? ` (+${projectCustom.length - 6} more)` : '';
        notices.push([
          `  ⚠  This workspace defines ${projectCustom.length} custom slash command${projectCustom.length === 1 ? '' : 's'}: ${list}${more}`,
          '     Read .codeep/commands/*.md before invoking them',
        ]);
      }
    } catch {
      // Loading must never block the welcome banner.
    }

    // Same flag for lifecycle hooks — they're arbitrary shell that fires on
    // tool calls. A surprise post_edit / pre_tool_call from a freshly cloned
    // repo is exactly the kind of thing a user should be told up front.
    try {
      const { summarizeHooks } = await import('../utils/hooks');
      const summary = summarizeHooks(projectPath);
      if (summary) {
        notices.push([`  ⚠  ${summary} — shell hooks run automatically. Type /hooks to inspect.`]);
      }
    } catch {
      // Don't block on hook discovery failure.
    }

    // Skill bundles — less dangerous than hooks but worth surfacing
    // because the agent will invoke them autonomously.
    try {
      const { summarizeBundles } = await import('../utils/skillBundles');
      const summary = summarizeBundles(projectPath);
      if (summary) {
        notices.push([`  ℹ  This workspace ships ${summary}. Type /skills bundles to inspect.`]);
      }
    } catch {
      // Don't block on skill discovery failure.
    }
  }

  // Folder Access is asked below, after the intro: until it is answered the
  // welcome says so instead of claiming a mode it cannot know yet.
  let accessPending = needsPermissionDialog;
  const currentWelcome = () => {
    // Read from the config each time, not kept from startup: /provider,
    // /model, /agent, /settings and a profile change these mid-session, and
    // `codeep account` links the machine from another terminal. Plain reads
    // only — getCurrentProvider() repairs an unknown provider by writing the
    // config, and a write here would set off the refresh it runs in.
    const providerId = config.get('provider');
    return welcomeContent({
      version,
      providerName: providerInfo(providerId)?.name ?? providerId,
      model: config.get('model'),
      projectPath,
      hasProjectContext: projectContext !== null,
      hasWriteAccess,
      accessPending,
      agentMode: config.get('agentMode') || 'off',
      yolo: launch.yolo,
      // A sync token, as `/account` and `codeep account sync` decide it: a
      // GitHub id without one (an older link) cannot sync anything.
      accountLinked: !!getSyncToken(),
      notices: providerLines === null ? notices : [providerLines, ...notices],
    });
  };
  app.addMessage({ role: 'welcome', content: currentWelcome() });
  // Written again whenever what it describes changes: the startup questions
  // answered, /grant, and the config — changed here or by another process
  // (configWatch.ts). The watch starts here, with the TUI: review, hook
  // and account have all returned by now.
  refreshWelcome = () => app.updateWelcome(currentWelcome());
  const refresh = async () => {
    // Do not copy the startup environment notice (it can contain a full address)
    // into a persisted chat message. The picker only reports the file and selection.
    const result = await reloadProviders(undefined, { onlyIfChanged: true, envNotice: false });
    if (result.status !== 'applied') return result;
    resetModelListCache();
    providerLines = null; // startup diagnostics belong to the old file
    refreshWelcome(); // a display-name change writes no setting to trigger watchConfig
    // An unreadable file gets its reason and recovery steps instead of a picker.
    if (result.notice !== null && result.state.kind !== 'unreadable') app.addMessage({ role: 'system', content: result.notice });
    return result;
  };
  refreshProviderFile = refresh;
  selectedInTui = config.get('provider');
  setRunPreflight(() => {
    // Refuse synchronously, before trackRun reserves the registry. Awaiting the panel queue here could make a reload defer itself.
    if (hasPendingProviderChange()) throw new Error('Provider update in progress. Submit again when it finishes.');
    return refresh().then(result => {
      // Another CLI may already have reconciled the shared selection: in that case our reload has no switch of its own to report.
      if (result.switched || config.get('provider') !== selectedInTui) throw new Error('Provider changed. Choose it in /provider and submit again; this request was not sent.');
    });
  });
  welcomeWatch = watchConfig(config, () => refreshWelcome());
  process.on('exit', () => welcomeWatch?.stop());

  app.start();

  // "learned: this model does not accept temperature; ..." after a 400 made chat() or an agent turn retry once
  // (src/api/selfCorrection.ts). Shown as a warning: the user is told what the CLI changed on its own.
  // The text (prescribed by SCHEMA 14.1) ends with "add supports.temperature: false to providers.json to make it permanent".
  // Since step 3.5b1 the CLI READS providers.json (reloadProviders, at the top of main), but a user who has none gets the built-in set and
  // nothing in it to edit: the file is made for them by the migration of step 3.6 (and by `codeep provider add`, 3.5b2). So the sentence
  // still points at a file that may not exist; that is acceptable only because no release is planned before 3.6; if one is, reword it first.
  // Only this TUI listens: headless review and `codeep acp` retry silently (3.3a review, R-2 and R-3).
  onLearnedNotice((text) => app.notifyWarn(text));

  const codeepNotice = symlinkedCodeepNotice(projectPath);
  if (codeepNotice) app.notifyWarn(codeepNotice);

  // Let the phone send instructions, if it has been switched on. Started after
  // app.start() so a prompt that arrives immediately has somewhere to land.
  void (async () => {
    const credentials = await loadTelegramInboxCredentials();
    if (!credentials) return;
    telegramInbox = attachTelegramInbox(credentials, {
      isBusy: () => isAgentRunningFlag,
      submit: (text) => {
        // Shown in the transcript like a typed message — a run started from
        // the phone must not be invisible to whoever is sitting at the terminal.
        // The notice goes first so a notice the run itself raises wins.
        app.notify('Telegram: running an instruction from your phone');
        submitAsTyped(text);
      },
      reply: (text) => { void sendTelegramNotice(credentials, text); },
    });

    // Say it once when the poll starts failing, and once when it recovers. A
    // webhook left on the bot, or a revoked token, otherwise looks exactly like
    // a phone nobody has messaged.
    sharedUpdates(credentials.botToken).observe(({ ok, detail }) => {
      if (ok) app.notify(`Telegram: ${detail}`);
      else app.notifyWarn(`Telegram: ${detail}`);
    });
  })();

  // Startup asks one question at a time. App.showConfirm replaces an open
  // confirm without answering it: the trust question below, raised while
  // "Set as Project?" is up, would take that question's place, and a launch
  // prompt's own "Confirm Agent Task", raised while the trust question is up,
  // would take the trust question's — with neither one's callbacks ever run,
  // so startup stalls or the prompt is dropped. The trust question waits for
  // the startup questions (finishStartup settles `startupAnswered`), and a
  // launch prompt waits for the MCP step.
  let settleStartupAnswered = () => {};
  const startupAnswered = new Promise<void>(resolve => { settleStartupAnswered = resolve; });
  let mcpStartup: Promise<void> = Promise.resolve();

  // Spawn MCP servers in the background. They register against the fixed
  // session id `codeep-tui` that runAgentTask passes into runAgent's
  // `mcpSessionId` — so the agent picks up `.codeep/mcp_servers.json`
  // entries (project + global) the same way a client-supplied list would.
  if (projectPath) {
    mcpStartup = (async () => {
      try {
        const { trustWorkspaceMcp } = await import('../utils/mcpConfig');
        const workspaceServers = await startTuiMcpServers(projectPath, app);

        // Workspace files (.codeep/mcp_servers.json, .mcp.json) travel WITH
        // the repo — a cloned project could otherwise execute arbitrary
        // commands at startup. One-time per-workspace approval, mirroring
        // the trustedHookProjects gate for hooks.
        if (workspaceServers.length === 0) return;
        const preview = workspaceServers.slice(0, 5).map(s =>
          `  ${s.name}: ${s.command ? [s.command, ...(s.args ?? [])].join(' ') : s.url ?? ''}`);
        if (workspaceServers.length > 5) preview.push(`  …and ${workspaceServers.length - 5} more`);
        await startupAnswered;
        await new Promise<void>(resolve => app.showConfirm({
          title: 'Trust workspace MCP servers?',
          message: [
            `This workspace defines ${workspaceServers.length} MCP server(s) that run as local processes:`,
            ...preview,
            '',
            'Only start them if you trust this repo — they run with your permissions.',
          ],
          confirmLabel: 'Trust & start',
          cancelLabel: 'Not now',
          // No quickAnswer: trusting the repo's servers takes Enter.
          onConfirm: () => {
            trustWorkspaceMcp(projectPath);
            // Waited for, so a launch prompt sent next has their tools.
            void startTrustedWorkspaceMcp(projectPath, app).then(resolve);
          },
          onCancel: () => {
            app.notify('Workspace MCP servers skipped. Run /mcp trust to enable them.');
            resolve();
          },
        }));
      } catch {
        // Loading MCP must never block the TUI.
      }
    })();
  }

  if (configNotice !== null) app.notify(configNotice, 8000);
  if (envNotice !== null && hasKey) app.notify(envNotice, 8000);

  // Check for updates in background — show notify if new version available
  checkForUpdates().then(info => {
    if (info.hasUpdate) {
      app.notify(`Update available: v${info.latest} (current: v${info.current})\nRun: ${getUpdateInstructions()}`);
    }
  }).catch(() => { /* ignore update check failures */ });

  // Auto-detect Ollama on startup — suggest switching if it's running and the active provider is not of kind ollama. It asks at the address of the provider `ollama` of the
  // providers file (step 3.6a O6: not the setting ollamaUrl), and only when the file HAS such a provider: switching to one that does not exist is not offered (3.5a review C-CV6).
  if (shouldOfferOllama(config.get('provider'))) {
    (async () => {
      try {
        const { fetchOllamaModels, ollamaOfferAddress } = await import('../config/index.js');
        const offerAt = ollamaOfferAddress();
        if (offerAt === null) return;
        const models = await fetchOllamaModels(offerAt);
        if (models && models.length > 0) {
          const names = models.slice(0, 3).map(m => m.name).join(', ') + (models.length > 3 ? '…' : '');
          app.notify(`Ollama detected (${models.length} model${models.length > 1 ? 's' : ''}: ${names})\nRun /provider to switch to Ollama`);
        }
      } catch { /* ignore */ }
    })();
  }

  // Ollama health check — every 30s while a provider of kind ollama is the active provider. Since step 3.5c2 (O6) the signed request of /model over the selected
  // entry (renderer/commands/modelListRequest.ts: models.endpoint, else /api/tags at the native root; the key loaded once), not an unsigned /api/tags.
  let ollamaHealthTick: ((providerId: string) => Promise<void>) | null = null;
  const ollamaHealthInterval = setInterval(async () => {
    const active = config.get('provider');
    if (!shouldCheckOllamaHealth(active)) return;
    try {
      if (ollamaHealthTick === null) {
        const { ollamaHealthCheck } = await import('./commands/modelListRequest.js');
        ollamaHealthTick = ollamaHealthCheck((text) => app.notify(text));
      }
      await ollamaHealthTick(active);
    } catch { /* ignore */ }
  }, OLLAMA_HEALTH_INTERVAL_MS);
  // Clean up on exit
  process.on('exit', () => clearInterval(ollamaHealthInterval));

  // Auto-sync learning preferences from cloud if newer — fire-and-forget
  (async () => {
    try {
      const { getSyncToken } = await import('../config/index.js');
      if (!getSyncToken()) return;
      const { pullLearning } = await import('../utils/codeepCloud.js');
      const { isCloudRefused } = await import('../utils/cloudRequest.js');
      const { loadGlobalPreferences, saveGlobalPreferences } = await import('../utils/learning.js');
      const remote = await pullLearning();
      // silent, as a failure is (step 3.5c4a A3): a refused redirect saves nothing
      if (!remote || isCloudRefused(remote)) return;
      const local = loadGlobalPreferences();
      const remoteTs = new Date(remote.updatedAt).getTime();
      if (remoteTs > (local.lastUpdated || 0)) {
        saveGlobalPreferences(remote.preferences as any);
      }
    } catch { /* ignore — best effort */ }
  })();

  const showIntroAnimation = process.stdout.rows >= 20;

  // The last step of startup, after whichever gates still ran. A launch
  // prompt means a new conversation: offering yesterday's session first and
  // then sending today's prompt into whatever was picked is not what was
  // asked, and --yolo has nobody at the terminal to pick at all.
  const finishStartup = () => {
    accessPending = false;
    refreshWelcome();
    settleStartupAnswered();
    if (launchPrompt === null && !launch.yolo) {
      showSessionPickerInline();
      return;
    }
    sessionId = startNewSession();
    // After the MCP step, whose trust question the run's own confirmation
    // would otherwise replace unanswered (see startupAnswered) — and so the
    // run starts with the MCP tools registered rather than racing them.
    const prompt = launchPrompt;
    if (prompt !== null) void mcpStartup.then(() => submitAsTyped(prompt));
  };

  const showPermissionAndContinue = () => {
    app.showPermission(projectPath, isProject, (permission) => {
      if (permission === 'read') {
        setProjectPermission(projectPath, true, false);
        hasWriteAccess = false;
        projectContext = getProjectContext(projectPath);
        if (projectContext) { projectContext.hasWriteAccess = false; setProjectContext(projectContext); }
        app.notify('Read-only access granted');
      } else if (permission === 'write') {
        setProjectPermission(projectPath, true, true);
        hasWriteAccess = true;
        projectContext = getProjectContext(projectPath);
        if (projectContext) { projectContext.hasWriteAccess = true; setProjectContext(projectContext); }
        app.notify('Read & Write access granted');
      } else {
        app.notify('No project access - chat only mode');
      }
      finishStartup();
    });
  };

  const continueStartup = () => {
    const isManualProject = isManuallyInitializedProject(projectPath);
    if (needsPermissionDialog && !isProject && !isManualProject) {
      app.showConfirm({
        title: 'Set as Project?',
        message: [
          `Current folder: ${projectPath}`,
          '',
          'This folder is not a Git repository.',
          'Would you like to use it as a Codeep project?',
        ],
        confirmLabel: 'Yes, set as project',
        cancelLabel: 'No, chat only',
        // About this folder only: it approves no agent action and trusts
        // nothing in the repo. Folder Access, which grants access, follows.
        quickAnswer: true,
        onConfirm: () => { initializeAsProject(projectPath); app.notify('Folder initialized as project'); showPermissionAndContinue(); },
        onCancel: () => { app.notify('Chat only mode - no project context'); finishStartup(); },
      });
    } else if (needsPermissionDialog) {
      showPermissionAndContinue();
    } else {
      finishStartup();
    }
  };

  if (showIntroAnimation) {
    app.startIntro(continueStartup);
  } else {
    continueStartup();
  }
}

// ─── Graceful shutdown ────────────────────────────────────────────────────────

async function gracefulShutdown() {
  // Abort any running agent and wait for it to finish (max 5s)
  if (isAgentRunningFlag) {
    agentAbortController?.abort();
    await new Promise<void>(resolve => {
      const check = setInterval(() => {
        if (!isAgentRunningFlag) { clearInterval(check); resolve(); }
      }, 100);
      setTimeout(() => { clearInterval(check); resolve(); }, 5000);
    });
  }

  // Stop following the theme before the App goes: nothing is left to
  // recolour. Nor any welcome to rewrite — a refresh landing after app.stop()
  // would draw over the restored terminal.
  omarchyTheme?.stop();
  welcomeWatch?.stop();
  setRunPreflight(null);

  // Now restore terminal after agent has fully stopped
  if (app) app.stop();
  process.stdout.write('\x1b[2J\x1b[3J\x1b[H');
  console.log('Goodbye!');

  if (!app) return;

  // Write the conversation before anything that can fail or take time: the
  // process exits as soon as this returns or throws, and a debounced save
  // left on its timer never happens.
  const messages = app.getMessages();
  autoSaveSession(messages, projectPath, sessionId);
  flushAutoSave();

  const projectId = projectPath ? generateProjectId(projectPath) : undefined;
  // Successful manual and agent turns report their token deltas immediately.
  // Re-sending the cumulative session total here would count every token a
  // second time when the append-only dashboard endpoint stores this event.
  await syncSessionAsync({
    sessionId,
    sessionName: sessionDisplayName || sessionId,
    projectName: projectContext?.name,
    projectId,
    messages,
  });
}

// ─── Last-resort crash handlers ───────────────────────────────────────────────
// A test that imports this module for its helpers must not start the app:
// main() reads the OS keychain, draws the TUI and goes to the network, and
// these handlers would exit the test worker. Every real launch — node, the
// npm bin, the bun-compiled binaries — runs this module as the program.
if (!process.env.VITEST) {
  // Without these, a stray throw or rejected promise (deep in the agent loop or a
  // background cloud sync) crashes Node with the terminal still in raw mode +
  // alternate screen — leaving the user's shell garbled — or vanishes silently.

  process.on('uncaughtException', (error) => {
    logAppError(error instanceof Error ? error : new Error(String(error)), 'uncaughtException');
    // After an uncaught exception the process state is undefined; Node's guidance
    // is to clean up synchronously and exit rather than limp on. Restore the
    // terminal and best-effort save the conversation so the crash doesn't lose it.
    try { if (app) app.stop(); } catch { /* ignore */ }
    try { process.stdout.write('\x1b[2J\x1b[3J\x1b[H'); } catch { /* ignore */ }
    console.error('Fatal error:', error);
    try {
      if (app) autoSaveSession(app.getMessages(), projectPath, sessionId);
      flushAutoSave();
    } catch { /* ignore */ }
    process.exit(1);
  });

  process.on('unhandledRejection', (reason) => {
    logAppError(reason instanceof Error ? reason : new Error(String(reason)), 'unhandledRejection');
    // A rejected promise is usually recoverable (failed background sync, network
    // blip), so surface it and keep the TUI alive instead of tearing it down.
    // Fall back to stderr if the app isn't up yet.
    const message = reason instanceof Error ? reason.message : String(reason);
    if (app) app.notifyWarn(`Background error: ${message}`);
    else console.error('Unhandled rejection:', reason);
  });

  main().catch((error) => {
    logAppError(error instanceof Error ? error : new Error(String(error)), 'main');
    console.error('Fatal error:', error);
    process.exit(1);
  });
}
