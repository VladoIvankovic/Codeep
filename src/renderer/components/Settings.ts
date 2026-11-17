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

// Primary color: #f02a30 (Codeep red)

export interface SettingItem {
  /** Must be a known config key — typed as `keyof ConfigSchema` so adding a
   *  setting with an unknown key is a compile error, not a silent runtime
   *  no-op. */
  key: keyof ConfigSchema;
  label: string;
  /** null only for a number setting with `unset` (the value is not set). */
  getValue: () => string | number | boolean | null;
  type: 'number' | 'select' | 'text';
  min?: number;
  max?: number;
  step?: number;
  options?: { value: string | number | boolean; label: string }[];
  /**
   * A number setting that may also be NOT SET (stored as null), step 3.6b O5: the step below `min`. The row shows `label`; Left at `min` goes
   * to it, Right from it goes to `min`, Left on it stays; Enter edits it from an empty field, and an empty field + Enter chooses it again
   * (the notice is "<label of the row>: <notice>").
   */
  unset?: { label: string; notice: string };
}

/** What the row shows for the setting's current value (the value being edited is the caller's). */
export function settingValueText(setting: SettingItem): string {
  const value = setting.getValue();
  if (value === null && setting.unset) return setting.unset.label;
  if (setting.type === 'select' && setting.options) {
    const option = setting.options.find(o => o.value === value);
    return option ? option.label : String(value);
  }
  return String(value);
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
function writeSetting(setting: SettingItem, value: string | number | boolean | null): void {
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

export const SETTINGS: SettingItem[] = [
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
  // `ollamaUrl` and `customBaseUrl` are not offered since step 3.6a: the migration wrote their value into providers.json once and nothing reads them any more (Codeep 4.1 deletes
  // them from the configuration; the Mac keeps its own). An address is changed with `codeep provider set-url <id> <address>`.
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
  ...NOTIFICATION_SETTINGS,
  ...OMARCHY_SETTINGS,
];

export interface SettingsState {
  selectedIndex: number;
  editing: boolean;
  editValue: string;
}

/**
 * What typing `text` into the field would put there: a number takes digits
 * and points, a text field any character but control ones. A field is one
 * line, so the line breaks of a multi-line paste go too (a paste is never
 * sent by a newline in it).
 */
function typedText(setting: SettingItem, text: string): string {
  const keep = setting.type === 'number'
    ? (ch: string) => /^[0-9.]$/.test(ch)
    : (ch: string) => !/[\x00-\x1f\x7f]/.test(ch);
  return Array.from(text).filter(keep).join('');
}

/**
 * Handle settings key
 * Returns: { handled: boolean, close: boolean, notify?: string }
 */
export function handleSettingsKey(
  key: string,
  ctrl: boolean,
  state: SettingsState,
  /** KeyEvent.isPaste: `key` is text that came in one read, not a key name. */
  isPaste = false,
): { handled: boolean; close: boolean; notify?: string; newState: SettingsState } {
  const newState = { ...state };

  // A paste, or keys typed faster than the terminal is read, arrives as one
  // text event. It is text even when it spells a key name ("enter",
  // "escape", "left"), so it is handled before any of them: while a field
  // is being edited it goes in whole, the way typing it would; otherwise it
  // is ignored. Fields used to take one character at a time only, so a
  // pasted URL was dropped, and "value" + Enter in one read saved the old
  // value. That Enter is its own event and still saves, like typing.
  if (isPaste) {
    if (state.editing) {
      newState.editValue = state.editValue + typedText(SETTINGS[state.selectedIndex], key);
    }
    return { handled: true, close: false, newState };
  }
  
  // Escape
  if (key === 'escape') {
    if (state.editing) {
      newState.editing = false;
      newState.editValue = '';
      return { handled: true, close: false, newState };
    }
    return { handled: true, close: true, newState };
  }
  
  if (state.editing) {
    // Editing mode
    if (key === 'enter') {
      const setting = SETTINGS[state.selectedIndex];
      if (setting.type === 'number' && setting.unset && state.editValue.trim() === '') {
        writeSetting(setting, null);
        newState.editing = false;
        newState.editValue = '';
        return { handled: true, close: false, notify: `${setting.label}: ${setting.unset.notice}`, newState };
      }
      if (setting.type === 'number') {
        const num = parseFloat(state.editValue);
        if (!isNaN(num)) {
          const clamped = Math.max(setting.min || 0, Math.min(setting.max || Infinity, num));
          writeSetting(setting, clamped);
          if (setting.key === 'rateLimitApi' || setting.key === 'rateLimitCommands') {
            updateRateLimits();
          }
          newState.editing = false;
          newState.editValue = '';
          return { handled: true, close: false, notify: `${setting.label}: ${clamped}`, newState };
        }
      }
      if (setting.type === 'text' && state.editValue.trim()) {
        writeSetting(setting, state.editValue.trim());
        newState.editing = false;
        newState.editValue = '';
        return { handled: true, close: false, notify: `${setting.label}: ${state.editValue.trim()}`, newState };
      }
      newState.editing = false;
      newState.editValue = '';
      return { handled: true, close: false, newState };
    }

    if (key === 'backspace') {
      newState.editValue = state.editValue.slice(0, -1);
      return { handled: true, close: false, newState };
    }

    const setting = SETTINGS[state.selectedIndex];
    if (setting.type === 'text' && key.length === 1) {
      newState.editValue = state.editValue + key;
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
    newState.selectedIndex = Math.max(0, state.selectedIndex - 1);
    return { handled: true, close: false, newState };
  }
  
  if (key === 'down') {
    newState.selectedIndex = Math.min(SETTINGS.length - 1, state.selectedIndex + 1);
    return { handled: true, close: false, newState };
  }
  
  if (key === 'left' || key === 'right') {
    const setting = SETTINGS[state.selectedIndex];
    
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
    const setting = SETTINGS[state.selectedIndex];
    
    if (setting.type === 'number' || setting.type === 'text') {
      const value = setting.getValue();
      newState.editing = true;
      // a row that is not set opens an empty field (an empty field + Enter keeps it not set)
      newState.editValue = value === null ? '' : String(value);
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
