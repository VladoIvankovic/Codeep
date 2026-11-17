/**
 * Single source of truth for Codeep's TUI slash commands.
 *
 * The `/` autocomplete in `App.ts` and alias resolution in the dispatcher
 * (`commands.ts`) derive from this registry. Adding a command means:
 *
 * 1. an entry in `COMMANDS` below;
 * 2. a handler — a `case` in `renderer/commands.ts`, a `case` in `App.ts`, or
 *    a built-in skill of the same name;
 * 3. a row in `HELP_LAYOUT` at the bottom of this file;
 * 4. `npm run export:commands`, which regenerates the website's command
 *    reference (`Codeep-web/src/data/commands.json`) from this file.
 *
 * `registry.test.ts` fails if 2 or 3 is missed: a command offered in the
 * autocomplete with no handler answers "Unknown command" (this is how
 * `/account` shipped broken), and one missing from `HELP_LAYOUT` is invisible
 * in `/help` and on the website.
 *
 * ## What lives here vs. elsewhere
 *
 * - **`CommandDef`** is metadata only: name, aliases, description, category.
 *   The actual handler logic stays in `renderer/commands.ts`, which keeps its
 *   per-command `case` blocks but looks up the canonical name/description/alias
 *   map here.
 * - **Argument syntax** (e.g. `/rename <name>`, `/mcp browse [id]`) is
 *   documented via the optional `usage` field — surfaced in `/help` only.
 *   The autocomplete list shows just the bare command name.
 * - **Hidden commands** (`hidden: true`) are valid and dispatched, but don't
 *   appear in the autocomplete dropdown or `/help`. Use for aliases that
 *   would clutter the list (single-letter shortcuts) and internal commands.
 *
 * ## Invariants (enforced by `registry.test.ts`)
 *
 * - No two commands share a name or alias.
 * - Every `category` referenced exists in `CATEGORY_ORDER`.
 * - `usage` keys never collide with a sibling command's name.
 */

/** Display categories, in the order `/help` shows them. */
export const CATEGORY_ORDER = [
  'general',
  'sessions',
  'checkpoints',
  'agent',
  'git',
  'skills',
  'settings',
  'extensions',
  'cloud',
  'thinking',
] as const;

export type CommandCategory = (typeof CATEGORY_ORDER)[number];

/** Human-readable title for each category (used by `/help`). */
export const CATEGORY_TITLES: Record<CommandCategory, string> = {
  general: 'General',
  sessions: 'Sessions',
  checkpoints: 'Checkpoints (2.0)',
  agent: 'Agent Mode',
  git: 'Git & Project',
  skills: 'Skills',
  settings: 'Settings',
  extensions: 'Extensions & MCP (2.0)',
  cloud: 'Cloud & Account',
  thinking: 'Reasoning',
};

export interface CommandDef {
  /** Primary command name, without the leading `/`. */
  name: string;
  /** Alternate names that dispatch to the same handler. Hidden from `/help`
   *  by default (set `aliasListed: true` to show them, e.g. `/effort`). */
  aliases?: string[];
  /** One-line description shown in autocomplete and `/help`. */
  description: string;
  /** Display group in `/help`. */
  category: CommandCategory;
  /** Extra usage rows shown only in `/help` (e.g. `/mcp browse [id]`).
   *  Each entry is rendered as a separate row under the same command. */
  usage?: string[];
  /** When true, the command is valid but hidden from autocomplete + `/help`.
   *  Used for single-letter shortcuts and internal aliases. */
  hidden?: boolean;
  /** When true, an alias is listed in `/help` alongside the primary name
   *  (e.g. `/effort` appears next to `/thinking`). Default false — most
   *  aliases are hidden shortcuts. */
  aliasListed?: boolean;
}

/**
 * The registry. Order within a category is preserved as-is in `/help`,
 * so keep entries grouped by category in source for readability.
 */
