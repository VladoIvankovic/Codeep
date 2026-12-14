/**
 * Main Application using custom renderer
 * Replaces Ink-based App
 */

import { safeText } from '../providers/index';
import { Screen } from './Screen';
import { showControlsInline } from '../utils/controlChars';
import { Input, LineEditor, KeyEvent } from './Input';
import { charWidth, fg, stringWidth, style } from './ansi';
import { getActionColor, formatActionTarget, getActionLabel } from './components/ActionFormatting';
import { PRIMARY_COLOR, SPINNER_FRAMES, LOGO_LINES, spinnerTileStyle } from './components/uiConstants';
import { onPaletteChange, palette } from './palette';
import { drawWelcomeScene, fitsScene, SCENE_WIDTH } from './components/WelcomeScene';
import { BOT_ROWS, compactMark, drawBot, drawBotDivider, drawSignature, type BotState, type RestingState } from './components/mascot';
import { paintBootFrame } from './components/Intro';
import { bottomPanelHeight, chatLayout, scrollWindow, formatTokenCount, statusBarRightHint, activePanel, computeInputDisplay, agentProgressBar, truncateNotification, shouldShowPasteDialog, buildPasteInfo, LOGIN_FIXED_ROWS, loginWindowRows, cutToCells, wrapCells, drawnProviderName, type LayoutSnapshot } from './layout';
import {
  buildAgentTimelineModel,
  formatElapsed,
  truncateMiddle,
  type TimelineActivity,
  type TimelineAction,
  type TimelineCheck,
  type TimelineStageStatus,
} from './components/AgentTimeline';
import { parseCommandInput } from './inputParsing';
import { formatWelcomeMessage } from './components/WelcomeFormatter';
import { filterCommands, detectMentionQuery } from './components/Autocomplete';
import { suggestMentions } from '../utils/mentions';
import {
  handleInlineStatusKey,
  handleInlineHelpKey,
  handleMenuKey,
  handleInlinePermissionKey,
  handleInlineSessionPickerKey,
  handleInlineConfirmKey,
  confirmFooter,
  handleLoginKey,
  type LoginProvider,
} from './handlers';
import { loginNoteLines } from './components/LoginPanel';
import clipboardy from 'clipboardy';
import { readImageFromClipboard } from '../utils/clipboard.js';
import { estimateResourceImpact, formatResourceImpact } from '../utils/resourceImpact';

// (PRIMARY_COLOR, SPINNER_FRAMES, LOGO_LINES, LOGO_HEIGHT moved to
// ./components/uiConstants — imported above.)

// ─── Command metadata ────────────────────────────────────────────────────────
//
// `COMMAND_DESCRIPTIONS` used to be hand-maintained here in App.ts and kept in
// sync (manually) with the `/help` screen in components/Help.ts. Both now derive
// from the single source of truth in `./commands/registry.ts`.
import { COMMAND_DESCRIPTIONS } from './commands/registry';

import { helpCategories, keyboardShortcuts } from './components/Help';
import { StatusInfo } from './components/Status';

import { handleSettingsKey, shownSettingValue, type SettingItem, type SettingsState } from './components/Settings';
import { SelectItem } from './components/SelectScreen';
import { renderExportPanel, handleExportKey as handleExportKeyComponent, ExportState } from './components/Export';
import { renderLogoutPanel, handleLogoutKey as handleLogoutKeyComponent, LogoutState } from './components/Logout';
import {
  createPasteDialogState,
  handlePasteDialogKey,
  renderPasteDialog,
} from './components/PasteDialog';
import {
  createMentionPickerState,
  openMentionPicker,
  closeMentionPicker,
  handleMentionPickerKey,
  applyMentionToBuffer,
  renderMentionPicker,
} from './components/MentionPicker';
import {
  createCommandAutocompleteState,
  setCommandAutocomplete,
  closeCommandAutocomplete,
  handleCommandAutocompleteKey,
  commandToBuffer,
  renderCommandAutocomplete,
} from './components/CommandAutocomplete';
import {
  formatMessage as formatMessageFn,
  type BlockCounter,
} from './components/MessageFormatter';

export interface Message {
  role: 'user' | 'assistant' | 'system' | 'welcome';
  content: string;
}

export interface ConfirmOptions {
  title: string;
  message: string[];
  /** The subject of this decision on the one-line prompt (raw display text, never an action). */
  target?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  extraOption?: { label: string; onSelect: () => void };
  /**
   * y and n answer at once, with no Enter, and the hint says "y/n quick".
   * Only for a question that neither approves an agent action nor grants
   * trust ("Set as Project?", "Apply Changes"). Left out, y and n only move
   * the selection and Enter answers: an agent's tool call, a dangerous task,
   * workspace MCP servers, a skill's confirm step.
   */
  quickAnswer?: boolean;
  onConfirm: () => void;
  onCancel?: () => void;
}

export interface AppOptions {
  onSubmit: (message: string) => Promise<void>;
  onCommand: (command: string, args: string[]) => void;
  onExit: () => void;
  onStopAgent?: () => void;
  onImagePaste?: (imageData: string) => Promise<void>;
  getStatus: () => StatusInfo;
  hasWriteAccess?: () => boolean;
  hasProjectContext?: () => boolean;
  /** Project root for `@mention` autocomplete suggestions. Falls back to cwd. */
  getProjectRoot?: () => string;
  /** True while `codeep --yolo` decides that agent actions run without
   *  asking, and the status bar says so throughout. A function, because
   *  choosing Agent Confirmation in /settings ends it mid-session. */
  yolo?: () => boolean;
}

/** The status-bar badge for `--yolo`, in the amber the warning toasts use
 *  (on an Omarchy theme, its yellow). The style is read when painting, so a
 *  theme switch recolours it. */
const YOLO_BADGE = ' YOLO ';
const yoloBadgeStyle = () => palette.yoloBadge + palette.yoloBadgeText + style.bold;

/** The two spaces between a /settings row's value and its hint. */
const HINT_GAP = 2;
/**
 * Step 3.5c4b B6 (review C-4 of 3.5c3a): the fewest cells a cut value keeps beside the hint of the selected row: one character and "...". With less room the hint
 * is left out and the value takes the line. So a row whose value must be cut shows its hint from 4 + label + 2 + HINT_MIN_VALUE + HINT_GAP + hint columns: 56
 * for the OpenRouter list rows ('OpenRouter: Prefer', 18; '(Enter edit, empty clears)', 26), the widest rows whose value is long.
 */
const HINT_MIN_VALUE = 4;
/** Step 3.5c4b B5 (review E-1 of 3.5c3a): the settings window keeps up to this many rows below the selected one in view, and never the selected row out of it. */
const SETTINGS_LOOKAHEAD = 2;

/**
 * What a /settings field being edited draws in `room` cells (the block cursor
 * not counted): the whole field when it fits, otherwise "…" and the longest end
 * of it that fits after that, so the end, where typing and Backspace act, is
 * always in view (step 3.5c3a review C-3). Counted in cells, as Screen.write
 * advances: a wide character takes two.
 */
function editFieldTail(text: string, room: number): string {
  if (stringWidth(text) <= room) return text;
  const chars = Array.from(text);
  let used = 1;
  let start = chars.length;
  while (start > 0 && used + charWidth(chars[start - 1]) <= room) {
    used += charWidth(chars[start - 1]);
    start--;
  }
  return '…' + chars.slice(start).join('');
}

/**
 * How long the keyboard must be quiet, once a question (a confirmation,
 * Folder Access, the session list) is up, before a key answers it. A key that
 * arrives sooner was meant for something else: the Enter after a quick "y" —
 * or in the same read, "y\r" — once the "y" has already answered the question
 * before and this one replaced it, or text being typed into the input as the
 * question appeared. Each such key starts the wait again, so someone still
 * typing never answers a question they have not looked at; taken as an
 * answer, a key picks whatever is highlighted without anyone having seen it.
 */
export const QUESTION_ARM_MS = 300;

export class App {
  private screen: Screen;
  private input: Input;
  private editor: LineEditor;
  private messages: Message[] = [];
  private streamingContent = '';
  private isStreaming = false;
  private isLoading = false;
  private restingState: RestingState = 'ready';
  private successTimeout?: ReturnType<typeof setTimeout>;
  private awaitingClarification = false;
  private options: AppOptions;
  private scrollOffset = 0;
  /** Messages that arrived while the user was scrolled up — drives the
   *  status bar's "↓ N new" badge; 0 whenever the view is at the bottom. */
  private unseenWhileScrolled = 0;
  private notification = '';
  private notificationIsWarn = false;
  /** The palette role a warning toast is painted in (notifyWarn), read at render time. */
  private notificationRole: 'warningToast' | 'warning' = 'warningToast';
  private notificationTimeout: NodeJS.Timeout | null = null;
  
  /** When the open question appeared, or last swallowed a key (Date.now());
   *  see QUESTION_ARM_MS. */
  private questionShownAt = 0;

  // Render scheduling
  private pendingRender = false;
  /** Stops listening for palette changes; set while the App is started. */
  private unsubscribePalette: (() => void) | null = null;

  // Spinner animation state
  private spinnerFrame = 0;
  private spinnerInterval: NodeJS.Timeout | null = null;
  
  // Agent progress state
  private isAgentRunning = false;
  private agentIteration = 0;
  private agentMaxIterations = 0;
  private agentActions: TimelineAction[] = [];
  private agentThinking = '';
  private agentWaitingForAI = false;
  /** Auto-verify's build/test checks are running. */
  private agentRunningChecks = false;
  private agentChecks: TimelineCheck[] = [];
  /** When the model was last asked, or the checks started: the wait shown on
   *  screen counts from here. Retry notices do not move it; it is the same
   *  wait for the same answer. */
  private agentPhaseStartedAt: number | null = null;
  private agentLog: string[] = [];
  /** Process uptime shown in the persistent footer. */
  private appStartedAt = Date.now();
  /** Start of the current agent run; unlike app uptime, resets per task. */
  private agentStartedAt: number | null = null;
  
  // Paste detection state — owned by the extracted components/PasteDialog.ts;
  // App performs the side effects (editor insert / message submit) itself.
  private pasteDialog = createPasteDialogState();
  private codeBlockCounter: BlockCounter = { current: 0 }; // Global code block counter (numbers the labels)

  // Message render cache: index → { lines, width, startBlock, blockCount }
  private messageCache: Array<{ lines: Array<{ text: string; style: string; raw?: boolean }>; width: number; startBlock: number; blockCount: number } | null> = [];
  
  // Inline help state
  private helpOpen = false;
  private helpScrollIndex = 0;

  // Inline status state
  private statusOpen = false;
  
  // Settings screen state
  private settingsState: SettingsState = {
    // the rows come with showSettings (commands.ts decides them by the kind of the provider in use, step 3.5c3a A6)
    rows: [],
    selectedIndex: 0,
    editing: false,
    editValue: '',
  };
  
  // Autocomplete state
  // `/command` autocomplete — owned by components/CommandAutocomplete.ts.
  private autocomplete = createCommandAutocompleteState();

  // `@mention` autocomplete state — separate from the `/command` picker
  // because mentions appear mid-sentence (not just at the start) and
  // insert a file path (not a slash command). `mentionAtStart` is the
  // index of the `@` in the editor value, used to replace `@query` with
  // `@selectedPath` on Tab/Enter.
  // `@mention` autocomplete — owned by components/MentionPicker.ts; App
  // keeps the editor mutations as side effects (see applyMentionSelection).
  private mention = createMentionPickerState();
  
  // Inline confirmation dialog state
  private confirmOpen = false;
  private confirmOptions: ConfirmOptions | null = null;
  private confirmPage = 0;
  private confirmSelection: 'yes' | 'no' | 'extra' = 'no';

  // Inline menu state (renders below input/status)
  private menuOpen = false;
  private menuKind?: 'server' | 'model';
  private setupField?: 'address' | 'model';
  private menuTitle = '';
  /** Filtered view shown to the user; derived from `menuItemsAll` + `menuFilter`. */
  private menuItems: SelectItem[] = [];
  /** Full unfiltered list captured on `showSelect`. */
  private menuItemsAll: SelectItem[] = [];
  private menuFilter = '';
  private menuIndex = 0;
  private menuCurrentValue = '';
  private menuCallback: ((item: SelectItem) => void) | null = null;
  
  // Inline settings state
  private settingsOpen = false;
  
  // Inline permission state
  private permissionOpen = false;
  private permissionIndex = 0;
  private permissionPath = '';
  private permissionIsProject = false;
  private permissionCallback: ((level: 'none' | 'read' | 'write') => void) | null = null;
  
  // Inline session picker state
  private sessionPickerOpen = false;
  private sessionPickerIndex = 0;
  private sessionPickerItems: Array<{ name: string; messageCount: number; createdAt: string }> = [];
  private sessionPickerCallback: ((sessionName: string | null) => void) | null = null;
  private sessionPickerDeleteMode = false;
  private sessionPickerDeleteCallback: ((sessionName: string) => void) | null = null;
  
  // Export screen state
  private exportOpen = false;
  private exportIndex = 0;
  private exportCallback: ((format: 'md' | 'json' | 'txt') => void) | null = null;
  
  // Logout picker state
  private logoutOpen = false;
  private logoutIndex = 0;
  private logoutProviders: Array<{ id: string; name: string; isCurrent: boolean }> = [];
  private logoutCallback: ((providerId: string | 'all' | null) => void) | null = null;
  
  // Intro animation state
  private showIntro = false;
  private introPhase: 'init' | 'decrypt' | 'done' = 'init';
  private introProgress = 0;
  private introInterval: NodeJS.Timeout | null = null;
  private introCallback: (() => void) | null = null;
  
  // Multi-line input state
  private isMultilineMode = false;

  // Inline login state
  private loginOpen = false;
  private loginStep: 'provider' | 'apikey' = 'provider';
  /** Overrides the masked step's heading when that screen is reused for a
   *  secret that is not a provider API key — a Telegram bot token, say.
   *  Empty for an ordinary login. */
  private secretPrompt = '';
  /** showText: the value is shown as typed (not masked). */
  private textPlain = false;
  private loginProviders: Array<LoginProvider & { description?: string }> = [];
  private loginProviderIndex = 0;
  private loginApiKey = '';
  private loginError = '';
  private loginCallback: ((result: { providerId: string; apiKey: string } | null) => void) | null = null;
  
  // Length of the intro's decrypt phase.
  private static readonly INTRO_DECRYPT_MS = 1500;

  // The `/` autocomplete list, derived from COMMAND_DESCRIPTIONS so it IS
  // the registry — a command can no longer ship without a description (a
  // hand-maintained parallel array drifted to 48 blank rows over time).
  // Single-letter shortcuts (c, t, d, r, f, e, o, b, p) stay routable in
  // commands.ts but are deliberately not listed: they alias commands that
  // already appear, and bare one-letter rows just cluttered the dropdown.
  private static readonly COMMANDS = Object.keys(COMMAND_DESCRIPTIONS);
  
  constructor(options: AppOptions) {
    this.screen = new Screen();
    this.input = new Input();
    this.editor = new LineEditor();
    this.options = options;
  }
  
  /**
   * Start the application
   */
  start(): void {
    this.screen.init();
    this.input.start();
    
    this.input.onKey((event) => this.handleKey(event));
    this.screen.onResize(() => {
      this.messageCache = new Array(this.messages.length).fill(null);
      this.scheduleRender();
    });
    this.unsubscribePalette = onPaletteChange(() => this.repaintInNewPalette());
    
    this.scheduleRender();
  }

  /**
   * Redraw everything in the palette that is current now — an Omarchy theme
   * switch, or "Follow Omarchy theme" switched in /settings.
   *
   * Everything the render pass draws reads its colours as it draws, so a
   * render is most of it. The exception is the transcript: each message is
   * formatted once and kept, ANSI and all, in messageCache, and a cached
   * message would keep the old theme's colours for the rest of the session.
   * The terminal itself needs no clearing — every recoloured cell now
   * differs from what the diff renderer last wrote, so it is rewritten.
   */
  repaintInNewPalette(): void {
    this.messageCache = new Array(this.messages.length).fill(null);
    this.scheduleRender();
  }
  
