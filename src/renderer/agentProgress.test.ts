import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// What the agent screen says while a run is under way, end to end: a real App
// driven by executeAgentTask, with only the agent loop replaced by a script
// that calls the run's callbacks in the order runAgent calls them. The screen
// is read back from the App's own buffer, so a label computed at render time
// is checked as the user sees it.
vi.mock('../utils/agent', () => ({ runAgent: vi.fn() }));
vi.mock('../utils/telegramCredentials', () => ({ loadTelegramCredentials: vi.fn(async () => null) }));
vi.mock('../utils/telegramInbox', () => ({ takeRunFromPhone: vi.fn(() => false) }));
vi.mock('../utils/git', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/git')>()),
  isGitRepository: vi.fn(() => false),
}));
vi.mock('../config/index', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config/index')>()),
  autoSaveSession: vi.fn(() => true),
  getCurrentSessionId: vi.fn(() => 'current-session'),
}));

import { executeAgentTask, type AppExecutionContext } from './agentExecution';
import { runAgent, type AgentOptions, type AgentResult } from '../utils/agent';
import { config } from '../config/index';
import { App } from './App';
import type { ProjectContext } from '../utils/project';
import type { ToolCall, ToolResult } from '../utils/tools';
import { palette } from './palette';
import { SPINNER_FRAMES } from './components/uiConstants';

let root: string;
let clock: { offset: number };

function makeApp(): App {
  const app = new App({
    onSubmit: async () => {},
    onCommand: () => {},
    onExit: () => {},
    getStatus: () => ({
      version: '3.8.0',
      provider: 'Z.AI',
      model: 'glm-5.3',
      agentMode: 'on',
      projectPath: root,
      hasWriteAccess: true,
      sessionId: 'current-session',
      messageCount: 0,
    }),
  });
  process.stdout.removeListener('resize', (app as unknown as { screen: { resizeHandler: () => void } }).screen.resizeHandler);
  // Nothing may reach the real terminal: the spinner and scheduleRender call
  // render(), and the screen's own render() writes escape codes to stdout.
  // Plain overrides rather than spies: afterEach undoes spies, and a render
  // scheduled with setImmediate can still fire after it has.
  app.render = () => {};
  const screen = (app as unknown as { screen: { render: () => void } }).screen;
  screen.render = () => {};
  return app;
}

interface ScreenBuffer { width: number; height: number; buffer: Array<Array<{ char: string }>> }

function rows(app: App): string[] {
  const screen = (app as unknown as { screen: ScreenBuffer }).screen;
  return screen.buffer.map(row => row.map(cell => cell.char).join('').trimEnd());
}

/** The wide agent screen (timeline + context rail), as text. */
function timeline(app: App, width = 140, height = 40): string[] {
  const screen = (app as unknown as { screen: ScreenBuffer }).screen;
  screen.width = width;
  screen.height = height;
  (app as unknown as { renderAgentTimelineScreen: (w: number, h: number) => void })
    .renderAgentTimelineScreen(width, height);
  return rows(app);
}

/** The narrow terminal's agent panel under the status bar, as text. */
function inlinePanel(app: App, width = 100): string[] {
  const screen = (app as unknown as { screen: ScreenBuffer; clear: () => void }).screen as ScreenBuffer & { clear: () => void };
  screen.width = width;
  screen.height = 12;
  screen.clear();
  (app as unknown as { renderInlineAgentProgress: (y: number, w: number) => void })
    .renderInlineAgentProgress(0, width);
  return rows(app).slice(0, 8);
}

/** A stage row's state label: the stage name sits at column 4, the label at
 *  the right edge of the timeline pane, before the rail's divider. */
/** Whether the narrow panel draws its newest log line (the fifth under the
 *  title) as the call in progress: bold, where older lines are grey. */
function newestLogHighlighted(app: App): boolean {
  const screen = (app as unknown as { screen: { buffer: Array<Array<{ style: string }>> } }).screen;
  return screen.buffer[5][3].style.includes('\x1b[1m');
}

function stageState(screen: string[], id: string): string {
  const row = screen.find(r => r.slice(4, 13).trim() === id);
  const match = row?.match(/\b(done|active|pending)(?=\s*(│|$))/);
  return match ? match[1] : `(no ${id} row)`;
}

