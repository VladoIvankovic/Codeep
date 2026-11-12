import type Conf from 'conf';
import { existsSync, readdirSync, readFileSync, unlinkSync, statSync, renameSync } from 'fs';
import { join, dirname, relative, resolve, sep, isAbsolute } from 'path';
import { randomUUID } from 'crypto';

import { defaultBaseUrlFor } from './providerRequest';
import { defaultStoredProtocol, firstUsableProviderId, offeredStoredProtocols, providerFor, providerInfo, providerKind, replacementFor } from './providerRegistry';
import { coherentSelection } from './selection';
import { disabledInFile, unavailableProviderSentence } from './providerFile';
import { ollamaRootOf } from './ollamaAddress';
import { openAIWireSetting, type OpenAIWire } from './openaiWire';
import { selectAgentWire } from './providerWire';
import { logSession } from '../utils/logger';
import { createSecureStorage, type SecureStorage } from '../utils/keychain';
import { isSafeProjectDir, readProjectFile, writeFileNoFollow, writeProjectFile } from '../utils/projectPaths';
import { ensurePrivateDir, writePrivateFile } from '../utils/privateFiles';
import { configStoreKind, openConfigStore } from './configStore';
import { createKeyStore } from './keyStore';
import type { KeyConfig, KeyStore, MoveSlotResult } from './keyStore';
import { originOf } from './keyOrigin';
import { adoptionOriginOf } from './adoptionOrigin';
import type { AdoptionOverrides } from './adoptionOrigin';
import { missingKeySentence } from './keyApproval';
import type { ApprovedTriple } from './keyApproval';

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
  /** Step 3.4 (SCHEMA 16.2): the non-secret index of the SLOTS `<provider id>@<origin>` that have a key stored. It replaces `configuredProviderIds` as the
   *  source of truth; the old list is still READ (to adopt a 3.x record once) and no longer written. */
  configuredProviders: string[];
  /** Step 3.4 (SCHEMA 16.3): the (provider id, origin, variable) triples the user approved for reading an environment variable. Read and written only
   *  when the configuration is a real one (not the throw-away `ephemeral` store); a configuration inside a project is never used. */
  approvedEnvKeys: ApprovedTriple[];
  /** True once legacy plaintext keys (providerApiKeys / apiKey) have been
   *  migrated into secure storage and wiped from the config file. */
  keysSecured: boolean;
  /** Plaintext fallback key map used by utils/keychain.ts ONLY when the OS
   *  keychain is unavailable. Swept into the keychain once it becomes available
   *  (see keyStore.ts `sweepBoundPlaintext`). Since step 3.4 the entries are keyed by the SLOT `<id>@<origin>`; an old entry keyed by the bare id
   *  is only read (adopted once), never deleted. Empty {} on keychain-capable systems. */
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
    configuredProviders: [],
    approvedEnvKeys: [],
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

// ── Secure key storage (OS keychain, plaintext-config fallback) ──────────────
// Keys belong to a SLOT, `<provider id>@<origin>` (step 3.4, SCHEMA 16): utils/keychain.ts stores them under that name, config/keyStore.ts is the
// one resolver (approved environment variable first, then the stored key) and the one place that adopts a 3.x record. This module gives it the
// configuration, the storage, the environment and the two facts it cannot know, and exposes the functions the rest of the program calls.
// None of them answers for a provider id alone: they all take the ORIGIN the key is for (`keyOriginOf` is the one helper that works out where a
// provider sends today).
let _secureKeyStore: SecureStorage | null = null;
function secureKeyStore(): SecureStorage {
  if (!_secureKeyStore) _secureKeyStore = createSecureStorage(config);
  return _secureKeyStore;
}

let _keyStore: KeyStore | null = null;
function keyStore(): KeyStore {
  if (!_keyStore) {
    _keyStore = createKeyStore({
      config: config as unknown as KeyConfig,
      secure: secureKeyStore,
      env: () => process.env,
      envNames: (providerId) => providerFor(providerId)?.envKey ?? [],
      effectiveOrigin: keyOriginOf,
      // what a 3.x key is bound to: the template and the 3.x overrides, NEVER the registry (providers.json is untrusted, step 3.5b1 O11)
      adoptionOrigin: adoptionOriginFor,
      kind: () => configStoreKind(config),
    });
  }
  return _keyStore;
}