  /**
   * Stop the application
   */
  stop(): void {
    this.setRestingState('ready');
    this.unsubscribePalette?.();
    this.unsubscribePalette = null;
    this.stopSpinner();
    if (this.notificationTimeout) clearTimeout(this.notificationTimeout);
    if (this.introInterval) clearInterval(this.introInterval);
    this.input.stop();
    this.screen.cleanup();
  }
  
  /**
   * Add a message. Autoscrolls only when the user is already at the
   * bottom — if they scrolled up to read something, new messages must
   * not yank the view away; the status bar shows a "↓ N new" badge
   * instead (cleared when they return to the bottom).
   */
  addMessage(message: Message): void {
    this.messages.push(message);
    this.messageCache.push(null); // slot za novu poruku
    if (this.scrollOffset === 0) {
      this.unseenWhileScrolled = 0;
    } else {
      this.unseenWhileScrolled++;
    }
    this.scheduleRender();
  }

  /**
   * Rewrite the welcome block, in place, when what it says has changed — the
   * startup questions answered, /grant, or the config (main.ts follows it
   * with configWatch.ts). The same content changes nothing, and a transcript
   * without one (Ctrl+L cleared it, or a loaded session replaced it) is left
   * alone.
   */
  updateWelcome(content: string): void {
    const index = this.messages.findIndex(m => m.role === 'welcome');
    if (index === -1 || this.messages[index].content === content) return;
    this.messages[index] = { ...this.messages[index], content };
    this.messageCache[index] = null;
    this.scheduleRender();
  }

  setMessages(messages: Message[]): void {
    this.setRestingState('ready');
    this.messages = messages;
    this.messageCache = new Array(messages.length).fill(null);
    this.scrollOffset = 0;
    this.unseenWhileScrolled = 0;
    this.scheduleRender();
  }

  clearMessages(): void {
    this.setRestingState('ready');
    this.messages = [];
    this.messageCache = [];
    this.scrollOffset = 0;
    this.unseenWhileScrolled = 0;
    this.scheduleRender();
  }
  
  /**
   * Get all messages (for API history)
   */
  getMessages(): Array<{ role: 'user' | 'assistant' | 'system'; content: string }> {
    return this.messages.filter(m => m.role !== 'welcome') as Array<{ role: 'user' | 'assistant' | 'system'; content: string }>;
  }
  
  /**
   * Get messages without system messages (for API)
   */
  getChatHistory(): Array<{ role: 'user' | 'assistant'; content: string }> {
    return this.messages
      .filter(m => m.role !== 'system' && m.role !== 'welcome')
      .map(m => ({ role: m.role as 'user' | 'assistant', content: m.content }));
  }
  
  /**
   * Start streaming
   */
  startStreaming(): void {
    this.setRestingState('ready');
    this.isStreaming = true;
    this.isLoading = false;
    this.streamingContent = '';
    this.startSpinner();
    this.scheduleRender();
  }
  
  /**
   * Add streaming chunk
   */
  addStreamChunk(chunk: string): void {
    this.streamingContent += chunk;
    this.scheduleRender();
  }
  
  /**
   * End streaming
   */
  endStreaming(result: 'ready' | 'error' = 'ready'): void {
    if (this.isStreaming) this.setRestingState(result);
    if (this.streamingContent) {
      this.messages.push({
        role: 'assistant',
        content: this.streamingContent,
      });
      this.messageCache.push(null);
    }
    this.streamingContent = '';
    this.isStreaming = false;
    this.stopSpinner();
    this.scheduleRender();
  }
  
  /**
   * Set loading state
   */
  setLoading(loading: boolean): void {
    this.isLoading = loading;
    if (loading) {
      this.setRestingState('ready');
      this.startSpinner();
    } else {
      this.stopSpinner();
    }
    this.scheduleRender();
  }
  
  submissionFailed(error: Error): void {
    this.setRestingState('error');
    this.notifyWarn(`Error: ${error.message}`, 3000);
    this.setLoading(false);
  }

  /**
   * Start spinner animation
   */
  private startSpinner(): void {
    if (this.spinnerInterval) return;
    this.spinnerInterval = setInterval(() => {
      this.spinnerFrame = (this.spinnerFrame + 1) % SPINNER_FRAMES.length;
      this.render();
    }, 100);
  }
  
  /**
   * Stop spinner animation
   */
  private stopSpinner(): void {
    if (this.spinnerInterval) {
      clearInterval(this.spinnerInterval);
      this.spinnerInterval = null;
    }
  }
  
  /**
   * Set agent running state
   */
  setAgentRunning(running: boolean, result: RestingState = 'ready'): void {
    const wasRunning = this.isAgentRunning;
    this.isAgentRunning = running;
    if (running) {
      this.setRestingState('ready');
      if (!wasRunning) this.agentStartedAt = Date.now();
      this.agentIteration = 0;
      this.agentMaxIterations = 0;
      this.agentActions = [];
      this.agentThinking = '';
      this.agentWaitingForAI = true;
      this.agentRunningChecks = false;
      this.agentChecks = [];
      this.agentPhaseStartedAt = Date.now();
      this.agentLog = [];
      this.isLoading = false; // Clear loading state when agent takes over
      this.startSpinner();
    } else {
      if (wasRunning) this.setRestingState(result);
      this.agentStartedAt = null;
      this.isLoading = false; // Ensure loading is cleared when agent finishes
      this.stopSpinner();
    }
    this.scheduleRender();
  }
  
  /**
   * Update agent progress
   */
  updateAgentProgress(iteration: number, action?: { type: string; target: string; result: string }): void {
    this.agentIteration = iteration;
    if (action) {
      this.agentActions.push(action);
    }
    this.scheduleRender();
  }

  /**
   * Record a finished tool call without touching the step count. Tool results
   * used to go through updateAgentProgress(0, …), which set the step to 0: a
   * second tool in the same reply then ran under "step 0/50" and an empty bar.
   */
  recordAgentAction(action: TimelineAction): void {
    this.agentActions.push(action);
    this.scheduleRender();
  }

  setAgentMaxIterations(max: number): void {
    this.agentMaxIterations = max;
  }

  /**
   * Set agent thinking text
   */
  setAgentThinking(text: string): void {
    this.agentThinking = text;
    this.scheduleRender();
  }

  setAgentWaitingForAI(waiting: boolean): void {
    // Only a wait that starts now resets the clock: onIteration says "waiting"
    // again for every retry and context warning of the same request.
    if (waiting && (!this.agentWaitingForAI || this.agentRunningChecks)) {
      this.agentPhaseStartedAt = Date.now();
    }
    this.agentWaitingForAI = waiting;
    this.agentRunningChecks = false;
    this.scheduleRender();
  }

  /** Auto-verify started its checks; they run until the next phase is set. */
  setAgentRunningChecks(): void {
    this.agentChecks = [];
    this.agentRunningChecks = true;
    this.agentWaitingForAI = false;
    this.agentPhaseStartedAt = Date.now();
    this.scheduleRender();
  }

  recordAgentChecks(checks: TimelineCheck[]): void {
    this.agentChecks = checks;
    this.setAgentWaitingForAI(true);
  }

  addAgentLog(entry: string): void {
    this.agentLog.push(entry);
    if (this.agentLog.length > 5) this.agentLog.shift();
    this.scheduleRender();
  }
  
  /**
   * Paste from system clipboard (Ctrl+V)
   */
  private pasteFromClipboard(): void {
    // Check for image in clipboard first
    if (this.options.onImagePaste) {
      const imageData = readImageFromClipboard();
      if (imageData) {
        this.notify('Image detected — sending to vision model...');
        this.options.onImagePaste(imageData).catch((err: Error) => {
          this.notify(`Image error: ${err.message}`);
        });
        return;
      }
    }

    try {
      const clipboardContent = clipboardy.readSync();

      if (clipboardContent && clipboardContent.trim()) {
        this.handlePaste(clipboardContent.trim());
      } else {
        this.notify('Clipboard is empty');
      }
    } catch (err) {
      const error = err as Error;
      this.notify(`Clipboard error: ${error.message || 'unknown'}`);
    }
  }
  
  /**
   * Handle paste detection - call this when large text is pasted
   */
  handlePaste(pasted: string): void {
    // Line breaks as the editor keeps them. A \r left in the input takes a
    // cell without drawing in it, so the letter that was there stays on screen.
    const text = pasted.replace(/\r\n?/g, '\n');
    // Only a block of lines gets the paste dialog (shouldShowPasteDialog)
    if (!shouldShowPasteDialog(text)) {
      // Small paste - just add to input directly
      this.editor.insert(text);
      this.updateAutocomplete();
      this.scheduleRender();
      return;
    }
    
    // Large paste - show info box
    this.pasteDialog = { open: true, info: buildPasteInfo(text) };
    this.scheduleRender();
  }
  
  /**
   * Handle paste info key events
   */
  private handlePasteInfoKey(event: KeyEvent): void {
    // Text pasted while the dialog is open belongs to the paste: the rest of
    // one whose end marker was late (Input hands over what it has), or more
    // of the same. Taken as keys, a remainder of "y", "n" or "s" would act
    // on the dialog, and anything else would be lost.
    if (event.isPaste) {
      const fullText = (this.pasteDialog.info?.fullText ?? '') + event.key.replace(/\r\n?/g, '\n');
      this.pasteDialog = { open: true, info: buildPasteInfo(fullText) };
      this.scheduleRender();
      return;
    }
    // Delegates to components/PasteDialog.ts — the pure handler returns the
    // next state plus an action; App performs the side effects itself
    // (editor insert / message submit / notification).
    const { state, action } = handlePasteDialogKey(this.pasteDialog, event);
    this.pasteDialog = state;
    switch (action.type) {
      case 'cancel':
        this.notify('Paste cancelled');
        this.scheduleRender();
        return;
      case 'add-to-input':
        if (action.text) {
          this.editor.insert(action.text);
          this.updateAutocomplete();
        }
        this.scheduleRender();
        return;
      case 'send-directly': {
        if (!action.text) return;
        this.scheduleRender();
        this.addMessage({ role: 'user', content: action.text });
        this.setLoading(true);
        this.options.onSubmit(action.text).catch(err => this.submissionFailed(err));
        return;
      }
      case 'none':
        return;
    }
  }
  
  /**
   * Show notification
   */
  notify(message: string, duration = 3000): void {
    this.notification = message;
    this.notificationIsWarn = false;
    this.scheduleRender();

    if (this.notificationTimeout) {
      clearTimeout(this.notificationTimeout);
    }

    this.notificationTimeout = setTimeout(() => {
      this.notification = '';
      this.notificationIsWarn = false;
      this.scheduleRender();
    }, duration);
  }

  /**
   * Show warning toast — replaces itself if called repeatedly.
   * Used for API errors / retries so they don't pollute the chat: painted
   * in palette.warningToast (brand amber without a theme). A refusal of
   * /settings passes `role` 'warning', the amber attention role (step
   * 3.5c3a review G-1); every call sets the role, so a later warning is
   * painted in its own.
   */
  notifyWarn(message: string, duration = 8000, role: 'warningToast' | 'warning' = 'warningToast'): void {
    this.notification = message;
    this.notificationIsWarn = true;
    this.notificationRole = role;
    this.scheduleRender();

    if (this.notificationTimeout) {
      clearTimeout(this.notificationTimeout);
    }

    this.notificationTimeout = setTimeout(() => {
      this.notification = '';
      this.notificationIsWarn = false;
      this.scheduleRender();
    }, duration);
  }
  
  /**
   * Show list selection (inline menu below status bar)
   */
  showList(title: string, items: string[], callback: (index: number) => void): void {
    // Convert string items to SelectItem format and use inline menu
    const selectItems: SelectItem[] = items.map((label, index) => ({
      key: String(index),
      label,
    }));
    
    this.menuKind = undefined;
    this.menuTitle = title;
    this.menuItems = selectItems;
    this.menuCurrentValue = '';
    this.menuIndex = 0;
    this.menuCallback = (item) => callback(parseInt(item.key, 10));
    this.menuOpen = true;
    this.scheduleRender();
  }
  
  /**
   * Show settings (inline, below status bar)
   */
  showSettings(rows: readonly SettingItem[]): void {
    // `rows` stay the panel's until it closes (step 3.5c3a, owner Q3): a provider changed meanwhile shows its rows the next time
    this.settingsState = { rows, selectedIndex: 0, editing: false, editValue: '' };
    this.settingsOpen = true;
    this.scheduleRender();
  }
  
  /**
   * Show confirmation dialog
   */
  showConfirm(options: ConfirmOptions): void {
    if (this.isLoading && !this.isStreaming && !this.isAgentRunning) this.setLoading(false);
    this.confirmOptions = options;
    this.confirmPage = 0;
    this.confirmSelection = 'no'; // Default to No for safety
    this.screen.invalidate();
    this.confirmOpen = true;
    this.questionShownAt = Date.now();
    this.scheduleRender();
  }

  /**
   * Take the confirmation down without answering it.
   *
   * For a question that was settled somewhere else — today that means a phone
   * answered it over Telegram. Neither callback fires: the decision has already
   * been made and taken, and running `onCancel` here would deny a tool the user
   * just approved.
   *
   * A no-op when nothing is open, so the caller can dismiss unconditionally
   * rather than racing to check first.
   */
  dismissConfirm(reason?: string): void {
    if (!this.confirmOpen) return;
    this.screen.invalidate();
    this.confirmOptions = null;
    this.confirmOpen = false;
    if (reason) this.notify(reason);
    this.scheduleRender();
  }

  /**
   * Show permission dialog (inline, below status bar)
   */
  showPermission(
    projectPath: string, 
    isProject: boolean, 
    callback: (level: 'none' | 'read' | 'write') => void
  ): void {
    this.permissionPath = projectPath;
    this.permissionIsProject = isProject;
    this.permissionIndex = 0;
    this.permissionCallback = callback;
    this.permissionOpen = true;
    this.questionShownAt = Date.now();
    this.scheduleRender();
  }
  
  /**
   * Show session picker (inline, below status bar)
   */
  showSessionPicker(
    sessions: Array<{ name: string; messageCount: number; createdAt: string }>,
    callback: (sessionName: string | null) => void,
    deleteCallback?: (sessionName: string) => void
  ): void {
    this.sessionPickerItems = sessions;
    this.sessionPickerIndex = 0;
    this.sessionPickerCallback = callback;
    this.sessionPickerDeleteCallback = deleteCallback || null;
    this.sessionPickerDeleteMode = false;
    // Repaint from scratch on the way IN as well as out. The overlay draws
    // below the managed area and scrolls the terminal, so anything already
    // stale underneath it stays visible for as long as the picker is up —
    // clearing only on close left the artifact on screen the whole time.
    this.screen.invalidate();
    this.sessionPickerOpen = true;
    this.questionShownAt = Date.now();
    this.scheduleRender();
  }
  
  /**
   * Show export screen
   */
  showExport(callback: (format: 'md' | 'json' | 'txt') => void): void {
    this.exportIndex = 0;
    this.exportCallback = callback;
    this.exportOpen = true;
    this.scheduleRender();
  }
  
  /**
   * Show logout picker
   */
  showLogoutPicker(
    providers: Array<{ id: string; name: string; isCurrent: boolean }>,
    callback: (providerId: string | 'all' | null) => void
  ): void {
    this.logoutProviders = providers;
    this.logoutIndex = 0;
    this.logoutCallback = callback;
    this.logoutOpen = true;
    this.scheduleRender();
  }
  
  /**
   * Start intro animation
   */
  startIntro(callback: () => void): void {
    this.showIntro = true;
    this.introPhase = 'init';
    this.introProgress = 0;
    this.introCallback = callback;
    
    // Phase 1: Initial noise (500ms)
    let noiseCount = 0;
    const noiseInterval = setInterval(() => {
      noiseCount++;
      this.introProgress = Math.random();
      this.scheduleRender();
      
      if (noiseCount >= 10) {
        clearInterval(noiseInterval);
        
        // Phase 2: Decryption animation (1500ms)
        this.introPhase = 'decrypt';
        // Drop the noise phase's random progress: the render this tick just
        // scheduled runs after this switch and would show it as decrypt time
        this.introProgress = 0;
        const startTime = Date.now();
        const duration = App.INTRO_DECRYPT_MS;
        
        this.introInterval = setInterval(() => {
          const elapsed = Date.now() - startTime;
          this.introProgress = Math.min(elapsed / duration, 1);
          this.scheduleRender();
          
          if (this.introProgress >= 1) {
            this.finishIntro();
          }
        }, 16); // ~60 FPS
      }
    }, 50);
    
    this.scheduleRender();
  }
  
