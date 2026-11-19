/**
 * Settings screen component
 */

import { config, userTemperature, type ConfigSchema } from '../../config/index';
import { updateRateLimits } from '../../utils/ratelimit';
import { pinAgentConfirmation, pinAgentInteractive } from '../agentConfirmation';
import { isOmarchy, reapplyOmarchyTheme } from '../omarchyTheme';
import { applyOmarchyAgentsPanel } from '../omarchyAgents';
import { applyOmarchyLiveStatus } from '../omarchyStatus';
import { desktopNotificationsEnabled, desktopNotificationsOffered } from '../desktopAttention';
import { NOTICE_DELAY_CHOICES_S, noticeDelayLabel, validNoticeDelaySeconds } from '../../utils/telegramNotify';
import { readOpenRouterPreferences, setOpenRouterPreference, type OpenRouterPreferences } from '../../utils/openrouterPrefs';
import { safeText } from '../../providers/util';
import type { ProviderKind } from '../../providers/index';

// Primary color: #f02a30 (Codeep red)

/** A value a row reads or writes; null is "not set" (see `getValue`). */
export type SettingValue = string | number | boolean | null;

export interface SettingItem {
  /** Must be a known config key — typed as `keyof ConfigSchema` so adding a
   *  setting with an unknown key is a compile error, not a silent runtime
   *  no-op. The five OpenRouter rows share one key, `openrouterPreferences`,
   *  and write their own field of it (`write`). */
  key: keyof ConfigSchema;
  label: string;
  /**
   * null is "not set": a number setting with `unset` (the value is not set), a `list` row with no names, and the `null` option of a select (only "OpenRouter
   * decides", step 3.5c3a). A `list` row gives its names joined with ", ", as they are stored.
   */
  getValue: () => SettingValue;
  /** `list` (step 3.5c3a): names separated by commas, edited as text; an empty field + Enter removes them. */
  type: 'number' | 'select' | 'text' | 'list';
  min?: number;
  max?: number;
  step?: number;
  /** A `null` value is allowed only for the option "OpenRouter decides" (the field is absent). */
  options?: { value: string | number | boolean | null; label: string }[];
  /**
   * A number setting that may also be NOT SET (stored as null), step 3.6b O5: the step below `min`. The row shows `label`; Left at `min` goes
   * to it, Right from it goes to `min`, Left on it stays; Enter edits it from an empty field, and an empty field + Enter chooses it again
   * (the notice is "<label of the row>: <notice>").
   */
  unset?: { label: string; notice: string };
  /**
   * The row's own writer, used instead of `config.set(key, value)`: the OpenRouter rows set ONE field of `openrouterPreferences` through
   * utils/openrouterPrefs.ts (null removes the field; a `list` row is handed the names). A row with a writer takes its current value from `getValue`
   * only, never from the stored key (which is the whole object: critic F13 c).
   */
  write?: (value: SettingValue | readonly string[]) => void;
}

/** What an OpenRouter row shows, and its select option, while the field is not set: OpenRouter routes as it likes (nothing is sent). */
export const OPENROUTER_DECIDES = 'OpenRouter decides';
/** At most this many names in a `list` row, each at most this many characters (code points) long (step 3.5c3a A3). */
export const LIST_MAX_NAMES = 20;
export const LIST_MAX_NAME_LENGTH = 64;
/** The save toast of a `list` row shows its names cut after this many characters (the row itself is cut to the room it has on its line, step 3.5c4b B6). */
const LIST_SHOWN_MAX = 60;

/** safeText's limit for a value the panel draws: none (step 3.5c4b B3); the App cuts the value to the room it has on its line, in cells. */
const NOT_CUT = Number.POSITIVE_INFINITY;

/**
 * What the row shows for the setting's current value (the value being edited is the caller's), and whether it is the configuration's own text (`stored`: a list,
 * text or number row, a select value that is no option) or words of the row (an option's label, the label of "not set", "OpenRouter decides"). The stored text is
 * terminal-safe (step 3.5c4b B3: a value written into the configuration by hand, or by applyProfile, may hold an escape, a direction or an invisible
 * character: safeText makes each a '?') and not cut here: the App cuts it to the room it has on its line (B6). The words of the row are drawn as they are.
 */