export const COMMANDS: CommandDef[] = [
  // ── general ────────────────────────────────────────────────────────────────
  { name: 'help', description: 'Show this help', category: 'general' },
  { name: 'status', description: 'Current status', category: 'general' },
  { name: 'settings', description: 'Open settings', category: 'general' },
  { name: 'version', description: 'Show version', category: 'general' },
  { name: 'update', description: 'Check for updates', category: 'general' },
  // One command for every usage figure. Until 4.0 the session's own numbers
  // were two commands of their own (a short cost report and a detailed view)
  // next to this one for the ledger; they are now parts of /usage: the ledger,
  // then this session, then with --detail the per-model breakdown and the
  // pricing table.
  { name: 'usage', description: 'What Codeep used — this session, today, the last 7 days, all time, by model', category: 'general', usage: ['--days N', '--detail'] },
  { name: 'clear', description: 'Clear chat', category: 'general', hidden: true },
  { name: 'exit', description: 'Quit application', category: 'general', hidden: true },
  { name: 'multiline', description: 'Toggle multi-line input mode', category: 'general' },

  // ── sessions ───────────────────────────────────────────────────────────────
  { name: 'sessions', aliases: ['session'], description: 'List and load sessions', category: 'sessions' },
  { name: 'new', description: 'Start new session', category: 'sessions' },
  { name: 'rename', description: 'Rename current session', category: 'sessions', usage: ['<name>'] },
  {
    name: 'recall',
    description: 'Search across ALL saved sessions (cross-session)',
    category: 'sessions',
    usage: ['<query>', '<query> --resume', '<query> --summarize'],
  },
  {
    name: 'cloud',
    description: 'List and resume sessions synced from other devices',
    category: 'sessions',
  },
  { name: 'export', description: 'Export chat', category: 'sessions', usage: ['[md|json|txt]'] },
  { name: 'compact', description: 'AI-summarize older messages to free up context (keeps last N)', category: 'sessions', usage: ['[keepN]'] },

  // ── checkpoints ────────────────────────────────────────────────────────────
  { name: 'checkpoint', description: 'Snapshot conversation + provider/model + git HEAD', category: 'checkpoints', usage: ['[name]', 'delete <id>'] },
  { name: 'checkpoints', description: 'List saved checkpoints in this workspace', category: 'checkpoints' },
  { name: 'rewind', description: 'Restore conversation from a checkpoint', category: 'checkpoints', usage: ['<id>'] },

  // ── agent ──────────────────────────────────────────────────────────────────
  { name: 'agent', description: 'Run agent with task', category: 'agent', usage: ['<task>'] },
  { name: 'agent-dry', description: 'Dry run (no changes)', category: 'agent', usage: ['<task>'] },
  { name: 'plan', description: 'Generate a plan first — review before /go executes', category: 'agent', usage: ['<task>'] },
  { name: 'go', description: 'Execute the pending plan from /plan', category: 'agent' },
  { name: 'stop', description: 'Stop running agent', category: 'agent' },
  { name: 'undo', description: 'Undo last agent action', category: 'agent' },
  { name: 'undo-all', description: 'Undo all agent actions', category: 'agent' },
  { name: 'history', description: 'Show agent history', category: 'agent' },
  { name: 'changes', description: 'Show session changes', category: 'agent' },

  // ── git & project ──────────────────────────────────────────────────────────
  { name: 'diff', description: 'Review git diff with AI', category: 'git', usage: ['--staged'] },
  {
    name: 'commit',
    aliases: ['c'],
    description: 'Generate commit message',
    category: 'git',
    aliasListed: true,
  },
  { name: 'init', description: 'Initialize project (.codeep/ folder)', category: 'git' },
  { name: 'scan', description: 'Scan project structure', category: 'git' },
  {
    name: 'memory',
    description: 'Add note to project intelligence',
    category: 'git',
    usage: ['list', 'remove <n>', 'clear', '<note>'],
  },
  {
    name: 'review',
    description: 'AI review of unstaged git changes (not full codebase)',
    category: 'git',
    usage: ['--staged', '--static', '<file>'],
  },

  // ── skills ─────────────────────────────────────────────────────────────────
  {
    name: 'docs',
    aliases: ['d'],
    description: 'Open web docs for a command (e.g. /docs personality)',
    category: 'skills',
    aliasListed: true,
  },
  { name: 'skills', description: 'List your skills and the built-in /commit', category: 'skills', usage: ['<query>'] },
  {
    name: 'skill',
    description: 'Manage a single skill',
    category: 'skills',
    hidden: true,
    usage: ['create', 'delete', 'help'],
  },

  // ── settings ───────────────────────────────────────────────────────────────
  { name: 'provider', description: 'Change AI provider', category: 'settings' },
  { name: 'model', description: 'Change model', category: 'settings', usage: ['<name>'] },
  { name: 'lang', description: 'Set response language', category: 'settings' },
  { name: 'grant', description: 'Grant write permission', category: 'settings' },
  { name: 'login', aliases: ['apikey'], description: 'Login with API key', category: 'settings' },
  { name: 'telegram', description: 'Set up answering confirmations on your phone', category: 'settings' },
  { name: 'logout', description: 'Logout from provider', category: 'settings' },
  { name: 'personality', description: 'List or switch a personality or structured custom bot', category: 'settings', usage: ['<name>', 'off'] },
  {
    name: 'me',
    description: 'Your user profile (reply language, style, stack) — adapts the agent to you',
    category: 'settings',
    usage: ['init [project]', 'learn [on|off]', 'sync', 'off', 'forget'],
  },
  { name: 'agents', description: 'List sub-agents the agent can delegate to (researcher / reviewer / tester / your own)', category: 'settings' },
  { name: 'audit', description: 'What agents did in this project — runs, tools used, and anything the boundary refused', category: 'settings', usage: ['on', 'off'] },
  { name: 'openrouter', description: 'OpenRouter routing prefs (prefer/ignore providers, fallbacks, privacy)', category: 'settings' },

  // ── extensions & mcp ───────────────────────────────────────────────────────
  {
    name: 'mcp',
    description: 'List connected MCP servers + their tools',
    category: 'extensions',
    usage: ['browse [id]', 'install <id> [args]', 'add <name> <cmd>', 'remove <name>', 'resources', 'prompts'],
  },
  { name: 'hooks', description: 'List installed lifecycle hooks (.codeep/hooks/<event>.sh)', category: 'extensions' },

  // ── cloud & account ────────────────────────────────────────────────────────
  { name: 'account', description: 'Show whether this machine is linked to codeep.dev, and how to link it', category: 'cloud' },
  { name: 'tasks', description: 'List/add/done/delete codeep.dev tasks', category: 'cloud', usage: ['add <title> [--bug|--feature]'] },
  { name: 'sync', description: 'Sync learning preferences and profiles to codeep.dev', category: 'cloud' },
  { name: 'telemetry', description: 'Show or toggle automatic cloud telemetry (on/off)', category: 'cloud' },
  { name: 'keysync', description: 'Show or toggle syncing API keys to codeep.dev (on/off)', category: 'cloud' },
  { name: 'learn', description: 'Learn code preferences', category: 'cloud' },

  // ── reasoning ──────────────────────────────────────────────────────────────
  {
    name: 'thinking',
    aliases: ['effort'],
    description: 'Set the thinking/reasoning-effort tier (auto/low/medium/high/max) for models that support it',
    category: 'thinking',
    aliasListed: true,
  },
];