  /**
   * Skip intro animation
   */
  private skipIntro(): void {
    this.finishIntro();
  }
  
  /**
   * Finish intro animation
   */
  private finishIntro(): void {
    if (this.introInterval) {
      clearInterval(this.introInterval);
      this.introInterval = null;
    }
    this.introPhase = 'done';
    this.showIntro = false;
    
    if (this.introCallback) {
      this.introCallback();
      this.introCallback = null;
    }
    
    this.scheduleRender();
  }
  
  /**
   * Show inline login dialog
   */
  showLogin(
    providers: Array<LoginProvider & { description?: string }>,
    callback: (result: { providerId: string; apiKey: string } | null) => void,
  ): void {
    this.loginProviders = providers;
    this.loginProviderIndex = 0;
    this.loginStep = 'provider';
    this.loginApiKey = '';
    this.loginError = '';
    this.loginCallback = callback;
    this.secretPrompt = '';
    this.textPlain = false;
    this.loginOpen = true;
    this.scheduleRender();
  }

  /**
   * Ask for one secret, masked, with no provider step.
   *
   * The login screen already takes a credential without echoing it, and a second
   * implementation of that is a second place to get masking wrong. This reuses
   * it and replaces only the heading: "Enter API Key for Z.AI" is the wrong
   * sentence for a Telegram bot token, and a prompt naming the wrong thing is
   * how someone pastes the wrong thing.
   */
  showSecret(prompt: string, callback: (secret: string | null) => void): void {
    this.loginProviders = [{ id: 'secret', name: prompt }];
    this.loginProviderIndex = 0;
    this.loginStep = 'apikey';
    this.loginApiKey = '';
    this.loginError = '';
    this.secretPrompt = prompt;
    this.textPlain = false;
    this.loginCallback = (result) => callback(result ? result.apiKey : null);
    this.loginOpen = true;
    this.scheduleRender();
  }

  /**
   * Ask for one plain line (an address, a model id), shown as typed and starting from `initial`. Enter gives the trimmed line ('' allowed), Esc gives null.
   * The same panel as showSecret, without the mask and the length check.
   */
  showText(prompt: string, initial: string, callback: (value: string | null) => void, field?: 'address' | 'model'): void {
    this.setupField = field;
    this.loginProviders = [{ id: 'text', name: prompt }];
    this.loginProviderIndex = 0;
    this.loginStep = 'apikey';
    this.loginApiKey = initial;
    this.loginError = '';
    this.secretPrompt = prompt;
    this.textPlain = true;
    this.loginCallback = (result) => callback(result ? result.apiKey : null);
    this.loginOpen = true;
    this.scheduleRender();
  }

  /**
   * Reinitialize screen (after external screen takeover)
   */
  reinitScreen(): void {
    this.screen.init();
    this.input.start();
    this.input.onKey((event) => this.handleKey(event));
    
    this.scheduleRender();
  }
  
  /**
   * Show inline menu (renders below status bar)
   */
  showSelect(
    title: string,
    items: SelectItem[],
    currentValue: string,
    callback: (item: SelectItem) => void,
    kind?: 'server' | 'model',
  ): void {
    this.menuKind = kind;
    this.menuTitle = title;
    this.menuItemsAll = items;
    this.menuItems = items;
    this.menuFilter = '';
    this.menuCurrentValue = currentValue;
    this.menuCallback = callback;
    this.menuOpen = true;

    // Find current value index
    const currentIndex = items.findIndex(item => item.key === currentValue);
    this.menuIndex = currentIndex >= 0 ? currentIndex : 0;

    this.scheduleRender();
  }

  /**
   * Recompute the visible menu list from the current filter string.
   * Matches across key/label/description, case-insensitive. Keeps the
   * current value highlighted if it survives the filter; otherwise
   * cursor returns to the top.
   */
  private applyMenuFilter(next: string): void {
    this.menuFilter = next;
    if (!next) {
      this.menuItems = this.menuItemsAll;
    } else {
      const f = next.toLowerCase();
      this.menuItems = this.menuItemsAll.filter((item) =>
        item.key.toLowerCase().includes(f) ||
        item.label.toLowerCase().includes(f) ||
        (item.description?.toLowerCase().includes(f) ?? false)
      );
    }
    const surviving = this.menuItems.findIndex((item) => item.key === this.menuCurrentValue);
    this.menuIndex = surviving >= 0 ? surviving : 0;
    this.scheduleRender();
  }
  
  /**
   * Handle keyboard input
   */
  private handleKey(event: KeyEvent): void {
    // Global shortcuts
    if (event.ctrl && (event.key === 'c' || event.key === 'd')) {
      this.stop();
      this.options.onExit();
      return;
    }
    
    this.handleChatKey(event);
  }
  
  private focusedPanel() {
    return activePanel({
      pasteInfoOpen: this.pasteDialog.open,
      permissionOpen: this.permissionOpen,
      sessionPickerOpen: this.sessionPickerOpen,
      confirmOpen: this.confirmOpen,
      statusOpen: this.statusOpen,
      helpOpen: this.helpOpen,
      settingsOpen: this.settingsOpen,
      exportOpen: this.exportOpen,
      logoutOpen: this.logoutOpen,
      loginOpen: this.loginOpen,
      menuOpen: this.menuOpen,
      showAutocomplete: this.autocomplete.open,
    });
  }

  /**
   * Handle chat screen keys
   */
  private handleChatKey(event: KeyEvent): void {
    const panel = this.focusedPanel();
    // A key that arrives as a question appears is not its answer, nor is one
    // that follows it without a pause: the wait starts again with every key.
    if ((panel === 'permission' || panel === 'sessionPicker' || panel === 'confirm')
      && Date.now() - this.questionShownAt < QUESTION_ARM_MS) {
      this.questionShownAt = Date.now();
      return;
    }
    if ((panel === 'permission' || panel === 'confirm') && event.key !== 'escape') {
      const { width, height } = this.screen.getSize();
      if (width < 40 || height < 10) return; // the resize notice hides the decision
    }
    switch (panel) {
      case 'pasteInfo':      this.handlePasteInfoKey(event); return;
      case 'permission':     this.handleInlinePermissionKey(event); return;
      case 'sessionPicker':  this.handleInlineSessionPickerKey(event); return;
      case 'confirm':        this.handleInlineConfirmKey(event); return;
      case 'status':         this.handleInlineStatusKey(event); return;
      case 'help':           this.handleInlineHelpKey(event); return;
      case 'settings':       this.handleInlineSettingsKey(event); return;
      case 'export':         this.handleExportKey(event); return;
      case 'logout':         this.handleLogoutKey(event); return;
      case 'login':          this.handleLoginKey(event); return;
      case 'menu':           this.handleMenuKey(event); return;
    }

    // If intro is playing, skip on any key.
    if (this.showIntro) {
      this.skipIntro();
      return;
    }

    // Escape to cancel streaming/loading/agent or close autocomplete
    if (event.key === 'escape') {
      if (this.mention.open) {
        this.mention = closeMentionPicker(this.mention);
        this.scheduleRender();
        return;
      }
      if (this.autocomplete.open) {
        this.autocomplete = closeCommandAutocomplete(this.autocomplete);
        this.scheduleRender();
        return;
      }
      // In multiline mode, Escape submits the buffered input
      if (this.isMultilineMode && !this.isLoading && !this.isStreaming) {
        if (this.editor.getValue().trim()) {
          this.submitInput();
          return;
        }
      }
      if (this.isAgentRunning && this.options.onStopAgent) {
        this.options.onStopAgent();
        return;
      }
      if (this.isStreaming) {
        this.endStreaming('ready');
      }
      return;
    }
    
    // Handle autocomplete navigation (`/command` picker)
    if (this.autocomplete.open) {
      const { state, action } = handleCommandAutocompleteKey(this.autocomplete, event);
      this.autocomplete = state;
      if (action.type === 'navigate') {
        this.scheduleRender();
        return;
      }
      if (action.type === 'select') {
        this.editor.setValue(commandToBuffer(action.command));
        this.autocomplete = closeCommandAutocomplete(this.autocomplete);
        this.scheduleRender();
        return;
      }
    }

    // Handle `@mention` autocomplete navigation
    if (this.mention.open) {
      const { state, action } = handleMentionPickerKey(this.mention, event);
      this.mention = state;
      if (action.type === 'navigate') {
        this.scheduleRender();
        return;
      }
      if (action.type === 'select') {
        // Replace `@query` with `@selectedPath` in the editor.
        this.applyMentionSelection(action.suggestion, action.atStart);
        this.mention = closeMentionPicker(this.mention);
        this.scheduleRender();
        return;
      }
    }
    
    // Ctrl+L to clear
    if (event.ctrl && event.key === 'l') {
      this.clearMessages();
      this.notify('Chat cleared');
      return;
    }
    
    // Ctrl+V to paste from clipboard
    if (event.ctrl && event.key === 'v') {
      this.pasteFromClipboard();
      return;
    }
    
    // Ctrl+A - go to beginning of line
    if (event.ctrl && event.key === 'a') {
      this.editor.setCursorPos(0);
      this.scheduleRender();
      return;
    }
    
    // Ctrl+E - go to end of line
    if (event.ctrl && event.key === 'e') {
      this.editor.setCursorPos(this.editor.getValue().length);
      this.scheduleRender();
      return;
    }
    
    // Ctrl+U - clear line
    if (event.ctrl && event.key === 'u') {
      this.editor.clear();
      this.autocomplete = closeCommandAutocomplete(this.autocomplete);
      this.scheduleRender();
      return;
    }
    
    // Ctrl+W - delete word backward
    if (event.ctrl && event.key === 'w') {
      this.editor.deleteWordBackward();
      this.updateAutocomplete();
      this.scheduleRender();
      return;
    }
    
    // Ctrl+K - delete to end of line
    if (event.ctrl && event.key === 'k') {
      this.editor.deleteToEnd();
      this.updateAutocomplete();
      this.scheduleRender();
      return;
    }
    
    // Page up/down for scrolling chat history
    if (event.key === 'pageup') {
      // Scroll up (show older messages)
      this.scrollOffset += 10;
      this.scheduleRender();
      return;
    }
    
    if (event.key === 'pagedown') {
      // Scroll down (show newer messages)
      this.scrollOffset = Math.max(0, this.scrollOffset - 10);
      if (this.scrollOffset === 0) this.unseenWhileScrolled = 0;
      this.scheduleRender();
      return;
    }
    
    // NOTE: ↑/↓ on an empty input deliberately fall through to the editor —
    // that's prompt-history recall (Input.ts), which the status bar has
    // always advertised but this handler used to shadow with a 3-line
    // scroll. Scrolling lives on PgUp/PgDn and the mouse wheel.

    // Mouse scroll
    if (event.key === 'scrollup') {
      this.scrollOffset += 3;
      this.scheduleRender();
      return;
    }
    
    if (event.key === 'scrolldown') {
      this.scrollOffset = Math.max(0, this.scrollOffset - 3);
      if (this.scrollOffset === 0) this.unseenWhileScrolled = 0;
      this.scheduleRender();
      return;
    }
    
    // Ignore other mouse events
    if (event.key === 'mouse') {
      return;
    }
    
    // While agent/loading/streaming: allow typing and Enter to interrupt+reply
    if (this.isAgentRunning || this.isLoading || this.isStreaming) {
      if (event.key === 'enter' && !this.autocomplete.open) {
        const text = this.editor.getValue().trim();
        if (text) {
          if (this.isStreaming) {
            this.endStreaming('ready');
            setTimeout(() => { this.submitInput(); }, 50);
          } else if (this.options.onStopAgent) {
            this.options.onStopAgent();
            setTimeout(() => { this.submitInput(); }, 100);
          }
        }
        return;
      }
      // Text that arrived in one read — typed fast, sent with its Enter, or
      // pasted — goes into the reply too, not only single keys. Dropped, a
      // "text" + Enter burst sent whatever was typed before it.
      if (event.isPaste && event.key.length > 1) {
        this.editor.insert(event.key.replace(/\r\n?/g, '\n'));
        this.scheduleRender();
        return;
      }
      // Allow regular typing while busy
      if (this.editor.handleKey(event)) {
        this.scheduleRender();
      }
      return;
    }

    // Enter to submit (only if not in autocomplete)
    if (event.key === 'enter' && !this.isLoading && !this.isStreaming && !this.autocomplete.open) {
      const rawValue = this.editor.getValue();

      // Backslash continuation: if line ends with \, add newline instead of submitting
      if (rawValue.endsWith('\\')) {
        this.editor.setValue(rawValue.slice(0, -1) + '\n');
        this.scheduleRender();
        return;
      }

      // Multiline mode: Enter adds newline, Ctrl+Enter submits
      if (this.isMultilineMode && !event.ctrl) {
        this.editor.insert('\n');
        this.scheduleRender();
        return;
      }

      this.submitInput();
      return;
    }
    
    // Handle paste detection
    if (event.isPaste && event.key.length > 1) {
      this.handlePaste(event.key);
      return;
    }
    
    // Handle editor keys
    if (this.editor.handleKey(event)) {
      // Update autocomplete based on input
      this.updateAutocomplete();
      this.scheduleRender();
    }
  }
  
  /**
   * Update autocomplete suggestions
   */
  private updateAutocomplete(): void {
    const value = this.editor.getValue();
    const cursorPos = this.editor.getCursorPos();

    // `/command` picker — only when the input starts with `/` and the
    // cursor is in the command-name segment (no space yet).
    const result = filterCommands(value, App.COMMANDS);
    if (result === null) {
      this.autocomplete = closeCommandAutocomplete(this.autocomplete);
    } else {
      this.autocomplete = setCommandAutocomplete(this.autocomplete, result.items, result.index);
    }

    // `@mention` picker — detect an in-progress mention at the cursor.
    // Independent of the `/` picker so the two never compete.
    const mention = detectMentionQuery(value, cursorPos);
    if (mention) {
      const root = this.options.getProjectRoot?.() ?? process.cwd();
      this.mention = openMentionPicker(
        this.mention,
        suggestMentions({ root, query: mention.query, limit: 10 }),
        mention.atStart,
        root,
      );
    } else {
      this.mention = closeMentionPicker(this.mention);
    }
  }

  /**
   * Replace the in-progress `@query` (from `mentionAtStart` to the
   * cursor) with the selected mention's path. Keeps the `@` prefix and
   * positions the cursor right after the inserted path so the user can
   * keep typing the rest of the message.
   */
  private applyMentionSelection(
    selected: import('../utils/mentions').MentionSuggestion,
    atStart: number,
  ): void {
    const value = this.editor.getValue();
    const cursor = this.editor.getCursorPos();
    if (atStart >= value.length) return;
    // Buffer math (including the `@`-sigil re-add) lives in the component —
    // see applyMentionToBuffer for why the sigil matters.
    const next = applyMentionToBuffer(value, cursor, atStart, selected);
    this.editor.setValue(next.value);
    this.editor.setCursorPos(next.cursor);
    // The picker may still have matches for the new prefix — refresh.
    this.updateAutocomplete();
  }
  
  /**
   * Handle inline status keys
   */
  private handleInlineStatusKey(event: KeyEvent): void {
    handleInlineStatusKey(event, {
      close: () => { this.statusOpen = false; },
      render: () => this.scheduleRender(),
    });
  }

  /**
   * Handle help screen keys
   */
  private handleInlineHelpKey(event: KeyEvent): void {
    handleInlineHelpKey(event, {
      scrollIndex: this.helpScrollIndex,
      setScrollIndex: (v) => { this.helpScrollIndex = v; },
      close: () => { this.helpOpen = false; },
      render: () => this.scheduleRender(),
    });
  }
  