export function shownSettingValue(setting: SettingItem): { text: string; stored: boolean } {
  const value = setting.getValue();
  // the only list rows are OpenRouter's
  if (setting.type === 'list') return value === null ? { text: OPENROUTER_DECIDES, stored: false } : { text: safeText(String(value), NOT_CUT), stored: true };
  if (value === null && setting.unset) return { text: setting.unset.label, stored: false };
  if (setting.type === 'select' && setting.options) {
    const option = setting.options.find(o => o.value === value);
    return option ? { text: option.label, stored: false } : { text: safeText(String(value), NOT_CUT), stored: true };
  }
  return { text: safeText(String(value), NOT_CUT), stored: true };
}

/** What the row shows for the setting's current value (shownSettingValue's text). */
export function settingValueText(setting: SettingItem): string {
  return shownSettingValue(setting).text;
}

/** The value one step from `current` (null = not set) on a number row: Left at `min` is "not set" when the row has `unset`, Right from "not set" is `min`. */
function steppedNumber(setting: SettingItem, current: number | null, key: 'left' | 'right'): number | null {
  const min = setting.min || 0;
  if (current === null) return key === 'right' ? min : null;
  if (setting.unset && key === 'left' && current <= min) return null;
  const step = setting.step || 1;
  const next = Math.max(min, Math.min(setting.max || Infinity, current + (key === 'left' ? -step : step)));
  // A fractional step lands on its own grid (0.1 + 0.2 is 0.30000000000000004 in floating point): rounded to the step's decimals.
  const decimals = (String(step).split('.')[1] ?? '').length;
  return decimals > 0 ? Number(next.toFixed(decimals)) : next;
}

/**
 * Write a value to the config for a given setting.
 *
 * This is the single typed write path for the settings screen. The win is on
 * the KEY: `setting.key` is `keyof ConfigSchema` and `config.set` is generic
 * over the key, so a misspelled or unknown setting key is now a compile error
 * (previously every call site used `config.set(setting.key as any, …)`, which
 * suppressed that check too). The VALUE is NOT checked against the specific
 * key's type — because `SettingItem` is heterogeneous, `typeof setting.key`
 * widens to the full key union and `ConfigSchema[typeof setting.key]` collapses
 * to the union of every value type, so the cast here is intentionally wide.
 * Centralising it keeps that one unavoidable cast in a single audited spot
 * instead of seven. (Per-key value safety would need a generic `SettingItem<K>`
 * authored via a `defineSetting<K>` helper — tracked as a follow-up.)
 */
function writeSetting(setting: SettingItem, value: SettingValue | readonly string[]): void {
  // a row with its own writer (the OpenRouter rows: one field of one key, step 3.5c3a A3) never goes through config.set with its key
  if (setting.write) {
    setting.write(value);
    return;
  }
  config.set(setting.key, value as ConfigSchema[typeof setting.key]);
  // A value chosen here is a decision about this run too, so it ends what
  // `codeep --yolo` pinned for it (agentConfirmation.ts). Otherwise the row
  // would say Always while nothing asks until the process exits.
  if (setting.key === 'agentConfirmation') pinAgentConfirmation(null);
  if (setting.key === 'agentInteractive') pinAgentInteractive(null);
  // Switching it shows at once: the palette is re-read and the App repaints
  // (it listens for palette changes), rather than waiting for the next
  // theme switch or a restart.
  if (setting.key === 'followOmarchyTheme') reapplyOmarchyTheme();
  // Likewise the panel: Off takes Codeep's record out now, and On puts it
  // back now rather than after the next model call.
  if (setting.key === 'omarchyAgentsPanel') applyOmarchyAgentsPanel(value === true);
  // And the live status file an Omarchy plugin reads.
  if (setting.key === 'omarchyLiveStatus') applyOmarchyLiveStatus(value === true);
}

/**
 * A select's current value: what is stored, or — for a setting that may be
 * unset and then decided by the machine — what the row shows. Taking only
 * what is stored made an unset "Desktop notifications" look like it was on
 * no option at all, so every key wrote the first one: On, which on Omarchy
 * is what it already was.
 *
 * The same goes for a stored value the row does not offer.
 */
function currentOf(setting: SettingItem): unknown {
  // A row with its own writer reads its own field: its key holds the whole OpenRouter object, which a hand edit can turn into an option's value
  // (`"openrouterPreferences": true` would cycle Fallbacks on from Allowed while the row shows OpenRouter decides; critic F13 c).
  if (setting.write) return setting.getValue();
  const stored = config.get(setting.key);
  // A stored value the row does not offer — a hand-edited 45, a string — is
  // what the row shows as something else (`getValue`), so cycling goes on from
  // what is on screen. Left as it was, `findIndex` answered -1 and the first
  // key press jumped to an option the row had never displayed as current.
  if (stored !== undefined && setting.options?.some(o => o.value === stored)) return stored;
  return setting.getValue();
}