// ─── Derived lookup maps ─────────────────────────────────────────────────────

/** `name → description` for every visible (non-hidden) command + listed alias.
 *  This is the data behind the `/` autocomplete dropdown in `App.ts`.
 *
 *  Single-letter aliases (the `c`/`t`/`d`/… shortcuts) are deliberately
 *  EXCLUDED from the dropdown — bare one-letter rows just clutter it (they
 *  stay fully routable via the dispatcher + show in `/help` as `(/c)` suffixes).
 *  Multi-letter listed aliases (`effort`) are kept; they read as real
 *  commands, not noise. */
export const COMMAND_DESCRIPTIONS: Record<string, string> = (() => {
  const out: Record<string, string> = {};
  for (const cmd of COMMANDS) {
    if (cmd.hidden) continue;
    out[cmd.name] = cmd.description;
    if (cmd.aliasListed && cmd.aliases) {
      for (const a of cmd.aliases) {
        if (a.length > 1) out[a] = cmd.description; // skip single-letter shortcuts
      }
    }
  }
  return out;
})();

/** Every valid command name, including hidden ones and aliases — used by the
 *  dispatcher to validate input before looking up a handler. */
export const ALL_COMMAND_NAMES: ReadonlySet<string> = (() => {
  const set = new Set<string>();
  for (const cmd of COMMANDS) {
    set.add(cmd.name);
    for (const a of cmd.aliases ?? []) set.add(a);
  }
  return set;
})();

/** Resolve an input token (name or alias) to its canonical `CommandDef`,
 *  or `undefined` if unknown. */
const COMMAND_BY_TOKEN = (() => {
  const map = new Map<string, CommandDef>();
  for (const cmd of COMMANDS) {
    map.set(cmd.name, cmd);
    for (const a of cmd.aliases ?? []) map.set(a, cmd);
  }
  return map;
})();