  /**
   * Handle inline settings keys
   */
  private handleInlineSettingsKey(event: KeyEvent): void {
    const result = handleSettingsKey(event.key, event.ctrl, this.settingsState, event.isPaste === true);
    this.settingsState = result.newState;
    
    if (result.close) {
      this.settingsOpen = false;
    }
    
    if (result.notify) {
      this.notify(result.notify);
    }
    // a refusal (names a list row cannot take) is attention: the amber role, not the 208 toast of errors and retries (review G-1)
    if (result.warn) {
      this.notifyWarn(result.warn, undefined, 'warning');
    }

    this.scheduleRender();
  }

  /**
   * Handle export screen keys
   */
  private handleExportKey(event: KeyEvent): void {
    const state: ExportState = {
      exportOpen: this.exportOpen,
      exportIndex: this.exportIndex,
      exportCallback: this.exportCallback,
    };
    const syncState = () => {
      this.exportOpen = state.exportOpen;
      this.exportIndex = state.exportIndex;
      this.exportCallback = state.exportCallback;
      this.scheduleRender();
    };
    handleExportKeyComponent(event, state, {
      onClose: syncState,
      onRender: syncState,
      onExport: (format: 'md' | 'json' | 'txt') => {
        const callback = this.exportCallback;
        syncState();
        if (callback) {
          callback(format);
        }
      },
    });
  }
  
  /**
   * Handle logout picker keys
   */
  private handleLogoutKey(event: KeyEvent): void {
    const state: LogoutState = {
      logoutOpen: this.logoutOpen,
      logoutIndex: this.logoutIndex,
      logoutProviders: this.logoutProviders,
      logoutCallback: this.logoutCallback,
    };
    const syncState = () => {
      this.logoutOpen = state.logoutOpen;
      this.logoutIndex = state.logoutIndex;
      this.logoutCallback = state.logoutCallback;
    };
    handleLogoutKeyComponent(event, state, {
      onClose: () => {},
      onRender: () => { syncState(); this.scheduleRender(); },
      onSelect: () => {},
    });
    syncState();
  }
  
  /**
   * Handle login keys
   */
  private handleLoginKey(event: KeyEvent): void {
    handleLoginKey(event, {
      step: this.loginStep,
      providerIndex: this.loginProviderIndex,
      providers: this.loginProviders,
      apiKey: this.loginApiKey,
      secret: this.secretPrompt !== '',
      plain: this.textPlain,
      setStep: (v) => { this.loginStep = v; },
      setProviderIndex: (v) => { this.loginProviderIndex = v; },
      setApiKey: (v) => { this.loginApiKey = v; },
      setError: (msg) => { this.loginError = msg; },
      close: (result) => {
        const callback = this.loginCallback;
        this.loginOpen = false;
        this.loginCallback = null;
        if (callback) callback(result);
      },
      render: () => this.scheduleRender(),
    });
  }
  
  /**
   * Handle inline menu keys
   */
  private handleMenuKey(event: KeyEvent): void {
    handleMenuKey(event, {
      index: this.menuIndex,
      items: this.menuItems,
      setIndex: (v) => { this.menuIndex = v; },
      close: (_cb, selected) => {
        const callback = this.menuCallback;
        this.menuOpen = false;
        this.menuCallback = null;
        this.menuFilter = '';
        this.menuItemsAll = [];
        if (selected && callback) callback(selected);
      },
      render: () => this.scheduleRender(),
      filter: this.menuFilter,
      setFilter: (v) => this.applyMenuFilter(v),
    });
  }
  
  /**
   * Handle permission dialog keys
   */
  private handleInlinePermissionKey(event: KeyEvent): void {
    handleInlinePermissionKey(event, {
      index: this.permissionIndex,
      setIndex: (v) => { this.permissionIndex = v; },
      close: (level) => {
        const callback = this.permissionCallback;
        this.permissionOpen = false;
        this.permissionCallback = null;
        if (callback) callback(level);
      },
      render: () => this.scheduleRender(),
    });
  }
  
  private handleInlineSessionPickerKey(event: KeyEvent): void {
    handleInlineSessionPickerKey(event, {
      index: this.sessionPickerIndex,
      items: this.sessionPickerItems,
      deleteMode: this.sessionPickerDeleteMode,
      hasDeleteCallback: !!this.sessionPickerDeleteCallback,
      setIndex: (v) => { this.sessionPickerIndex = v; },
      setItems: (items) => { this.sessionPickerItems = items; },
      setDeleteMode: (v) => { this.sessionPickerDeleteMode = v; },
      close: (sessionName) => {
        const callback = this.sessionPickerCallback;
        // The picker drew below the managed area and scrolled the terminal, so
        // the shadow buffer no longer matches what is on screen.
        this.screen.invalidate();
        this.sessionPickerOpen = false;
        this.sessionPickerCallback = null;
        this.sessionPickerDeleteMode = false;
        if (callback) callback(sessionName);
      },
      onDelete: (name) => {
        if (this.sessionPickerDeleteCallback) this.sessionPickerDeleteCallback(name);
      },
      notify: (msg) => this.notify(msg),
      render: () => this.scheduleRender(),
    });
  }
  
  private handleInlineConfirmKey(event: KeyEvent): void {
    if (!this.confirmOptions) {
      this.confirmOpen = false;
      this.scheduleRender();
      return;
    }
    if (!event.isPaste && (event.key === 'up' || event.key === 'down')) {
      this.confirmPage = Math.max(0, this.confirmPage + (event.key === 'up' ? -1 : 1));
      this.scheduleRender();
      return;
    }
    handleInlineConfirmKey(event, {
      options: this.confirmOptions,
      selection: this.confirmSelection,
      setSelection: (v) => { this.confirmSelection = v; },
      close: (result) => {
        const options = this.confirmOptions!;
        this.screen.invalidate();
        this.confirmOptions = null;
        this.confirmOpen = false;
        if (result === 'yes') options.onConfirm();
        else if (result === 'extra') options.extraOption?.onSelect();
        else if (options.onCancel) options.onCancel();
      },
      render: () => this.scheduleRender(),
    });
  }

  /**
   * Submit the current input buffer (used by Enter and Escape-in-multiline)
   */
  private submitInput(): void {
    const value = this.editor.getValue().trim();
    if (!value) return;
    this.editor.addToHistory(value);
    this.editor.clear();
    this.autocomplete = closeCommandAutocomplete(this.autocomplete);
    if (value.startsWith('/')) {
      this.handleCommand(value);
    } else {
      this.addMessage({ role: 'user', content: value });
      this.setLoading(true);
      this.options.onSubmit(value).catch(err => this.submissionFailed(err));
    }
  }

  /**
   * Handle command
   */
  private handleCommand(input: string): void {
    const parsed = parseCommandInput(input);
    if (!parsed) return;
    const { command, args } = parsed;
    
    switch (command) {
      case 'help':
        this.helpOpen = true;
        this.helpScrollIndex = 0;
        this.scheduleRender();
        break;
        
      case 'status':
        this.statusOpen = true;
        this.scheduleRender();
        break;
        
      case 'clear':
        this.clearMessages();
        this.notify('Chat cleared');
        break;

      case 'multiline':
        this.isMultilineMode = !this.isMultilineMode;
        this.notify(this.isMultilineMode
          ? 'Multi-line mode ON — Enter adds line, Esc sends'
          : 'Multi-line mode OFF — Enter sends');
        break;
        
      case 'exit':
      case 'quit':
        this.stop();
        this.options.onExit();
        break;
        
      default:
        // Pass to external handler
        this.options.onCommand(command, args);
        break;
    }
  }
  
  /**
   * Render current screen
   */
  scheduleRender(): void {
    if (this.pendingRender) return;
    this.pendingRender = true;
    setImmediate(() => {
      this.pendingRender = false;
      this.render();
    });
  }

  render(): void {
    // Intro animation takes over the whole screen
    if (this.showIntro) {
      this.renderIntro();
      return;
    }

    this.renderChat();
  }
  
  /**
   * Render chat screen
   */
  private renderChat(): void {
    const { width, height } = this.screen.getSize();

    // Graceful degradation for very small terminals
    if (width < 40 || height < 10) {
      this.screen.clear();
      const msg = `Terminal too small (${width}x${height}) — resize to at least 40x10`;
      this.screen.writeLine(0, msg.slice(0, width), '');
      this.screen.render();
      return;
    }

    this.screen.clear();

    const panel = this.focusedPanel();
    const setup = panel === 'menu' && this.menuKind === 'server' ? 'server'
      : panel === 'login' && this.textPlain ? this.setupField : undefined;
    if (setup) {
      this.renderProviderSetup(setup, width, height);
      this.screen.render();
      return;
    }

    if (panel === 'menu' && this.menuKind === 'model') {
      this.renderModelPicker(width, height);
      this.screen.render();
      return;
    }

    if (this.shouldRenderAgentTimeline(width, height)) {
      this.renderAgentTimelineScreen(width, height);
      return;
    }
    
    // If menu or settings is open, reserve space for it at bottom
    const panelHeight = bottomPanelHeight({
      height,
      pasteInfoOpen: this.pasteDialog.open,
      pasteInfoPreviewLines: this.pasteDialog.info ? this.pasteDialog.info.preview.split('\n').length : 0,
      isAgentRunning: this.isAgentRunning,
      confirmOpen: this.confirmOpen && !!this.confirmOptions,
      permissionOpen: this.permissionOpen,
      sessionPickerOpen: this.sessionPickerOpen,
      sessionPickerItemCount: this.sessionPickerItems.length,
      confirmMessageCount: this.confirmOptions?.message.length ?? 0,
      statusOpen: this.statusOpen,
      helpOpen: this.helpOpen,
      exportOpen: this.exportOpen,
      logoutOpen: this.logoutOpen,
      logoutProviderCount: this.logoutProviders.length,
      loginOpen: this.loginOpen,
      loginStep: this.loginStep,
      loginProviderCount: this.loginProviders.length,
      loginNoteRows: this.loginOpen ? this.loginNoteRowCount(width) : 0,
      menuOpen: this.menuOpen,
      menuItemCount: this.menuItems.length,
      settingsOpen: this.settingsOpen,
      settingsCount: this.settingsState.rows.length,
      showAutocomplete: this.autocomplete.open,
      autocompleteItemCount: this.autocomplete.items.length,
      mentionPickerOpen: this.mention.open,
      mentionItemCount: this.mention.items.length,
    } satisfies LayoutSnapshot);
    // A question always keeps distinct rows for its badge, prompt and safety status.
    const layout = chatLayout(height, this.yourTurn || panel === 'autocomplete' ? Math.min(height - 3, panelHeight) : panelHeight);
    const headerHeight = width >= 60 && height >= 16 ? 2 : 0;
    const messagesStart = Math.min(layout.messagesEnd, headerHeight);
    const messagesEnd = layout.messagesEnd;
    const separatorLine = layout.separatorLine;
    const inputLine = layout.inputLine;
    const statusLine = layout.statusLine;

    if (headerHeight > 0) {
      this.renderPersistentHeader(width);
    }

    // Messages
    const messagesHeight = Math.max(1, messagesEnd - messagesStart + 1);
    const messagesToRender = this.getVisibleMessages(messagesHeight, width - 2);
    
    const state = this.botState();
    const welcome = this.messages.length === 1 && this.messages[0].role === 'welcome';
    // Art only uses leftover rows; never reduce the transcript window to fit it.
    const roomForArt = messagesHeight - messagesToRender.length >= BOT_ROWS + 1;
    let y = messagesStart;
    const scene = welcome && fitsScene(width, messagesHeight, this.screen.colorDepth, messagesToRender);
    if (scene) {
      this.screen.write(2, y, 'Welcome to Codeep', style.bold);
      this.screen.write(2, y + 1, 'What are we ', style.bold);
      this.screen.write(14, y + 1, 'building today?', palette.primary + style.bold);
      y += 3;
    } else if (welcome && roomForArt) {
      drawSignature(this.screen, width, y, LOGO_LINES, state, false);
      y += BOT_ROWS + 1;
    } else if (roomForArt && width >= 60) {
      drawBot(this.screen, 2, separatorLine - BOT_ROWS, state);
    }
    for (const line of messagesToRender) {
      if (y > messagesEnd) break;
      if (line.raw) {
        // Line contains pre-formatted ANSI codes (e.g., syntax highlighted code)
        this.screen.writeRaw(y, scene && line === messagesToRender[0] ? '  ' + line.text : line.text, line.style);
      } else {
        this.screen.writeLine(y, line.text, line.style);
      }
      y++;
    }
    
    // writeRaw clears whole rows, so paint the right column last.
    if (scene) drawWelcomeScene(this.screen, width - SCENE_WIDTH - 2, messagesStart, state);
    drawBotDivider(this.screen, separatorLine, state, this.yourTurn);
    
    // Input (don't render cursor when menu/settings is open)
    this.renderInput(inputLine, width, this.menuOpen || this.settingsOpen);
    
    
    
    // Status bar
    this.renderStatusBar(statusLine, width, true);
    
    // Inline menu renders BELOW status bar
    if (this.menuOpen && this.menuItems.length > 0) {
      this.renderInlineMenu(statusLine + 1, width);
    }
    
    // Inline settings renders BELOW status bar
    if (this.settingsOpen) {
      this.renderInlineSettings(statusLine + 1, width, height - statusLine - 1);
    }
    
    // Inline help renders BELOW status bar
    if (this.helpOpen) {
      this.renderInlineHelp(statusLine + 1, width, height - statusLine - 1);
    }

    // Inline status renders BELOW status bar
    if (this.statusOpen) {
      this.renderInlineStatus(statusLine + 1, width);
    }
    
    // Inline export renders BELOW status bar
    if (this.exportOpen) {
      this.renderInlineExport(statusLine + 1, width);
    }
    
    // Inline logout renders BELOW status bar
    if (this.logoutOpen) {
      this.renderInlineLogout(statusLine + 1, width);
    }
    
    // Inline login renders BELOW status bar
    if (this.loginOpen) {
      this.renderInlineLogin(statusLine + 1, width, height - statusLine - 1);
    }
    
    // Inline confirm renders BELOW status bar
    if (this.confirmOpen && this.confirmOptions) {
      this.renderInlineConfirm(statusLine + 1, width);
    }

    // Inline autocomplete renders BELOW status bar
    if (this.autocomplete.open && this.autocomplete.items.length > 0 && !this.menuOpen && !this.settingsOpen && !this.helpOpen && !this.confirmOpen && !this.permissionOpen && !this.sessionPickerOpen) {
      this.renderInlineAutocomplete(statusLine + 1, width);
    } else if (this.mention.open && this.mention.items.length > 0 && !this.menuOpen && !this.settingsOpen && !this.helpOpen && !this.confirmOpen && !this.permissionOpen && !this.sessionPickerOpen) {
      this.renderInlineMentionPicker(statusLine + 1, width);
    }
    
    // Inline permission renders BELOW status bar
    if (this.permissionOpen) {
      this.renderInlinePermission(statusLine + 1, width);
    }
    
    // Inline session picker renders BELOW status bar
    if (this.sessionPickerOpen && !this.permissionOpen) {
      this.renderInlineSessionPicker(statusLine + 1, width);
    }
    
    // An approval owns these rows while the agent is waiting.
    if (this.isAgentRunning && !this.permissionOpen && !this.confirmOpen && !this.pasteDialog.open) {
      this.renderInlineAgentProgress(statusLine + 1, width);
    }
    
    // Inline paste info renders BELOW status bar
    if (this.pasteDialog.open && this.pasteDialog.info) {
      this.renderInlinePasteInfo(statusLine + 1, width);
    }
    
    this.screen.render();
  }

  private setRestingState(state: RestingState): void {
    clearTimeout(this.successTimeout);
    this.successTimeout = undefined;
    this.restingState = state;
    if (state === 'success') {
      this.successTimeout = setTimeout(() => {
        this.setRestingState('ready');
        this.scheduleRender();
      }, 1800);
      this.successTimeout.unref();
    }
  }

  setAwaitingClarification(waiting: boolean): void {
    this.awaitingClarification = waiting;
    if (waiting) this.setLoading(false);
    this.scheduleRender();
  }