/**
 * The Omarchy rows, offered only on an Omarchy desktop — anywhere else they
 * would be switches that do nothing. Decided once, when the settings
 * screen's module loads: Omarchy does not come and go during a session.
 */
const OMARCHY_SETTINGS: SettingItem[] = isOmarchy() ? [{
  key: 'followOmarchyTheme',
  label: 'Follow Omarchy theme',
  getValue: () => config.get('followOmarchyTheme') !== false,
  type: 'select',
  options: [
    { value: true, label: 'On' },
    { value: false, label: "Off (Codeep's own colours)" },
  ],
}, {
  key: 'omarchyAgentsPanel',
  label: "Show in Omarchy's Agents panel",
  getValue: () => config.get('omarchyAgentsPanel') !== false,
  type: 'select',
  options: [
    { value: true, label: 'On' },
    { value: false, label: 'Off' },
  ],
}, {
  key: 'omarchyLiveStatus',
  label: 'Share live status with Omarchy plugins',
  getValue: () => config.get('omarchyLiveStatus') !== false,
  type: 'select',
  options: [
    { value: true, label: 'On' },
    { value: false, label: 'Off' },
  ],
}] : [];

/**
 * The toast row, offered on Linux with `notify-send` on PATH — elsewhere it
 * would switch nothing. Decided once, like the rows above. It shows what is in
 * force, so an unset setting reads On on Omarchy and Off elsewhere; choosing
 * either writes an explicit value.
 */
const NOTIFICATION_SETTINGS: SettingItem[] = desktopNotificationsOffered() ? [{
  key: 'desktopNotifications',
  label: 'Desktop notifications',
  getValue: () => desktopNotificationsEnabled(),
  type: 'select',
  options: [
    { value: true, label: 'On' },
    { value: false, label: 'Off' },
  ],
}] : [];

/**
 * A character a name in an OpenRouter list may not hold, and that the editor leaves out of the names it opens with: what safeText marks (control, line
 * separator, direction and invisible characters) and what draws nothing (default-ignorable code points, the Hangul fillers, the Braille blank), as for a
 * model id (config/modelList.ts isUsableModelId).
 */
function hiddenChar(ch: string): boolean {
  const c = ch.codePointAt(0) as number;
  return safeText(ch, 1) !== ch || /\p{Default_Ignorable_Code_Point}/u.test(ch) || c === 0x115f || c === 0x1160 || c === 0x2800 || c === 0x3164 || c === 0xffa0;
}

/** The names a list field holds: split at the commas, trimmed, empty ones dropped, and a repeat dropped (the first stays; case counts: `A, a` is two names). */
function listNames(text: string): string[] {
  const names: string[] = [];
  for (const part of text.split(',')) {
    const name = part.trim();
    if (name !== '' && !names.includes(name)) names.push(name);
  }
  return names;
}

/** Why `names` cannot be written to the row, or null: more than LIST_MAX_NAMES names, a name over LIST_MAX_NAME_LENGTH characters, or a hidden character. */
function listRefusal(label: string, names: readonly string[]): string | null {
  // Each sentence fits the status bar of an 80-column terminal whole, behind the --yolo badge too (72 characters with an 18-character label; review C-1).
  if (names.length > LIST_MAX_NAMES) return `${label}: at most ${LIST_MAX_NAMES} names, not ${names.length}. Nothing was saved.`;
  if (names.some((name) => Array.from(name).length > LIST_MAX_NAME_LENGTH)) return `${label}: a name is at most ${LIST_MAX_NAME_LENGTH} characters. Nothing was saved.`;
  if (names.some((name) => Array.from(name).some(hiddenChar))) return `${label}: a name holds a hidden character. Nothing was saved.`;
  return null;
}

/** `text` without its hidden characters (hiddenChar): what an editor field may hold (step 3.5c4b B3). */
function withoutHidden(text: string): string {
  return Array.from(text).filter((ch) => !hiddenChar(ch)).join('');
}

/**
 * The text the editor of a list, text or number row opens with (step 3.5c4b B3): the stored value without hidden characters (they are not drawn raw), not cut;
 * a list row's names as stored, joined with ", ". The field shows exactly what Enter would save. A value that is not set opens an empty field.
 */
function editText(setting: SettingItem): string {
  const value = setting.getValue();
  return value === null ? '' : withoutHidden(String(value));
}