function step(screen: string[]): string {
  const match = screen.join('\n').match(/step (\d+)\/\d+/);
  return match ? match[1] : '(no step)';
}

function line(screen: string[], text: string): string {
  return screen.find(row => row.includes(text)) ?? '';
}

function makeCtx(app: App): AppExecutionContext {
  let running = false;
  return {
    app,
    projectPath: root,
    projectContext: { root, name: 'demo', type: 'node' } as unknown as ProjectContext,
    hasWriteAccess: true,
    isAgentRunning: () => running,
    setAgentRunning: (v) => { running = v; },
    abortController: null,
    setAbortController: () => {},
    handleCommand: async () => {},
    sessionDisplayName: 'demo run',
  };
}

const done: AgentResult = { success: true, iterations: 1, actions: [], finalResponse: 'Done.' };

function call(tool: string, parameters: Record<string, unknown>): ToolCall {
  return { tool, parameters } as ToolCall;
}

function ok(toolCall: ToolCall): ToolResult {
  return { success: true, output: 'ok', tool: toolCall.tool, parameters: toolCall.parameters } as ToolResult;
}

/** One tool call, run to completion, as runAgent reports it. */
function runTool(opts: Partial<AgentOptions> | undefined, toolCall: ToolCall, whileRunning?: () => void): void {
  opts?.onToolCall?.(toolCall);
  whileRunning?.();
  opts?.onToolResult?.(ok(toolCall), toolCall);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'codeep-agent-progress-'));
  config.set('agentConfirmation', 'never');
  config.set('agentAutoCommit', false);
  config.set('agentMaxIterations', 50);
  vi.mocked(runAgent).mockReset();
  clock = { offset: 0 };
  const realNow = Date.now.bind(Date);
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clock.offset);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe('the agent screen while the model is working', () => {
  it('says it is waiting for the model, not the tool that already finished', async () => {
    const app = makeApp();
    const seen: Record<string, string[]> = {};
    vi.mocked(runAgent).mockImplementation(async (_task, _context, opts) => {
      opts?.onIteration?.(1, 'Iteration 1/50');
      runTool(opts, call('list_files', { path: 'plugins' }), () => { seen.running = timeline(app); });
      // list_files returned at once; the model then thought for 16 minutes.
      opts?.onIteration?.(2, 'Iteration 2/50');
      seen.waiting = timeline(app);
      return done;
    });

    await executeAgentTask('tidy the plugins', false, makeCtx(app));

    // While the tool runs, its label is the current action.
    expect(line(seen.running, 'Listing:')).toContain('plugins');
    expect(line(seen.running, 'Deep Bot')).toContain('Working');
    expect(line(seen.waiting, 'Deep Bot')).toContain('Thinking');
    // Once it has finished, nothing is being listed.
    expect(seen.waiting.join('\n')).not.toContain('Listing:');
    expect(line(seen.waiting, 'Waiting for the model')).not.toBe('');
    // The stage the run is in stays where it was: the model is between two
    // steps of reading, not back at planning.
    expect(stageState(seen.waiting, 'READ')).toBe('active');
  });

  it('counts the wait from when the model was asked, through a retry', async () => {
    const app = makeApp();
    const seen: Record<string, string[]> = {};
    vi.mocked(runAgent).mockImplementation(async (_task, _context, opts) => {
      opts?.onIteration?.(1, 'Iteration 1/50');
      runTool(opts, call('list_files', { path: 'plugins' }), () => { clock.offset += 30_000; });
      opts?.onIteration?.(2, 'Iteration 2/50');
      clock.offset += 10 * 60_000;
      // A retry notice is still the same wait for the same answer.
      opts?.onIteration?.(2, 'API 503: overloaded — retrying in 5s (1/3)');
      clock.offset += 6 * 60_000 + 2_000;
      seen.waiting = timeline(app);
      return done;
    });

    await executeAgentTask('tidy the plugins', false, makeCtx(app));

    // 16:02 of waiting; the run itself is 16:32 old, which the footer shows.
    expect(line(seen.waiting, 'Waiting for the model')).toContain('16:02');
  });

  it('keeps the step count while the second tool of one reply runs', async () => {
    const app = makeApp();
    const seen: Record<string, string[]> = {};
    vi.mocked(runAgent).mockImplementation(async (_task, _context, opts) => {
      opts?.onIteration?.(1, 'Iteration 1/50');
      runTool(opts, call('read_file', { path: 'a.ts' }));
      opts?.onIteration?.(2, 'Iteration 2/50');
      runTool(opts, call('read_file', { path: 'b.ts' }));
      runTool(opts, call('execute_command', { command: 'npm test' }), () => { seen.second = timeline(app); });
      return done;
    });

    await executeAgentTask('check the tests', false, makeCtx(app));

    expect(step(seen.second)).toBe('2');
    expect(line(seen.second, 'Running:')).toContain('npm test');
  });

  it('says so in the narrow panel too, and does not show the finished tool as current', async () => {
    const app = makeApp();
    const seen: Record<string, string[]> = {};
    const highlighted: Record<string, boolean> = {};
    vi.mocked(runAgent).mockImplementation(async (_task, _context, opts) => {
      opts?.onIteration?.(1, 'Iteration 1/50');
      runTool(opts, call('list_files', { path: 'plugins' }), () => {
        seen.running = inlinePanel(app);
        highlighted.running = newestLogHighlighted(app);
      });
      opts?.onIteration?.(2, 'Iteration 2/50');
      clock.offset += 65_000;
      seen.waiting = inlinePanel(app);
      highlighted.waiting = newestLogHighlighted(app);
      return done;
    });

    await executeAgentTask('tidy the plugins', false, makeCtx(app));

    expect(seen.running.join('\n')).not.toContain('Waiting for the model');
    expect(line(seen.waiting, 'Waiting for the model')).toContain('01:05');
    // The finished call stays in the log, as history, no longer drawn as the
    // one in progress.
    expect(line(seen.waiting, 'plugins')).toContain('List');
    expect(highlighted).toEqual({ running: true, waiting: false });
  });
});