  private get yourTurn(): boolean {
    return this.confirmOpen || this.permissionOpen || this.pasteDialog.open || this.awaitingClarification;
  }

  private botState(): BotState {
    if (this.yourTurn) return 'ready';
    if (this.isAgentRunning) return this.agentWaitingForAI ? 'thinking' : 'coding';
    if (this.isStreaming) return this.streamingContent ? 'coding' : 'thinking';
    return this.isLoading ? 'thinking' : this.restingState;
  }

  private shouldRenderAgentTimeline(width: number, height: number): boolean {
    if (!this.isAgentRunning || width < 92 || height < 26) return false;
    return !(
      this.pasteDialog.open ||
      this.permissionOpen ||
      this.sessionPickerOpen ||
      this.confirmOpen ||
      this.statusOpen ||
      this.helpOpen ||
      this.settingsOpen ||
      this.exportOpen ||
      this.logoutOpen ||
      this.loginOpen ||
      this.menuOpen ||
      this.autocomplete.open ||
      this.mention.open
    );
  }

  private renderPersistentHeader(width: number): void {
    const status = this.options.getStatus();
    const project = status.projectPath.split('/').filter(Boolean).pop() || status.projectPath || 'no project';
    const session = status.sessionId ? status.sessionId.slice(0, 8) : 'new';
    const branch = status.branch || '';

    this.screen.writeLine(0, '');
    let x = 1;
    const writeSegment = (label: string, value: string, valueStyle = fg.white): boolean => {
      const separator = x > 1 ? ' │ ' : '';
      const required = separator.length + label.length + value.length;
      if (x + required >= width - 1) return false;
      if (separator) {
        this.screen.write(x, 0, separator, fg.gray);
        x += separator.length;
      }
      this.screen.write(x, 0, label, fg.gray);
      x += label.length;
      this.screen.write(x, 0, value, valueStyle);
      x += value.length;
      return true;
    };

    const wordmark = 'CODEEP';
    this.screen.write(x, 0, wordmark, PRIMARY_COLOR + style.bold);
    x += wordmark.length;
    writeSegment('', `v${status.version}`);
    if (width >= 86) writeSegment('session: ', session);
    writeSegment('model: ', truncateMiddle(status.model || 'none', 22));
    if (width >= 112) writeSegment('provider: ', truncateMiddle(status.provider, 14));
    if (width >= 128) writeSegment('project: ', truncateMiddle(project, 18));
    if (width >= 148 && branch) {
      // Budget the separator and label before truncating. Sizing the value off
      // `width - x` alone always overshoots writeSegment's fit guard, so a
      // branch long enough to need truncating used to render nothing at all.
      const branchBudget = width - x - ' │ '.length - 'branch: '.length - 2;
      if (branchBudget >= 10) {
        writeSegment('branch: ', truncateMiddle(branch, branchBudget), PRIMARY_COLOR);
      }
    }
    this.screen.horizontalLine(1, '─', palette.separator);
    this.screen.write(1, 1, compactMark());
  }

  private renderAgentTimelineScreen(width: number, height: number): void {
    this.screen.clear();
    this.renderPersistentHeader(width);

    const inputY = height - 4;
    const hintsY = height - 3;
    const footerDividerY = height - 2;
    const statusY = height - 1;
    const workspaceTop = 2;
    const workspaceBottom = inputY - 2;
    const railWidth = width >= 132 ? Math.min(44, Math.floor(width * 0.28)) : 0;
    const dividerX = railWidth > 0 ? width - railWidth : width;
    const leftWidth = railWidth > 0 ? dividerX - 1 : width;

    const timeline = buildAgentTimelineModel({
      actions: this.agentActions,
      thinking: this.agentThinking,
      waitingForAI: this.agentWaitingForAI,
      runningChecks: this.agentRunningChecks,
      checks: this.agentChecks,
      iteration: this.agentIteration,
      maxIterations: this.agentMaxIterations,
    });
    const task = this.currentAgentTask();

    this.screen.writeLine(workspaceTop, '');
    this.screen.write(1, workspaceTop, 'YOU', PRIMARY_COLOR + style.bold);
    this.screen.write(7, workspaceTop, 'Task:', PRIMARY_COLOR + style.bold);
    this.screen.write(
      13,
      workspaceTop,
      truncateMiddle(task, Math.max(8, leftWidth - 15)),
      style.bold,
    );
    this.screen.write(0, workspaceTop + 1, '─'.repeat(leftWidth), palette.separator);

    this.screen.writeLine(workspaceTop + 2, '');
    this.screen.write(1, workspaceTop + 2, 'AGENT', PRIMARY_COLOR + style.bold);
    const runLabel = this.agentRunningChecks ? 'Verifying the changes'
      : this.agentWaitingForAI ? 'Choosing the next step'
      : 'Executing a tool';
    this.screen.write(9, workspaceTop + 2, runLabel, style.bold);
    const stepLabel = this.agentMaxIterations > 0
      ? `step ${this.agentIteration}/${this.agentMaxIterations}`
      : `step ${this.agentIteration}`;
    if (stepLabel.length + 2 < leftWidth) {
      this.screen.write(leftWidth - stepLabel.length - 1, workspaceTop + 2, stepLabel, fg.gray);
    }

    const activity = this.agentActivityLine(timeline.activity);
    if (activity) {
      this.screen.write(1, workspaceTop + 3, '◆', palette.warning);
      this.screen.write(4, workspaceTop + 3, activity.head, style.bold);
      const x = 5 + activity.head.length;
      this.screen.write(x, workspaceTop + 3, truncateMiddle(safeText(activity.detail, 300), leftWidth - x - 2), palette.secondaryText);
    }

    let y = workspaceTop + 5;
    for (const stage of timeline.stages) {
      const marker = { done: '●', active: '◆', pending: '○', failed: '×', incomplete: '!' }[stage.status];
      const ink = this.timelineStatusStyle(stage.status);
      this.screen.write(1, y, marker, ink);
      this.screen.write(4, y, stage.id, ink + (stage.status === 'active' ? style.bold : ''));
      this.screen.write(13, y, truncateMiddle(stage.detail, leftWidth - 26),
        stage.status === 'pending' ? palette.hint : '');
      this.screen.write(leftWidth - stage.status.length - 1, y++, stage.status, ink);
    }

    y++;
    this.screen.write(1, y, 'ACTIVITY', PRIMARY_COLOR + style.bold);
    this.screen.write(11, y++, '─'.repeat(leftWidth - 13), palette.separator);
    if (!this.agentActions.length) {
      this.screen.write(4, y, 'Waiting for the first completed action', palette.hint);
    }
    // Fit whole entries from newest to oldest, then paint in execution order.
    let room = workspaceBottom - y + 1;
    let first = this.agentActions.length;
    while (first > 0) {
      const cost = this.agentActions[first - 1].change ? 3 : 1;
      if (cost > room) break;
      room -= cost;
      first--;
    }
    for (const action of this.agentActions.slice(first)) {
      const ok = action.result === 'success';
      const label = action.type === 'command' ? 'Run' : action.type.charAt(0).toUpperCase() + action.type.slice(1);
      const title = action.preview ? 'Preview ' + label : label;
      this.screen.write(1, y, ok ? '✓' : '✗', ok ? palette.success : fg.red);
      this.screen.write(4, y, title, style.bold);
      const x = Math.max(13, title.length + 5);
      this.screen.write(x, y++, truncateMiddle(safeText(action.target, 300), leftWidth - x - 2), palette.secondaryText);
      if (action.change) {
        this.screen.write(x, y++, '− ' + truncateMiddle(action.change.before, leftWidth - x - 4), palette.primary);
        this.screen.write(x, y++, '+ ' + truncateMiddle(action.change.after, leftWidth - x - 4), palette.success);
      }
    }

    if (railWidth > 0) {
      this.renderAgentContextRail(dividerX, workspaceTop, workspaceBottom, railWidth, timeline);
    }

    drawBotDivider(this.screen, inputY - 1, this.botState());
    this.renderInput(inputY, width, false);
    this.renderAgentKeyHints(hintsY, width);
    this.screen.horizontalLine(footerDividerY, '─', fg.gray);
    this.renderStatusBar(statusY, width, false);
    this.screen.render();
  }

  private renderAgentContextRail(
    dividerX: number,
    top: number,
    bottom: number,
    railWidth: number,
    timeline: ReturnType<typeof buildAgentTimelineModel>,
  ): void {
    for (let y = top; y <= bottom; y++) {
      this.screen.write(dividerX, y, '│', PRIMARY_COLOR);
    }

    const x = dividerX + 2;
    const contentWidth = Math.max(8, railWidth - 3);
    let y = top + 1;
    this.screen.write(x, y++, `CURRENT: ${timeline.currentStage}`, PRIMARY_COLOR + style.bold);
    y++;

    this.screen.write(x, y++, `FILES (${timeline.files.length})`, PRIMARY_COLOR + style.bold);
    if (timeline.files.length === 0) {
      this.screen.write(x, y++, 'No file changes yet', palette.hint);
    } else {
      for (const file of timeline.files.slice(-6)) {
        if (y > bottom - 7) break;
        const marker = file.type === 'delete' ? 'D' : file.type === 'write' ? 'A' : 'M';
        const color = file.result === 'error' ? fg.red : getActionColor(file.type);
        this.screen.write(x, y, marker, color + style.bold);
        this.screen.write(
          x + 2,
          y++,
          formatActionTarget(file.target, contentWidth - 2),
          file.result === 'error' ? fg.red : '',
        );
      }
    }

    y++;
    if (y <= bottom - 5) {
      this.screen.write(x, y++, 'CHECKS', PRIMARY_COLOR + style.bold);
      if (timeline.checks.length === 0) {
        const activeCheck = timeline.activity?.kind === 'checks' ? 'Running checks' : 'No checks recorded';
        this.screen.write(x, y++, activeCheck, timeline.currentStage === 'VERIFY' ? fg.yellow : palette.hint);
      } else {
        for (const check of timeline.checks.slice(-3)) {
          if (y > bottom - 3) break;
          const symbol = check.result === 'passed' ? '✓' : check.result === 'failed' ? '!' : '·';
          const color = check.result === 'passed' ? palette.success : check.result === 'failed' ? fg.red : palette.warning;
          this.screen.write(x, y, symbol, color + style.bold);
          this.screen.write(x + 2, y++, truncateMiddle(`${check.target}: ${check.result}`, contentWidth - 2), '');
        }
      }
    }

    const status = this.options.getStatus();
    const contextY = Math.max(y + 1, bottom - 3);
    if (contextY - y >= BOT_ROWS + 2) drawBot(this.screen, x, contextY - BOT_ROWS - 1, this.botState());
    if (contextY <= bottom) {
      this.screen.write(x, contextY, 'CONTEXT', PRIMARY_COLOR + style.bold);
      if (contextY + 1 <= bottom) {
        const project = status.projectPath.split('/').filter(Boolean).pop() || status.projectPath;
        this.screen.write(x, contextY + 1, truncateMiddle(project, contentWidth), '');
      }
      if (contextY + 2 <= bottom) {
        const branch = status.branch ? `branch ${status.branch}` : `${status.provider} · ${status.model}`;
        this.screen.write(x, contextY + 2, truncateMiddle(branch, contentWidth), palette.hint);
      }
    }
  }

  private renderAgentKeyHints(y: number, width: number): void {
    this.screen.writeLine(y, '');
    const left = 'Keys: Enter reply · / commands · Esc stop · ↑↓ history';
    const runStartedAt = this.agentStartedAt ?? Date.now();
    const right = `agent: working · ${formatElapsed(Date.now() - runStartedAt)}`;
    this.screen.write(1, y, truncateMiddle(left, Math.max(12, width - right.length - 4)), fg.gray);
    if (right.length + 2 < width) {
      this.screen.write(width - right.length - 1, y, right, fg.gray);
    }
  }

  private timelineStatusStyle(status: TimelineStageStatus): string {
    if (status === 'done') return palette.success;
    if (status === 'failed') return fg.red;
    if (status === 'active' || status === 'incomplete') return palette.warning;
    return fg.gray;
  }

  /**
   * The line under the active stage: the tool running now ("Listing:
   * plugins"), or what the run is waiting on and for how long. The label of a
   * finished tool never goes here — that is what used to show "Listing" for
   * the 16 minutes a model spent thinking after list_files had returned.
   */
  private agentActivityLine(
    activity: TimelineActivity | null,
  ): { head: string; detail: string } | null {
    if (!activity) return null;
    if (activity.kind === 'tool') {
      if (!activity.target) return null;
      return { head: `${getActionLabel(activity.type)}:`, detail: activity.target };
    }
    const waited = formatElapsed(Date.now() - (this.agentPhaseStartedAt ?? Date.now()));
    const head = activity.kind === 'checks' ? 'Running checks ·' : 'Waiting for the model ·';
    return { head, detail: waited };
  }

  private currentAgentTask(): string {
    for (let index = this.messages.length - 1; index >= 0; index--) {
      const message = this.messages[index];
      if (message.role !== 'user') continue;
      const task = message.content
        .replace(/^\[DRY RUN]\s*/i, '')
        .replace(/^\[AGENT]\s*/i, '')
        .trim();
      if (task) return task;
    }
    return 'Autonomous coding task';
  }
  
  /**
   * Render inline confirmation dialog below status bar
   */
  private renderInlineConfirm(startY: number, width: number): void {
    if (!this.confirmOptions) return;
    
    let y = startY;
    
    const available = this.screen.getSize().height - startY;
    const lines = this.confirmOptions.message.flatMap(line => wrapCells(showControlsInline(line), width));
    const compact = available < lines.length + 5;
    const body = compact ? lines.filter(line => line !== '') : lines;
    // Keep the decision and keys visible. Long details can be paged without
    // changing the selected answer; resizing clamps back onto a real page.
    const pageRows = Math.max(1, available - 3);
    const pages = Math.max(1, Math.ceil(body.length / pageRows));
    this.confirmPage = Math.min(this.confirmPage, pages - 1);
    if (!compact) this.screen.horizontalLine(y++, '─', PRIMARY_COLOR);
    const pageHint = pages > 1 ? ` · ↑↓ ${this.confirmPage + 1}/${pages}` : '';
    this.screen.writeLine(y++, truncateMiddle(showControlsInline(this.confirmOptions.title), width - stringWidth(pageHint)) + pageHint, PRIMARY_COLOR + style.bold);
    for (const line of body.slice(this.confirmPage * pageRows, (this.confirmPage + 1) * pageRows)) {
      this.screen.writeLine(y++, line, fg.white);
    }
    if (!compact) y++;
    const yesLabel = showControlsInline(this.confirmOptions.confirmLabel || 'Yes');
    const noLabel = showControlsInline(this.confirmOptions.cancelLabel || 'No');
    const extraLabel = showControlsInline(this.confirmOptions.extraOption?.label || '');

    const yesStyle   = this.confirmSelection === 'yes'   ? PRIMARY_COLOR + style.bold : fg.gray;
    const noStyle    = this.confirmSelection === 'no'    ? PRIMARY_COLOR + style.bold : fg.gray;
    const extraStyle = this.confirmSelection === 'extra' ? PRIMARY_COLOR + style.bold : fg.gray;

    const yesButton   = this.confirmSelection === 'yes'   ? `► ${yesLabel}` : `  ${yesLabel}`;
    const noButton    = this.confirmSelection === 'no'    ? `► ${noLabel}`  : `  ${noLabel}`;
    const extraButton = extraLabel
      ? (this.confirmSelection === 'extra' ? `► ${extraLabel}` : `  ${extraLabel}`)
      : null;

    const noX = 2 + stringWidth(yesButton) + 4;
    const extraX = noX + stringWidth(noButton) + 4;
    if ((extraButton ? extraX + stringWidth(extraButton) : noX + stringWidth(noButton)) > width) {
      const selected = this.confirmSelection === 'yes' ? yesButton : this.confirmSelection === 'extra' && extraButton ? extraButton : noButton;
      this.screen.write(2, y, truncateMiddle(selected, width - 2), PRIMARY_COLOR + style.bold);
    } else {
      this.screen.write(2, y, yesButton, yesStyle);
      this.screen.write(noX, y, noButton, noStyle);
      if (extraButton) this.screen.write(extraX, y, extraButton, extraStyle);
    }
    y++;

    // Footer
    const footer = confirmFooter(this.confirmOptions);
    this.screen.writeLine(y, footer.length <= width ? footer
      : this.confirmOptions.quickAnswer ? '←→ select · y/n quick · Enter · Esc'
      : '←→ select · Enter confirm · Esc cancel', fg.gray);
  }