/** A row of OpenRouter's routing names (`order` or `ignore`): one field of `openrouterPreferences`, edited as a comma list. */
function routingNames(field: 'order' | 'ignore', label: string): SettingItem {
  return {
    key: 'openrouterPreferences',
    label,
    getValue: () => {
      const names = readOpenRouterPreferences()?.[field];
      return names ? names.join(', ') : null;
    },
    type: 'list',
    write: (value) => setOpenRouterPreference(field, Array.isArray(value) ? [...value] : undefined),
  };
}

/** A choice of OpenRouter's routing (`allow_fallbacks`, `data_collection`, `require_parameters`): its first option, null, leaves the field out. */
function routingChoice<K extends 'allow_fallbacks' | 'data_collection' | 'require_parameters'>(
  field: K,
  label: string,
  choices: { value: NonNullable<OpenRouterPreferences[K]>; label: string }[],
): SettingItem {
  return {
    key: 'openrouterPreferences',
    label,
    getValue: () => readOpenRouterPreferences()?.[field] ?? null,
    type: 'select',
    options: [{ value: null, label: OPENROUTER_DECIDES }, ...choices],
    write: (value) => setOpenRouterPreference(field, value === null ? undefined : (value as OpenRouterPreferences[K])),
  };
}

/**
 * OpenRouter's routing preferences (step 3.5c3a A3; /openrouter of 3.x), offered while the provider in use is of kind openrouter. One value for every
 * provider of that kind; a field that is not set is not sent. Kept while another kind is in use, and sent again when an OpenRouter provider is (A5).
 */
const OPENROUTER_SETTINGS: SettingItem[] = [
  routingNames('order', 'OpenRouter: Prefer'),
  routingNames('ignore', 'OpenRouter: Ignore'),
  routingChoice('allow_fallbacks', 'OpenRouter: Fallbacks', [{ value: true, label: 'Allowed' }, { value: false, label: 'Disabled' }]),
  routingChoice('data_collection', 'OpenRouter: Data Collection', [{ value: 'allow', label: 'Allow' }, { value: 'deny', label: 'Deny' }]),
  routingChoice('require_parameters', 'OpenRouter: Require Parameters', [{ value: true, label: 'On' }, { value: false, label: 'Off' }]),
];