export function resolveCommand(token: string): CommandDef | undefined {
  return COMMAND_BY_TOKEN.get(token);
}

/** All aliases (every value in `aliases` across the registry), for quick
 *  "is this a shortcut?" checks. */
export const ALL_ALIASES: ReadonlySet<string> = (() => {
  const set = new Set<string>();
  for (const cmd of COMMANDS) {
    for (const a of cmd.aliases ?? []) set.add(a);
  }
  return set;
})();

// ─── Help-screen overrides ──────────────────────────────────────────────────
//
// Most `/help` rows just render a command's main `description`. A handful of
// subcommand rows carry their own richer description (e.g. `/model <name>`
// means "load saved profile", distinct from the parent "Change model"), and
// some rows are documentation-only entries that don't correspond to a real
// command at all (e.g. `OLLAMA_HOST=0.0.0.0` is an env-var hint, not a
// slash command). Both are kept here, grouped by help category, so the
// `/help` screen stays the single human-curated document while the registry
// is the single machine source of truth for dispatch + autocomplete.
//
// `HelpCategorySpec` mirrors the shape of the old hand-maintained array, so
// the rendered output is byte-identical to before the refactor.

export interface HelpItemSpec {
  /** Visible key in `/help`, including the leading `/`. */
  key: string;
  /** One line, sized for the terminal. */
  description: string;
  /** Longer explanation used on the website's command reference instead of
   *  `description`, where a terminal row is too short to say what matters. */
  web?: string;
}

export interface HelpCategorySpec {
  title: string;
  items: HelpItemSpec[];
}

/**
 * Hand-curated help layout. Categories appear in this order; each item's `key`
 * is rendered verbatim. The command registry provides autocomplete + dispatch
 * metadata; this layout provides the `/help` rendering. They overlap by design
 * — keeping both lets the help screen document env vars, subcommand flavors,
 * and recommended workflows that don't fit the strict command/alias shape.
 */