  /**
   * Render input line
   */
  private renderInput(y: number, width: number, hideCursor = false): void {
    const inputValue = this.editor.getValue();
    const cursorPos = this.editor.getCursorPos();
    
    // While a picker is open the input line points at it, in palette.attention:
    // Brand amber, or on an Omarchy theme its yellow made readable as text.

    if (this.pasteDialog.open || this.permissionOpen || (this.confirmOpen && !this.sessionPickerOpen)) {
      const prompt = this.pasteDialog.open ? 'Enter: add paste · S: send · Esc: cancel'
        : this.permissionOpen ? `Choose access: ${showControlsInline(this.permissionPath)}`
        : `Review: ${showControlsInline(this.confirmOptions?.target || this.confirmOptions?.title || '')}`;
      this.screen.write(0, y, truncateMiddle(prompt, width), palette.attention);
      this.screen.showCursor(false);
      return;
    }

    // Session picker open - show different prompt
    if (this.sessionPickerOpen) {
      this.screen.write(0, y, '> ', fg.gray);
      this.screen.write(2, y, 'Select a session below or press N for new...', palette.attention);
      this.screen.showCursor(false);
      return;
    }

    // Menu open (provider, model, lang, etc.)
    if (this.menuOpen) {
      this.screen.write(0, y, '> ', fg.gray);
      const hint = this.menuItemsAll.length > 10
        ? 'Type to filter, ↑↓ to navigate, Enter to pick…'
        : 'Select an option below…';
      this.screen.write(2, y, hint, palette.attention);
      this.screen.showCursor(false);
      return;
    }
    
    // Export open
    if (this.exportOpen) {
      this.screen.write(0, y, '> ', fg.gray);
      this.screen.write(2, y, 'Select export format below...', palette.attention);
      this.screen.showCursor(false);
      return;
    }
    
    // Logout open
    if (this.logoutOpen) {
      this.screen.write(0, y, '> ', fg.gray);
      this.screen.write(2, y, 'Select provider to logout...', palette.attention);
      this.screen.showCursor(false);
      return;
    }
    
    // Login open
    if (this.loginOpen) {
      this.screen.write(0, y, '> ', fg.gray);
      const msg = this.textPlain ? 'Enter a value below...' : this.loginStep === 'provider'
        ? 'Select a provider below...' 
        : 'Enter your API key below...';
      this.screen.write(2, y, msg, palette.attention);
      this.screen.showCursor(false);
      return;
    }
    
    // Keep the composer available while the agent works so the user can steer
    // the run without losing context or waiting for the current tool to finish.
    if (this.isAgentRunning) {
      const promptSymbol = '❯ ';
      const maxInputWidth = Math.max(1, width - promptSymbol.length - 1);
      if (inputValue) {
        const displayInput = inputValue.length <= maxInputWidth ? inputValue : '…' + inputValue.slice(-(maxInputWidth - 1));
        this.screen.write(0, y, promptSymbol, PRIMARY_COLOR);
        this.screen.write(promptSymbol.length, y, displayInput + ' ');
        const cursorX = promptSymbol.length + Math.min(cursorPos, maxInputWidth);
        if (!hideCursor) {
          this.screen.setCursor(cursorX, y);
          this.screen.showCursor(true);
        }
      } else {
        this.screen.write(0, y, promptSymbol, PRIMARY_COLOR + style.bold);
        this.screen.write(promptSymbol.length, y, 'Reply to agent…', fg.gray);
        if (!hideCursor) {
          this.screen.setCursor(promptSymbol.length, y);
          this.screen.showCursor(true);
        }
      }
      return;
    }

    // Loading/streaming state — show typed input if any, else spinner
    if (this.isLoading || this.isStreaming) {
      if (inputValue) {
        const promptSymbol = '❯ ';
        const maxInputWidth = width - promptSymbol.length - 1;
        const displayInput = inputValue.length <= maxInputWidth ? inputValue : '…' + inputValue.slice(-(maxInputWidth - 1));
        this.screen.write(0, y, promptSymbol, PRIMARY_COLOR);
        this.screen.write(promptSymbol.length, y, displayInput + ' ');
        const cursorX = promptSymbol.length + Math.min(cursorPos, maxInputWidth);
        if (!hideCursor) {
          this.screen.setCursor(cursorX, y);
          this.screen.showCursor(true);
        }
      } else {
        const spinner = SPINNER_FRAMES[this.spinnerFrame];
        const message = this.isStreaming && this.streamingContent ? 'Writing...' : 'Thinking...';
        this.screen.write(0, y, `${spinner} ${message} (type to interrupt)`, palette.warning);
        this.screen.showCursor(false);
      }
      return;
    }
    
    // Build prompt prefix
    const display = computeInputDisplay({
      value: inputValue,
      cursorPos,
      width,
      isMultilineMode: this.isMultilineMode,
    });

    // Show placeholder when input is empty
    if (display.isEmpty) {
      this.screen.write(0, y, display.promptSymbol, PRIMARY_COLOR);
      this.screen.write(display.promptSymbol.length, y, this.awaitingClarification ? 'Answer above or type "proceed"' : display.placeholder, this.awaitingClarification ? palette.attention : fg.gray);

      if (!hideCursor) {
        this.screen.setCursor(display.promptSymbol.length, y);
        this.screen.showCursor(true);
      } else {
        this.screen.showCursor(false);
      }
      return;
    }

    // Prompt symbol in primary color, input text in white
    this.screen.write(0, y, display.promptSymbol, PRIMARY_COLOR);
    this.screen.write(display.promptSymbol.length, y, display.displayValue, fg.white);
    
    // Hide cursor when menu/settings is open
    if (hideCursor) {
      this.screen.showCursor(false);
    } else {
      this.screen.setCursor(Math.min(display.cursorX, width - 1), y);
      this.screen.showCursor(true);
    }
  }
  
  private renderModelPicker(width: number, height: number): void {
    const screen = this.screen;
    const x = Math.max(2, Math.floor((width - 96) / 2));
    const room = width - 2 * x;
    const count = Math.min(12, height - 7, this.menuItems.length);
    const top = Math.max(0, Math.floor((height - Math.min(12, this.menuItemsAll.length) - 7) / 2));
    const first = Math.max(0, Math.min(this.menuIndex - Math.floor(count / 2), this.menuItems.length - count));
    const counter = `${this.menuItems.length ? this.menuIndex + 1 : 0} / ${this.menuItems.length}`;
    screen.showCursor(false);
    screen.write(x, top, 'CODEEP', PRIMARY_COLOR + style.bold);
    screen.write(x + 9, top, truncateMiddle(safeText(this.menuTitle), room - counter.length - 11), style.bold);
    screen.write(x + room - counter.length, top, counter, palette.hint);
    const query = this.menuFilter;
    screen.write(x, top + 2, query ? '❯ ' + editFieldTail(safeText(query, query.length), room - 3) + '█' : '❯ Filter by name or description', query ? style.bold : palette.hint);
    screen.write(x, top + 3, '─'.repeat(room), palette.separator);
    const column = Math.floor(room * 0.53);
    if (!count) screen.write(x, top + 4, 'No matches. Esc clears the filter.', palette.warning);
    this.menuItems.slice(first, first + count).forEach((item, i) => {
      const y = top + 4 + i;
      const selected = first + i === this.menuIndex;
      const current = item.key === this.menuCurrentValue;
      const label = safeText(item.label, item.label.length);
      const detail = room >= 68 && item.description && stringWidth(label) <= column - 4;
      if (selected) screen.write(x, y, '❯', PRIMARY_COLOR);
      screen.write(x + 2, y, truncateMiddle(label, detail ? column - 4 : room - 11), selected ? PRIMARY_COLOR + style.bold : '');
      if (detail) screen.write(x + column, y, cutToCells(safeText(item.description ?? '', room), room - column - 9), palette.secondaryText);
      if (current) screen.write(x + room - 7, y, 'Current', palette.success);
    });
    const footer = top + 5 + Math.max(1, count);
    screen.write(x, footer, '─'.repeat(room), palette.separator);
    screen.write(x, footer + 1, '↑↓ Move   Enter Select   Esc ' + (query ? 'Clear' : 'Close'), palette.hint);
  }

  /** The three public fields only. Review and masked login keep their own panels. */
  private renderProviderSetup(step: 'server' | 'address' | 'model', width: number, height: number): void {
    const screen = this.screen;
    const roomy = height >= 17;
    const left = Math.max(2, Math.floor((width - 84) / 2));
    const room = width - 2 * left;
    const top = roomy ? Math.floor((height - 15) / 2) : 0;
    const index = step === 'server' ? 0 : step === 'address' ? 1 : 2;
    screen.showCursor(false);
    screen.write(left, top, 'CODEEP', PRIMARY_COLOR + style.bold);
    screen.write(left + 9, top, 'Provider setup', style.bold);
    screen.write(left + room - 5, top, (index + 1) + ' / 3', palette.hint);
    let y = top + 1;
    if (roomy) {
      y++;
      ['Server', 'Address', 'Model'].forEach((label, i) => {
        screen.write(left + i * 12, y, (i === index ? '◆ ' : i < index ? '● ' : '○ ') + label,
          i === index ? PRIMARY_COLOR + style.bold : i < index ? palette.success : palette.hint);
      });
      y += 2;
    }
    const title = ['Choose a server', 'Enter the API base URL', 'Set a default model'][index];
    screen.write(left, y++, title, style.bold);
    const withBot = roomy && room >= 68;
    if (withBot) drawBot(screen, left + room - 12, top + 2, 'ready');
    if (step === 'server') {
      const filter = safeText(this.menuFilter, this.menuFilter.length);
      screen.write(left, y++, filter ? 'Filter: ' + editFieldTail(filter, room - (withBot ? 23 : 9)) + '█' : 'Type to filter', palette.hint);
      if (roomy) y++;
      if (!this.menuItems.length) screen.write(left, y, 'No matches. Esc clears the filter.', palette.warning);
      this.menuItems.forEach((item, i) => {
        const selected = this.menuIndex === i;
        screen.write(left, y++, (selected ? '❯ ' : '  ') + item.label, selected ? PRIMARY_COLOR + style.bold : '');
        if (roomy) screen.write(left + 2, y++, truncateMiddle(item.description ?? '', room - 2), palette.secondaryText);
      });
    } else {
      const address = step === 'address';
      screen.write(left, y++, address ? 'Most base URLs end in /v1.' : 'Enter a model ID or leave blank.', palette.secondaryText);
      if (roomy) y += 2;
      const value = safeText(this.loginApiKey, this.loginApiKey.length);
      screen.write(left, y++, '❯ ' + editFieldTail(value, room - 3) + '█', style.bold);
      screen.write(left, y++, '─'.repeat(room), palette.separator);
      screen.write(left, y++, address ? 'No API keys here. Use /login.' : 'Change it later with /model.', palette.path);
      if (this.loginError) screen.write(left, y, truncateMiddle(this.loginError, room), palette.warning);
    }
    const bottom = roomy ? top + 14 : height - 1;
    screen.write(left, bottom - 1, '─'.repeat(room), palette.separator);
    const hints = step === 'server' ? '↑↓ Move   Enter Select   Esc ' + (this.menuFilter ? 'Clear' : 'Cancel')
      : 'Ctrl+V Paste  Enter ' + (step === 'model' ? 'Review' : 'Next') + '  Esc Cancel';
    screen.write(left, bottom, hints, palette.hint);
  }

  /**
   * Render inline menu below status bar
   */
  private renderInlineMenu(startY: number, width: number): void {
    const items = this.menuItems;
    const maxVisible = Math.min(Math.max(items.length, 1), 10);

    // Calculate visible range with scroll
    let visibleStart = 0;
    if (items.length > maxVisible) {
      visibleStart = Math.max(0, Math.min(this.menuIndex - Math.floor(maxVisible / 2), items.length - maxVisible));
    }
    const visibleItems = items.slice(visibleStart, visibleStart + maxVisible);

    let y = startY;

    // Separator line
    this.screen.horizontalLine(y++, '─', PRIMARY_COLOR);

    // Title
    this.screen.writeLine(y++, this.menuTitle, PRIMARY_COLOR + style.bold);

    // Filter line — only rendered while filtering, so the menu looks
    // identical to the pre-filter UI by default.
    if (this.menuFilter) {
      const matchInfo = items.length === 0
        ? ' (no matches)'
        : ` (${items.length}/${this.menuItemsAll.length})`;
      this.screen.writeLine(y++, `Filter: ${this.menuFilter}█${matchInfo}`, palette.path);
    }

    if (items.length === 0) {
      this.screen.writeLine(y++, '  No items match. Backspace to edit, Esc to clear.', fg.gray);
    }

    // Items
    for (let i = 0; i < visibleItems.length; i++) {
      const item = visibleItems[i];
      const actualIndex = visibleStart + i;
      const isSelected = actualIndex === this.menuIndex;
      const isCurrent = item.key === this.menuCurrentValue;

      const prefix = isSelected ? '► ' : '  ';
      const suffix = isCurrent ? ' ✓' : '';

      let itemStyle = fg.white;
      if (isSelected) {
        itemStyle = PRIMARY_COLOR + style.bold;
      } else if (isCurrent) {
        itemStyle = palette.success;
      }

      this.screen.writeLine(y++, prefix + item.label + suffix, itemStyle);
    }

    // Footer with navigation hints
    const scrollInfo = items.length > maxVisible ? ` (${visibleStart + 1}-${visibleStart + visibleItems.length}/${items.length})` : '';
    const escHint = this.menuFilter ? 'Esc clear · Esc Esc cancel' : 'Esc cancel';
    this.screen.writeLine(y, `↑↓ navigate • Enter select • type to filter • ${escHint}${scrollInfo}`, fg.gray);
  }
  
