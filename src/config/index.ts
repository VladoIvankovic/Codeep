import type Conf from 'conf';
import { existsSync, readdirSync, readFileSync, unlinkSync, statSync, renameSync } from 'fs';
import { join, dirname, relative, resolve, sep, isAbsolute } from 'path';
import { randomUUID } from 'crypto';

import { PROVIDERS, getProvider } from './providers';
import { defaultBaseUrlFor } from './providerRequest';
import { defaultStoredProtocol, providerIds, providerInfo, replacementFor } from './providerRegistry';
import { openAIWireSetting, type OpenAIWire } from './openaiWire';
import { selectAgentWire } from './providerWire';
import { logSession } from '../utils/logger';
import { createSecureStorage, type SecureStorage } from '../utils/keychain';
import { isSafeProjectDir, readProjectFile, writeFileNoFollow, writeProjectFile } from '../utils/projectPaths';
import { ensurePrivateDir, writePrivateFile } from '../utils/privateFiles';
import { openConfigStore } from './configStore';

interface Session {
  name: string;
  title?: string;
  /** LLM-generated one-liner (utils/sessionTitles.ts). Preferred over
   *  `title` when present — see listSessionsWithInfo. */
  aiTitle?: string;
  history: Message[];
  createdAt: string;
}

export interface Message {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

type LanguageCode = 'auto' | 'en' | 'zh' | 'es' | 'hi' | 'ar' | 'pt' | 'fr' | 'de' | 'ja' | 'ru' | 'hr';

interface ProjectPermission {
  path: string;
  readPermission: boolean;
  writePermission: boolean;
  grantedAt: string;
}

// Shape of .codeep/config.json (local per-project config)
interface LocalProjectConfig {
  permission?: ProjectPermission;
  [key: string]: unknown;
}

interface ProviderApiKey {
  providerId: string;
  apiKey: string;
}

type AgentMode = 'on' | 'manual' | 'off';

export interface ConfigSchema {
  apiKey: string; // Legacy, kept for backwards compatibility
  provider: string;
  model: string;
  protocol: 'openai' | 'anthropic';
  plan: 'lite' | 'pro' | 'max';
  language: LanguageCode;
  autoSave: boolean;
  /** Auto-generate an LLM one-liner title for sessions on save. Makes a
   *  small background API call (uses the active model) once per session.
   *  Default true; set false to avoid any unsolicited API calls. */
  autoSessionTitle: boolean;
  /** When prior chat history overflows the agent's context budget, summarize
   *  the dropped (oldest) messages via one LLM call instead of silently
   *  discarding them — so long sessions keep early decisions/constraints.
   *  Default true; set false to fall back to plain truncation (no extra call). */
  autoSummarizeHistory: boolean;
  /** Inject the user profile (`~/.codeep/profile.md` + project
   *  `.codeep/profile.md`) into the agent's system prompt so it adapts to the
   *  user (reply language, style, stack, preferences). Default true; set false
   *  to keep the profile files but stop injecting them. Managed via `/me`. */
  userProfile: boolean;
  /** Append a record of what each agent run touched to `.codeep/audit/`.
   *  Reads and refusals included — `history.ts` records neither, because it
   *  exists to undo writes rather than to say what happened. On unless set
   *  false: a record you must remember to enable is not one you can rely on
   *  having when you need it. */
  auditLog: boolean;
  /** Auto-learn: at session save, run one LLM pass to extract durable facts /
   *  preferences about the user and merge them into `~/.codeep/profile.learned.md`
   *  (injected alongside the hand-written profile). OFF by default — opt in via
   *  `/me learn on`. Throttled + single-flight so it doesn't spam API calls. */
  autoLearnProfile: boolean;
  /** Absolute workspace roots whose project-local `.codeep/hooks/*` the user
   *  has approved to run. Untrusted projects' hooks are skipped (a cloned repo
   *  can't execute shell on first tool call). Granted via `/hooks trust`. */
  trustedHookProjects: string[];
  currentSessionId: string;
  /** Highest one-shot config migration applied (see the migration block
   *  after config creation). Bump MIGRATION_VERSION when adding one. */
  migrationVersion: number;
  temperature: number;
  maxTokens: number;
  /** Thinking / reasoning-effort tier sent with each request. 'auto' (default)
   *  omits the param so each model uses its own default; low/medium/high/max are
   *  clamped per provider+model by reasoningFields() (providers/reasoning.ts, fed by providerRegistry.ts).
   *  Only applied for models that expose a graded knob — set via `/thinking`. */
  reasoningEffort: 'auto' | 'low' | 'medium' | 'high' | 'max';
  apiTimeout: number;
  rateLimitApi: number; // API requests per minute
  rateLimitCommands: number; // Commands per minute
  agentMode: AgentMode; // on = always use agent, manual = use /agent command
  ollamaUrl: string; // Ollama base URL (default: http://localhost:11434)
  /** Route Ollama through its NATIVE /api/chat endpoint instead of the
   *  OpenAI-compatible /v1 shim. The native endpoint honors num_ctx + keep_alive
   *  and exposes the model's real context window. OFF by default — opt-in until
   *  verified against a live Ollama; when off, the existing /v1 path is used
   *  unchanged so current behavior is preserved. */
  ollamaNativeApi: boolean;
  /** How long Ollama keeps the model loaded in memory between requests (e.g.
   *  "30m", "1h", "-1" for forever). Avoids reload latency every turn. Sent on
   *  native /api/chat requests (only when ollamaNativeApi is on). Default "30m". */
  ollamaKeepAlive: string;
  /** Override num_ctx (context window) for Ollama. 0 = auto-detect the model's
   *  real max via /api/show. Set a specific number to cap VRAM use. Default 0. */
  ollamaNumCtx: number;
  /** Hidden switch for the endpoint OpenAI-protocol agent turns use:
   *  'auto' (Responses API for `openai` catalogue models at its official
   *  URL), 'chat' (Chat Completions everywhere) or 'responses' (also through
   *  an OPENAI_BASE_URL proxy, and for model ids Codeep does not list).
   *  CODEEP_OPENAI_WIRE_API overrides it. Deliberately OPTIONAL and
   *  absent from the defaults below: Conf persists defaults, and an unset key
   *  must follow DEFAULT_OPENAI_WIRE_API (config/openaiWire.ts) — 'auto' since
   *  the owner's live verification of 2026-09-26, which reached every install
   *  that never set the key. 'chat' is the kill switch for one release. */
  openaiWireApi?: 'auto' | 'chat' | 'responses';
  customBaseUrl: string; // Base URL for the "custom" OpenAI-compatible provider (e.g. vLLM/LiteLLM: http://host:8000/v1)
  agentConfirmation: 'always' | 'dangerous' | 'never'; // Confirmation mode for agent actions
  /** Also send a pending confirmation to Telegram, so it can be answered away
   *  from the desk. Interactive runs only — a headless run has nobody to ask,
   *  and waiting on an answer that cannot come would hang CI. The bot token
   *  lives in the keychain, never here. */
  telegramApproval: boolean;
  /** Whether a message from the configured chat becomes a prompt.
   *
   *  Separate from telegramApproval on purpose. Approval lets the phone answer
   *  a question the agent already chose to ask; this lets the phone ask one,
   *  which is a keyboard attached to this machine. Off unless asked for. */
  telegramInbox: boolean;
  /** Also put the agent's answer in the run-finished message for a run started
   *  at the terminal. Off by default: an answer can carry a file the agent
   *  read, a command line or a secret inside an error, and the chat syncs to
   *  Telegram's servers. A run started from the phone always gets its answer. */
  telegramTerminalAnswers: boolean;
  /** How long a run started at the terminal must take before it sends its
   *  "Codeep finished" notice to Telegram, in seconds: one of 0 (every run,
   *  right away), 15, 30, 60 or 300. Default 60, so a phone is not buzzed about
   *  work you watched finish. It governs the notice itself — what ran, how
   *  long, tokens and cost; whether the notice also carries the agent's answer
   *  is `telegramTerminalAnswers`. A run started from the phone is always
   *  answered, whatever this says. Anything else stored here is read as 60. */
  telegramNoticeAfter: number;
  /** The single chat allowed to answer. Not a secret — it identifies a
   *  conversation, and it is useless without the token. */
  telegramChatId: string;
  agentConfirmDeleteFile: boolean; // Confirm before delete_file in dangerous mode
  agentConfirmExecuteCommand: boolean; // Confirm before execute_command in dangerous mode
  agentConfirmWriteFile: boolean; // Confirm before write_file/edit_file in dangerous mode
  agentAutoCommit: boolean; // Auto-commit after agent completes
  agentAutoCommitBranch: boolean; // Create new branch for commits
  agentAutoVerify: 'off' | 'build' | 'typecheck' | 'test' | 'all'; // Auto-run verification after changes
  /** After a top-level agent run that changed files, delegate to the `reviewer`
   *  sub-agent and append its findings — a guaranteed review stage. Default
   *  false (opt-in); one extra nested LLM pass when on. */
  agentAutoReview: boolean;
  agentMaxFixAttempts: number; // Max attempts to fix errors (default: 1)
  agentMaxIterations: number; // Max agent iterations (default: 50)
  agentMaxDuration: number; // Max agent duration in minutes (default: 20)
  agentApiTimeout: number; // Base API timeout for agent in ms (default: 90000, dynamically adjusted)
  agentInteractive: boolean; // Show interactive mode (default: true)
  /** On an Omarchy desktop, paint the TUI's truecolour roles (brand colour,
   *  greys, code colours) from the current Omarchy theme and follow it when
   *  it changes — renderer/omarchyTheme.ts. Default true: Omarchy users
   *  expect every app to switch with the desktop. Off keeps Codeep's own
   *  colours. Does nothing anywhere else. */
  followOmarchyTheme: boolean;
  /** On an Omarchy desktop, list Codeep in the bar's Agents panel by writing
   *  its record (counts and model names, from the usage ledger) where the
   *  panel reads every agent's — renderer/omarchyAgents.ts. Default true,
   *  like the theme: on Omarchy the panel is where agents are. Off removes
   *  the record. Does nothing anywhere else. */
  omarchyAgentsPanel: boolean;
  /** Tell the desktop with a toast (`notify-send`) when a run in the terminal
   *  has taken 30 seconds or more and ended, or an approval or a question has
   *  waited 10 — renderer/desktopAttention.ts. UNSET on purpose, and kept
   *  unset by the defaults: unset is "auto", on where Omarchy is and off
   *  elsewhere, decided at every toast; true and false are what the user said,
   *  and false always wins. Linux only. */
  desktopNotifications?: boolean;
  /** On an Omarchy desktop, say what this Codeep is doing (idle, working,
   *  waiting for an approval or an answer) in a small file under
   *  `~/.local/state/codeep/sessions/`, for a bar plugin to read —
   *  renderer/omarchyStatus.ts. Default true, like the Agents panel. Off
   *  removes the file. Does nothing anywhere else. */
  omarchyLiveStatus: boolean;
  projectPermissions: ProjectPermission[];
  /** @deprecated Legacy PLAINTEXT key store. Kept only so the one-time
   *  migration into secure storage can read it; emptied afterwards. New keys
   *  go to the OS keychain via utils/keychain.ts — never written here. */
  providerApiKeys: ProviderApiKey[];
  /** Non-secret index of provider IDs that have a key in secure storage, so we
   *  can list/load configured providers without probing the keychain for all
   *  providers. Secrets themselves never live here. */
  configuredProviderIds: string[];
  /** True once legacy plaintext keys (providerApiKeys / apiKey) have been
   *  migrated into secure storage and wiped from the config file. */
  keysSecured: boolean;
  /** Plaintext fallback key map used by utils/keychain.ts ONLY when the OS
   *  keychain is unavailable. Swept into the keychain once it becomes available
   *  (see sweepFallbackKeysToKeychain). Empty {} on keychain-capable systems. */
  apiKeys?: Record<string, string>;
  /** Master switch for automatic cloud uploads (usage stats, session
   *  transcripts, progress, memory notes). Default true; set false to opt out.
   *  The CODEEP_NO_TELEMETRY / DO_NOT_TRACK env vars also force it off. */
  telemetry: boolean;
  /** Opt-in to syncing API keys to codeep.dev (`codeep account push`/`sync`).
   *  OFF by default — keys live only in the OS keychain unless you enable this.
   *  Synced keys are stored server-readable (AES from a server-held secret), so
   *  this is an explicit consent switch. Enable via `/keysync on` or Settings;
   *  the CODEEP_NO_KEY_SYNC env var forces it off (org-policy hard switch). */
  syncKeysToCloud: boolean;
  githubId: string;
  githubUsername: string;
  syncToken: string;
  deviceId: string;
  /** OpenRouter provider-routing preferences (see utils/openrouterPrefs.ts). */
  openrouterPreferences?: {
    order?: string[];
    allow_fallbacks?: boolean;
    ignore?: string[];
    data_collection?: 'allow' | 'deny';
    require_parameters?: boolean;
  };
  /**
   * Active personality preset (`concise`, `senior-reviewer`, custom user
   * personalities from .codeep/personalities/*.md, …). When set, the
   * loader text is appended to every agent system prompt. See
   * utils/personalities.ts.
   */
  activePersonality?: string | null;
}

export type { AgentMode };

export type { LanguageCode };

// We'll initialize GLOBAL_SESSIONS_DIR after config is created (to use config.path)

/**
 * Get sessions directory - local .codeep/sessions/ if in project, otherwise global
 */
export function getSessionsDir(projectPath?: string): string {
  if (projectPath && isProjectDirectory(projectPath)) {
    const localDir = join(projectPath, '.codeep', 'sessions');
    // .codeep/ can come with a cloned repo; a symlinked sessions directory
    // would have every save written wherever it points.
    if (isSafeProjectDir(projectPath, localDir)) {
      try {
        // Conversations: owner-only directory (an older, wider one is tightened).
        ensurePrivateDir(localDir);
        return localDir;
      } catch {
        // A `.codeep` we cannot write to (a read-only checkout): the global
        // directory works, where throwing here would lose every session silently.
      }
    }
  }
  return GLOBAL_SESSIONS_DIR;
}

/**
 * Check if directory is a project
 * Looks for common project indicators: package.json, pyproject.toml, Cargo.toml, go.mod, composer.json, etc.
 * Also checks if user has manually initialized this folder as a project (.codeep/project.json)
 */
export function isProjectDirectory(path: string): boolean {
  // Check if user has manually initialized this as a project
  const manualProjectMarker = join(path, '.codeep', 'project.json');
  if (existsSync(manualProjectMarker)) {
    return true;
  }
  
  const projectFiles = [
    'package.json',      // Node.js
    'pyproject.toml',    // Python (Poetry)
    'requirements.txt',  // Python (pip)
    'setup.py',          // Python
    'Cargo.toml',        // Rust
    'go.mod',            // Go
    'composer.json',     // PHP
    'pom.xml',           // Java (Maven)
    'build.gradle',      // Java (Gradle)
    '.git',              // Git repository
  ];
  
  return projectFiles.some(file => existsSync(join(path, file)));
}

/**
 * Check if directory has standard project markers (not manually initialized)
 */
export function hasStandardProjectMarkers(path: string): boolean {
  const projectFiles = [
    'package.json',
    'pyproject.toml',
    'requirements.txt',
    'setup.py',
    'Cargo.toml',
    'go.mod',
    'composer.json',
    'pom.xml',
    'build.gradle',
    '.git',
  ];
  
  return projectFiles.some(file => existsSync(join(path, file)));
}

/**
 * Initialize a folder as a Codeep project
 * Creates .codeep/project.json marker file
 */
export function initializeAsProject(path: string): boolean {
  try {
    const projectFile = join(path, '.codeep', 'project.json');
    const projectData = {
      name: path.split('/').pop() || 'project',
      initializedAt: new Date().toISOString(),
      version: '1.0',
    };
    
    writeProjectFile(path, projectFile, JSON.stringify(projectData, null, 2));
    return true;
  } catch {
    return false;
  }
}

/**
 * Check if folder was manually initialized as project
 */
export function isManuallyInitializedProject(path: string): boolean {
  return existsSync(join(path, '.codeep', 'project.json'));
}

/**
 * Create config with fallback logic
 * 1. Try standard Conf location (~/.config/codeep-nodejs on Linux, etc.)
 * 2. If not writable, use .codeep in current working directory
 */
/**
 * What a fresh install starts on. Exported so a test can hold the pair to the
 * catalogue: the model had stayed `glm-5.2` after Z.AI's default moved to
 * `glm-5.3`, so new users started a flagship behind what the website promised,
 * and nothing failed because 5.2 still works.
 */
export const DEFAULT_PROVIDER = 'z.ai';
export const DEFAULT_MODEL = 'glm-5.3';

function createConfig(): Conf<ConfigSchema> {
  const defaults: ConfigSchema = {
    apiKey: '',
    migrationVersion: 0,
    provider: DEFAULT_PROVIDER,
    model: DEFAULT_MODEL,
    agentMode: 'on',
    ollamaUrl: 'http://localhost:11434',
    ollamaNativeApi: false,
    ollamaKeepAlive: '30m',
    ollamaNumCtx: 0,
    customBaseUrl: '',
    agentConfirmation: 'dangerous',
    telegramApproval: false,
    telegramInbox: false,
    telegramTerminalAnswers: false,
    telegramNoticeAfter: 60,
    telegramChatId: '',
    agentConfirmDeleteFile: true,
    agentConfirmExecuteCommand: true,
    agentConfirmWriteFile: false,
    agentAutoCommit: false,
    agentAutoCommitBranch: false,
    agentAutoVerify: 'off',
    agentAutoReview: false,
    // One fix attempt is enough for modern models — if verification fails twice
    // with the same approach, the agent usually needs human input, not more loops.
    agentMaxFixAttempts: 1,
    // Sane ceiling: typical coding tasks finish in 3–8 iterations; 50 covers
    // multi-file refactors comfortably. Users can raise this in /settings
    // for large autonomous tasks.
    agentMaxIterations: 50,
    agentMaxDuration: 480,
    agentApiTimeout: 600000,
    agentInteractive: true,
    followOmarchyTheme: true,
    omarchyAgentsPanel: true,
    omarchyLiveStatus: true,
    protocol: 'openai',
    plan: 'lite',
    language: 'en',
    autoSave: true,
    autoSessionTitle: true,
    autoSummarizeHistory: true,
    userProfile: true,
    auditLog: true,
    autoLearnProfile: false,
    trustedHookProjects: [],
    currentSessionId: '',
    temperature: 0.7,
    maxTokens: 32768,
    reasoningEffort: 'auto',
    apiTimeout: 60000,
    rateLimitApi: 240, // API requests per minute — generous for a 50-iteration agent, still stops runaway loops
    rateLimitCommands: 120, // Commands per minute
    projectPermissions: [],
    providerApiKeys: [],
    configuredProviderIds: [],
    keysSecured: false,
    apiKeys: {},
    telemetry: true,
    syncKeysToCloud: false,
    githubId: '',
    githubUsername: '',
    syncToken: '',
    deviceId: '',
  };

  // Resolution (CODEEP_CONFIG_DIR, then the standard location, then
  // .codeep in the working directory) and the owner-only protection of the
  // directory and the file live in configStore.ts.
  return openConfigStore<ConfigSchema>(defaults, { overrideDir: process.env.CODEEP_CONFIG_DIR });
}

export const config = createConfig();

// Migrate old 'auto' value to 'on'
if ((config.get('agentMode') as string) === 'auto') {
  config.set('agentMode', 'on');
}

// One-shot migrations of old defaults. These used to run unconditionally on
// EVERY startup, which silently clobbered values the user later chose in
// /settings (e.g. maxTokens 8192 was forced back to 32768 each launch — the
// affected sliders were effectively lies). Each migration now runs exactly
// once per config, recorded via `migrationVersion`; after that, whatever the
// user sets sticks. Bump MIGRATION_VERSION when adding a new one.
const MIGRATION_VERSION = 4;
const currentMigrationVersion = config.get('migrationVersion') ?? 0;
if (currentMigrationVersion < 1) {
  // Migrate the old runaway default (10000 iterations) down to a sane
  // ceiling, and old conservative defaults up to the current ones.
  if (config.get('agentMaxIterations') >= 10000) {
    config.set('agentMaxIterations', 50);
  }
  if (config.get('agentMaxDuration') < 480) {
    config.set('agentMaxDuration', 480);
  }
  if (config.get('maxTokens') < 32768) {
    config.set('maxTokens', 32768);
  }
  if (config.get('agentApiTimeout') <= 180000) {
    config.set('agentApiTimeout', 600000);
  }
  if (config.get('rateLimitApi') <= 30) {
    config.set('rateLimitApi', 10000);
  }
  if (config.get('rateLimitCommands') <= 100) {
    config.set('rateLimitCommands', 10000);
  }
}

// Retired model ids: on EVERY load, not once. This sat inside
// `currentMigrationVersion < 4` until 2026-09-23, and MIGRATION_VERSION had
// been 4 since 2026-08-15 — so every RETIRED_MODEL_REPLACEMENTS entry added
// after that (the GPT-5.5/5.4, Grok, DeepSeek and Gemini ones) reached only
// fresh configs and profile loads, never an existing user's active model. The
// lookup is exact and idempotent, it touches only ids a vendor retired or
// rerouted (never OpenRouter/Ollama/custom ids, which the map does not key),
// and it is what applyProfile and the macOS app already do on every load. The
// one-shot rule above protects settings a user chooses; the ids in that map are
// ones the vendor retired or reroutes, so rewriting them again cannot undo a
// working choice. The flip side: an id Codeep offers must never be in the map,
// or picking it would be undone at the next launch — why GPT-6 Astra's entry
// went when the Responses API made it work again (2026-09-26).
{
  const provider = config.get('provider');
  const model = config.get('model');
  const replacement = replacementFor(provider, model);
  if (replacement) config.set('model', replacement);
}

if (currentMigrationVersion < MIGRATION_VERSION) {
  config.set('migrationVersion', MIGRATION_VERSION);
}

// Global sessions directory - use same directory as conf package for cross-platform consistency
// config.path gives us something like ~/.config/codeep-nodejs/config.json, we use its parent
const GLOBAL_BASE_DIR = dirname(config.path);
const GLOBAL_SESSIONS_DIR = join(GLOBAL_BASE_DIR, 'sessions');

// Ensure global sessions directory exists (owner-only: these are conversations)
ensurePrivateDir(GLOBAL_SESSIONS_DIR);

// In-memory cache for API keys (populated on first access)
const apiKeyCache = new Map<string, string>();

// ── Secure key storage (OS keychain, plaintext-config fallback) ──────────────
// API keys persist in the OS keychain via utils/keychain.ts. The cache above is
// the synchronous read path (getApiKey); the keychain is the async persistence
// layer (set/load). A non-secret `configuredProviderIds` index in config tells
// us which providers have a key without probing the keychain for every provider.
let _secureKeyStore: SecureStorage | null = null;
function secureKeyStore(): SecureStorage {
  if (!_secureKeyStore) _secureKeyStore = createSecureStorage(config);
  return _secureKeyStore;
}

function addConfiguredProviderId(providerId: string): void {
  const ids = config.get('configuredProviderIds') || [];
  if (!ids.includes(providerId)) {
    config.set('configuredProviderIds', [...ids, providerId]);
  }
}

function removeConfiguredProviderId(providerId: string): void {
  const ids = config.get('configuredProviderIds') || [];
  if (ids.includes(providerId)) {
    config.set('configuredProviderIds', ids.filter(id => id !== providerId));
  }
}

let _migrationPromise: Promise<void> | null = null;
/**
 * One-time migration of legacy PLAINTEXT keys (the `providerApiKeys` array and
 * the very-old single `apiKey` field) into secure storage, then wipe the
 * plaintext from the config file. Idempotent and guarded so concurrent callers
 * share a single run. Each key's plaintext is wiped only after its write to
 * secure storage actually succeeds; any key that fails to persist is retained
 * and `keysSecured` stays false so the next startup retries — the last copy of
 * a secret is never destroyed before a new copy is confirmed.
 */
async function migrateKeysToSecureStorage(): Promise<void> {
  if (config.get('keysSecured')) return;
  // Dedupe concurrent callers (loadApiKey + loadAllApiKeys at startup) onto a
  // single run; cleared in finally so a later un-secured state can re-migrate.
  if (!_migrationPromise) {
    _migrationPromise = (async () => {
      const store = secureKeyStore();
      const legacyArray = config.get('providerApiKeys') || [];
      // Only drain entries we actually persisted; keep failures so the next
      // startup retries instead of destroying the last copy of a key.
      const failed: ProviderApiKey[] = [];
      for (const entry of legacyArray) {
        if (!entry?.providerId || !entry?.apiKey) continue;
        try {
          await store.setApiKey(entry.providerId, entry.apiKey);
          addConfiguredProviderId(entry.providerId);
        } catch {
          failed.push(entry);
        }
      }
      const legacySingle = config.get('apiKey');
      let legacySingleMigrated = false;
      if (legacySingle) {
        try {
          await store.setApiKey('z.ai', legacySingle);
          addConfiguredProviderId('z.ai');
          legacySingleMigrated = true;
        } catch { /* keep the legacy field for retry */ }
      }
      // Wipe only the plaintext that made it into secure storage.
      config.set('providerApiKeys', failed);
      if (legacySingle && legacySingleMigrated) config.set('apiKey', '');
      // Mark secured only when everything migrated; a partial failure retries.
      if (failed.length === 0 && (!legacySingle || legacySingleMigrated)) {
        config.set('keysSecured', true);
      }
    })();
  }
  try { await _migrationPromise; } finally { _migrationPromise = null; }
}

let _sweepPromise: Promise<void> | null = null;
/**
 * If the OS keychain is now available but API keys are still sitting in the
 * plaintext `apiKeys` fallback map (written by utils/keychain.ts while the
 * keychain was unavailable on a prior run), move each into the keychain. The
 * keychain write also deletes the entry from the plaintext fallback map, so a
 * successful sweep leaves no plaintext behind. Cheap no-op when the map is
 * empty or the keychain is unavailable; deduped for concurrent callers. Runs
 * independently of `keysSecured` so a key written during a keychain outage is
 * still swept up later.
 */
async function sweepFallbackKeysToKeychain(): Promise<void> {
  if (!_sweepPromise) {
    _sweepPromise = (async () => {
      const store = secureKeyStore();
      // Only sweep when the keychain is actually usable; otherwise leave the
      // plaintext fallback in place (there's nowhere safer to move it).
      if (!store.isKeychainAvailable || !(await store.isKeychainAvailable())) return;
      const plaintext = config.get('apiKeys') || {};
      for (const [providerId, apiKey] of Object.entries(plaintext)) {
        if (typeof apiKey !== 'string' || !apiKey) continue;
        try {
          await store.setApiKey(providerId, apiKey); // writes keychain + deletes from fallback map
          addConfiguredProviderId(providerId);
        } catch { /* keep the plaintext entry on failure — never lose a key */ }
      }
    })();
  }
  try { await _sweepPromise; } finally { _sweepPromise = null; }
}

export const LANGUAGES: Record<string, string> = {
  'auto': 'Auto-detect',
  'en': 'English',
  'zh': 'Chinese',
  'es': 'Spanish',
  'hi': 'Hindi',
  'ar': 'Arabic',
  'pt': 'Portuguese',
  'fr': 'French',
  'de': 'German',
  'ja': 'Japanese',
  'ru': 'Russian',
  'hr': 'Croatian',
};

export const PROTOCOLS: Record<string, string> = {
  'openai': 'OpenAI Compatible',
  'anthropic': 'Anthropic Protocol',
};

// Get API key for current or specified provider
/**
 * Load API key from config into cache
 */
export async function loadApiKey(providerId?: string): Promise<string> {
  const provider = providerId || config.get('provider');

  // Check environment variable first
  const fromEnv = envApiKey(provider);
  if (fromEnv) {
    apiKeyCache.set(provider, fromEnv);
    return fromEnv;
  }

  const stored = await loadStoredApiKey(provider);
  if (stored) {
    apiKeyCache.set(provider, stored);
    return stored;
  }

  return '';
}

/**
 * A provider's key from the environment: its own variable, and for z.ai the
 * legacy ZAI_API_KEY and ZHIPUAI_API_KEY too; '' when there is none. What
 * loadApiKey reads first, and what `codeep account push` leaves out and names
 * (utils/accountSync.ts) — from process.env, without a keychain read.
 */
export function envApiKey(providerId: string): string {
  const envKey = getProvider(providerId)?.envKey;
  if (envKey && process.env[envKey]) return process.env[envKey]!;
  // Legacy env vars for z.ai
  if (providerId === 'z.ai') return process.env.ZAI_API_KEY || process.env.ZHIPUAI_API_KEY || '';
  return '';
}

/**
 * The key stored on this machine for a provider — in the system keychain, or
 * the plain-text config fallback — and never one from the environment. It is
 * what loadApiKey falls back to after the environment variables, and it
 * leaves the cache alone. `codeep account push` uploads only these
 * (utils/accountSync.ts): a key a shell exports is the shell's, not this
 * machine's to put on codeep.dev.
 */
export async function loadStoredApiKey(providerId: string): Promise<string> {
  // Secure storage (OS keychain). Migrate any legacy plaintext keys first.
  await migrateKeysToSecureStorage();
  const key = await secureKeyStore().getApiKey(providerId);
  // A string or nothing: the plain-text map answers a name like `constructor`
  // with Object's own member.
  return typeof key === 'string' ? key : '';
}

/**
 * Whether keys go to the system keychain — false once Codeep has fallen back
 * to the plain-text config, because there is no keychain or it refused a
 * write. `codeep account sync` says so when the keys it stored went there.
 */
export async function keychainInUse(): Promise<boolean> {
  const store = secureKeyStore();
  return store.isKeychainAvailable ? store.isKeychainAvailable() : true;
}

/**
 * Load API keys for ALL providers into cache
 * Should be called at app startup
 */
export async function loadAllApiKeys(): Promise<void> {
  // Migrate any legacy plaintext keys, then sweep any keychain-fallback plaintext
  // up into the keychain (no-op when none / keychain unavailable), then load all
  // from secure storage using the non-secret configuredProviderIds index.
  await migrateKeysToSecureStorage();
  await sweepFallbackKeysToKeychain();
  const store = secureKeyStore();
  for (const providerId of (config.get('configuredProviderIds') || [])) {
    const key = await store.getApiKey(providerId);
    if (key) apiKeyCache.set(providerId, key);
  }

  // Also check environment variables for each provider
  for (const [providerId, providerConfig] of Object.entries(PROVIDERS)) {
    if (providerConfig.envKey) {
      const envKey = process.env[providerConfig.envKey];
      if (envKey) {
        apiKeyCache.set(providerId, envKey);
      }
    }
  }
  
  // Legacy env vars for z.ai (the legacy `apiKey` config field is migrated into
  // secure storage by migrateKeysToSecureStorage above).
  if (!apiKeyCache.get('z.ai')) {
    if (process.env.ZAI_API_KEY) {
      apiKeyCache.set('z.ai', process.env.ZAI_API_KEY);
    } else if (process.env.ZHIPUAI_API_KEY) {
      apiKeyCache.set('z.ai', process.env.ZHIPUAI_API_KEY);
    }
  }
}

/**
 * Get API key synchronously from cache (must call loadAllApiKeys first)
 */
export function getApiKey(providerId?: string): string {
  const provider = providerId || config.get('provider');
  return apiKeyCache.get(provider) || '';
}

/**
 * Set API key — persists to secure storage (OS keychain), never plaintext.
 * Returns a promise, but updates the synchronous cache first so callers that
 * fire-and-forget still see the key immediately via getApiKey().
 */
export async function setApiKey(key: string, providerId?: string): Promise<void> {
  const provider = providerId || config.get('provider');

  // Update cache immediately so synchronous getApiKey() works right away.
  apiKeyCache.set(provider, key);

  // Persist to secure storage (keychain, or plaintext-config fallback if the
  // keychain is unavailable — utils/keychain.ts warns in that case). Let a hard
  // persistence failure propagate so callers can report it instead of claiming
  // success; the index + secured flag are set only after a confirmed write.
  await secureKeyStore().setApiKey(provider, key);
  addConfiguredProviderId(provider);
  // No plaintext key was written here, so the store is already "secured".
  config.set('keysSecured', true);
}

export function getMaskedApiKey(providerId?: string): string {
  const key = getApiKey(providerId);
  if (key.length > 4) {
    return '*'.repeat(key.length - 4) + key.slice(-4);
  }
  return key;
}

/**
 * Get list of providers that have API keys configured
 */
export function getConfiguredProviders(): { id: string; name: string }[] {
  const ids = config.get('configuredProviderIds') || [];
  return ids.map(id => ({ id, name: providerInfo(id)?.name || id }));
}

/**
 * Whether automatic cloud uploads are allowed (usage stats, session
 * transcripts, progress, memory notes). Opt out via the `telemetry: false`
 * config flag, the CODEEP_NO_TELEMETRY env var, or the cross-tool DO_NOT_TRACK
 * convention. Explicit `codeep account push/sync` commands are user-initiated
 * and are NOT gated by this.
 */
function envForcesTelemetryOff(): boolean {
  const off = (v?: string) => !!v && !/^(0|false|no|off)$/i.test(v.trim());
  return off(process.env.CODEEP_NO_TELEMETRY) || off(process.env.DO_NOT_TRACK);
}

export function isTelemetryEnabled(): boolean {
  if (envForcesTelemetryOff()) return false;
  return config.get('telemetry') !== false;
}

/**
 * True when an env var (CODEEP_NO_TELEMETRY / DO_NOT_TRACK) is forcing telemetry
 * off — in which case the `telemetry` config flag can't turn it back on. Lets
 * the /telemetry command explain why a toggle had no effect.
 */
export function telemetryForcedOffByEnv(): boolean {
  return envForcesTelemetryOff();
}

/**
 * Whether syncing API keys to the cloud is allowed. OFF by default (opt-in):
 * unlike telemetry, this also gates the EXPLICIT `codeep account push` and the
 * key-download half of `account sync`, because pushing a key stores it
 * server-readable. The CODEEP_NO_KEY_SYNC env var forces it off as an
 * org-policy hard switch the config flag can't override.
 */
function envForcesKeySyncOff(): boolean {
  const off = (v?: string) => !!v && !/^(0|false|no|off)$/i.test(v.trim());
  return off(process.env.CODEEP_NO_KEY_SYNC);
}

export function isKeySyncEnabled(): boolean {
  if (envForcesKeySyncOff()) return false;
  return config.get('syncKeysToCloud') === true; // default OFF — must be explicitly true
}

/**
 * True when CODEEP_NO_KEY_SYNC is forcing key sync off — so the `syncKeysToCloud`
 * flag can't turn it back on. Lets the /keysync command explain why a toggle had
 * no effect.
 */
export function keySyncForcedOffByEnv(): boolean {
  return envForcesKeySyncOff();
}

/**
 * Clear API key for a specific provider.
 *
 * Resolves `true` once the key is gone from secure storage. A keychain that
 * refuses the delete is swallowed a layer down (keychain.ts logs it at debug),
 * so the outcome is verified by reading the key back: when it is still there
 * nothing is changed and this resolves `false` — the caller has to say so
 * rather than report a logout that left the key on disk.
 */
export async function clearApiKey(providerId: string): Promise<boolean> {
  const store = secureKeyStore();
  try { await store.deleteApiKey(providerId); } catch { /* verified below */ }
  if (await store.hasApiKey(providerId)) return false;

  apiKeyCache.delete(providerId);
  removeConfiguredProviderId(providerId);
  return true;
}

export async function isConfiguredAsync(providerId?: string): Promise<boolean> {
  const key = await loadApiKey(providerId);
  return Boolean(key);
}

export function isConfigured(providerId?: string): boolean {
  return Boolean(getApiKey(providerId));
}

// Get current provider info
export function getCurrentProvider(): { id: string; name: string } {
  let providerId = config.get('provider');
  let provider = providerInfo(providerId);

  // If stored provider no longer exists in registry, fall back to the first one the registry DECLARES (not the first it
  // shows in the pickers: that is another order)
  if (!provider) {
    const fallback = providerIds()[0];
    if (fallback) {
      providerId = fallback;
      provider = providerInfo(fallback);
      config.set('provider', fallback);
    }
  }

  return {
    id: providerId,
    name: provider?.name || providerId,
  };
}

// Set provider and update model/protocol to defaults
export function setProvider(providerId: string): boolean {
  // Whether the provider exists and its default model come from the registry (step 3.3c, G3), and so does the protocol it starts
  // on (step 3.3d, H9): the stored protocol is the 3.x name (`openai` / `anthropic`, not a ProtocolId). A provider that offers
  // none the CLI can store is refused like an unknown one, before anything is written.
  const provider = providerInfo(providerId);
  const protocol = defaultStoredProtocol(providerId);
  if (!provider || !protocol) return false;
  
  config.set('provider', providerId);
  config.set('model', provider.defaultModel);
  config.set('protocol', protocol);
  
  // Load API key for the new provider into cache
  // This is async but we fire-and-forget since the key will be loaded before next API call
  loadApiKey(providerId).catch(() => { /* key will be fetched again on next API call */ });
  
  return true;
}

// Get models for current provider
export function getModelsForCurrentProvider(): Record<string, string> {
  const providerId = config.get('provider');
  const provider = providerInfo(providerId);
  if (!provider) return {};

  const models: Record<string, string> = {};
  for (const model of provider.models) {
    models[model.id] = `${model.name} - ${model.description}`;
  }
  return models;
}

/**
 * Fetch the full OpenRouter model catalog (100+ entries) including pricing.
 * Cached for 5 minutes per process — the catalog changes daily-ish, not
 * per-keystroke. Returns null on network / parse failure so callers fall
 * back to the hardcoded shortlist in `providers.ts`.
 */
interface OpenRouterModelEntry {
  id: string;
  name?: string;
  description?: string;
  pricing?: { prompt?: string; completion?: string };
  context_length?: number;
}
let openRouterCache: { fetchedAt: number; models: { id: string; name: string; description: string }[] } | null = null;
const OPENROUTER_CACHE_TTL_MS = 5 * 60 * 1000;

export async function fetchOpenRouterModels(apiKey?: string): Promise<{ id: string; name: string; description: string }[] | null> {
  if (openRouterCache && Date.now() - openRouterCache.fetchedAt < OPENROUTER_CACHE_TTL_MS) {
    return openRouterCache.models;
  }
  try {
    const headers: Record<string, string> = { 'Accept': 'application/json' };
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
    const res = await fetch('https://openrouter.ai/api/v1/models', {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const data = await res.json() as { data?: OpenRouterModelEntry[] };
    if (!Array.isArray(data.data)) return null;

    // Format pricing for the dropdown description so users can pick cheap
    // models without leaving the picker. OpenRouter returns USD-per-token
    // as strings like "0.000003" — multiply by 1M for the per-1M figure
    // most users think in.
    const models = data.data
      .filter(m => typeof m.id === 'string')
      .map(m => {
        const inPrice = m.pricing?.prompt ? Number(m.pricing.prompt) * 1_000_000 : null;
        const outPrice = m.pricing?.completion ? Number(m.pricing.completion) * 1_000_000 : null;
        const priceStr = inPrice !== null && outPrice !== null
          ? ` · $${inPrice.toFixed(2)} in / $${outPrice.toFixed(2)} out per 1M`
          : '';
        const ctxStr = m.context_length ? ` · ${Math.round(m.context_length / 1000)}K ctx` : '';
        return {
          id: m.id,
          name: m.name ?? m.id,
          description: (m.description?.slice(0, 80) ?? 'OpenRouter model') + priceStr + ctxStr,
        };
      });
    openRouterCache = { fetchedAt: Date.now(), models };
    return models;
  } catch {
    return null;
  }
}

export async function fetchOllamaModels(baseUrl?: string): Promise<{ id: string; name: string; description: string }[] | null> {
  const url = (baseUrl || config.get('ollamaUrl') || 'http://localhost:11434').replace(/\/$/, '');
  try {
    const res = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const data = await res.json() as { models?: { name: string; size?: number }[] };
    if (!data.models) return null;
    return data.models.map(m => ({
      id: m.name,
      name: m.name,
      description: m.size ? `${(m.size / 1e9).toFixed(1)} GB` : 'local model',
    }));
  } catch {
    return null;
  }
}

/**
 * Fetch the model list from an OpenAI-compatible server's `/models`
 * endpoint (vLLM, LiteLLM, LM Studio, etc.). `baseUrl` is the full base
 * (e.g. http://host:8000/v1). Returns null on error.
 */
export async function fetchOpenAiCompatibleModels(baseUrl: string, apiKey?: string): Promise<{ id: string; name: string; description: string }[] | null> {
  const base = (baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) return null;
  try {
    const headers: Record<string, string> = {};
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
    const res = await fetch(`${base}/models`, { headers, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const data = await res.json() as { data?: { id: string }[] };
    if (!Array.isArray(data.data)) return null;
    return data.data.map(m => ({ id: m.id, name: m.id, description: '' }));
  } catch {
    return null;
  }
}

/**
 * Resolve the effective OpenAI-protocol base URL for a provider, honoring
 * user overrides the static provider table can't express:
 *   - ollama  → configured `ollamaUrl` + /v1
 *   - custom  → configured `customBaseUrl` (full base, e.g. http://host:8000/v1)
 *   - openai  → the OPENAI_BASE_URL env var, if set (OpenAI-SDK convention)
 * Falls back to the address of the provider's entry for the stored protocol
 * (the registry, src/config/providerRequest.ts; null for a provider it does not
 * know, a protocol the provider does not offer, and a name like `constructor`).
 * Only the `openai` protocol takes overrides; the anthropic protocol takes the
 * entry's address as it is.
 */
export function resolveBaseUrl(providerId: string, protocol: 'openai' | 'anthropic'): string | null {
  const fallback = defaultBaseUrlFor(providerId, protocol);
  if (protocol !== 'openai') return fallback;
  if (providerId === 'ollama') {
    const u = (config.get('ollamaUrl') || 'http://localhost:11434').replace(/\/+$/, '');
    return `${u}/v1`;
  }
  if (providerId === 'custom') {
    const u = (config.get('customBaseUrl') || '').trim().replace(/\/+$/, '');
    return u || fallback;
  }
  if (providerId === 'openai') {
    const env = (process.env.OPENAI_BASE_URL || '').trim().replace(/\/+$/, '');
    if (env) return env;
  }
  return fallback;
}

/**
 * The endpoint an agent turn on this provider+model goes to right now — the
 * switch (env over config), the provider's entries, the model's `supports.responses`
 * and the resolved base URL, decided by selectAgentWire() (src/config/providerWire.ts,
 * step 3.3d). Anything not on the OpenAI protocol is 'chat' by definition. For
 * display (/thinking); agentChat reads the same inputs itself.
 */
export function agentOpenAIWire(
  providerId: string,
  model: string,
  protocol: 'openai' | 'anthropic' = config.get('protocol'),
): OpenAIWire {
  if (protocol !== 'openai') return 'chat';
  return selectAgentWire(providerId, model, {
    storedProtocol: protocol,
    resolvedBaseUrl: resolveBaseUrl(providerId, 'openai'),
    setting: openAIWireSetting(config.get('openaiWireApi')),
  }).wire;
}

// Generate unique session ID
function generateSessionId(): string {
  const date = new Date().toISOString().split('T')[0];
  return `session-${date}-${randomUUID().slice(0, 8)}`;
}

// Get or create current session ID
export function getCurrentSessionId(): string {
  let sessionId = config.get('currentSessionId');
  if (!sessionId) {
    sessionId = generateSessionId();
    config.set('currentSessionId', sessionId);
  }
  return sessionId;
}

// Start new session
export function startNewSession(): string {
  const sessionId = generateSessionId();
  config.set('currentSessionId', sessionId);
  return sessionId;
}

// Auto-save debounce state. The target session is fixed when the save is
// requested, not when the timer fires: by then the user may have loaded or
// started another conversation, and this history would overwrite its file.
let autoSaveTimeout: ReturnType<typeof setTimeout> | null = null;
let pendingAutoSave: { history: Message[]; projectPath?: string; sessionId: string } | null = null;

function writePendingAutoSave(): boolean {
  if (!pendingAutoSave) return false;
  const { sessionId, history, projectPath } = pendingAutoSave;
  pendingAutoSave = null;
  return saveSession(sessionId, history, projectPath);
}

// Auto-save a conversation (debounced - saves max every 5 seconds).
// Pass the id of the conversation the history belongs to. The global
// currentSessionId is only the fallback: it names one conversation, and
// callers holding another (a loaded session, a second conversation) would
// otherwise save over it.
export function autoSaveSession(history: Message[], projectPath?: string, sessionId?: string): boolean {
  if (!config.get('autoSave') || history.length === 0) {
    return false;
  }

  const target = sessionId || getCurrentSessionId();
  // Only one save is held back at a time. One queued for a different
  // conversation would be dropped by the overwrite below, so write it now.
  if (pendingAutoSave && (pendingAutoSave.sessionId !== target || pendingAutoSave.projectPath !== projectPath)) {
    writePendingAutoSave();
  }
  pendingAutoSave = { history, projectPath, sessionId: target };
  
  // If already scheduled, don't reschedule
  if (autoSaveTimeout) {
    return true;
  }
  
  // Schedule save after 5 seconds
  autoSaveTimeout = setTimeout(() => {
    autoSaveTimeout = null;
    writePendingAutoSave();
  }, 5000);
  
  return true;
}

// Write any debounced save now. Anything about to exit must call this: the
// 5-second timer never fires once the process is gone.
export function flushAutoSave(): boolean {
  if (autoSaveTimeout) {
    clearTimeout(autoSaveTimeout);
    autoSaveTimeout = null;
  }
  return writePendingAutoSave();
}

// Session management

/**
 * Why a session name cannot be used, or null when it can. A session is kept
 * as <name>.json inside the sessions directory, so a name holding a path
 * separator (`../../x`, `feature/auth`) would read or write a file elsewhere.
 * A backslash is a separator only on Windows; elsewhere it is an ordinary
 * filename character, and sessions named with one already exist.
 */
export function sessionNameProblem(name: string): string | null {
  if (!name || !name.trim()) return 'Session name cannot be empty.';
  if (sep === '\\') {
    if (/[\/\\]/.test(name)) return `Session name "${name}" cannot contain "/" or "\\".`;
  } else if (name.includes('/')) {
    return `Session name "${name}" cannot contain "/".`;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f]/.test(name)) return 'Session name cannot contain control characters.';
  if (name === '.' || name === '..') return `Session name "${name}" is not allowed.`;
  return null;
}

/** The file a session is kept in, or null for a name that would leave the sessions directory. */
function sessionFile(name: string, projectPath?: string): string | null {
  if (sessionNameProblem(name)) return null;
  const sessionsDir = getSessionsDir(projectPath);
  const filePath = join(sessionsDir, `${name}.json`);
  return dirname(resolve(filePath)) === resolve(sessionsDir) ? filePath : null;
}

/** A session is a conversation; none is anywhere near this large. */
const MAX_SESSION_BYTES = 64 * 1024 * 1024;

/**
 * A session file, parsed. Sessions kept in a project (`.codeep/sessions`) can
 * arrive with a cloned repo and their messages are sent to the provider as
 * history, so a symlink — outside the project or inside it — is not followed.
 * Every session is read this way, the global ones too: there is no special case
 * for the global sessions directory, because it is not always the user's alone.
 * When the configuration directory falls back to `<cwd>/.codeep` (the standard
 * one cannot be used), or CODEEP_CONFIG_DIR points into a project, the global
 * sessions directory IS the project's, and a committed `sessions/x.json ->
 * ~/.aws/credentials` would be followed by a plain read.
 *
 * The reader needs a root to walk down from: the project when the file lies in
 * its `.codeep` (every directory from the project down must be a real one), the
 * global sessions folder otherwise (the root may itself be a link, as with a
 * dotfiles setup; the session files in it may not). Throws when the file cannot be
 * read, like the readFileSync + JSON.parse it replaces.
 */
function readSession(filePath: string, projectPath?: string): Session {
  const target = resolve(filePath);
  const project = projectPath ? resolve(projectPath) : undefined;
  // The global sessions FOLDER may be a link (a dotfiles setup); the file in it may not.
  // The project is the root only for files below its own `.codeep`: started from a
  // directory ABOVE the configuration directory (a terminal opened in ~), the global
  // sessions lie below the project path too, and walking down from there would
  // refuse the dotfiles link that the sentence above allows.
  const root = project !== undefined && isBelow(join(project, '.codeep'), target) ? project : GLOBAL_SESSIONS_DIR;
  const read = readProjectFile(root, filePath, { maxBytes: MAX_SESSION_BYTES });
  if (!read) throw new Error('not a regular session file');
  return JSON.parse(read.text) as Session;
}

/** True when `target` lies strictly below `root` by name. */
function isBelow(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export function saveSession(name: string, history: Message[], projectPath?: string): boolean {
  try {
    // Derive a human-readable title from the first user message
    const firstUserMsg = history.find(m => m.role === 'user');
    const title = firstUserMsg
      ? firstUserMsg.content.replace(/\n/g, ' ').trim().slice(0, 60)
      : name;
    const filePath = sessionFile(name, projectPath);
    if (!filePath) {
      logSession('save', name, false);
      return false;
    }
    // Preserve an existing aiTitle across re-saves so we don't regenerate.
    let existingAiTitle: string | undefined;
    if (existsSync(filePath)) {
      try {
        const prev = readSession(filePath, projectPath);
        existingAiTitle = prev.aiTitle;
      } catch { /* ignore corrupt prior file */ }
    }
    const session: Session = {
      name,
      title,
      aiTitle: existingAiTitle,
      history,
      createdAt: new Date().toISOString(),
    };
    writeFileNoFollow(filePath, JSON.stringify(session, null, 2), 'private');
    logSession('save', name, true);

    // Fire-and-forget: generate an AI title once the session has enough
    // content. The orchestrator early-returns if one already exists, so
    // this is a no-op on every save after the first successful generation.
    // Gated by autoSessionTitle so privacy/cost-conscious users can opt out
    // of the (small, background) API call entirely.
    if (config.get('autoSessionTitle') !== false
        && !existingAiTitle
        && history.filter(m => m.role !== 'system').length >= 3) {
      void maybeGenerateSessionTitle(name, projectPath).catch(() => {});
    }

    // Fire-and-forget: when the user opted into profile learning, observe the
    // session and merge durable facts into ~/.codeep/profile.learned.md.
    // Throttled + single-flight inside maybeLearnUserProfile, so the 5s
    // autosave cadence doesn't spawn an LLM call every tick. Default off.
    if (config.get('autoLearnProfile') === true
        && history.filter(m => m.role !== 'system').length >= 4) {
      void import('../utils/userProfile.js')
        .then(({ maybeLearnUserProfile }) => maybeLearnUserProfile(name, history, projectPath))
        .catch(() => {});
    }
    return true;
  } catch (error) {
    logSession('save', name, false);
    return false;
  }
}

// Guard against concurrent title generation for the same session during
// the 5s autosave cadence — only one in-flight call per session name.
const titlesInFlight = new Set<string>();

/**
 * Generate and persist an AI title for a session, if it doesn't have
 * one yet. Safe to call repeatedly — early-returns when aiTitle exists
 * or a generation is already in flight.
 */
export async function maybeGenerateSessionTitle(name: string, projectPath?: string): Promise<void> {
  if (titlesInFlight.has(name)) return;
  const filePath = sessionFile(name, projectPath);
  if (!filePath || !existsSync(filePath)) return;

  let data: Session;
  try {
    data = readSession(filePath, projectPath);
  } catch {
    return;
  }
  if (data.aiTitle) return;

  titlesInFlight.add(name);
  try {
    const { generateSessionTitle } = await import('../utils/sessionTitles.js');
    const aiTitle = await generateSessionTitle(data.history);
    if (aiTitle) {
      // Re-read in case the session was re-saved while we were generating,
      // so we don't clobber newer history with our stale copy.
      try {
        const fresh = readSession(filePath, projectPath);
        fresh.aiTitle = aiTitle;
        writeFileNoFollow(filePath, JSON.stringify(fresh, null, 2), 'private');
      } catch { /* ignore */ }
    }
  } finally {
    titlesInFlight.delete(name);
  }
}

export function loadSession(name: string, projectPath?: string): Message[] | null {
  try {
    const filePath = sessionFile(name, projectPath);
    if (filePath && existsSync(filePath)) {
      const data = readSession(filePath, projectPath);
      logSession('load', name, true);
      return data.history;
    }
    logSession('load', name, false);
    return null;
  } catch (error) {
    logSession('load', name, false);
    return null;
  }
}

export function listSessions(projectPath?: string): string[] {
  try {
    const sessionsDir = getSessionsDir(projectPath);
    return readdirSync(sessionsDir)
      .filter(f => f.endsWith('.json'))
      .map(f => f.replace('.json', ''))
      .sort();
  } catch {
    return [];
  }
}

export function deleteSession(name: string, projectPath?: string): boolean {
  try {
    const filePath = sessionFile(name, projectPath);
    if (filePath && existsSync(filePath)) {
      unlinkSync(filePath);
      logSession('delete', name, true);
      return true;
    }
    logSession('delete', name, false);
    return false;
  } catch (error) {
    logSession('delete', name, false);
    return false;
  }
}

/**
 * True when `name` already belongs to a saved conversation other than
 * `currentName`'s. A name differing only in case can resolve to the same file
 * on a case-insensitive disk; that is the same conversation, not a clash.
 * Inodes are compared as bigints: on Windows they can exceed 2^53.
 */
export function sessionNameTaken(name: string, currentName: string, projectPath?: string): boolean {
  if (name === currentName) return false;
  const target = sessionFile(name, projectPath);
  if (!target || !existsSync(target)) return false;
  const current = sessionFile(currentName, projectPath);
  if (!current || !existsSync(current)) return true;
  const a = statSync(target, { bigint: true });
  const b = statSync(current, { bigint: true });
  return a.ino !== b.ino || a.dev !== b.dev;
}

export function renameSession(oldName: string, newName: string, projectPath?: string): boolean {
  try {
    const sessionsDir = getSessionsDir(projectPath);
    const oldPath = sessionFile(oldName, projectPath);
    const newPath = sessionFile(newName, projectPath);
    
    if (!oldPath || !newPath || !existsSync(oldPath)) {
      logSession('rename', `${oldName} -> ${newName}`, false);
      return false;
    }
    
    // Renaming onto itself changes nothing.
    if (newName === oldName) {
      logSession('rename', `${oldName} -> ${newName}`, true);
      return true;
    }

    // Never replace another saved conversation: it would be gone for good.
    if (sessionNameTaken(newName, oldName, projectPath)) {
      logSession('rename', `${oldName} -> ${newName}`, false);
      return false;
    }

    // Read existing session
    const data = readSession(oldPath, projectPath);
    data.name = newName;

    // Write the renamed copy aside, move the session, then put the copy in
    // place. The old file is not touched until the move: writing the new
    // name into it first left a failed move (`feature/auth`) with a session
    // that lists under a name it cannot be loaded by. Writing the new path
    // and unlinking the old one would delete the session when a case-only
    // rename makes both one file.
    const staged = join(sessionsDir, `.${randomUUID()}.rename.tmp`);
    writePrivateFile(staged, JSON.stringify(data, null, 2));
    try {
      renameSync(oldPath, newPath);
      renameSync(staged, newPath);
    } finally {
      if (existsSync(staged)) unlinkSync(staged);
    }
    
    // Update current session ID if it was the renamed one
    if (config.get('currentSessionId') === oldName) {
      config.set('currentSessionId', newName);
    }

    // A debounced save still aimed at the old name would bring the old file
    // back beside the renamed one.
    if (pendingAutoSave?.sessionId === oldName && getSessionsDir(pendingAutoSave.projectPath) === sessionsDir) {
      pendingAutoSave.sessionId = newName;
    }
    
    logSession('rename', `${oldName} -> ${newName}`, true);
    return true;
  } catch (error) {
    logSession('rename', `${oldName} -> ${newName}`, false);
    return false;
  }
}

export function getSessionInfo(name: string, projectPath?: string): { name: string; createdAt: string; messageCount: number } | null {
  try {
    const filePath = sessionFile(name, projectPath);
    if (filePath && existsSync(filePath)) {
      const data = readSession(filePath, projectPath);
      return {
        name: data.name,
        createdAt: data.createdAt,
        messageCount: data.history.length,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export interface SessionInfo {
  name: string;
  title: string;
  createdAt: string;
  messageCount: number;
  fileSize: number;
}

/**
 * List all sessions with metadata, sorted by date (newest first)
 */
export function listSessionsWithInfo(projectPath?: string): SessionInfo[] {
  try {
    const sessionsDir = getSessionsDir(projectPath);
    const files = readdirSync(sessionsDir).filter(f => f.endsWith('.json'));
    
    const sessions: SessionInfo[] = [];
    
    for (const file of files) {
      const filePath = join(sessionsDir, file);
      try {
        const stat = statSync(filePath);
        const data = readSession(filePath, projectPath);
        const sessionName = data.name || file.replace('.json', '');
        // Title priority: AI-generated one-liner > stored title > first
        // user message > session name. aiTitle reads far better in
        // /sessions + /recall ("OAuth2 migration" vs "help me with the…").
        const firstUserMsg = data.history?.find(m => m.role === 'user');
        const title = data.aiTitle
          || data.title
          || (firstUserMsg ? firstUserMsg.content.replace(/\n/g, ' ').trim().slice(0, 60) : null)
          || sessionName;
        sessions.push({
          name: sessionName,
          title,
          createdAt: data.createdAt || stat.mtime.toISOString(),
          messageCount: data.history?.length || 0,
          fileSize: stat.size,
        });
      } catch {
        // Skip invalid session files
      }
    }
    
    // Sort by date, newest first
    return sessions.sort((a, b) => 
      new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  } catch {
    return [];
  }
}

// Project permission management
//
// Grants live only in the user's global config, which no repository can
// write. Older versions also stored them in the project's own
// `.codeep/config.json`; that file can arrive with a cloned repo, and no rule
// about its contents holds up (a relative `path` resolves against wherever
// Codeep was started), so a grant there no longer counts. A user who granted
// access with an older version is asked once more.

/** The project's own config file, without creating anything. */
function localConfigFile(projectPath: string): string | null {
  return isProjectDirectory(projectPath) ? join(projectPath, '.codeep', 'config.json') : null;
}

function grantMatches(perm: unknown, projectPath: string): perm is ProjectPermission {
  return !!perm && typeof perm === 'object'
    && typeof (perm as ProjectPermission).path === 'string'
    && isAbsolute((perm as ProjectPermission).path)
    && resolve((perm as ProjectPermission).path) === resolve(projectPath);
}

/**
 * Get the permission the user granted for a project.
 */
export function getProjectPermission(projectPath: string): ProjectPermission | null {
  const permissions: ProjectPermission[] = config.get('projectPermissions') || [];
  return permissions.find((p) => grantMatches(p, projectPath)) ?? null;
}

/**
 * Record a permission grant in the global config.
 */
export function setProjectPermission(projectPath: string, read: boolean, write: boolean): void {
  const permission: ProjectPermission = {
    path: resolve(projectPath),
    readPermission: read,
    writePermission: write,
    grantedAt: new Date().toISOString(),
  };
  const permissions: ProjectPermission[] = (config.get('projectPermissions') || []).filter(
    (p: ProjectPermission) => !grantMatches(p, projectPath),
  );
  permissions.push(permission);
  config.set('projectPermissions', permissions);
}

/**
 * Remove a project's permission from the global config. A grant an older
 * version wrote into the project for this same directory is removed too, so
 * it does not linger in a file that may be committed.
 */
export function removeProjectPermission(projectPath: string): boolean {
  let removed = false;
  const permissions: ProjectPermission[] = config.get('projectPermissions') || [];
  const kept = permissions.filter((p) => !grantMatches(p, projectPath));
  if (kept.length !== permissions.length) {
    config.set('projectPermissions', kept);
    removed = true;
  }

  const configPath = localConfigFile(projectPath);
  if (configPath && existsSync(configPath)) {
    try {
      // A file that came with the repo: not through a symlink of any kind.
      const read = readProjectFile(projectPath, configPath);
      const data = read ? JSON.parse(read.text) as LocalProjectConfig : null;
      if (data && typeof data === 'object' && grantMatches(data.permission, projectPath)) {
        delete data.permission;
        writeProjectFile(projectPath, configPath, JSON.stringify(data, null, 2));
      }
    } catch {
      // Unreadable, symlinked or unwritable: it no longer grants anything.
    }
  }
  return removed;
}

export function hasReadPermission(projectPath: string): boolean {
  const perm = getProjectPermission(projectPath);
  return perm?.readPermission === true;
}

export function hasWritePermission(projectPath: string): boolean {
  const perm = getProjectPermission(projectPath);
  return perm?.writePermission === true;
}

export function getGithubId(): string {
  return config.get('githubId') || '';
}

export function setGithubAccount(githubId: string, username: string): void {
  config.set('githubId', githubId);
  config.set('githubUsername', username);
}

export function getSyncToken(): string {
  return config.get('syncToken') || '';
}

export function setSyncToken(token: string): void {
  config.set('syncToken', token);
}

export function getDeviceId(): string {
  let id = config.get('deviceId') || '';
  if (!id) {
    id = randomUUID().replace(/-/g, '');
    config.set('deviceId', id);
  }
  return id;
}

// ─── Profiles ─────────────────────────────────────────────────────────────────

function getProfilesDir(): string {
  const dir = join(GLOBAL_BASE_DIR, 'profiles');
  ensurePrivateDir(dir);
  return dir;
}

export interface Profile {
  name: string;
  createdAt: string;
  provider: string;
  model: string;
  protocol: 'openai' | 'anthropic';
  temperature: number;
  maxTokens: number;
  language: string;
  agentMode: AgentMode;
  agentConfirmation: 'always' | 'dangerous' | 'never';
  agentAutoCommit: boolean;
}

export function saveProfile(name: string): boolean {
  try {
    const profile: Profile = {
      name,
      createdAt: new Date().toISOString(),
      provider: config.get('provider'),
      model: config.get('model'),
      protocol: config.get('protocol'),
      temperature: config.get('temperature'),
      maxTokens: config.get('maxTokens'),
      language: config.get('language'),
      agentMode: config.get('agentMode'),
      agentConfirmation: config.get('agentConfirmation'),
      agentAutoCommit: config.get('agentAutoCommit'),
    };
    writePrivateFile(join(getProfilesDir(), `${name}.json`), JSON.stringify(profile, null, 2));
    return true;
  } catch {
    return false;
  }
}

export function loadProfile(name: string): Profile | null {
  try {
    const filePath = join(getProfilesDir(), `${name}.json`);
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, 'utf-8')) as Profile;
  } catch {
    return null;
  }
}

export function applyProfile(profile: Profile): void {
  config.set('provider', profile.provider);
  // A profile saved before a vendor retired a model would otherwise restore an
  // id the picker no longer offers. Normalize it exactly like the startup
  // migration does — dynamic OpenRouter/Ollama/custom ids are never rewritten.
  config.set('model', replacementFor(profile.provider, profile.model) ?? profile.model);
  config.set('protocol', profile.protocol);
  config.set('temperature', profile.temperature);
  config.set('maxTokens', profile.maxTokens);
  config.set('language', profile.language);
  config.set('agentMode', profile.agentMode);
  config.set('agentConfirmation', profile.agentConfirmation);
  config.set('agentAutoCommit', profile.agentAutoCommit);
}

export function listProfiles(): string[] {
  try {
    return readdirSync(getProfilesDir())
      .filter(f => f.endsWith('.json'))
      .map(f => f.replace('.json', ''))
      .sort();
  } catch {
    return [];
  }
}

export function deleteProfile(name: string): boolean {
  try {
    const filePath = join(getProfilesDir(), `${name}.json`);
    if (!existsSync(filePath)) return false;
    unlinkSync(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a key can survive being put in an HTTP header.
 *
 * `fetch` encodes header values as Latin-1 and throws "Cannot convert argument
 * to a ByteString" on anything outside it. A key pasted from a web page or a
 * chat message can pick up a non-breaking space, a zero-width character or a
 * curly quote, and the resulting failure names neither the key nor the
 * character — only "the character at index N", counted across the whole header
 * value with `Bearer ` included, which is not where anyone would look.
 *
 * Returns null when the key is fine, or a description that locates the problem
 * without ever reproducing the key itself.
 */
export function describeUnsendableKey(apiKey: string): string | null {
  for (let i = 0; i < apiKey.length; i++) {
    const code = apiKey.charCodeAt(i);
    if (code > 0xFF) {
      const name = code === 0x200B ? 'a zero-width space'
        : code === 0x2018 || code === 0x2019 ? 'a curly quote'
        : code === 0x201C || code === 0x201D ? 'a curly double quote'
        : `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
      return `character ${i + 1} of the key is ${name}, which cannot be sent in an HTTP header`;
    }
    // 0xA0 is inside Latin-1 and technically sendable, but a non-breaking space
    // in a key is never intentional and produces a 401 that reads as a bad key.
    if (code === 0xA0) {
      return `character ${i + 1} of the key is a non-breaking space — probably picked up when copying`;
    }
  }
  return null;
}