describe('the agent screen while auto-verify runs the checks', () => {
  it('says the checks are running, then that the model is fixing what they found', async () => {
    const app = makeApp();
    const seen: Record<string, string[]> = {};
    vi.mocked(runAgent).mockImplementation(async (_task, _context, opts) => {
      opts?.onIteration?.(1, 'Iteration 1/50');
      runTool(opts, call('edit_file', { path: 'src/auth.ts', old_text: 'a', new_text: 'b' }));
      opts?.onIteration?.(2, 'Iteration 2/50');
      // The model answered without tools; runAgent now verifies.
      opts?.onIteration?.(2, 'Verification attempt 1/3');
      opts?.onVerificationStart?.(1, 3);
      clock.offset += 90_000;
      seen.checks = timeline(app);
      opts?.onVerification?.([{ type: 'build', command: 'npm run build', success: false, output: '', errors: [], duration: 80 }]);
      seen.fixing = timeline(app);
      return done;
    });

    await executeAgentTask('fix the login', false, makeCtx(app));

    expect(line(seen.checks, 'Running checks ·')).toContain('01:30');
    expect(seen.checks.join('\n')).not.toContain('Editing:');
    expect(seen.checks.join('\n')).not.toContain('Waiting for the model');
    expect(stageState(seen.checks, 'VERIFY')).toBe('active');
    expect(stageState(seen.checks, 'EDIT')).toBe('done');

    expect(seen.fixing.join('\n')).toContain('npm run build: failed');
    expect(line(seen.fixing, 'Waiting for the model')).not.toBe('');
    expect(seen.fixing.join('\n')).not.toContain('Running checks');
    expect(seen.fixing.join('\n')).not.toContain('Verifying the changes');
  });
});

describe('Agent Run activity', () => {
  it('only shows confirmed edits and keeps the code pair together on a short screen', async () => {
    const app = makeApp();
    let frame = '';
    vi.mocked(runAgent).mockImplementationOnce(async (_task, _context, opts) => {
      const failed = call('edit_file', { path: 'bad.ts', old_text: 'old', new_text: 'never applied' });
      opts?.onToolResult?.({ ...ok(failed), success: false }, failed);
      runTool(opts, call('edit_file', { path: 'cart.ts', old_text: 'sum()', new_text: 'sum(0)' }));
      frame = timeline(app, 132, 26).join('\n');
      return done;
    });
    await executeAgentTask('fix the cart', false, makeCtx(app));
    expect(frame).toContain('FILES (1)');
    expect(frame).toContain('bad.ts');
    expect(frame).not.toContain('never applied');
    expect(frame).toContain('− sum()');
    expect(frame).toContain('+ sum(0)');
  });
});