export const HELP_LAYOUT: HelpCategorySpec[] = [
  {
    title: 'General',
    items: [
      { key: '/help', description: 'Show this help' },
      { key: '/status', description: 'Current status' },
      { key: '/settings', description: 'Open settings' },
      { key: '/version', description: 'Show version' },
      { key: '/update', description: 'Check for updates' },
      { key: '/usage [--days N]', description: 'What Codeep used — this session, today, 7 days, all time, by model',
        web: "This session's tokens and estimated cost with prompt-cache savings, then what Codeep has used across sessions from its local usage ledger — today, the last 7 days, all time and tokens by model, with the days listed for --days N. The ledger figures are the same as `codeep usage` in the shell, which also prints JSON with --json" },
      { key: '/usage --detail', description: "This session's per-model breakdown, cache, and the pricing table",
        web: "Adds this session's per-model breakdown, plan-aware totals, prompt-cache reads and writes, and the per-1M pricing table to /usage" },
      { key: '/multiline', description: 'Toggle multi-line input mode' },
      { key: '/clear', description: 'Clear chat' },
      { key: '/exit', description: 'Quit application' },
    ],
  },
  {
    title: 'Sessions',
    items: [
      { key: '/sessions', description: 'List and load sessions' },
      { key: '/new', description: 'Start new session' },
      { key: '/rename <name>', description: 'Rename current session' },
      { key: '/recall <query>', description: 'Search across ALL saved sessions (cross-session)',
        web: 'Search across all saved sessions, ranked by relevance and recency' },
      { key: '/recall … --resume', description: 'Load the top-matching session directly',
        web: 'Load the top-matching session directly, skipping the picker' },
      { key: '/recall … --summarize', description: 'LLM recap of what you did across matches' },
      { key: '/cloud', description: 'List and resume sessions synced from other devices' },
      { key: '/export [md|json|txt]', description: 'Export chat' },
      { key: '/compact [keepN]', description: 'AI-summarize older messages to free up context (keeps last N)',
        web: 'AI-summarize older messages to free up context, keeping the last N (default 4)' },
    ],
  },
  {
    title: 'Checkpoints (2.0)',
    items: [
      { key: '/checkpoint [name]', description: 'Snapshot conversation + provider/model + git HEAD' },
      { key: '/checkpoints', description: 'List saved checkpoints in this workspace' },
      { key: '/rewind <id>', description: 'Restore conversation from a checkpoint',
        web: 'Restore a checkpoint — conversation and provider/model; files roll back via the git command printed afterwards' },
      { key: '/checkpoint delete <id>', description: 'Delete a saved checkpoint' },
    ],
  },
  {
    title: 'Agent Mode',
    items: [
      { key: '/agent <task>', description: 'Run agent with task' },
      { key: '/agent-dry <task>', description: 'Dry run (no changes)' },
      { key: '/plan <task>', description: 'Generate a plan first — review before /go executes' },
      { key: '/go', description: 'Execute the pending plan from /plan' },
      { key: '/stop', description: 'Stop running agent' },
      { key: '/undo', description: 'Undo last agent action' },
      { key: '/undo-all', description: 'Undo all agent actions' },
      { key: '/history', description: 'Show agent history' },
      { key: '/changes', description: 'Show session changes' },
    ],
  },
  {
    title: 'Git & Project',
    items: [
      { key: '/diff', description: 'Review git diff with AI' },
      { key: '/diff --staged', description: 'Review staged changes' },
      { key: '/commit (/c)', description: 'Generate commit message' },
      { key: '/init', description: 'Initialize project (.codeep/ folder)' },
      { key: '/scan', description: 'Scan project structure' },
      { key: '/memory <note>', description: 'Add note to project intelligence' },
      { key: '/memory list', description: 'Show all memory notes' },
      { key: '/memory remove <n>', description: 'Remove note by index' },
      { key: '/memory clear', description: 'Clear all memory notes' },
      { key: '/review', description: 'AI review of unstaged git changes (not full codebase)' },
      { key: '/review --staged', description: 'AI review of staged git changes' },
      { key: '/review --static', description: 'Static analysis — changed files, or whole src/ if clean' },
      { key: '/review <file>', description: 'Static analysis of specific file(s)' },
    ],
  },
  {
    title: 'Skills',
    items: [
      { key: '/docs (/d)', description: 'Open web docs for a command' },
      { key: '/skills', description: 'List all skills' },
      { key: '/skills <query>', description: 'Search skills by keyword' },
      { key: '/skills bundles', description: 'List skill bundles (project + global)' },
      { key: '/skills create-bundle <name>', description: 'Scaffold a bundle in .codeep/skills/' },
      { key: '/skills show <name>', description: "Print a bundle's SKILL.md" },
      { key: '/skills browse [query]', description: 'Search the marketplace at codeep.dev/skills' },
      { key: '/skills install <owner>/<slug>', description: 'Install a marketplace bundle into the project' },
      { key: '/skills publish <name> [--public]', description: 'Share a bundle to codeep.dev' },
      { key: '/skills unpublish <owner>/<slug>', description: 'Remove a bundle you published' },
    ],
  },
  {
    title: 'Settings',
    items: [
      { key: '/provider', description: 'Change AI provider' },
      { key: '/model', description: 'Change model' },
      { key: '/provider use <id> [protocol]', description: 'Switch provider, and its protocol (openai-chat or anthropic) when it offers two' },
      { key: '/model <name>', description: 'Load saved profile (e.g. /model fast)' },
      { key: '/lang', description: 'Set response language' },
      { key: '/grant', description: 'Grant write permission' },
      { key: '/login', description: 'Login with API key' },
      { key: '/logout', description: 'Logout from provider' },
      { key: '/openrouter', description: 'OpenRouter routing prefs (prefer/ignore providers, fallbacks, privacy)',
        web: 'OpenRouter routing preferences: show, prefer or ignore upstream providers, fallbacks on/off, privacy strict/allow, clear' },
      { key: '/personality', description: 'List personalities and custom bots with model, tools, and scope' },
      { key: '/personality <name>', description: 'Activate a personality or custom bot. /personality off to clear.' },
      { key: '/me', description: 'Your user profile (reply language, style, stack) — adapts the agent to you',
        web: 'Your user profile — reply language, style, stack — injected into every run on every surface' },
      { key: '/me init [project]', description: 'Scaffold a profile template (global, or for this project). /me off to disable' },
      { key: '/me learn [on|off]', description: 'Learn durable prefs from this session now; on/off toggles auto-learn. /me forget clears it' },
      { key: '/me sync', description: 'Push your profile to the codeep.dev dashboard (and pull on a fresh machine)' },
      { key: '/agents', description: 'List sub-agents the agent can delegate to (researcher / reviewer / tester / your own)',
        web: 'List the sub-agents the agent can delegate to — planner, researcher, reviewer, tester, or your own in .codeep/agents/' },
      { key: '/telegram', description: 'Set up answering confirmations on your phone' },
      { key: '/telegram on|off', description: 'Turn Telegram approvals on or off' },
      { key: '/audit', description: 'What agents did here — runs, tools, and what the boundary refused' },
      { key: '/audit on|off', description: 'Turn the project audit record on or off' },
    ],
  },
  {
    title: 'Thinking',
    items: [
      { key: '/thinking (/effort)', description: 'Show the thinking tier and what this model supports' },
      { key: '/thinking <auto|low|medium|high|max>', description: 'Set how hard the model reasons',
        web: "Set the reasoning-effort tier. Auto uses each model's own default; other tiers are clamped to the levels the current provider and model actually distinguish, so an unsupported value is never sent. Models with no graded control ignore it." },
    ],
  },
  {
    title: 'Extensions & MCP (2.0)',
    items: [
      { key: '/mcp', description: 'List connected MCP servers + their tools' },
      { key: '/mcp browse [id]', description: 'Browse the MCP marketplace, or show one server' },
      { key: '/mcp install <id> [args]', description: 'Install a marketplace server into this project' },
      { key: '/mcp add <name> <cmd>', description: 'Add a custom MCP server (npx, binary, etc.)' },
      { key: '/mcp remove <name>', description: 'Remove a project-scoped MCP server' },
      { key: '/mcp reload', description: 'Re-read .codeep/mcp_servers.json (after manual edit)' },
      { key: '/mcp resources', description: 'List resources exposed by connected servers' },
      { key: '/mcp read <uri>', description: 'Read one MCP resource' },
      { key: '/mcp prompts', description: 'List prompt templates exposed by servers' },
      { key: '/mcp prompt <server> <name>', description: 'Materialize a prompt with arguments (key=value)' },
      { key: '/hooks', description: 'List installed lifecycle hooks (.codeep/hooks/<event>.sh)' },
    ],
  },
  {
    title: 'Cloud & Account',
    items: [
      { key: '/account', description: 'Is this machine linked to codeep.dev? How to link it',
        web: 'Show whether this machine is linked to codeep.dev. Linking runs in your shell as `codeep account`, and the approval link it prints can be opened on any device where you are already signed in' },
      { key: '/tasks', description: 'List codeep.dev tasks' },
      { key: '/tasks add <title> [--bug|--feature] [--desc <text>]', description: 'Create a task on the dashboard' },
      { key: '/tasks done <n>', description: 'Mark task #n as done' },
      { key: '/tasks delete <n>', description: 'Delete task #n' },
      { key: '/sync', description: 'Sync learning preferences and profiles to codeep.dev' },
      { key: '/sync learning', description: 'Sync only learning preferences' },
      { key: '/sync profiles', description: 'Sync only saved profiles' },
      { key: '/telemetry [on|off]', description: 'Show or toggle automatic cloud telemetry' },
      { key: '/keysync [on|off]', description: 'Show or toggle syncing API keys to codeep.dev',
        web: 'Show or toggle syncing API keys to codeep.dev. Off by default — keys stay in your OS keychain unless you opt in' },
    ],
  },
  {
    title: 'Learning',
    items: [
      { key: '/learn', description: 'Learn code preferences' },
      { key: '/learn status', description: 'Show learned prefs' },
      { key: '/learn rule <text>', description: 'Add custom rule' },
    ],
  },
  {
    title: 'Ollama (Local AI)',
    items: [
      { key: '/provider', description: 'Pick an Ollama provider for local models' },
      { key: 'codeep provider set-url <id> <address>', description: 'Change the address of a provider (in a terminal)' },
      { key: '/model', description: 'Pick a model: an Ollama provider lists the installed ones' },
      { key: '/model pull <model>', description: 'Pull a model with an Ollama provider (local Ollama only)' },
      { key: '/model browse', description: 'Browse recommended local coding models and pull one (Ollama provider)' },
      { key: '/model rm <model>', description: 'Remove a model with an Ollama provider (local Ollama only)' },
      { key: 'OLLAMA_HOST=0.0.0.0', description: 'Required env var for remote Ollama access' },
    ],
  },
];
