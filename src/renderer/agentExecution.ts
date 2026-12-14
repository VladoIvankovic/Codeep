/**
 * Agent task execution, skill dispatch, and command chaining.
 *
 * Extracted from main.ts to keep the entry point lean. All functions
 * receive an AppExecutionContext so they remain decoupled from the
 * global variables in main.ts.
 */

import { App } from './App';
import { chat } from '../api/index';
import { isAnthropicRefusalNotice } from '../api/anthropicContent';
import { runAgent, AgentResult, PermissionOutcome } from '../utils/agent';
import { TelegramApproval, outcomeForAnswer, describePermissionOutcome } from '../utils/telegramApproval';
import { loadTelegramCredentials } from '../utils/telegramCredentials';
import { boundedKeyWait, KEY_WAIT_INTERRUPTED } from '../utils/boundedKeyWait';
import { composeRunMessages, noticeAnswer, sendTelegramNotice, shortLabel, shouldNotify, validNoticeDelaySeconds } from '../utils/telegramNotify';
import { takeRunFromPhone } from '../utils/telegramInbox';
import { isFlatFee } from '../config/providerRegistry';
import { raceApproval, type RaceParticipant } from '../utils/approvalRace';
import { describeAuditTarget } from '../utils/auditLog';
import { trustBearingWrite, forgetHooksDirectory, type TrustBearingWrite } from '../utils/toolExecution';
import { shellCommandEnv } from '../utils/shell';
import { wrapCells } from './layout';
import { stripAnsi } from './ansi';
import { actionReview } from './components/ActionReview';
import { showControls, showControlsInline } from '../utils/controlChars';
import type { VerifyResult } from '../utils/verify';
import { safeText } from '../providers/util';
import type { TimelineCheck } from './components/AgentTimeline';
import { alwaysAllowLabel, sessionPermissionMemory } from '../utils/permissionScope';
import { ProjectContext } from '../utils/project';
import { config, autoSaveSession, getCurrentSessionId } from '../config/index';
import { agentConfirmationMode, agentInteractiveMode } from './agentConfirmation';
import { getGitStatus } from '../utils/git';
import { getRecordCount } from '../utils/tokenTracker';
import { getCostBreakdown } from '../utils/costReport';
import { recordPromptInLedger } from '../utils/usageLedger';
import { createFileDiff, createEditDiff, formatDiffForDisplay } from '../utils/diffPreview';
import * as desktopAttention from './desktopAttention';

export function getActionType(toolName: string): string {
  return toolName.includes('write') ? 'write' :
    toolName.includes('edit') ? 'edit' :
    toolName.includes('read') ? 'read' :
    toolName.includes('delete') ? 'delete' :
    toolName.includes('list') ? 'list' :
    toolName.includes('search') || toolName.includes('grep') ? 'search' :
    toolName.includes('mkdir') ? 'mkdir' :
    toolName.includes('fetch') ? 'fetch' : 'command';
}

// ─── Context ─────────────────────────────────────────────────────────────────

export interface AppExecutionContext {
  app: App;
  projectPath: string;
  projectContext: ProjectContext | null;
  hasWriteAccess: boolean;
  isAgentRunning: () => boolean;
  setAgentRunning: (v: boolean) => void;
  abortController: AbortController | null;
  setAbortController: (ctrl: AbortController | null) => void;
  handleCommand: (command: string, args: string[]) => Promise<void>;
  /** The conversation this run belongs to. Saved under this id; the global
   *  currentSessionId is only a fallback and can name a different one. */
  sessionId?: string;
  /** The conversation on screen now. A run can outlive a switch to another
   *  one (/new, /sessions, /rename), since tools do not stop on abort. */
  getSessionId?: () => string;
  sessionDisplayName?: string;
  setSessionDisplayName?: (name: string | null) => void;
}

// ─── Dangerous tool detection ────────────────────────────────────────────────

const DANGEROUS_TOOLS = ['write', 'edit', 'delete', 'command', 'execute', 'shell', 'rm', 'mv'];

export function isDangerousTool(toolName: string, parameters: Record<string, unknown>): boolean {
  const lowerName = toolName.toLowerCase();
  if (DANGEROUS_TOOLS.some(d => lowerName.includes(d))) return true;
  const rawCommand = parameters.command;
  const command = typeof rawCommand === 'string' ? rawCommand : '';
  const dangerousCommands = ['rm ', 'rm -', 'rmdir', 'del ', 'delete', 'drop ', 'truncate'];
  return dangerousCommands.some(c => command.toLowerCase().includes(c));
}

export function requestToolConfirmation(
  app: App,
  tool: string,
  parameters: Record<string, unknown>,
  onConfirm: () => void,
  onCancel: () => void,
): void {
  const target = describeAuditTarget({ tool, parameters });
  // No quickAnswer: approving an agent's action takes Enter.
  app.showConfirm({
    title: '⚠️  Confirm Action',
    review: actionReview(tool, parameters),
    target,
    message: [
      `  Tool · ${showControlsInline(tool)}`,
      '',
      '  Target',
      ...wrapConfirmTarget(target, (process.stdout.columns || 80) - 4).map(line => `  ${line}`),
      '',
      'Allow this action?',
    ],
    confirmLabel: 'Allow',
    cancelLabel: 'Deny',
    onConfirm,
    onCancel,
  });
}

// Lives in utils/ so the MCP client can use it too; re-exported for the
// callers and tests that import it from here.
export { showControls };