/** The rows before the rows of the provider's kind, in the order of 3.x. */
const LEADING_SETTINGS: SettingItem[] = [
  {
    key: 'temperature',
    label: 'Temperature',
    // The one reader (config/index.ts): a value that is not a valid temperature shows as Default, which is what the requests do with it
    getValue: () => userTemperature(),
    type: 'number',
    min: 0,
    max: 2,
    step: 0.1,
    unset: { label: 'Default (not sent)', notice: 'default (not sent)' },
  },
  {
    key: 'maxTokens',
    label: 'Max Tokens',
    getValue: () => config.get('maxTokens'),
    type: 'number',
    min: 256,
    max: 32768,
    step: 256,
  },
  {
    key: 'reasoningEffort',
    label: 'Thinking Effort',
    getValue: () => config.get('reasoningEffort') ?? 'auto',
    type: 'select',
    options: [
      { value: 'auto', label: 'Auto (model default)' },
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
      { value: 'max', label: 'Max' },
    ],
  },
  {
    key: 'apiTimeout',
    label: 'API Timeout (ms)',
    getValue: () => config.get('apiTimeout'),
    type: 'number',
    min: 5000,
    max: 300000,
    step: 5000,
  },
  {
    key: 'rateLimitApi',
    label: 'API Rate Limit (/min)',
    getValue: () => config.get('rateLimitApi'),
    type: 'number',
    min: 1,
    max: 10000,
    step: 50,
  },
  {
    key: 'rateLimitCommands',
    label: 'Command Rate Limit (/min)',
    getValue: () => config.get('rateLimitCommands'),
    type: 'number',
    min: 10,
    max: 10000,
    step: 100,
  },
  {
    key: 'autoSave',
    label: 'Auto Save Sessions',
    getValue: () => config.get('autoSave'),
    type: 'select',
    options: [
      { value: true, label: 'On' },
      { value: false, label: 'Off' },
    ],
  },
  {
    key: 'autoSessionTitle',
    label: 'Auto Session Titles',
    getValue: () => config.get('autoSessionTitle'),
    type: 'select',
    options: [
      { value: true, label: 'On (small background API call)' },
      { value: false, label: 'Off' },
    ],
  },
  {
    key: 'agentMode',
    label: 'Agent Mode',
    getValue: () => config.get('agentMode'),
    type: 'select',
    options: [
      { value: 'on', label: 'ON' },
      { value: 'manual', label: 'Manual' },
      { value: 'off', label: 'OFF' },
    ],
  },
  {
    key: 'agentConfirmation',
    label: 'Agent Confirmation',
    getValue: () => config.get('agentConfirmation') || 'dangerous',
    type: 'select',
    options: [
      { value: 'never', label: 'Never' },
      { value: 'dangerous', label: 'Dangerous' },
      { value: 'always', label: 'Always' },
    ],
  },
  {
    key: 'telegramApproval',
    label: 'Answer confirmations on Telegram',
    getValue: () => config.get('telegramApproval') === true,
    type: 'select',
    // Booleans, not the strings 'true'/'false'. With strings the option never
    // matches what getValue returns, so the row renders the raw value and the
    // toggle writes a string that `=== true` can never satisfy — it reads Off
    // forever while claiming to have been turned On.
    options: [
      { value: true, label: 'ON' },
      { value: false, label: 'OFF' },
    ],
  },
  {
    key: 'telegramInbox',
    label: 'Start tasks from Telegram',
    getValue: () => config.get('telegramInbox') === true,
    type: 'select',
    // Booleans, for the same reason as the row above.
    options: [
      { value: true, label: 'ON' },
      { value: false, label: 'OFF' },
    ],
  },
  {
    key: 'telegramTerminalAnswers',
    label: 'Send terminal answers to Telegram',
    getValue: () => config.get('telegramTerminalAnswers') === true,
    type: 'select',
    // Booleans, for the same reason as the rows above.
    options: [
      { value: true, label: 'ON' },
      { value: false, label: 'OFF' },
    ],
  },
  {
    key: 'telegramNoticeAfter',
    label: 'Telegram run notices after',
    getValue: () => validNoticeDelaySeconds(config.get('telegramNoticeAfter')),
    type: 'select',
    // Numbers, not the strings '30' / '300': a string option never equals the
    // number getValue returns, so the row would render the raw value and every
    // key press would write a string the run's `validNoticeDelaySeconds` then
    // throws away — a row that claims 5 minutes and sends after one.
    options: NOTICE_DELAY_CHOICES_S.map(seconds => ({ value: seconds, label: noticeDelayLabel(seconds) })),
  },
  {
    key: 'telegramChatId',
    label: 'Telegram chat ID',
    getValue: () => config.get('telegramChatId') || '',
    type: 'text',
  },
  {
    key: 'agentConfirmDeleteFile',
    label: 'Confirm: delete_file',
    getValue: () => config.get('agentConfirmDeleteFile') !== false,
    type: 'select',
    options: [
      { value: true, label: 'ON' },
      { value: false, label: 'OFF' },
    ],
  },
  {
    key: 'agentConfirmExecuteCommand',
    label: 'Confirm: execute_command',
    getValue: () => config.get('agentConfirmExecuteCommand') !== false,
    type: 'select',
    options: [
      { value: true, label: 'ON' },
      { value: false, label: 'OFF' },
    ],
  },
  {
    key: 'agentConfirmWriteFile',
    label: 'Confirm: write_file / edit_file',
    getValue: () => config.get('agentConfirmWriteFile') === true,
    type: 'select',
    options: [
      { value: false, label: 'OFF' },
      { value: true, label: 'ON' },
    ],
  },
];

/**
 * The Ollama rows, offered while the provider in use is of kind ollama (step 3.5c3a A4): only an Ollama provider reads them (api/index.ts and
 * utils/agentChat.ts gate them by kind). Kept while another kind is in use (A5).
 */
// `ollamaUrl` and `customBaseUrl` are not offered since step 3.6a: the migration wrote their value into providers.json once and nothing reads them any more (Codeep 4.1 deletes
// them from the configuration; the Mac keeps its own). An address is changed with `codeep provider set-url <id> <address>`.
const OLLAMA_SETTINGS: SettingItem[] = [
  {
    key: 'ollamaNativeApi',
    label: 'Ollama Native API (beta)',
    getValue: () => config.get('ollamaNativeApi'),
    type: 'select',
    options: [
      { value: false, label: 'Off (OpenAI-compatible /v1)' },
      { value: true, label: 'On — beta: native /api/chat (num_ctx + keep_alive)' },
    ],
  },
  {
    key: 'ollamaKeepAlive',
    label: 'Ollama Keep-Alive',
    getValue: () => String(config.get('ollamaKeepAlive') ?? '30m'),
    type: 'text',
  },
  {
    key: 'ollamaNumCtx',
    label: 'Ollama Context (num_ctx, 0=auto)',
    getValue: () => String(config.get('ollamaNumCtx') ?? 0),
    type: 'text',
  },
];