/** The three overrides of 3.x and the stored protocol of the active provider, as the adoption of a 3.x key needs them (config/adoptionOrigin.ts). */
function adoptionOverrides(providerId: string): AdoptionOverrides {
  return {
    openaiBaseUrl: process.env.OPENAI_BASE_URL,
    customBaseUrl: config.get('customBaseUrl'),
    ollamaUrl: config.get('ollamaUrl'),
    activeProtocol: config.get('provider') === providerId ? config.get('protocol') : undefined,
  };
}

/** The origin a 3.x key of this provider is adopted at today (config/adoptionOrigin.ts, with the overrides read from the configuration and the environment). Never reads the registry. */
export function adoptionOriginFor(providerId: string): string | null {
  return adoptionOriginOf(providerId, adoptionOverrides(providerId));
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

/**
 * The origin the provider sends its requests to today: the address of its entry for the stored protocol (for the active provider; else the
 * protocol the provider starts on), the user's override included (`ollamaUrl`, `customBaseUrl`, OPENAI_BASE_URL: resolveBaseUrl). The one answer to
 * "which origin is the key of this provider for" wherever a caller means "the key the provider uses now" (the login, `/logout`, the key check at
 * start, the headless review, the hosted tools). Null when the provider has no address (retired, unknown, a name like `constructor`) or the address is
 * not an http(s) origin: there is then no slot, no key, nothing to send.
 */
export function keyOriginOf(providerId: string): string | null {
  const active = config.get('provider') === providerId ? config.get('protocol') : undefined;
  for (const protocol of [active, defaultStoredProtocol(providerId)]) {
    if (protocol !== 'openai' && protocol !== 'anthropic') continue;
    const origin = originOf(resolveBaseUrl(providerId, protocol));
    if (origin !== null) return origin;
  }
  return null;
}

/**
 * The key for the address a request goes to: the key of (provider, origin of `address`). For a caller that sends to an address of its own
 * (a model list, a hosted tool): the key of ANOTHER origin of the same provider is not sent there. '' when the address has no origin.
 */
export function getApiKeyForAddress(providerId: string, address: string): string {
  return keyStore().get(providerId, originOf(address));
}

/**
 * Load the key of (provider, origin) into the cache: the approved environment variable first, else the stored key (a 3.x record is adopted once
 * first: keyStore.ts). Resolves '' when there is none.
 */
export async function loadApiKey(providerId: string, origin: string | null): Promise<string> {
  keysLoaded = true;
  return keyStore().load(providerId, origin);
}

/**
 * A provider's key from the environment alone, for (provider, origin): the first set, non-empty variable of its `envKey`, and only when the triple
 * (provider, origin, variable) is approved (SCHEMA 16.3). '' when there is none. What `codeep account push` leaves out and names
 * (utils/accountSync.ts) - from process.env, without a keychain read.
 */
export function envApiKey(providerId: string, origin: string | null): string {
  return keyStore().envKey(providerId, origin);
}

/**
 * The key stored on this machine for (provider, origin) - in the system keychain, or the plain-text config fallback - and never one from the
 * environment. It leaves the cache alone. `codeep account push` uploads only these (utils/accountSync.ts): a key a shell exports is the shell's,
 * not this machine's to put on codeep.dev.
 */
export async function loadStoredApiKey(providerId: string, origin: string | null): Promise<string> {
  return keyStore().loadStored(providerId, origin);
}

/**
 * Whether keys go to the system keychain - false once Codeep has fallen back
 * to the plain-text config, because there is no keychain or it refused a
 * write. `codeep account sync` says so when the keys it stored went there.
 */
export async function keychainInUse(): Promise<boolean> {
  const store = secureKeyStore();
  return store.isKeychainAvailable ? store.isKeychainAvailable() : true;
}

/**
 * Load API keys for ALL providers into cache. Should be called at app startup. Adopts the 3.x records of the providers the old stores name (once
 * per provider, only a provider with no slot yet), moves bound plaintext into the keychain when it is usable, and reads every slot of the index.
 */
export async function loadAllApiKeys(): Promise<void> {
  keysLoaded = true;
  return keyStore().loadAll();
}

/** Whether this process has loaded keys into the cache (an entry point did `loadAllApiKeys` or `loadApiKey`). Before that there is no cache to refresh. */
let keysLoaded = false;

/**
 * Brings the key cache up to date after the providers were replaced (step 3.5b1 O12): `getApiKey` reads only the cache (memory `api-key-cache`), so a request after a swap
 * would otherwise be sent with the key of the OLD addresses or none. Does nothing while the cache was never loaded (the entry point loads it, after the source is chosen). Otherwise it
 * runs `loadAllApiKeys` again (every slot of the index, the adoption of anything the old stores name) and loads the key of the active provider at the address it sends to NOW:
 * a key stored by another program (the Mac app) has no entry in the index, and only this load finds it.
 */
export async function refreshKeyCache(): Promise<void> {
  if (!keysLoaded) return;
  await loadAllApiKeys();
  const active = config.get('provider');
  await loadApiKey(active, keyOriginOf(active));
}

/**
 * The key for (provider, origin) from what is loaded: the approved environment first, then the cache (must call loadAllApiKeys / loadApiKey first).
 */
export function getApiKey(providerId: string, origin: string | null): string {
  return keyStore().get(providerId, origin);
}

/**
 * Set the API key for (provider, origin) - persists to secure storage (OS keychain), else the private plaintext config; never to the old fields.
 * Returns a promise, but updates the synchronous cache first so callers that fire-and-forget still see the key immediately via getApiKey().
 * Throws `KeyNotStoredError` (utils/keychain.ts, configStore.ts) when the key cannot be kept: no valid address, or no private place for it.
 */
export async function setApiKey(key: string, providerId: string, origin: string | null): Promise<void> {
  return keyStore().set(key, providerId, origin);
}

export function getMaskedApiKey(providerId: string, origin: string | null): string {
  const key = getApiKey(providerId, origin);
  if (key.length > 4) {
    return '*'.repeat(key.length - 4) + key.slice(-4);
  }
  return key;
}

/**
 * Get list of providers that have API keys configured (a stored slot, or a 3.x index entry not adopted yet).
 */
export function getConfiguredProviders(): { id: string; name: string }[] {
  return keyStore().configuredIds().map(id => ({ id, name: providerInfo(id)?.name || id }));
}

/** The origins the provider has a stored key for (SCHEMA 16.1: one slot per origin). */
export function storedKeyOrigins(providerId: string): string[] {
  return keyStore().slotOrigins(providerId);
}

// ── Approval of environment variables (SCHEMA 16.3) ──────────────────────────
/** Whether the triple (provider id, origin, variable) may be read from the environment: a built-in template at its own origin, or a listed triple. */
export function isEnvApproved(providerId: string, origin: string | null, variable: string): boolean {
  return keyStore().approved(providerId, origin, variable);
}
/** The first variable of the provider's `envKey` that is set but not approved for this origin (its name, never the value), or null. */
export function unapprovedEnvVariable(providerId: string, origin: string | null): string | null {
  return keyStore().unapprovedVariable(providerId, origin);
}
/**
 * Why there is no key for (provider, origin), as the one sentence of keyApproval.ts `missingKeySentence` (step 3.5a N4): a variable that is set and not approved, else a key
 * stored for another origin, else "API key not configured". The ARGUMENTS name the request (the snapshot's provider and origin), never the active provider: a request
 * that began on one provider must not read another one's state afterwards (api/requestTarget.ts). Never throws; a store that cannot be read gives the plain sentence.
 */
export function keyMissingMessage(providerId: string, origin: string | null): string {
  // The registry is the one providers.json gave and it does not hold the provider (disabled by the loader, not in the file, no provider at all): the sentence names the file (step 3.5b1 E-2)
  const unavailable = unavailableProviderSentence(providerId);
  if (unavailable !== null) return unavailable;
  let unapprovedVariable: string | null = null;
  let otherOrigin: string | null = null;
  if (origin !== null) {
    try { unapprovedVariable = unapprovedEnvVariable(providerId, origin); } catch { /* the next case */ }
    try { otherOrigin = storedKeyOrigins(providerId).find((o) => o !== origin) ?? null; } catch { /* the plain sentence */ }
  }
  return missingKeySentence({ providerId, origin, unapprovedVariable, otherOrigin });
}
export const listApprovedEnvKeys = (): ApprovedTriple[] => keyStore().approvals();
export const approveEnvKey = (triple: ApprovedTriple): void => keyStore().approve(triple);
export const revokeEnvKey = (triple: ApprovedTriple): void => keyStore().revoke(triple);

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
 * Clear the API key of a provider: EVERY slot it has (any origin) and its 3.x records, or the next start would adopt a logged-out key again.
 *
 * Resolves `true` once the key is gone from secure storage. A keychain that refuses the delete is swallowed a layer down (keychain.ts logs it at
 * debug), so the outcome is verified by reading the key back: when it is still there that slot is left as it is and this resolves `false` - the
 * caller has to say so rather than report a logout that left the key on disk.
 */
export async function clearApiKey(providerId: string): Promise<boolean> {
  return keyStore().clear(providerId);
}

/**
 * Moves the ONE stored key of (provider, `from`) to (provider, `to`) after the provider's address changed (step 3.5b2 O8: `codeep provider set-url`, only on the user's explicit
 * yes): copy, read back, then delete that one record; the cache is updated. Never `clearApiKey` (that is a logout of every origin). Call it after `loadAllApiKeys` (O12): the
 * move adopts the provider's 3.x record first in any case. What happened is the result (config/keyStore.ts `MoveSlotResult`); the key is never in it.
 */
export async function moveApiKeySlot(providerId: string, from: string, to: string): Promise<MoveSlotResult> {
  return keyStore().moveSlot(providerId, from, to);
}

export async function isConfiguredAsync(providerId: string, origin: string | null): Promise<boolean> {
  const key = await loadApiKey(providerId, origin);
  return Boolean(key);
}

export function isConfigured(providerId: string, origin: string | null): boolean {
  return Boolean(getApiKey(providerId, origin));
}

// Get current provider info
export function getCurrentProvider(): { id: string; name: string } {
  let providerId = config.get('provider');
  let provider = providerInfo(providerId);

  // If stored provider no longer exists in registry, fall back to the first one the registry DECLARES (not the first it
  // shows in the pickers: that is another order) THAT THIS CLI CAN USE (step 3.5b1 O6: a provider that offers no protocol the CLI can store would be refused by
  // setProvider, and the choice would stay as it was), and put the stored protocol right for it (the old protocol may be one it does not offer). The MODEL stays the old provider's:
  // `reconcileSelection` is where a replaced provider gets its own default model (and says so, providerFile.ts `selectionSwitchNotice`).
  // A provider the file has but the loader DISABLED is not 'gone': the stored choice stays and the request says why (step 3.5b1 review E-1).
  if (!provider && disabledInFile(providerId) === null) {
    const fallback = firstUsableProviderId();
    if (fallback) {
      providerId = fallback;
      provider = providerInfo(fallback);
      config.set('provider', fallback);
      const offered = offeredStoredProtocols(fallback);
      if (offered.length > 0 && !offered.includes(config.get('protocol'))) config.set('protocol', offered[0]);
    }
  }

  return {
    id: providerId,
    name: provider?.name || providerId,
  };
}

/**
 * Makes the saved (provider, model, protocol) belong together after the providers changed (step 3.5b1 O6; src/config/selection.ts has the rules): a provider that is gone or cannot
 * be used is replaced by the first usable one with its own default model and protocol (what `setProvider` writes, without loading keys: the caller refreshes the key cache); a protocol
 * the provider does not offer becomes the one it starts on, the model stays. Writes only what differs, so a coherent choice costs no write. An empty registry changes nothing.
 * Called after every APPLIED replacement of the source (config/providerReload.ts).
 */
export function reconcileSelection(): { changed: boolean; provider: string; model: string; protocol: string } {
  const provider = config.get('provider');
  const model = config.get('model');
  const protocol = config.get('protocol');
  const next = coherentSelection(provider, model, protocol);
  if (next === null || next.unchanged) return { changed: false, provider, model, protocol };
  if (next.provider !== provider) config.set('provider', next.provider);
  if (next.model !== model) config.set('model', next.model);
  if (next.protocol !== protocol) config.set('protocol', next.protocol);
  return { changed: true, provider: next.provider, model: next.model, protocol: next.protocol };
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
  loadApiKey(providerId, keyOriginOf(providerId)).catch(() => { /* key will be fetched again on next API call */ });
  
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

/** The address the OpenRouter catalogue is fetched from: the key sent with it is the key of THIS origin (commands.ts asks `getApiKeyForAddress`). */
export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';

export async function fetchOpenRouterModels(apiKey?: string): Promise<{ id: string; name: string; description: string }[] | null> {
  if (openRouterCache && Date.now() - openRouterCache.fetchedAt < OPENROUTER_CACHE_TTL_MS) {
    return openRouterCache.models;
  }
  try {
    const headers: Record<string, string> = { 'Accept': 'application/json' };
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
    const res = await fetch(OPENROUTER_MODELS_URL, {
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

/**
 * The address of Ollama's own API (no `/v1`) for a provider of kind `ollama` (step 3.5a N5): the address of ITS entry, through `resolveBaseUrl`, so the built-in `ollama`
 * still answers with the setting `ollamaUrl` (that override is applied there; 3.6 moves it into a file) and a provider the user defined answers with the address in its
 * file. Null for a provider that has no OpenAI-compatible or Anthropic entry (unknown, retired, a name like `constructor`).
 */
export function ollamaAddressFor(providerId: string): string | null {
  for (const protocol of ['openai', 'anthropic'] as const) {
    const base = resolveBaseUrl(providerId, protocol);
    if (base) return ollamaRootOf(base);
  }
  return null;
}

/**
 * The address Ollama is asked at when no caller names one: the ACTIVE provider's own when it is of kind `ollama` (the health check, `/model`, `/model pull|browse|rm`),
 * else the built-in `ollama` provider's (what the start-up detection of a local Ollama has always asked while another provider is active: measured and kept in step
 * 3.5a), else the setting. In practice the chain ends at the second step: `resolveBaseUrl` answers for the id `ollama` (it applies the setting `ollamaUrl` there)
 * whether or not the registry has such a provider, so the setting is only a defensive last word. Consequence (review C-CV6): a registry without a provider called
 * `ollama` still gets the start-up offer "Ollama detected ... run /provider"; 3.5c should ask for a provider of kind `ollama` in the registry first.
 */
export function ollamaAddressForActive(): string {
  const active = config.get('provider');
  const own = providerKind(active) === 'ollama' ? ollamaAddressFor(active) : null;
  return own ?? ollamaAddressFor('ollama') ?? (config.get('ollamaUrl') || 'http://localhost:11434').replace(/\/+$/, '');
}

export async function fetchOllamaModels(baseUrl?: string): Promise<{ id: string; name: string; description: string }[] | null> {
  const url = (baseUrl || ollamaAddressForActive()).replace(/\/$/, '');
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
 * When CODEEP_CONFIG_DIR points into a project, the global sessions directory
 * IS the project's, and a committed `sessions/x.json -> ~/.aws/credentials`
 * would be followed by a plain read. (Until 4.0 the configuration directory
 * also fell back to `<cwd>/.codeep` when the standard one could not be used;
 * that fallback is gone, a throw-away directory of ours replaces it.)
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
  // A profile saved before a vendor retired a model would otherwise restore an
  // id the picker no longer offers. Normalize it exactly like the startup
  // migration does — dynamic OpenRouter/Ollama/custom ids are never rewritten.
  const model = replacementFor(profile.provider, profile.model) ?? profile.model;
  // The pair is checked BEFORE it is written (step 3.5b1 O6(c)): a profile can name a provider that is gone, one this CLI cannot use, or a protocol the provider does not offer
  // (a hand-edited file, a profile from another machine). It is put right the way `reconcileSelection` does; a coherent pair is written as it is. An empty registry has nothing to
  // choose from, so the profile is written as it stands.
  const chosen = coherentSelection(profile.provider, model, profile.protocol);
  config.set('provider', chosen ? chosen.provider : profile.provider);
  config.set('model', chosen?.providerChanged ? chosen.model : model);
  config.set('protocol', chosen ? chosen.protocol : profile.protocol);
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