describe('the stages of a second request', () => {
  it('start again at PLAN, with none of the first request\'s files', async () => {
    const app = makeApp();
    const seen: Record<string, string[]> = {};
    vi.mocked(runAgent).mockImplementationOnce(async (_task, _context, opts) => {
      opts?.onIteration?.(1, 'Iteration 1/50');
      runTool(opts, call('read_file', { path: 'src/auth.ts' }));
      runTool(opts, call('edit_file', { path: 'src/auth.ts', old_text: 'a', new_text: 'b' }));
      runTool(opts, call('execute_command', { command: 'npm test' }));
      opts?.onIteration?.(2, 'Iteration 2/50');
      seen.first = timeline(app);
      return done;
    });
    vi.mocked(runAgent).mockImplementationOnce(async (_task, _context, opts) => {
      opts?.onIteration?.(1, 'Iteration 1/50');
      seen.second = timeline(app);
      return done;
    });
    const ctx = makeCtx(app);

    await executeAgentTask('fix the login', false, ctx);
    await executeAgentTask('now add a logout button', false, ctx);

    expect(line(seen.first, 'FILES (1)')).not.toBe('');
    expect(stageState(seen.second, 'PLAN')).toBe('active');
    for (const id of ['READ', 'EDIT', 'VERIFY', 'SUMMARY']) {
      expect(stageState(seen.second, id)).toBe('pending');
    }
    expect(line(seen.second, 'FILES (0)')).not.toBe('');
    expect(seen.second.join('\n')).not.toContain('src/auth.ts');
    expect(seen.second.join('\n')).not.toContain('npm test');
    expect(line(seen.second, 'Task:')).toContain('now add a logout button');
  });

  it('do not restart for auto-verify\'s fix round, which is the same request', async () => {
    const app = makeApp();
    const seen: Record<string, string[]> = {};
    vi.mocked(runAgent).mockImplementation(async (_task, _context, opts) => {
      opts?.onIteration?.(1, 'Iteration 1/50');
      runTool(opts, call('read_file', { path: 'src/auth.ts' }));
      runTool(opts, call('edit_file', { path: 'src/auth.ts', old_text: 'a', new_text: 'b' }));
      opts?.onIteration?.(2, 'Iteration 2/50');
      opts?.onIteration?.(2, 'Verification attempt 1/3');
      opts?.onVerificationStart?.(1, 3);
      opts?.onVerification?.([]);
      // The fix the model sends back after a failing check.
      runTool(opts, call('edit_file', { path: 'src/session.ts', old_text: 'c', new_text: 'd' }), () => {
        seen.fix = timeline(app);
      });
      return done;
    });

    await executeAgentTask('fix the login', false, makeCtx(app));

    expect(stageState(seen.fix, 'PLAN')).toBe('done');
    expect(stageState(seen.fix, 'READ')).toBe('done');
    expect(stageState(seen.fix, 'EDIT')).toBe('active');
    expect(line(seen.fix, 'Editing:')).toContain('src/session.ts');
    // The verification notice went to the chat as a system line; the task on
    // screen is still the one the user typed.
    expect(line(seen.fix, 'Task:')).toContain('fix the login');
  });
});