/** The rows after the rows of the provider's kind, in the order of 3.x. */
const TRAILING_SETTINGS: SettingItem[] = [
  {
    key: 'agentApiTimeout',
    label: 'Agent API Timeout (ms)',
    getValue: () => config.get('agentApiTimeout'),
    type: 'number',
    min: 30000,
    max: 3600000,
    step: 30000,
  },
  {
    key: 'agentMaxDuration',
    label: 'Agent Max Duration (min)',
    getValue: () => config.get('agentMaxDuration'),
    type: 'number',
    min: 5,
    max: 1440,
    step: 30,
  },
  {
    key: 'agentMaxIterations',
    label: 'Agent Max Iterations',
    getValue: () => config.get('agentMaxIterations'),
    type: 'number',
    min: 10,
    // 500 is the new cap. Anything higher almost always means a stuck loop — it's
    // more useful for the agent to bail and ask than to chew tokens for an hour.
    max: 500,
    step: 5,
  },
  {
    key: 'agentAutoVerify',
    label: 'Agent Auto-Verify',
    getValue: () => config.get('agentAutoVerify'),
    type: 'select',
    options: [
      { value: 'off', label: 'Off' },
      { value: 'build', label: 'Build only' },
      { value: 'typecheck', label: 'Typecheck only' },
      { value: 'test', label: 'Test only' },
      { value: 'all', label: 'Build + Typecheck + Test' },
    ],
  },
  {
    key: 'agentAutoReview',
    label: 'Agent Auto-Review',
    getValue: () => config.get('agentAutoReview'),
    type: 'select',
    options: [
      { value: true, label: 'On (reviewer pass after changes)' },
      { value: false, label: 'Off' },
    ],
  },
  {
    key: 'agentAutoCommit',
    label: 'Agent Auto-Commit',
    getValue: () => config.get('agentAutoCommit'),
    type: 'select',
    options: [
      { value: true, label: 'On' },
      { value: false, label: 'Off' },
    ],
  },
  {
    key: 'agentAutoCommitBranch',
    label: 'Auto-Commit on New Branch',
    getValue: () => config.get('agentAutoCommitBranch'),
    type: 'select',
    options: [
      { value: true, label: 'On' },
      { value: false, label: 'Off' },
    ],
  },
  {
    key: 'agentMaxFixAttempts',
    label: 'Agent Max Fix Attempts',
    getValue: () => config.get('agentMaxFixAttempts') ?? 1,
    type: 'number',
    min: 0,
    max: 10,
    step: 1,
  },
  {
    key: 'agentInteractive',
    label: 'Agent Interactive Mode',
    getValue: () => config.get('agentInteractive') !== false,
    type: 'select',
    options: [
      { value: true, label: 'On' },
      { value: false, label: 'Off' },
    ],
  },
  {
    key: 'syncKeysToCloud',
    label: 'Sync API Keys to Cloud (server-readable)',
    getValue: () => config.get('syncKeysToCloud') === true,
    type: 'select',
    options: [
      { value: false, label: 'Off (keychain only)' },
      { value: true, label: 'On (push/sync to codeep.dev)' },
    ],
  },
];

/** The rows only a provider of this kind reads (step 3.5c3a A4, A6): compared by KIND, never by a provider's id. */
function kindSettings(kind: ProviderKind): readonly SettingItem[] {
  if (kind === 'openrouter') return OPENROUTER_SETTINGS;
  if (kind === 'ollama') return OLLAMA_SETTINGS;
  return [];
}

/**
 * The rows of /settings while a provider of `kind` is in use (step 3.5c3a A6): the common rows in the order of 3.x, the rows of the kind where the
 * Ollama rows were, then the desktop and Omarchy rows (decided when this module loads). commands.ts decides the kind when /settings opens.
 */
export function settingsFor(kind: ProviderKind): readonly SettingItem[] {
  return [...LEADING_SETTINGS, ...kindSettings(kind), ...TRAILING_SETTINGS, ...NOTIFICATION_SETTINGS, ...OMARCHY_SETTINGS];
}

/** Every row of every kind, each once. For tests (the checks that must hold for every row); the panel shows `settingsFor(kind)`. */
export const ALL_SETTING_ROWS: readonly SettingItem[] = [
  ...LEADING_SETTINGS, ...OPENROUTER_SETTINGS, ...OLLAMA_SETTINGS, ...TRAILING_SETTINGS, ...NOTIFICATION_SETTINGS, ...OMARCHY_SETTINGS,
];