/**
 * The target of a tool call as dialog lines, each `width` terminal columns at
 * most. Shown whole where it fits: an MCP call's arguments or a long command
 * matter from the first character. Past `maxLines` the middle gives way, and a
 * line says how much of it is not shown.
 */
export function wrapConfirmTarget(target: string, width: number, maxLines = 6): string[] {
  const w = Math.max(20, Math.floor(width));
  const lines = target.split(/\r?\n/).flatMap(part => wrapCells(showControls(part), w));
  const max = Math.max(3, maxLines);
  if (lines.length <= max) return lines;
  const hidden = lines.length - (max - 1);
  return [...lines.slice(0, max - 2), `… ${hidden} more line${hidden === 1 ? '' : 's'} …`, lines[lines.length - 1]];
}

// ─── Interactive mode state ───────────────────────────────────────────────────

export interface PendingInteractiveContext {
  originalTask: string;
  context: import('../utils/interactive').InteractiveContext;
  dryRun: boolean;
}

// ─── Agent task execution ─────────────────────────────────────────────────────

/** How a run ended. 'not-started' covers a run that was refused, declined at
 *  a confirmation, or held for clarifying questions. */
export type AgentRunOutcome = 'success' | 'failed' | 'aborted' | 'interrupted' | 'not-started';

export interface RunAgentTaskOptions {
  /** Called once, when the run has ended or will not start. */
  onFinished?: (outcome: AgentRunOutcome) => void;
}

export async function runAgentTask(
  task: string,
  dryRun: boolean,
  ctx: AppExecutionContext,
  getPendingInteractive: () => PendingInteractiveContext | null,
  setPendingInteractive: (v: PendingInteractiveContext | null) => void,
  opts: RunAgentTaskOptions = {},
): Promise<void> {
  const { app, projectContext } = ctx;
  const notStarted = () => opts.onFinished?.('not-started');
  // executeAgentTask catches its own errors, so this always settles.
  const execute = () => {
    void executeAgentTask(task, dryRun, ctx).then(outcome => opts.onFinished?.(outcome));
  };

  if (!projectContext) {
    app.notify('Agent requires project context');
    notStarted();
    return;
  }
  if (!ctx.hasWriteAccess && !dryRun) {
    app.notify('Agent requires write access. Use /grant first.');
    notStarted();
    return;
  }
  if (ctx.isAgentRunning()) {
    app.notify('Agent already running. Use /stop to cancel.');
    notStarted();
    return;
  }

  const interactiveMode = agentInteractiveMode();
  if (interactiveMode) {
    const { analyzeForClarification, formatQuestions } = await import('../utils/interactive');
    const interactiveContext = analyzeForClarification(task);
    if (interactiveContext.needsClarification) {
      setPendingInteractive({ originalTask: task, context: interactiveContext, dryRun });
      app.addMessage({ role: 'assistant', content: formatQuestions(interactiveContext) });
      app.notify('Answer questions or type "proceed" to continue');
      notStarted();
      return;
    }
  }

  const confirmationMode = agentConfirmationMode();
  if (confirmationMode === 'never' || dryRun) {
    execute();
    return;
  }

  if (confirmationMode === 'always') {
    const shortTask = task.length > 60 ? task.slice(0, 57) + '...' : task;
    app.showConfirm({
      title: '⚠️  Confirm Agent Task',
      target: task,
      // One key starts a task you just typed: 'always' still asks, with
      // Enter, before each change the run makes. Not one that reads as
      // dangerous — 'always' shows it here instead of "Potentially
      // Dangerous Task", and that one waits for Enter.
      quickAnswer: !isDangerousTask(task),
      message: [
        'The agent will execute the following task:',
        '',
        `  "${shortTask}"`,
        '',
        'This may modify files in your project.',
        'Do you want to proceed?',
      ],
      confirmLabel: 'Run Agent',
      cancelLabel: 'Cancel',
      onConfirm: execute,
      onCancel: () => { app.notify('Agent task cancelled'); notStarted(); },
    });
    return;
  }

  // 'dangerous' mode — confirm only for risky keywords
  if (isDangerousTask(task)) {
    const shortTask = task.length > 60 ? task.slice(0, 57) + '...' : task;
    app.showConfirm({
      title: '⚠️  Potentially Dangerous Task',
      target: task,
      message: [
        'This task contains potentially dangerous operations:',
        '',
        `  "${shortTask}"`,
        '',
        'Files may be deleted or overwritten.',
        'Do you want to proceed?',
      ],
      confirmLabel: 'Proceed',
      cancelLabel: 'Cancel',
      // No quickAnswer: a task flagged dangerous starts on Enter.
      onConfirm: execute,
      onCancel: () => { app.notify('Agent task cancelled'); notStarted(); },
    });
    return;
  }

  execute();
}

/** Words that make a task "Potentially Dangerous": confirmed with Enter. */
const DANGEROUS_TASK_KEYWORDS = ['delete', 'remove', 'drop', 'reset', 'force', 'overwrite', 'replace all', 'rm ', 'clear'];

export function isDangerousTask(task: string): boolean {
  const lower = task.toLowerCase();
  return DANGEROUS_TASK_KEYWORDS.some(k => lower.includes(k));
}

type CheckRecord = Pick<VerifyResult, 'command' | 'type' | 'success' | 'notRun'> & { output?: string };

/** A top-level Node TAP/spec summary, not an assertion, subtest or log line.
 * Undefined: no count reported. Null: conflicting summaries (no aggregate verdict). */