describe('the agent outcome on returning to chat', () => {
  it.each(['passed', 'partial', 'failed', 'not run', 'interrupted'] as const)('shows a lasting receipt for checks: %s', async mode => {
    const app = makeApp();
    const check = { type: 'typecheck' as const, command: 'tsc --noEmit', output: '31 tests', errors: [], duration: 5, success: true };
    const action = { type: 'edit' as const, target: 'main.ts', result: 'success' as const, timestamp: 1 };
    vi.mocked(runAgent).mockImplementation(async (_task, _context, opts) => {
      if (mode !== 'not run') {
        opts?.onVerificationStart?.(1, 2);
        if (mode !== 'interrupted') opts?.onVerification?.([check, ...(mode === 'passed' ? [] : [{ ...check,
          command: 'npm test', success: false, notRun: mode === 'partial' ? 'missing dependencies' : undefined }])]);
      }
      return { ...done, success: mode !== 'failed' && mode !== 'interrupted', aborted: mode === 'interrupted', actions: [action, action,
        { ...action, target: 'untouched.ts', result: 'error' }, { ...action, type: 'command', target: 'npm test' }] };
    });
    // Advance only the expression timeout, not the async run or its callbacks.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await executeAgentTask('update main', false, makeCtx(app));
      const badge = () => { App.prototype.render.call(app); return line(rows(app), 'Deep Bot'); };
      expect(badge()).toContain(mode === 'passed' ? '[^ ^] Deep Bot · Verified' : mode === 'failed' ? 'Error' : 'Ready');
      vi.advanceTimersByTime(2000);
      if (mode === 'passed') expect(badge()).toContain('Ready');
      const receipt = app.getMessages().at(-1)?.content ?? '';
      expect(receipt).toContain('1 file changed · Auto-verification: ');
      expect(receipt).not.toContain('31 tests');
      if (mode === 'passed' || mode === 'partial' || mode === 'failed') expect(receipt).toContain('tsc --noEmit — passed');
      if (mode === 'partial' || mode === 'failed') expect(receipt).toContain(`npm test — ${mode === 'partial' ? 'not run' : 'failed'}`);
      if (mode === 'not run') expect(receipt).toContain('Auto-verification: not run');
      if (mode === 'interrupted') expect(receipt).toContain('interrupted before a verdict');
    } finally { vi.useRealTimers(); }
  });
  it.each([
    [done, 'Ready'],
    [{ ...done, success: false, error: 'failed' }, 'Error'],
    [{ ...done, success: false, interrupted: 'iteration_limit' }, 'Paused'],
    [{ ...done, success: false, aborted: true }, 'Ready'],
  ] as const)('reports the real result, including after final cleanup: %j → %s', async (result, label) => {
    const app = makeApp();
    vi.mocked(runAgent).mockResolvedValue(result);
    await executeAgentTask('inspect the project', false, makeCtx(app));
    Object.assign((app as unknown as { screen: ScreenBuffer }).screen, { width: 80, height: 24 });
    App.prototype.render.call(app);
    expect(rows(app)[21]).toContain(`Deep Bot · ${label}`);
  });
});

describe('the spinner is a tile', () => {
  /** The colour a terminal ends up painting a cell in: the last foreground escape of its style. */
  const lastForeground = (style: string): string | undefined => [...style.matchAll(/\x1b\[38;[0-9;]*m/g)].pop()?.[0];
  type Cells = Array<Array<{ char: string; style: string }>>;
  const bufferOf = (app: App): Cells => (app as unknown as { screen: { buffer: Cells } }).screen.buffer;

  it('paints the glyph of the agent panel title in the tile of its frame, and the rest of the title in the brand red', () => {
    const app = makeApp();
    for (const [frame, tile] of [[0, palette.primary], [2, palette.tileAmber], [4, palette.tileTeal], [6, palette.tileAmber]] as const) {
      (app as unknown as { spinnerFrame: number }).spinnerFrame = frame;
      inlinePanel(app);
      const title = bufferOf(app)[0];
      expect(title[3].char, `frame ${frame}`).toBe(SPINNER_FRAMES[frame]);
      expect(lastForeground(title[3].style), `frame ${frame}`).toBe(tile);
      // 'A' of AGENT, and the text after it: back in primary, bold
      expect(title[5].char).toBe('A');
      expect(lastForeground(title[5].style)).toBe(palette.primary);
      expect(title[5].style).toContain('\x1b[1m');
    }
  });

  it('paints the Thinking line and its spinner in processing amber', () => {
    const app = makeApp();
    Object.assign(app as unknown as Record<string, unknown>, { isLoading: true, spinnerFrame: 4 });
    const screen = (app as unknown as { screen: { width: number; height: number } }).screen;
    screen.width = 80;
    (app as unknown as { renderInput: (y: number, w: number) => void }).renderInput(0, 80);
    const row = bufferOf(app)[0];
    expect(row[0].char).toBe(SPINNER_FRAMES[4]);
    expect(lastForeground(row[0].style)).toBe(palette.warning);
    expect(row.slice(2, 10).map(c => c.char).join('')).toBe('Thinking');
    expect(lastForeground(row[2].style)).toBe(palette.warning);
  });
});