export interface SettingsState {
  /** The rows the panel shows, decided when it opened (settingsFor); the selected index is kept inside them at every key. */
  rows: readonly SettingItem[];
  selectedIndex: number;
  editing: boolean;
  editValue: string;
  /**
   * The text the editor opened with (step 3.5c4b B3). Enter while `editValue` is still equal to it writes nothing and shows no toast. Absent (a state made
   * without opening the editor, or after it closed) is never equal: Enter then writes what the field holds, as before.
   */
  openedWith?: string;
}

/** The editor closed: not editing, an empty field, no opening text. */
function closeEditor(state: SettingsState): SettingsState {
  state.editing = false;
  state.editValue = '';
  delete state.openedWith;
  return state;
}

/**
 * What typing `text` into the field would put there: a number takes digits
 * and points, a text or list field any character but a hidden one (step 3.5c4b B3: hiddenChar, so C0, DEL, C1, direction, invisible and
 * default-ignorable characters too, not only C0 and DEL). A field is one
 * line, so the line breaks of a multi-line paste go too (a paste is never
 * sent by a newline in it). In a list row a line break or a tab between
 * names separates them, as a comma does: names pasted one per line stay
 * apart (step 3.5c3a review C-2; done before the filter, which drops tabs and line breaks).
 */
function typedText(setting: SettingItem, text: string): string {
  if (setting.type === 'number') return Array.from(text).filter((ch) => /^[0-9.]$/.test(ch)).join('');
  const separated = setting.type === 'list' ? text.replace(/[\t\r\n]+/g, ', ') : text;
  return withoutHidden(separated);
}

/**
 * Handle settings key
 * Returns: { handled: boolean, close: boolean, notify?: string, warn?: string }
 *
 * `state.rows` are the rows the panel shows; the selected index is kept inside them at EVERY key (a list shorter than the index, or an empty one, never
 * throws). `warn` is a refusal (a list row's names that cannot be written): the App shows it as a warning, and the editor stays open with what was typed.
 */