function nodePassCount(output: string): number | undefined | null {
  const text = stripAnsi(output);
  const passes = [...text.matchAll(/^(?:#|ℹ) pass (\d+)[ \t]*$/gm)];
  const totals = [...text.matchAll(/^(?:#|ℹ) tests (\d+)[ \t]*$/gm)];
  if (passes.length > 1 || totals.length > 1) return null;
  const total = totals.length ? Number(totals[0][1]) : undefined;
  // A total includes skipped tests. Only an empty suite tells us its pass count.
  if (!passes.length) return total === 0 ? 0 : undefined;
  const passed = Number(passes[0][1]);
  return Number.isSafeInteger(passed) && (total === undefined || passed <= total) ? passed : null;
}

function displayCheck(c: CheckRecord): TimelineCheck {
  return { target: showControlsInline(c.command || c.type), result: c.notRun ? 'not run' : c.success ? 'passed' : 'failed' };
}

/** The CLI receipt uses recorded tool outcomes and the final verifier attempt, never model prose.
 * `[]` means no checks ran; `null` is an attempt stopped before it reported results. */
export function summarizeAgentChanges(actions: AgentResult['actions'], checks: readonly CheckRecord[] | null, dryRun = false) {
  const fileActions = actions.filter(a => a.type === 'write' || a.type === 'edit' || a.type === 'delete');
  const fileChanges = fileActions.filter(a => a.result === 'success');
  const count = new Set(fileChanges.map(a => a.target)).size;
  const files = count ? `${count} file${count === 1 ? '' : 's'} ${dryRun ? 'previewed' : 'changed'} · ` : '';
  const verdicts = checks?.map(check => {
    const { target, result } = displayCheck(check);
    const passed = result === 'passed' && check.type === 'test' && check.output
      ? nodePassCount(check.output) : undefined;
    const label = typeof passed === 'number' ? `${passed} test${passed === 1 ? '' : 's'} passed` : result;
    return { result, text: `${target} — ${label}`, countsForSuccess: passed === undefined || (passed !== null && passed > 0) };
  });
  const verification = verdicts ? verdicts.map(v => v.text).join('; ') || 'not run' : 'interrupted before a verdict';
  const verified = !dryRun && !!verdicts?.some(v => v.countsForSuccess) && verdicts.every(v => v.result === 'passed');
  return { fileActions, fileChanges, verified, text: `${files}Auto-verification: ${verification}` };
}

export interface ExecuteAgentTaskOptions {
  /**
   * What the desktop toast and the live status file call this run, for a task
   * that is not text the user typed. A skill's agent step is built from the
   * step before it, whose output is the model's reply or a command's output —
   * words that must never reach a notification (Omarchy writes every toast to
   * disk). Defaults to the task itself.
   */
  notifyLabel?: string;
}

export async function executeAgentTask(
  task: string,
  dryRun: boolean,
  ctx: AppExecutionContext,
  opts: ExecuteAgentTaskOptions = {},
): Promise<AgentRunOutcome> {
  const { app, projectContext } = ctx;
  const desktopLabel = opts.notifyLabel ?? task;

  if (!projectContext) {
    app.notify('Agent requires project context');
    return 'not-started';
  }

  // Guard against concurrent execution — set flag immediately before any await
  if (ctx.isAgentRunning()) {
    app.notify('Agent already running. Use /stop to cancel.');
    return 'not-started';
  }
  ctx.setAgentRunning(true);
  const abortController = new AbortController();
  ctx.setAbortController(abortController);
  // The run's own clock, taken before anything that awaits: the desktop toast
  // says how long it took from here (the phone's, below, from after the
  // credentials are read).
  const runBegan = Date.now();
  // Read once, at the start: by the time the run ends the global id may name
  // another conversation.
  const sessionId = ctx.sessionId || getCurrentSessionId();
  // Marker for cloud reporting: report only this run's tokens to the dashboard
  // without wiping the session-cumulative store the status bar and `/usage` read.
  const tokenReportStart = getRecordCount();

  const prefix = dryRun ? '[DRY RUN] ' : '[AGENT] ';
  // Kept by reference: while it is on screen, so is this run's conversation.
  const runMessage = { role: 'user' as const, content: prefix + task };
  app.addMessage(runMessage);
  app.setAgentRunning(true);
  desktopAttention.runStarted(desktopLabel);

  const context = projectContext;
  let outcome: AgentRunOutcome = 'failed';
  // What the run answered, for the toast: a model that declined says so as its
  // whole answer, and a run that was declined did not finish.
  let finalAnswer = '';
  // The desktop hears how the run ended once. As soon as the result is in —
  // not after the sync and the phone's notice below, which can take seconds
  // of network — and from `finally` for a run that threw before it had one.
  let desktopTold = false;
  const tellDesktop = () => {
    if (desktopTold) return;
    desktopTold = true;
    desktopAttention.runEnded({
      task: desktopLabel,
      finished: outcome === 'success' && !isAnthropicRefusalNotice(finalAnswer),
      elapsedMs: Date.now() - runBegan,
    });
  };

  try {
    // Show N/M progress in status bar
    const rawIterations = config.get('agentMaxIterations') || 50;
    app.setAgentMaxIterations(Math.max(5, rawIterations));

    const confirmationMode = agentConfirmationMode();
    // 'always' asks before every action that changes something: at least what
    // 'dangerous' asks about, plus writes, edits and new directories.
    const asksPerTool = confirmationMode === 'dangerous' || confirmationMode === 'always';

    // Read the Telegram credentials once for the whole run rather than per tool
    // call: they come from the OS keychain, and paying that on every dangerous
    // tool would put a keychain round-trip in front of each confirmation. Read
    // in every mode, for the finish notice — and because 'never' now asks
    // about a file that decides what runs later, which is exactly the kind of
    // run someone has walked away from. Null means the feature is off or
    // half-configured, and the terminal is then the only place the question
    // appears — exactly as before.
    // Consume this run's origin before the wait: /stop must not leave the next run marked as phone-started.
    const startedFromPhone = takeRunFromPhone();
    const credentials = await boundedKeyWait(loadTelegramCredentials(), abortController.signal);
    if (abortController.signal.aborted) {
      outcome = 'aborted';
      app.addMessage({ role: 'assistant', content: 'Agent stopped by user.' });
      return outcome;
    }
    const telegramCredentials = credentials === KEY_WAIT_INTERRUPTED ? null : credentials;
    if (credentials === KEY_WAIT_INTERRUPTED) app.notifyWarn('Telegram keychain read timed out. Use the terminal for approvals during this run.');
    const runStartedAt = Date.now();

    // 'never' still gets a callback. A write to a file that decides what runs
    // later — `.git/config`, a hook, an MCP server list — is asked about in
    // every mode (the agent gate decides which calls those are), and "never
    // ask" is then answered here for everything else, exactly as before:
    // without a callback the agent would have to refuse those writes instead.
    const onRequestPermission = async (
      toolCall: import('../utils/tools').ToolCall,
      // What the agent gate already worked out about this call, passed rather
      // than worked out twice: trustBearingWrite() stats the path, resolves a
      // symlinked ancestor and may ask git where this repo keeps its hooks.
      // Undefined means the question came from somewhere that has not looked
      // — a skill's shell line asks through this same callback — so it is
      // only then that this side looks for itself. `null` is an answer.
      known?: TrustBearingWrite | null,
    ): Promise<PermissionOutcome> => {
      const trustBearing = known !== undefined ? known : trustBearingWrite(toolCall, context.root || process.cwd());
      if (!asksPerTool && !trustBearing) return 'allow_once';
      // `parameters.command` is the binary alone — `git`, not `git status`.
      // Showing that asks someone to approve a command they have not been
      // shown, which is the one thing this gate must not do. The audit
      // record already joins the binary with its arguments; reuse it rather
      // than writing a second, subtly different answer.
      const target = describeAuditTarget(toolCall);
      // Indented by two in the dialog.
      const targetLines = wrapConfirmTarget(target, (process.stdout.columns || 80) - 4)
        .map(line => `  ${line}`);

      const inTerminal: RaceParticipant<PermissionOutcome> = {
        answer: new Promise<PermissionOutcome | null>((resolve) => {
          app.showConfirm({
            title: '⚠️  Confirm Action',
            review: actionReview(toolCall.tool, toolCall.parameters, !!trustBearing),
            target,
            message: [
              `  Tool · ${showControlsInline(toolCall.tool)}`,
              '',
              '  Target',
              ...targetLines,
              // What the file does, not that it is "sensitive": someone
              // deciding in one second needs the consequence, not a label.
              ...(trustBearing ? ['', ...wrapConfirmTarget(`⚠️  ${trustBearing.reason}`, (process.stdout.columns || 80) - 4)] : []),
              '',
              telegramCredentials ? 'Allow this action? (or answer on Telegram)' : 'Allow this action?',
            ],
            confirmLabel: 'Allow',
            cancelLabel: 'Deny',
            // No quickAnswer: y and n only select here, and Enter answers —
            // typed-ahead text must not approve, or deny for the rest of the
            // run, a call nobody has read.
            // No "Always Allow" for one of those files: the agent answers
            // about this file only and would not remember it anyway. For
            // anything else it says what it covers — the program of a
            // command, else the tool — and for how long: the chat session.
            extraOption: trustBearing ? undefined : { label: alwaysAllowLabel(toolCall), onSelect: () => resolve('allow_always') },
            onConfirm: () => resolve('allow_once'),
            // The one "no" there is, and it answers reject_always. For one of
            // those files the agent remembers that against the FILE rather
            // than the tool, so refusing a `.git/config` prompt does not also
            // switch delete_file off for the rest of the run.
            onCancel: () => resolve('reject_always'),
          });
        }),
        // Answered on the phone: take the dialog down without running either
        // callback, since the decision is already made and taken.
        withdraw: (winner) => app.dismissConfirm(`Answered on Telegram — ${winner}.`),
      };

      let onPhone: RaceParticipant<PermissionOutcome> | null = null;
      if (telegramCredentials) {
        // Report a failure to *ask* once, in the terminal. Without this a
        // wrong chat id looks exactly like a phone nobody picked up.
        const telegram = new TelegramApproval(
          telegramCredentials,
          reason => app.notifyWarn(`Telegram: ${reason}`),
        );
        onPhone = {
          answer: telegram
            // The reason goes with it: a phone showing less than the terminal
            // asks for a decision on less than the terminal had.
            .ask(target, toolCall.tool, true, undefined, trustBearing?.reason)
            .then(answer => (answer ? outcomeForAnswer(answer) : null))
            // A phone that cannot be reached is not a denial. Step aside and
            // let the terminal decide, however long that takes.
            .catch(() => null),
          withdraw: (winner) => telegram.withdraw(winner),
        };
      }

      // The dialog is open (inTerminal made it above): the desktop is told,
      // and says so itself in ten seconds if nobody has answered. Ended
      // however this settles — here, on the phone, or by neither side being
      // able to ask.
      const stopWaiting = desktopAttention.waiting('approval', { task: desktopLabel, tool: toolCall.tool });
      let answer: PermissionOutcome | null;
      try {
        ({ answer } = await raceApproval(
          inTerminal,
          onPhone,
          outcome => describePermissionOutcome(outcome),
        ));
      } finally {
        stopWaiting();
      }

      // Nobody answered — neither side could even ask. `classifyPermissionOutcome`
      // fails closed on anything it does not recognise, and this is spelled
      // out rather than left to that: a question that was never put must
      // never read as a yes.
      return answer ?? 'reject_once';
    };

    // The task goes to the model now: one prompt for the usage ledger, for
    // every run however it was started — typed in Agent Mode, the answer to
    // clarifying questions, /agent, /go, a custom command, a skill's agent
    // step. What the run asks the model on its own ("Continue.", a fix after
    // a failed check) is part of this prompt, not another one.
    recordPromptInLedger(sessionId, 'tui');
    // Only the last verification attempt describes the final edit. A stopped
    // retry has no verdict, and a successful shell action isn't a check.
    let checks: VerifyResult[] | null = [];
    const result: AgentResult = await runAgent(task, context, {
      dryRun,
      onRequestPermission,
      // What "Always Allow" was answered to stays answered for this chat
      // session; a refusal ends with the run (permissionScope.ts).
      permissionMemory: sessionPermissionMemory(sessionId),
      extraDangerousTools: confirmationMode === 'always' ? ['write_file', 'edit_file', 'delete_file', 'execute_command', 'create_directory'] : undefined,
      chatHistory: app.getChatHistory(),
      // Route MCP-prefixed tool calls through the shared TUI session id.
      // Servers were registered against this id at app startup (see
      // renderer/main.ts) so the agent picks up any `.codeep/mcp_servers.json`
      // entries plus global ones at runtime.
      mcpSessionId: 'codeep-tui',
      onIteration: (iteration, message) => {
        app.updateAgentProgress(iteration);
        app.setAgentWaitingForAI(true); // Waiting for AI response between tool calls
        // API errors/retries → toast (replaces itself, auto-dismisses), other messages → chat
        if (message && !message.startsWith('Iteration ')) {
          if (message.startsWith('API ')) {
            app.notifyWarn(message);
          } else {
            app.addMessage({ role: 'system', content: `_${message}_` });
          }
        }
      },
      onToolCall: (tool) => {
        app.setAgentWaitingForAI(false); // AI responded, executing tool
        const toolName = tool.tool.toLowerCase();
        const target = (tool.parameters.path as string) ||
          (tool.parameters.command as string) ||
          (tool.parameters.pattern as string) || '';

        const actionType = getActionType(toolName);

        const shortTarget = target.length > 50 ? '...' + target.slice(-47) : target;
        app.setAgentThinking(`${actionType}: ${shortTarget}`);

        const logSymbol = '▸ ';
        const logLabel = actionType.charAt(0).toUpperCase() + actionType.slice(1);
        const logPad = ' '.repeat(Math.max(0, 8 - logLabel.length));
        app.addAgentLog(`${logSymbol}${logLabel}${logPad} ${shortTarget}`);

        if (actionType === 'write' && tool.parameters.content) {
          const filePath = tool.parameters.path as string;
          try {
            const diff = createFileDiff(filePath, tool.parameters.content as string, context.root);
            const diffText = formatDiffForDisplay(diff);
            const additions = diff.hunks.reduce((sum: number, h: { lines: Array<{ type: string }> }) => sum + h.lines.filter((l) => l.type === 'add').length, 0);
            const deletions = diff.hunks.reduce((sum: number, h: { lines: Array<{ type: string }> }) => sum + h.lines.filter((l) => l.type === 'remove').length, 0);
            app.addMessage({
              role: 'system',
              content: `**${diff.type === 'create' ? 'Create' : 'Write'}** \`${filePath}\` (+${additions} -${deletions})\n\n\`\`\`diff\n${diffText}\n\`\`\``,
            });
          } catch {
            const ext = filePath.split('.').pop() || '';
            app.addMessage({
              role: 'system',
              content: `**Write** \`${filePath}\`\n\n\`\`\`${ext}\n${tool.parameters.content as string}\n\`\`\``,
            });
          }
        } else if (actionType === 'edit' && tool.parameters.new_text) {
          const filePath = tool.parameters.path as string;
          try {
            const diff = createEditDiff(filePath, tool.parameters.old_text as string, tool.parameters.new_text as string, context.root);
            if (diff) {
              const additions = diff.hunks.reduce((sum: number, h: { lines: Array<{ type: string }> }) => sum + h.lines.filter((l) => l.type === 'add').length, 0);
              const deletions = diff.hunks.reduce((sum: number, h: { lines: Array<{ type: string }> }) => sum + h.lines.filter((l) => l.type === 'remove').length, 0);
              app.addMessage({
                role: 'system',
                content: `**Edit** \`${filePath}\` (+${additions} -${deletions})\n\n\`\`\`diff\n${formatDiffForDisplay(diff)}\n\`\`\``,
              });
            } else {
              const ext = filePath.split('.').pop() || '';
              app.addMessage({
                role: 'system',
                content: `**Edit** \`${filePath}\`\n\n\`\`\`${ext}\n${tool.parameters.new_text as string}\n\`\`\``,
              });
            }
          } catch {
            const ext = filePath.split('.').pop() || '';
            app.addMessage({
              role: 'system',
              content: `**Edit** \`${filePath}\`\n\n\`\`\`${ext}\n${tool.parameters.new_text as string}\n\`\`\``,
            });
          }
        } else if (actionType === 'delete') {
          const filePath = tool.parameters.path as string;
          app.addMessage({ role: 'system', content: `**Delete** \`${filePath}\`` });
        }
        // read/search/list/fetch/command — setAgentThinking() above is enough, no chat message needed
      },
      onToolResult: (result, toolCall) => {
        const toolName = toolCall.tool.toLowerCase();
        const target = (toolCall.parameters.path as string) || (toolCall.parameters.command as string) || '';

        const actionType = getActionType(toolName);

        const { old_text: before, new_text: after } = toolCall.parameters;
        // Keep only a bounded excerpt of a confirmed single-line replacement.
        const change = result.success && actionType === 'edit'
          && typeof before === 'string' && typeof after === 'string'
          && !/[\r\n]/.test(before) && !/[\r\n]/.test(after)
          ? { before: safeText(before, 200), after: safeText(after, 200) }
          : undefined;
        app.recordAgentAction({
          type: actionType,
          target: target || String(toolCall.parameters.pattern ?? ''),
          preview: dryRun,
          change,
          result: result.success ? 'success' : 'error',
        });
      },
      onThinking: (text) => {
        if (text) app.setAgentThinking(text);
      },
      // Auto-verify's build and tests, which are not tool calls: without these
      // the screen said the model was being waited on while they ran. The
      // results mean the model is next (a fix request), or the run is ending.
      onVerificationStart: () => {
        checks = null;
        app.setAgentRunningChecks();
      },
      onVerification: results => {
        checks = results;
        app.recordAgentChecks(results.map(displayCheck));
      },
      abortSignal: abortController.signal,
    });

    // Hide agent progress panel before adding completion message so the full
    // message area is used when rendering (avoids truncated finalResponse)
    ctx.setAgentRunning(false);
    ctx.setAbortController(null);
    outcome = result.success ? 'success'
      : result.aborted ? 'aborted'
      : result.interrupted ? 'interrupted'
      : 'failed';
    finalAnswer = result.finalResponse ?? '';
    const failed = outcome === 'failed' || isAnthropicRefusalNotice(finalAnswer);
    const { fileActions, fileChanges, verified, text: receipt } = summarizeAgentChanges(result.actions, checks, dryRun);
    app.setAgentRunning(false, failed ? 'error' : outcome === 'interrupted' ? 'sleeping'
      : outcome === 'success' && verified ? 'success' : 'ready');
    tellDesktop();


    if (result.success && !failed) {
      const otherActions = result.actions.length - fileActions.length;
      const completionLines: string[] = [];
      if (result.finalResponse) {
        completionLines.push(result.finalResponse);
        completionLines.push('');
      }
      // The model wrote no summary (agent.ts, NO_SUMMARY_ANSWER): the steps
      // and files below are all there is, so say that they are what it did.
      if (result.endedWithoutSummary) {
        completionLines.push('What it did is listed below.');
        completionLines.push('');
      }
      completionLines.push(`**Agent completed** in ${result.iterations} step(s)`);
      if (fileChanges.length > 0) {
        completionLines.push('');
        completionLines.push(dryRun ? '**Files previewed:**' : '**Files changed:**');
        for (const a of fileChanges) {
          completionLines.push(`  ${dryRun ? '·' : '✓'} ${a.type}: \`${showControlsInline(a.target)}\``);
        }
      }
      for (const a of fileActions.filter(a => a.result === 'error')) {
        completionLines.push(`  ✗ ${a.type} failed: \`${showControlsInline(a.target)}\``);
      }
      if (otherActions > 0) completionLines.push('', `${otherActions} other operation(s)`);
      completionLines.push('', receipt);
      const summary = completionLines.join('\n');
      app.addMessage({ role: 'assistant', content: summary });
      app.notify(`Agent completed: ${result.actions.length} actions`);

      // Auto-commit if enabled and there were file changes
      if (!dryRun && config.get('agentAutoCommit') && result.actions.length > 0) {
        try {
          const { autoCommitAgentChanges, createBranchAndCommit } = await import('../utils/git');
          const useBranch = config.get('agentAutoCommitBranch');
          if (useBranch) {
            const commitResult = createBranchAndCommit(task, result.actions, context.root);
            if (commitResult.success) {
              app.addMessage({ role: 'system', content: `Auto-committed on branch \`${commitResult.branch}\` (${commitResult.hash?.slice(0, 7)})` });
            } else if (commitResult.error !== 'No changes detected by git') {
              app.addMessage({ role: 'system', content: `Auto-commit failed: ${commitResult.error}` });
            }
          } else {
            const commitResult = autoCommitAgentChanges(task, result.actions, context.root);
            if (commitResult.success) {
              app.addMessage({ role: 'system', content: `Auto-committed: ${commitResult.hash?.slice(0, 7)}` });
            } else if (commitResult.error !== 'No changes detected by git') {
              app.addMessage({ role: 'system', content: `Auto-commit failed: ${commitResult.error}` });
            }
          }
        } catch {
          // auto-commit is best-effort
        }
      }
    } else if (result.aborted) {
      app.addMessage({ role: 'assistant', content: 'Agent stopped by user.' });
    } else if (result.interrupted) {
      // Paused at a step/time safety limit — resumable, not a failure. Show the
      // agent's partial summary and nudge the user to resume.
      if (result.finalResponse) {
        app.addMessage({ role: 'assistant', content: result.finalResponse });
      }
      app.notify('Paused at the safety limit — say "continue" to keep going');
    } else {
      // Show the agent's summary if available, with error details below
      if (result.finalResponse) {
        app.addMessage({ role: 'assistant', content: result.finalResponse });
      } else {
        app.addMessage({ role: 'assistant', content: `Agent could not complete the task: ${result.error || 'Unknown error'}` });
      }
    }

    if ((failed || !result.success) && (fileActions.length || checks === null || checks.length)) {
      app.addMessage({ role: 'system', content: receipt });
    }

    // The messages on screen belong to whatever conversation is on screen.
    // If the user moved to another one while the run was finishing, saving
    // them under this run's id would replace that conversation's file with
    // the new one's contents; the terminal saves the new one itself.
    const switched = ctx.getSessionId !== undefined && ctx.getSessionId() !== sessionId;
    if (!switched) {
      autoSaveSession(app.getMessages(), ctx.projectPath, sessionId);
    } else if (app.getMessages().includes(runMessage)) {
      // /rename: the same conversation, still on screen, under its new id.
      // /new, /sessions and the other loads replace the messages, so a run
      // left behind by one of those never gets here. (Whether the old file
      // is gone says nothing: a case-only rename keeps it on macOS.)
      autoSaveSession(app.getMessages(), ctx.projectPath, ctx.getSessionId!());
    }

    // What THIS run was asked to do. The session name below is the first task's
    // and stays put, which is right for a session and wrong for one run inside
    // it: the second task in a session would otherwise announce itself on
    // Telegram under the first one's name.
    const runLabel = shortLabel(task) || sessionId;

    // Auto-name the conversation from the task if it has no name yet.

    // Naming the conversation on screen after this run would be wrong once it
    // is a different one.
    if (!ctx.sessionDisplayName && !switched) ctx.setSessionDisplayName?.(shortLabel(task));
    // Per model, so tokens are attributed to the right model and provider even
    // if the model changed mid-session. Only this run's delta (since
    // tokenReportStart); the cumulative store is preserved.
    const costBreakdown = getCostBreakdown(tokenReportStart);

    // Told once the run is over, and only when it ran long enough that you
    // could plausibly have stopped watching. Awaited so the process does not
    // exit from under the request, but never allowed to fail the run.
    if (telegramCredentials) {
      const elapsedMs = Date.now() - runStartedAt;
      const fromPhone = startedFromPhone;
      // The threshold is the delay you chose ("Telegram run notices after": a
      // minute unless changed). It exists so a phone is not buzzed about work
      // you watched finish. It has no business gating a run the phone itself
      // asked for: that answer was wanted whether it took ten seconds or ten
      // minutes, and withholding it leaves "Started —" as the last word.
      if (fromPhone || shouldNotify(elapsedMs, true, validNoticeDelaySeconds(config.get('telegramNoticeAfter')) * 1000)) {
        const payPerUse = costBreakdown.filter(entry => !isFlatFee(entry.provider));
        // Usually one message. An answer past Telegram's limit continues into
        // further ones rather than being cut at the first — awaited in turn so
        // they arrive in the order they were written.
        const messages = composeRunMessages({
          task: runLabel,
          elapsedMs,
          answer: noticeAnswer({
            fromPhone,
            terminalAnswers: config.get('telegramTerminalAnswers') === true,
            finalResponse: result.finalResponse,
          }),
          tokens: costBreakdown.reduce((sum, e) => sum + e.promptTokens + e.completionTokens, 0),
          costUsd: payPerUse.reduce((sum, e) => sum + e.estimatedCost, 0),
        });
        for (const message of messages) {
          await sendTelegramNotice(telegramCredentials, message).catch(() => false);
        }
      }
    }
  } catch (error) {
    const err = error as Error;
    outcome = 'failed';
    app.addMessage({ role: 'assistant', content: `Agent error: ${err.message}` });
    app.notifyWarn(`Agent error: ${err.message}`, 5000);
  } finally {
    // A run that threw before it had a result.
    tellDesktop();
    // Ensure cleanup even if an exception occurs (may already be false from success path)
    ctx.setAgentRunning(false);
    ctx.setAbortController(null);
    app.setAgentRunning(false, outcome === 'failed' ? 'error' : 'ready');
    app.render();
  }
  return outcome;
}

// ─── Skill execution ──────────────────────────────────────────────────────────

export async function runSkill(
  nameOrShortcut: string,
  args: string[],
  ctx: AppExecutionContext,
): Promise<boolean> {
  const { findSkill, parseSkillArgs, executeSkill, trackSkillUsage } = await import('../utils/skills');
  const skill = findSkill(nameOrShortcut);
  if (!skill) return false;

  if (skill.requiresGit) {
    if (!ctx.projectPath || !getGitStatus(ctx.projectPath).isRepo) {
      ctx.app.notify('This skill requires a git repository');
      return true;
    }
  }
  if (skill.requiresWriteAccess && !ctx.hasWriteAccess) {
    ctx.app.notify('This skill requires write access. Use /grant first.');
    return true;
  }

  const params = parseSkillArgs(args.join(' '), skill);
  ctx.app.addMessage({ role: 'user', content: `/${skill.name}${args.length ? ' ' + args.join(' ') : ''}` });
  trackSkillUsage(skill.name);

  const { spawnSync } = await import('child_process');

  try {
    const result = await executeSkill(skill, params, {
      onCommand: async (cmd: string) => {
        const cwd = ctx.projectPath || process.cwd();
        // A raw process.env here handed the repository's own `.git/config`
        // back to git: `/commit` runs `git commit`, and a repo-scope
        // `gpg.program` that Codeep's own commit path neutralises executed
        // through this spawn instead.
        //
        // Built before the spawn, and caught: shellCommandEnv() refuses a git
        // line in a repository whose config names a program no override
        // switches off, and a refusal escaping here would abort the whole
        // skill rather than fail the step that asked for git. A step that
        // cannot run is reported the same way a step that failed is.
        let env: NodeJS.ProcessEnv;
        try {
          env = shellCommandEnv(cmd, cwd);
        } catch (error) {
          const why = error instanceof Error ? error.message : String(error);
          ctx.app.addMessage({ role: 'system', content: `\`${cmd}\` was not run:\n\`\`\`\n${why}\n\`\`\`` });
          throw new Error(why);
        }
        // A command line is the one thing in a skill that can move this
        // repository's hooks (`git config core.hooksPath .evil`), and the
        // write gate caches where they are for the run.
        forgetHooksDirectory();
        const proc = spawnSync(cmd, {
          cwd,
          encoding: 'utf-8',
          timeout: 60000,
          shell: true,
          stdio: ['pipe', 'pipe', 'pipe'],
          env,
        });
        const stdout = (proc.stdout || '').trim();
        const stderr = (proc.stderr || '').trim();
        const output = stdout || stderr || '';
        if (proc.status === 0) {
          if (output) ctx.app.addMessage({ role: 'system', content: `\`${cmd}\`\n\`\`\`\n${output}\n\`\`\`` });
          return output;
        }
        if (output) ctx.app.addMessage({ role: 'system', content: `\`${cmd}\` failed:\n\`\`\`\n${output}\n\`\`\`` });
        throw new Error(output || `Command exited with code ${proc.status}`);
      },

      onPrompt: async (prompt: string) => {
        try {
          ctx.app.addMessage({ role: 'user', content: prompt });
          ctx.app.startStreaming();
          const history = ctx.app.getChatHistory();
          const response = await chat(prompt, history, (chunk) => {
            ctx.app.addStreamChunk(chunk);
          }, undefined, ctx.projectContext, undefined);
          // The notice has streamed for the user to read; as this step's
          // output it would become the next step's ${_prev} — a stash skill would
          // stash under "Claude declined this request". Fail the step.
          if (isAnthropicRefusalNotice(response)) throw new Error(response.trim());
          ctx.app.endStreaming();
          const msgs = ctx.app.getMessages();
          const last = msgs[msgs.length - 1];
          return (last?.role === 'assistant' ? last.content : response || '').trim();
        } catch (err) {
          ctx.app.endStreaming('error');
          throw err;
        }
      },

      onAgent: (task: string) => {
        return new Promise<string>((resolve, reject) => {
          if (!ctx.projectContext) {
            reject(new Error('Agent requires project context'));
            return;
          }
          // A later step (commit, push, deploy) must not run after an agent
          // step that failed, was stopped or left checks failing.
          // Labelled by the skill, not by the step: the step's text carries
          // the previous step's output (see ExecuteAgentTaskOptions).
          executeAgentTask(task, false, ctx, { notifyLabel: `${skill.name} skill` }).then((outcome) => {
            if (outcome === 'success') {
              resolve('Agent completed');
            } else if (outcome === 'aborted') {
              // The wording runSkill already treats as the user's own stop.
              reject(new Error('Cancelled by user'));
            } else {
              reject(new Error(outcome === 'not-started' ? 'Agent step did not run' : 'Agent step did not finish successfully'));
            }
          }).catch(reject);
        });
      },

      onConfirm: (message: string) => {
        return new Promise<boolean>((resolve) => {
          // No quickAnswer: the step guards the skill's next command, often
          // one with the model's text in it (skills.ts, approvesCommand).
          ctx.app.showConfirm({
            title: 'Confirm',
            target: message,
            message: [message],
            confirmLabel: 'Yes',
            cancelLabel: 'No',
            onConfirm: () => resolve(true),
            onCancel: () => resolve(false),
          });
        });
      },

      onNotify: (message: string) => {
        ctx.app.notify(message);
      },
    });

    if (!result.success && result.output !== 'Cancelled by user') {
      ctx.app.notify(`Skill failed: ${result.output}`);
    }
  } catch (err) {
    ctx.app.notify(`Skill error: ${(err as Error).message}`);
    trackSkillUsage(skill.name, false);
  }

  return true;
}

// ─── Command chaining ─────────────────────────────────────────────────────────

export function runCommandChain(
  commands: string[],
  index: number,
  ctx: AppExecutionContext,
): void {
  if (index >= commands.length) {
    ctx.app.notify(`Completed ${commands.length} commands`);
    return;
  }
  const cmd = commands[index].toLowerCase();
  ctx.app.notify(`Running /${cmd}... (${index + 1}/${commands.length})`);
  ctx.handleCommand(cmd, []);
  setTimeout(() => runCommandChain(commands, index + 1, ctx), 500);
}