  /**
   * Render inline settings below status bar
   */
  private renderInlineSettings(startY: number, width: number, availableHeight: number): void {
    const rows = this.settingsState.rows;
    const len = rows.length;
    const maxVisible = Math.max(0, Math.min(len, availableHeight - 3));
    // handleSettingsKey keeps the index inside the rows; kept inside them here too, so a list shorter than the index never draws or throws past its end
    const selected = Math.max(0, Math.min(len - 1, this.settingsState.selectedIndex));
    // Two rows below the selected one stay in view, and the window never starts past the last full window (step 3.5c3a A7): a list that fits is never
    // scrolled, and at the end of a long one the window is full. A window of fewer than three rows keeps fewer below it, so the selected row is always in it
    // (step 3.5c4b B5, review E-1: given 4 or 5 lines, a window of 1 or 2 rows, the panel drew the window below the selected row. renderChat gives it at
    // least 9 today, since it draws nothing on a terminal of fewer than 10 lines, so this keeps the panel right for any height it is given).
    const lookahead = Math.min(SETTINGS_LOOKAHEAD, Math.max(0, maxVisible - 1));
    const scrollOffset = Math.max(0, Math.min(selected - maxVisible + 1 + lookahead, len - maxVisible));
    
    let y = startY;
    
    this.screen.horizontalLine(y++, '─', palette.separator);
    this.screen.writeLine(y, 'Settings', PRIMARY_COLOR + style.bold);
    if (len) {
      const counter = `${selected + 1} / ${len}`;
      this.screen.write(width - counter.length - 2, y, counter, palette.hint);
      if (this.settingsState.editing) this.screen.write(11, y, 'Editing', palette.path);
      else if (width >= 72) this.screen.write(11, y, cutToCells(rows[selected].label, width - 25), style.bold);
    }
    y++;
    
    // Settings items
    let drawn = 0;
    for (let i = 0; i < maxVisible && (i + scrollOffset) < len; i++) {
      const settingIdx = i + scrollOffset;
      const setting = rows[settingIdx];
      const isSelected = settingIdx === selected;
      
      const prefix = isSelected ? '► ' : '  ';
      // where the value starts, in cells: the pointer, the label and ': '
      const valueX = 6 + stringWidth(setting.label);
      const editingThis = this.settingsState.editing && isSelected;
      // Hint for selected item: what its keys do (step 3.5c3a A7; a text row has nothing to toggle)
      const hint = setting.type === 'number' ? '(←/→ adjust)'
        : setting.type === 'select' ? '(←/→ toggle)'
          : setting.type === 'list' ? '(Enter edit, empty clears)'
            : '(Enter edit)';
      let showHint = isSelected && !editingThis;

      // Format value
      let valueStr: string;
      if (editingThis) {
        // the end of the field, where typing and Backspace act, stays in view; one cell is the block (review C-3)
        valueStr = editFieldTail(this.settingsState.editValue, width - valueX - 1) + '█';
      } else {
        // the option's label, the label of a row that is not set ("Default (not sent)", step 3.6b): drawn as they are. The configuration's own text (a list,
        // text or number row, a select value that is no option; terminal-safe, Settings.ts) is cut to the room it has on the line with "..." (step 3.5c4b
        // B6): beside the hint when one character and "..." still fit there (HINT_MIN_VALUE), else the hint is left out and the value takes the line.
        const shown = shownSettingValue(setting);
        const room = Math.max(0, width - valueX);
        if (!shown.stored) {
          valueStr = shown.text;
        } else if (showHint && stringWidth(shown.text) + HINT_GAP + stringWidth(hint) > room) {
          const besideHint = room - HINT_GAP - stringWidth(hint);
          if (besideHint >= HINT_MIN_VALUE) {
            valueStr = cutToCells(shown.text, besideHint);
          } else {
            valueStr = cutToCells(shown.text, room);
            showHint = false;
          }
        } else {
          valueStr = cutToCells(shown.text, room);
        }
      }

      const labelStyle = isSelected ? PRIMARY_COLOR + style.bold : '';
      // Teal reads the same for "being edited" (path) and "set" (success) in the default palette, so
      // editing is also underlined: it must not depend on the colour alone.
      const valueStyle = editingThis ? palette.path + style.underline : palette.success;

      this.screen.write(2, y, prefix, isSelected ? PRIMARY_COLOR : '');
      this.screen.write(4, y, setting.label + ': ', labelStyle);
      this.screen.write(valueX, y, valueStr, valueStyle);

      if (showHint) {
        // counted in cells (step 3.5c4b B6): a wide character in the value takes two
        const hintX = valueX + stringWidth(valueStr) + HINT_GAP;
        this.screen.write(hintX, y, hint, fg.gray);
      }
      
      y++;
      drawn++;
    }

    // Footer: the rows drawn, of how many (step 3.5c3a A7: it said (21-33/31) at the end of the list)
    const scrollInfo = len > maxVisible ? ` (${scrollOffset + 1}-${scrollOffset + drawn}/${len})` : '';
    const keys = this.settingsState.editing ? 'Enter save • Esc cancel'
      : width < 60 ? '↑↓ move • Esc close' : '↑↓ navigate • ←/→ adjust • Esc close';
    this.screen.writeLine(y, keys + scrollInfo, palette.hint);
  }
  
  /**
   * Render inline help below status bar
   */
  private renderInlineStatus(startY: number, width: number): void {
    const status = this.options.getStatus();
    let y = startY;

    // Separator line
    this.screen.horizontalLine(y++, '─', PRIMARY_COLOR);

    // Title
    this.screen.writeLine(y++, 'Status', PRIMARY_COLOR + style.bold);

    const items = [
      { label: 'Version', value: 'v' + status.version, color: fg.white },
      { label: 'Provider', value: status.provider, color: fg.white },
      { label: 'Model', value: status.model, color: fg.white },
      { label: 'Agent Mode', value: status.agentMode.toUpperCase(), color: status.agentMode === 'on' ? palette.success : status.agentMode === 'manual' ? fg.yellow : fg.gray },
      { label: 'Project', value: status.projectPath, color: fg.white },
      { label: 'Write Access', value: status.hasWriteAccess ? 'Yes' : 'No', color: status.hasWriteAccess ? palette.success : fg.red },
      { label: 'Session', value: status.sessionId || 'New', color: fg.white },
      { label: 'Messages', value: status.messageCount.toString(), color: fg.white },
      { label: 'Platform', value: process.platform, color: fg.white },
      { label: 'Node', value: process.version, color: fg.white },
      { label: 'Terminal', value: width + 'x' + this.screen.getSize().height, color: fg.white },
    ];

    const labelWidth = Math.max(...items.map(i => i.label.length)) + 2;
    for (const item of items) {
      this.screen.write(2, y, item.label + ':', fg.gray);
      this.screen.write(2 + labelWidth, y, item.value, item.color);
      y++;
    }

    y++;
    this.screen.writeLine(y, 'Esc close', fg.gray);
  }

  private renderInlineHelp(startY: number, width: number, availableHeight: number): void {
    // Build all help items
    const allItems: Array<{ text: string; isHeader: boolean }> = [];
    
    for (const category of helpCategories) {
      allItems.push({ text: category.title, isHeader: true });
      for (const item of category.items) {
        allItems.push({ text: `  ${item.key.padEnd(22)} ${item.description}`, isHeader: false });
      }
    }
    
    // Add keyboard shortcuts
    allItems.push({ text: 'Keyboard Shortcuts', isHeader: true });
    for (const shortcut of keyboardShortcuts) {
      allItems.push({ text: `  ${shortcut.key.padEnd(22)} ${shortcut.description}`, isHeader: false });
    }
    
    const maxVisible = availableHeight - 3;
    const visibleItems = allItems.slice(this.helpScrollIndex, this.helpScrollIndex + maxVisible);
    
    let y = startY;
    
    // Separator line
    this.screen.horizontalLine(y++, '─', PRIMARY_COLOR);
    
    // Title
    this.screen.writeLine(y++, 'Help - Commands & Shortcuts', PRIMARY_COLOR + style.bold);
    
    // Help items
    for (const item of visibleItems) {
      if (item.isHeader) {
        this.screen.writeLine(y, item.text, fg.yellow + style.bold);
      } else {
        // Highlight command part
        const match = item.text.match(/^(\s*)(\S+)(\s+)(.*)$/);
        if (match) {
          const [, indent, cmd, space, desc] = match;
          this.screen.write(0, y, indent, '');
          this.screen.write(indent.length, y, cmd, palette.success);
          this.screen.write(indent.length + cmd.length, y, space + desc, fg.white);
        } else {
          this.screen.writeLine(y, item.text, fg.white);
        }
      }
      y++;
    }
    
    // Footer
    const scrollInfo = allItems.length > maxVisible ? ` (${this.helpScrollIndex + 1}-${Math.min(this.helpScrollIndex + maxVisible, allItems.length)}/${allItems.length})` : '';
    this.screen.writeLine(y++, `↑↓ scroll • PgUp/PgDn fast scroll • Esc close${scrollInfo}`, fg.gray);
    this.screen.writeLine(y, 'Full guides → codeep.dev/docs    ·    /docs <command>  (e.g. /docs personality)', palette.path);
  }
  
  /**
   * Render inline autocomplete below status bar
   */
  private renderInlineAutocomplete(startY: number, width: number): void {
    renderCommandAutocomplete(this.screen, this.autocomplete, startY, COMMAND_DESCRIPTIONS);
  }

  /**
   * Render inline `@mention` file picker below the status bar.
   *
   * Mirrors the layout of `renderInlineAutocomplete` (separator → title →
   * items → footer) but shows file paths with their parent directory as
   * the description, and a `@` prefix instead of `/`.
   */
  private renderInlineMentionPicker(startY: number, width: number): void {
    renderMentionPicker(this.screen, this.mention, startY);
  }

  /**
   * Render inline permission dialog
   */
  private renderInlinePermission(startY: number, width: number): void {
    const options = [
      { level: 'read', label: 'Read Only', desc: 'AI can read files, no modifications' },
      { level: 'write', label: 'Read & Write', desc: 'AI can read and modify files (Agent mode)' },
      { level: 'none', label: 'No Access', desc: 'Chat without project context' },
    ];
    
    let y = startY;
    
    // Separator line
    this.screen.horizontalLine(y++, '─', PRIMARY_COLOR);
    
    // Title
    this.screen.writeLine(y++, 'Folder Access', PRIMARY_COLOR + style.bold);
    
    // Project path
    const displayPath = truncateMiddle(showControlsInline(this.permissionPath), width - 9);
    this.screen.writeLine(y++, `Project: ${displayPath}`, palette.path);
    
    // Description
    const desc = this.permissionIsProject ? 'This looks like a project folder.' : 'Grant access to enable AI assistance.';
    if (this.screen.getSize().height - startY >= 9) {
      this.screen.writeLine(y++, desc, fg.white);
      y++;
    }
    
    // Options
    for (let i = 0; i < options.length; i++) {
      const opt = options[i];
      const isSelected = i === this.permissionIndex;
      const prefix = isSelected ? '► ' : '  ';
      
      const labelStyle = isSelected ? PRIMARY_COLOR + style.bold : '';
      this.screen.write(2, y, prefix + opt.label.padEnd(16), labelStyle);
      this.screen.write(22, y, opt.desc, fg.gray);
      y++;
    }
    
    // Footer
    this.screen.writeLine(y, '↑↓ navigate • Enter select • Esc skip', fg.gray);
  }
  
  /**
   * Render inline session picker
   */
  private renderInlineSessionPicker(startY: number, width: number): void {
    const sessions = this.sessionPickerItems;
    const maxVisible = Math.min(sessions.length, 8);
    const deleteMode = this.sessionPickerDeleteMode;
    
    let y = startY;
    
    // Separator line
    this.screen.horizontalLine(y++, '─', deleteMode ? fg.red : PRIMARY_COLOR);
    
    // Title
    if (deleteMode) {
      this.screen.writeLine(y++, 'Delete Session (Enter to confirm, Esc to cancel)', fg.red + style.bold);
    } else {
      this.screen.writeLine(y++, 'Select Session', PRIMARY_COLOR + style.bold);
    }
    
    if (sessions.length === 0) {
      this.screen.writeLine(y++, 'No previous sessions found.', fg.gray);
      this.screen.writeLine(y, 'Press N or Enter to start a new session.', fg.white);
    } else {
      // Sessions list
      const visibleStart = Math.max(0, this.sessionPickerIndex - maxVisible + 1);
      const visibleSessions = sessions.slice(visibleStart, visibleStart + maxVisible);
      
      for (let i = 0; i < visibleSessions.length; i++) {
        const session = visibleSessions[i];
        const actualIndex = visibleStart + i;
        const isSelected = actualIndex === this.sessionPickerIndex;
        const prefix = isSelected ? (deleteMode ? '✗ ' : '► ') : '  ';
        
        // Format relative time
        const date = new Date(session.createdAt);
        const now = new Date();
        const diffDays = Math.floor((now.getTime() - date.getTime()) / (1000 * 60 * 60 * 24));
        const timeStr = diffDays === 0 ? 'today' : diffDays === 1 ? 'yesterday' : `${diffDays}d ago`;
        
        const name = session.name.length > 25 ? session.name.slice(0, 22) + '...' : session.name;
        const meta = `${session.messageCount} msg, ${timeStr}`;
        
        let nameStyle = fg.white;
        if (isSelected && deleteMode) {
          nameStyle = fg.red + style.bold;
        } else if (isSelected) {
          nameStyle = PRIMARY_COLOR + style.bold;
        }
        
        this.screen.write(2, y, prefix + name, nameStyle);
        this.screen.write(32, y, meta, palette.path);
        y++;
      }
      
      // Scroll info
      if (sessions.length > maxVisible) {
        this.screen.write(2, y++, `(${visibleStart + 1}-${visibleStart + visibleSessions.length}/${sessions.length})`, fg.gray);
      }
    }
    
    y++;
    // Options
    if (deleteMode) {
      this.screen.writeLine(y++, '[Enter] Delete selected • [Esc] Cancel', fg.red);
    } else {
      this.screen.write(0, y, '[N] ', fg.yellow);
      this.screen.write(4, y, 'New session', fg.white);
      if (this.sessionPickerDeleteCallback && sessions.length > 0) {
        this.screen.write(18, y, ' [D] ', fg.red);
        this.screen.write(23, y, 'Delete mode', fg.white);
      }
      y++;
      
      // Footer
      this.screen.writeLine(y, '↑↓ navigate • Enter select', fg.gray);
    }
  }
  
  /**
   * Render inline paste info below status bar
   */
  private renderInlinePasteInfo(startY: number, width: number): void {
    renderPasteDialog(this.screen, this.pasteDialog, startY, width);
  }

  /**
   * Render inline agent progress below status bar (LiveCodeStream style)
   */
  private renderInlineAgentProgress(startY: number, width: number): void {
    let y = startY;
    const spinner = SPINNER_FRAMES[this.spinnerFrame];

    // Calculate stats in a single pass
    const stats = this.agentActions.reduce(
      (acc, a) => {
        if (a.type === 'read') acc.reads++;
        else if (a.type === 'write') acc.writes++;
        else if (a.type === 'edit') acc.edits++;
        else if (a.type === 'delete') acc.deletes++;
        else if (a.type === 'command') acc.commands++;
        else if (a.type === 'search') acc.searches++;
        if (a.result === 'error') acc.errors++;
        return acc;
      },
      { reads: 0, writes: 0, edits: 0, deletes: 0, commands: 0, searches: 0, errors: 0 },
    );

    // Between tools the newest log line is a finished call, not the current
    // one: say what the run is waiting on instead of highlighting it.
    const toolRunning = !this.agentWaitingForAI && !this.agentRunningChecks;
    const waiting = toolRunning
      ? null
      : this.agentActivityLine(this.agentRunningChecks ? { kind: 'checks' } : { kind: 'model' });

    // Top border: gradient line with gradient title embedded
    const titleInner = waiting
      ? ` ${spinner} AGENT · ${waiting.head} ${waiting.detail} `
      : ` ${spinner} AGENT `;
    const titlePadLeft = 2;
    const lineLeft = PRIMARY_COLOR + '─'.repeat(titlePadLeft) + style.reset;
    // The glyph (column 1 of the title) in its tile; `titleInner` stays plain so the padding below is measured on it.
    const titleColored = PRIMARY_COLOR + style.bold + titleInner.slice(0, 1) + spinnerTileStyle(this.spinnerFrame)
      + titleInner.slice(1, 2) + PRIMARY_COLOR + style.bold + titleInner.slice(2) + style.reset;
    const lineRight = PRIMARY_COLOR + '─'.repeat(Math.max(0, width - titlePadLeft - titleInner.length - 1)) + style.reset;
    this.screen.write(0, y, lineLeft + titleColored + lineRight);
    y++;

    // Rolling log (last 5 actions)
    const LOG_LINES = 5;
    const padded = [...this.agentLog];
    while (padded.length < LOG_LINES) padded.unshift('');
    for (let i = 0; i < LOG_LINES; i++) {
      this.screen.writeLine(y, '');
      const entry = padded[i];
      if (entry) {
        // entry format: "symbol label target"
        const spaceIdx = entry.indexOf(' ', 2);
        const spaceIdx2 = spaceIdx > 0 ? entry.indexOf(' ', spaceIdx + 1) : -1;
        if (spaceIdx2 > 0) {
          const symbol = entry.slice(0, 2);
          const label = entry.slice(2, spaceIdx2);
          const target = entry.slice(spaceIdx2 + 1);
          const isActive = toolRunning && i === padded.length - 1;
          const symbolColor = isActive ? PRIMARY_COLOR : fg.gray;
          const labelColor = isActive ? fg.white + style.bold : fg.gray;
          const targetColor = isActive ? fg.white : fg.gray;
          this.screen.write(1, y, symbol, symbolColor);
          this.screen.write(3, y, label, labelColor);
          this.screen.write(3 + label.length + 1, y, target, targetColor);
        } else {
          this.screen.write(1, y, entry, fg.gray);
        }
      }
      y++;
    }

    // Stats + 8-bit progress bar line
    this.screen.writeLine(y, '');
    let x = 1;

    // File changes
    if (stats.writes > 0) {
      const txt = `+${stats.writes}`;
      this.screen.write(x, y, txt, palette.success);
      x += txt.length + 1;
    }
    if (stats.edits > 0) {
      const txt = `~${stats.edits}`;
      this.screen.write(x, y, txt, fg.yellow);
      x += txt.length + 1;
    }
    if (stats.deletes > 0) {
      const txt = `-${stats.deletes}`;
      this.screen.write(x, y, txt, fg.red);
      x += txt.length + 1;
    }
    if (stats.reads > 0) {
      const txt = `${stats.reads}R`;
      this.screen.write(x, y, txt, fg.blue);
      x += txt.length + 1;
    }
    if (stats.commands > 0) {
      const txt = `${stats.commands}C`;
      this.screen.write(x, y, txt, fg.magenta);
      x += txt.length + 1;
    }
    if (stats.searches > 0) {
      const txt = `${stats.searches}S`;
      this.screen.write(x, y, txt, palette.path);
      x += txt.length + 1;
    }

    // 8-bit gradient progress bar (right side, if max iterations known)
    if (this.agentMaxIterations > 0) {
      const barWidth = 14;
      const bar = agentProgressBar(this.agentIteration, this.agentMaxIterations, barWidth);
      const barColored = palette.warning + bar + style.reset;
      const stepText = `${this.agentIteration}/${this.agentMaxIterations}`;
      const barX = width - barWidth - stepText.length - 3;
      this.screen.write(barX, y, barColored);
      this.screen.write(width - stepText.length - 1, y, stepText, fg.gray);
    } else {
      const stepText = `step ${this.agentIteration}`;
      this.screen.write(width - stepText.length - 1, y, stepText, fg.gray);
    }
    y++;

    // Bottom border with help text
    const helpText = ' Esc to stop ';
    const helpPadLeft = Math.floor((width - helpText.length) / 2);
    const helpPadRight = Math.max(0, width - helpPadLeft - helpText.length);
    this.screen.write(0, y, PRIMARY_COLOR + '─'.repeat(helpPadLeft) + style.reset);
    this.screen.write(helpPadLeft, y, helpText, fg.gray);
    this.screen.write(helpPadLeft + helpText.length, y, PRIMARY_COLOR + '─'.repeat(helpPadRight) + style.reset);
  }
  