export function handleSettingsKey(
  key: string,
  ctrl: boolean,
  state: SettingsState,
  /** KeyEvent.isPaste: `key` is text that came in one read, not a key name. */
  isPaste = false,
): { handled: boolean; close: boolean; notify?: string; warn?: string; newState: SettingsState } {
  const rows = state.rows;
  // No rows (the App's state before /settings ever opened): nothing to edit or move to; Esc still closes.
  if (rows.length === 0) {
    const newState = closeEditor({ ...state, selectedIndex: 0 });
    return { handled: true, close: !isPaste && key === 'escape', newState };
  }
  const selectedIndex = Math.max(0, Math.min(rows.length - 1, state.selectedIndex));
  const newState: SettingsState = { ...state, selectedIndex };
  const setting = rows[selectedIndex];

  // A paste, or keys typed faster than the terminal is read, arrives as one
  // text event. It is text even when it spells a key name ("enter",
  // "escape", "left"), so it is handled before any of them: while a field
  // is being edited it goes in whole, the way typing it would; otherwise it
  // is ignored. Fields used to take one character at a time only, so a
  // pasted URL was dropped, and "value" + Enter in one read saved the old
  // value. That Enter is its own event and still saves, like typing.
  if (isPaste) {
    if (state.editing) {
      newState.editValue = state.editValue + typedText(setting, key);
    }
    return { handled: true, close: false, newState };
  }

  // Escape
  if (key === 'escape') {
    if (state.editing) return { handled: true, close: false, newState: closeEditor(newState) };
    return { handled: true, close: true, newState };
  }

  if (state.editing) {
    // Editing mode
    if (key === 'enter') {
      // Step 3.5c4b B3: Enter with the field as it opened writes nothing and says nothing, on a text, number or list row (a list is not normalized, a number
      // out of range is not clamped, a value that is not set is not chosen again).
      if (state.openedWith !== undefined && state.editValue === state.openedWith) return { handled: true, close: false, newState: closeEditor(newState) };
      if (setting.type === 'number' && setting.unset && state.editValue.trim() === '') {
        writeSetting(setting, null);
        return { handled: true, close: false, notify: `${setting.label}: ${setting.unset.notice}`, newState: closeEditor(newState) };
      }
      if (setting.type === 'number') {
        const num = parseFloat(state.editValue);
        if (!isNaN(num)) {
          const clamped = Math.max(setting.min || 0, Math.min(setting.max || Infinity, num));
          writeSetting(setting, clamped);
          if (setting.key === 'rateLimitApi' || setting.key === 'rateLimitCommands') {
            updateRateLimits();
          }
          return { handled: true, close: false, notify: `${setting.label}: ${clamped}`, newState: closeEditor(newState) };
        }
      }
      if (setting.type === 'list') {
        const names = listNames(state.editValue);
        // An empty field (or only commas and spaces) removes the field: OpenRouter decides again.
        if (names.length === 0) {
          writeSetting(setting, null);
          return { handled: true, close: false, notify: `${setting.label}: ${OPENROUTER_DECIDES}`, newState: closeEditor(newState) };
        }
        // Refused: nothing is written, and the editor stays open with what was typed.
        const refusal = listRefusal(setting.label, names);
        if (refusal !== null) return { handled: true, close: false, warn: refusal, newState };
        writeSetting(setting, names);
        return { handled: true, close: false, notify: `${setting.label}: ${safeText(names.join(', '), LIST_SHOWN_MAX)}`, newState: closeEditor(newState) };
      }
      if (setting.type === 'text' && state.editValue.trim()) {
        writeSetting(setting, state.editValue.trim());
        // the toast through safeText too (step 3.5c4b B3), not cut here: the status bar cuts it in cells
        return { handled: true, close: false, notify: `${setting.label}: ${safeText(state.editValue.trim(), NOT_CUT)}`, newState: closeEditor(newState) };
      }
      return { handled: true, close: false, newState: closeEditor(newState) };
    }

    if (key === 'backspace') {
      // one code point, never half of a surrogate pair (step 3.5c4b B3)
      newState.editValue = Array.from(state.editValue).slice(0, -1).join('');
      return { handled: true, close: false, newState };
    }

    if ((setting.type === 'text' || setting.type === 'list') && key.length === 1) {
      // a typed hidden character (hiddenChar: control, C1, direction, invisible) does not go into the field (step 3.5c4b B3)
      if (!hiddenChar(key)) newState.editValue = state.editValue + key;
      return { handled: true, close: false, newState };
    }

    if (/^[0-9.]$/.test(key)) {
      newState.editValue = state.editValue + key;
      return { handled: true, close: false, newState };
    }

    return { handled: true, close: false, newState };
  }

  // Navigation mode
  if (key === 'up') {
    newState.selectedIndex = Math.max(0, selectedIndex - 1);
    return { handled: true, close: false, newState };
  }

  if (key === 'down') {
    newState.selectedIndex = Math.min(rows.length - 1, selectedIndex + 1);
    return { handled: true, close: false, newState };
  }

  if (key === 'left' || key === 'right') {
    if (setting.type === 'number') {
      const value = setting.getValue();
      const newValue = steppedNumber(setting, value === null && setting.unset ? null : Number(value), key);
      writeSetting(setting, newValue);

      if (setting.key === 'rateLimitApi' || setting.key === 'rateLimitCommands') {
        updateRateLimits();
      }

      return { handled: true, close: false, newState };
    }

    if (setting.type === 'select' && setting.options) {
      const current = currentOf(setting);
      const currentIdx = setting.options.findIndex(o => o.value === current);
      const newIdx = key === 'left'
        ? (currentIdx - 1 + setting.options.length) % setting.options.length
        : (currentIdx + 1) % setting.options.length;
      writeSetting(setting, setting.options[newIdx].value);
      return { handled: true, close: false, newState };
    }

    return { handled: true, close: false, newState };
  }

  if (key === 'enter') {
    if (setting.type === 'number' || setting.type === 'text' || setting.type === 'list') {
      // the field opens with the value as it would be saved, without hidden characters (step 3.5c4b B3); a row that is not set opens an empty field (an
      // empty field + Enter keeps it not set, and writes nothing)
      const opened = editText(setting);
      newState.editing = true;
      newState.editValue = opened;
      newState.openedWith = opened;
      return { handled: true, close: false, newState };
    }

    if (setting.type === 'select' && setting.options) {
      const current = currentOf(setting);
      const currentIdx = setting.options.findIndex(o => o.value === current);
      const newIdx = (currentIdx + 1) % setting.options.length;
      writeSetting(setting, setting.options[newIdx].value);
      return {
        handled: true,
        close: false,
        notify: `${setting.label}: ${setting.options[newIdx].label}`,
        newState
      };
    }

    return { handled: true, close: false, newState };
  }

  return { handled: false, close: false, newState };
}