  /**
   * Get color for action type
   */
  /**
   * Render status bar
   */
  /**
   * @param canScroll false when the caller renders instead of the transcript
   *   rather than above it, so there is nothing on screen for PgDn to move.
   */
  private renderStatusBar(y: number, width: number, canScroll: boolean): void {
    // Clear the line first
    this.screen.writeLine(y, '');

    // --yolo leads the line in every state below, a toast included: a
    // notification covering it would hide, for seconds at a time, the one
    // thing on screen that says nothing is going to ask first. Everything
    // else starts `left` columns in.
    let left = 0;
    if (this.options.yolo?.()) {
      this.screen.write(0, y, YOLO_BADGE, yoloBadgeStyle());
      left = YOLO_BADGE.length;
    }

    if (this.notification) {
      // Keep warning roles independently themeable; ordinary notices are informational.
      const notifColor = this.notificationIsWarn ? palette[this.notificationRole] : palette.path;
      const maxLen = width - 2 - left;
      const msg = truncateNotification(this.notification, maxLen);
      this.screen.write(left, y, notifColor + ' ' + msg + style.reset);
      return;
    }

    const status = this.options.getStatus();
    const stats = status.tokenStats;
    const rightText = statusBarRightHint({
      scrollOffset: this.scrollOffset,
      unseenWhileScrolled: this.unseenWhileScrolled,
      isStreaming: this.isStreaming,
      isLoading: this.isLoading,
      canScroll,
    });

    // Only the badge replaces the footer. Without the guard a run wide enough
    // to show the timeline traded its runtime and token counts for a hint that
    // did nothing.
    if (canScroll && this.scrollOffset > 0 && this.unseenWhileScrolled > 0) {
      this.screen.write(width - rightText.length, y, rightText, PRIMARY_COLOR);
      return;
    }

    // Wide terminals get an operational footer: elapsed time and honest,
    // explicitly-labelled resource ranges. These are estimates, never implied
    // to be provider measurements.
    if (width >= 110 && stats) {
      const totalTokens = Math.max(0, stats.totalTokens);
      const elapsed = formatElapsed(Date.now() - this.appStartedAt);
      const leftParts = [
        `runtime ${elapsed}`,
        `tokens ${formatTokenCount(totalTokens)}`,
      ];
      // Only pay-per-use tokens carry a real price; flat-fee providers get the
      // short "in plan" wording so the segment can't crowd the right-edge hint.
      const billable = typeof stats.billableCost === 'number' ? stats.billableCost : (stats.estimatedCost ?? 0);
      if (billable > 0) {
        leftParts.push(`cost $${billable < 0.01 ? billable.toFixed(4) : billable.toFixed(2)}${stats.hasFlatFeeUsage ? ' + in plan' : ''}`);
      } else if (stats.hasFlatFeeUsage) {
        leftParts.push('cost in plan');
      }
      // Thinking-effort tier, same chip the compact fallback shows beside the
      // model. Only present when set + supported — see getStatus.
      if (status.reasoningEffort) {
        leftParts.push(`effort ${status.reasoningEffort}`);
      }
      const leftText = leftParts.join(' · ');
      this.screen.write(left + 1, y, leftText, fg.gray);

      // The right edge belongs to the hint: while streaming it reads
      // "Esc to stop", the only on-screen affordance for interrupting a run.
      // Claim it first, then spend whatever gap is left on the (decorative)
      // resource estimate — never the other way around.
      // Same right-edge column as the compact fallback and the scroll badge, so
      // the hint doesn't shift by one when the terminal crosses 110 columns.
      let rightEdge = width;
      if (rightText && width - rightText.length > left + leftText.length + 3) {
        rightEdge = width - rightText.length;
        this.screen.write(rightEdge, y, rightText, fg.gray);
      }
      if (totalTokens > 0 && width >= 138) {
        const impact = formatResourceImpact(estimateResourceImpact(totalTokens));
        const impactText = `energy ${impact.energy} est · water ${impact.water} est`;
        const impactX = rightEdge - impactText.length - 3;
        if (impactX > left + leftText.length + 3) {
          this.screen.write(impactX, y, impactText, fg.gray);
        }
      }
      return;
    }

    // Compact fallback: model · messages · token count.
    const modelName = status.model || '';
    const msgCount = `${this.messages.length} msg`;
    const tokenStr = stats && stats.totalTokens > 0
      ? `${formatTokenCount(stats.totalTokens)} tok`
      : '';

    let leftX = left + 1;
    if (modelName) {
      this.screen.write(leftX, y, PRIMARY_COLOR + modelName + style.reset);
      leftX += modelName.length + 2;
      this.screen.write(leftX - 1, y, '·', fg.gray);
      leftX += 1;
    }
    // Thinking-effort tier, right beside the model (the CLI twin of the Mac
    // app's effort chip). Only present when set + supported — see getStatus.
    if (status.reasoningEffort) {
      this.screen.write(leftX, y, fg.yellow + status.reasoningEffort + style.reset);
      leftX += status.reasoningEffort.length + 2;
      this.screen.write(leftX - 1, y, '·', fg.gray);
      leftX += 1;
    }
    this.screen.write(leftX, y, msgCount, fg.gray);
    leftX += msgCount.length;
    if (tokenStr) {
      this.screen.write(leftX, y, ' · ', fg.gray);
      this.screen.write(leftX + 3, y, tokenStr, fg.gray);
    }

    this.screen.write(width - rightText.length, y, rightText, fg.gray);
  }
  
  /**
   * Get visible messages (including streaming)
   */
  private getVisibleMessages(height: number, width: number): Array<{ text: string; style: string; raw?: boolean }> {
    const allLines: Array<{ text: string; style: string; raw?: boolean }> = [];
    this.codeBlockCounter.current = 0; // Reset block counter for each render pass

    for (let i = 0; i < this.messages.length; i++) {
      const msg = this.messages[i];
      const cached = this.messageCache[i];

      if (cached && cached.width === width && cached.startBlock === this.codeBlockCounter.current) {
        // Cache hit — preskoči formatiranje
        this.codeBlockCounter.current += cached.blockCount;
        allLines.push(...cached.lines);
      } else {
        // Cache miss — formatiraj i spremi
        const startBlock = this.codeBlockCounter.current;
        const msgLines = msg.role === 'welcome'
          ? formatWelcomeMessage(msg.content)
          : formatMessageFn(msg.role, msg.content, width, this.codeBlockCounter);
        const blockCount = this.codeBlockCounter.current - startBlock;
        this.messageCache[i] = { lines: msgLines, width, startBlock, blockCount };
        allLines.push(...msgLines);
      }
    }

    if (this.isStreaming && this.streamingContent) {
      const streamLines = formatMessageFn('assistant', this.streamingContent + '▊', width, this.codeBlockCounter);
      allLines.push(...streamLines);
    }

    // Calculate visible window based on scroll offset
    const totalLines = allLines.length;
    const { startIndex, endIndex, clampedScrollOffset } = scrollWindow({
      totalLines,
      height,
      scrollOffset: this.scrollOffset,
    });
    this.scrollOffset = clampedScrollOffset;

    return allLines.slice(startIndex, endIndex);
  }
  
  /**
   * Render inline export screen
   */
  private renderInlineExport(startY: number, width: number): void {
    renderExportPanel(this.screen, startY, width, {
      exportOpen: this.exportOpen,
      exportIndex: this.exportIndex,
      exportCallback: this.exportCallback,
    });
  }
  
  /**
   * Render inline logout picker
   */
  private renderInlineLogout(startY: number, width: number): void {
    renderLogoutPanel(this.screen, startY, width, {
      logoutOpen: this.logoutOpen,
      logoutIndex: this.logoutIndex,
      logoutProviders: this.logoutProviders,
      logoutCallback: this.logoutCallback,
    });
  }
  
  /**
   * The lines under the /login title for one item at this width (step 3.5c3b L2), none for the Telegram token.
   */
  private loginLinesFor(item: LoginProvider | undefined, width: number) {
    if (item === undefined || this.secretPrompt !== '') return [];
    return loginNoteLines(item, Math.max(1, width - 1));
  }

  /**
   * How many rows the lines under the /login title take: in the provider step the most any item needs at this width (so the list does not jump while the mark
   * moves), in the key step the selected item's. 0 for the Telegram token.
   */
  private loginNoteRowCount(width: number): number {
    if (this.secretPrompt !== '') return 0;
    if (this.loginStep === 'apikey') return this.loginLinesFor(this.loginProviders[this.loginProviderIndex], width).length;
    return this.loginProviders.reduce((most, item) => Math.max(most, this.loginLinesFor(item, width).length), 0);
  }

  /**
   * Render inline login dialog. Step 3.5c3b L2: directly under the title of BOTH steps, the address the marked provider's key is bound to (or why it is refused),
   * in teal, and the http:// warning in amber; the provider list is a window centred on the mark, as the inline menu's, with "(a-b/n)" when it does not fit.
   * `available` is the number of rows the screen has from `startY` down.
   */
  private renderInlineLogin(startY: number, width: number, available: number = Number.MAX_SAFE_INTEGER): void {
    let y = startY;
    const drawNotes = (lines: ReadonlyArray<{ text: string; role: 'info' | 'warning' }>, rows: number) => {
      for (let i = 0; i < rows; i++) {
        const line = lines[i];
        this.screen.writeLine(y++, line?.text ?? '', line === undefined ? '' : line.role === 'warning' ? palette.warning : palette.path);
      }
    };

    // Separator line
    this.screen.horizontalLine(y++, '─', palette.path);
    
    if (this.loginStep === 'provider') {
      // Provider selection
      this.screen.writeLine(y++, 'Select Provider', palette.path + style.bold);
      const providers = this.loginProviders;
      const noteRows = this.loginNoteRowCount(width);
      drawNotes(this.loginLinesFor(providers[this.loginProviderIndex], width), noteRows);
      y++;

      // The window: what the layout gave the panel, and never more than the screen has below the title and the lines under it
      const windowRows = Math.max(1, Math.min(loginWindowRows(providers.length, noteRows), available - LOGIN_FIXED_ROWS - noteRows));
      const visibleStart = providers.length > windowRows
        ? Math.max(0, Math.min(this.loginProviderIndex - Math.floor(windowRows / 2), providers.length - windowRows))
        : 0;
      const visible = providers.slice(visibleStart, visibleStart + windowRows);

      // Name column width — pad so descriptions align in a column.
      // Description is clipped to remaining terminal width;
      // on narrow panes the user still sees the name and a hint of the
      // description rather than a silent overrun past the right edge.
      // Step 3.5c4b B4: every name as drawnProviderName draws it (safeText, at most NAME_COLUMN_MAX = 40 cells with "..."), the column and the description's
      // cut counted in cells ("...", between code points).
      const longestName = providers.reduce((m, p) => Math.max(m, stringWidth(drawnProviderName(p.name))), 0);
      const descStartX = 2 + longestName + 2;
      const descBudget = Math.max(0, width - descStartX - 1);

      for (let i = 0; i < visible.length; i++) {
        const provider = visible[i];
        const isSelected = visibleStart + i === this.loginProviderIndex;
        const prefix = isSelected ? '→ ' : '  ';
        const shownName = drawnProviderName(provider.name);

        this.screen.write(0, y, prefix, isSelected ? palette.success : '');
        this.screen.write(2, y, shownName + ' '.repeat(longestName + 2 - stringWidth(shownName)), isSelected ? palette.success + style.bold : fg.white);
        if (provider.description && descBudget > 0) {
          this.screen.write(descStartX, y, cutToCells(provider.description, descBudget), isSelected ? fg.white : fg.gray);
        }
        y++;
      }

      y++;
      const scrollInfo = providers.length > windowRows ? ` (${visibleStart + 1}-${visibleStart + visible.length}/${providers.length})` : '';
      this.screen.writeLine(y, `↑↓ Navigate • Enter Select • Esc Cancel${scrollInfo}`, fg.gray);
    } else {
      // API key entry
      const selectedProvider = this.loginProviders[this.loginProviderIndex];
      const name = selectedProvider === undefined ? '' : drawnProviderName(selectedProvider.name); // step 3.5c4b B4: the name as the list draws it
      const heading = this.secretPrompt || (selectedProvider?.keyOptional ? `API key for ${name} (optional)` : `Enter API Key for ${name}`);
      this.screen.writeLine(y++, heading, palette.path + style.bold);
      const lines = this.loginLinesFor(selectedProvider, width);
      drawNotes(lines, lines.length);
      y++;
      
      // API key input (masked)
      const shownValue = this.textPlain
        ? (this.loginApiKey.length > 0 ? safeText(this.loginApiKey, Math.max(10, width - 8)) : '(empty)')
        : this.loginApiKey.length > 0
          ? '*'.repeat(Math.min(this.loginApiKey.length, 40)) + (this.loginApiKey.length > 40 ? '...' : '')
          : '(type your API key)';
      const label = this.textPlain ? '> ' : 'Key: ';
      this.screen.write(0, y, label, fg.white);
      this.screen.write(label.length, y, shownValue, this.loginApiKey.length > 0 ? palette.success : fg.gray);
      y++;
      
      // Error message
      if (this.loginError) {
        y++;
        this.screen.writeLine(y, this.loginError, fg.red);
      }
      
      y++;
      const hints = ['Ctrl+V Paste'];
      if (!this.textPlain && selectedProvider?.subscribeUrl) {
        hints.push('Ctrl+B Get API key');
      }
      // Esc closes the Telegram token's panel: it has no list to go back to (step 3.5c3b L2)
      hints.push('Enter Submit', this.secretPrompt ? 'Esc Cancel' : 'Esc Back');
      this.screen.writeLine(y, hints.join(' • '), fg.gray);
    }
  }
  
  /**
   * Render intro animation
   */
  private renderIntro(): void {
    paintBootFrame(this.screen, this.introPhase === 'init' ? null : this.introProgress);
  }
}
