/**
 * Tests for the settings screen's key handler.
 *
 * `handleSettingsKey` is a pure function over (key, state) → (effect, newState)
 * that also writes to the on-disk config. The test setup uses the same
 * isolated per-worker CODEEP_CONFIG_DIR as the rest of the suite, so the
 * writes here don't leak into other test files.
 *
 * Coverage goals:
 *  - Navigation (up/down clamps to the bounds of the rows shown)
 *  - Editing flow (enter → type → enter commits a value; escape aborts)
 *  - Select cycling (left/right/enter rotate through `options`)
 *  - Rate-limit settings trigger `updateRateLimits()` after a write
 *
 * These pin the post-`as any` refactor: every write now goes through the
 * typed `writeSetting` helper, so if someone reintroduces an untyped cast
 * the value-shape contract asserted here will fail.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ALL_SETTING_ROWS, handleSettingsKey, settingsFor, settingValueText, type SettingItem, type SettingsState } from './Settings';
import type { ProviderKind } from '../../providers/index';
import { config } from '../../config/index';
import {
  agentConfirmationMode,
  agentInteractiveMode,
  isAgentConfirmationPinned,
  pinAgentConfirmation,
  pinAgentInteractive,
} from '../agentConfirmation';

// Step 3.5c3a A6: the rows depend on the kind of the provider in use. These tests use the rows of a generic provider (the default z.ai is one), and the
// Ollama rows' tests the rows of kind ollama (critic F12).
const GENERIC = settingsFor('generic');
const OLLAMA = settingsFor('ollama');
const KINDS: readonly ProviderKind[] = ['generic', 'google', 'openrouter', 'ollama'];

const initialState = (overrides: Partial<SettingsState> = {}): SettingsState => ({
  rows: GENERIC,
  selectedIndex: 0,
  editing: false,
  editValue: '',
  ...overrides,
});

// Find a setting by key so the tests don't depend on array ordering.
const indexOf = (key: string, rows: readonly SettingItem[] = GENERIC): number => {
  const idx = rows.findIndex(s => s.key === key);
  if (idx < 0) throw new Error(`test setup: setting "${key}" not found`);
  return idx;
};

describe('handleSettingsKey — navigation', () => {
  it('up at the top stays at 0', () => {
    const r = handleSettingsKey('up', false, initialState({ selectedIndex: 0 }));
    expect(r.newState.selectedIndex).toBe(0);
    expect(r.handled).toBe(true);
    expect(r.close).toBe(false);
  });

  it('down advances the index', () => {
    const r = handleSettingsKey('down', false, initialState({ selectedIndex: 0 }));
    expect(r.newState.selectedIndex).toBe(1);
  });

  it('down at the bottom clamps to the last index', () => {
    const last = GENERIC.length - 1;
    const r = handleSettingsKey('down', false, initialState({ selectedIndex: last }));
    expect(r.newState.selectedIndex).toBe(last);
  });

  it('escape in navigation mode closes the panel', () => {
    const r = handleSettingsKey('escape', false, initialState());
    expect(r.handled).toBe(true);
    expect(r.close).toBe(true);
  });
});

describe('handleSettingsKey — number editing', () => {
  beforeEach(() => {
    // Pick a known number setting; reset it to a baseline value.
    config.set('temperature', 1);
  });

  it('enter on a number setting enters editing mode with the current value prefilled', () => {
    const idx = indexOf('temperature');
    const r = handleSettingsKey('enter', false, initialState({ selectedIndex: idx }));
    expect(r.newState.editing).toBe(true);
    expect(r.newState.editValue).toBe('1');
  });

  it('typing digits then enter commits the clamped value and exits editing', () => {
    const idx = indexOf('temperature');
    let state = initialState({ selectedIndex: idx });

    // Open the editor
    state = handleSettingsKey('enter', false, state).newState;
    // Reset editValue (it was prefilled with "1") then type "0.5"
    state.editValue = '';
    state = handleSettingsKey('0', false, state).newState;
    state = handleSettingsKey('.', false, state).newState;
    state = handleSettingsKey('5', false, state).newState;
    expect(state.editValue).toBe('0.5');

    const r = handleSettingsKey('enter', false, state);
    expect(r.newState.editing).toBe(false);
    expect(r.newState.editValue).toBe('');
    expect(r.notify).toContain('Temperature');
    expect(config.get('temperature')).toBe(0.5);
  });

  it('clamps values above max down to max', () => {
    const idx = indexOf('temperature'); // max: 2
    const state = initialState({ selectedIndex: idx, editing: true, editValue: '99' });
    const r = handleSettingsKey('enter', false, state);
    expect(config.get('temperature')).toBe(2);
    expect(r.notify).toContain('2');
  });

  it('escape during editing aborts without writing', () => {
    const idx = indexOf('temperature');
    const before = config.get('temperature');
    const state = initialState({ selectedIndex: idx, editing: true, editValue: '99' });
    const r = handleSettingsKey('escape', false, state);
    expect(r.newState.editing).toBe(false);
    expect(r.close).toBe(false);
    expect(config.get('temperature')).toBe(before);
  });
});

// A paste, or text typed faster than the terminal is read, comes as one
// event with isPaste set. Fields took one character at a time, so it was
// dropped — and "value" + Enter in one read then saved the old value.
describe('handleSettingsKey — text that arrives in one read', () => {
  // The sample text field was `customBaseUrl` until step 3.6a, which took that setting out of /settings (the migration wrote it into providers.json); `ollamaKeepAlive` is another
  // free text field, and what is tested is how text arrives, not what the field means. Since step 3.5c3a it is a row of kind ollama, so these tests use
  // those rows, and put the two settings back after each test.
  const text = (overrides: Partial<SettingsState>) => initialState({ rows: OLLAMA, ...overrides });
  let saved: { keepAlive: unknown; temperature: unknown };
  beforeEach(() => {
    saved = { keepAlive: config.get('ollamaKeepAlive'), temperature: config.get('temperature') };
    config.set('ollamaKeepAlive', '');
    config.set('temperature', 1);
  });
  afterEach(() => {
    config.set('ollamaKeepAlive', saved.keepAlive as string);
    config.set('temperature', saved.temperature as number);
  });

  it('goes into a text field whole, and Enter saves it', () => {
    const idx = indexOf('ollamaKeepAlive', OLLAMA);
    let state = handleSettingsKey('enter', false, text({ selectedIndex: idx })).newState;
    expect(state.editValue).toBe('');
    state = handleSettingsKey('http://localhost:8080/v1', false, state, true).newState;
    expect(state.editValue).toBe('http://localhost:8080/v1');
    state = handleSettingsKey('enter', false, state).newState;
    expect(state.editing).toBe(false);
    expect(config.get('ollamaKeepAlive')).toBe('http://localhost:8080/v1');
  });

  it('is added to what was typed before it', () => {
    const idx = indexOf('ollamaKeepAlive', OLLAMA);
    const state = text({ selectedIndex: idx, editing: true, editValue: 'http://' });
    expect(handleSettingsKey('host:1234', false, state, true).newState.editValue).toBe('http://host:1234');
  });

  it('is text even when it spells a key name', () => {
    const idx = indexOf('ollamaKeepAlive', OLLAMA);
    const state = text({ selectedIndex: idx, editing: true, editValue: 'x' });
    for (const word of ['enter', 'escape', 'backspace']) {
      const r = handleSettingsKey(word, false, state, true);
      expect(r.newState.editing).toBe(true);
      expect(r.newState.editValue).toBe('x' + word);
      expect(r.close).toBe(false);
    }
    expect(config.get('ollamaKeepAlive')).toBe('');
  });

  it('keeps a field on one line', () => {
    const idx = indexOf('ollamaKeepAlive', OLLAMA);
    const state = text({ selectedIndex: idx, editing: true, editValue: '' });
    expect(handleSettingsKey('http://a\n:1\tb', false, state, true).newState.editValue).toBe('http://a:1b');
  });

  it('puts only what typing would into a number field', () => {
    const idx = indexOf('temperature');
    let state = initialState({ selectedIndex: idx, editing: true, editValue: '' });
    state = handleSettingsKey('0.75', false, state, true).newState;
    expect(state.editValue).toBe('0.75');
    expect(handleSettingsKey('x1.5', false, initialState({ selectedIndex: idx, editing: true, editValue: '' }), true).newState.editValue).toBe('1.5');
    handleSettingsKey('enter', false, state);
    expect(config.get('temperature')).toBe(0.75);
  });

  it('does nothing when no field is being edited', () => {
    const idx = indexOf('agentMode');
    config.set('agentMode', 'on');
    for (const word of ['enter', 'right', 'down', 'escape']) {
      const r = handleSettingsKey(word, false, initialState({ selectedIndex: idx }), true);
      expect(r.close).toBe(false);
      expect(r.newState).toEqual(initialState({ selectedIndex: idx }));
    }
    expect(config.get('agentMode')).toBe('on');
  });
});

describe('handleSettingsKey: the field holds no hidden character, and Enter with no change writes nothing (step 3.5c4b B3)', () => {
  const text = (overrides: Partial<SettingsState>) => initialState({ rows: OLLAMA, ...overrides });
  let saved: unknown;
  beforeEach(() => { saved = config.get('ollamaKeepAlive'); config.set('ollamaKeepAlive', '30m'); });
  afterEach(() => { config.set('ollamaKeepAlive', saved as string); });
  const keepAlive = () => indexOf('ollamaKeepAlive', OLLAMA);

  it('a typed C1 character (NEL, CSI), a direction mark, an invisible one and a control are left out; a plain one goes in', () => {
    let state = handleSettingsKey('enter', false, text({ selectedIndex: keepAlive() })).newState;
    for (const key of ['\x85', '\x9b', '\u{202e}', '\u{200b}', '\u{ad}', '\x07']) {
      state = handleSettingsKey(key, false, state).newState;
      expect(state.editValue, JSON.stringify(key)).toBe('30m');
    }
    state = handleSettingsKey('s', false, state).newState;
    expect(state.editValue).toBe('30ms');
  });

  it('a paste keeps only what may be in the field: C1 and the rest of the hidden characters go, not only C0 and DEL', () => {
    const state = handleSettingsKey('enter', false, text({ selectedIndex: keepAlive() })).newState;
    const pasted = handleSettingsKey('1\x852\x9b3\u{202e}4\u{2066}5\u{feff}6\x1b7', false, state, true).newState;
    expect(pasted.editValue).toBe('30m1234567');
  });

  it('the editor records the text it opened with; Escape and Enter forget it', () => {
    const open = handleSettingsKey('enter', false, text({ selectedIndex: keepAlive() })).newState;
    expect(open.openedWith).toBe('30m');
    const escaped = handleSettingsKey('escape', false, open).newState;
    expect(escaped.editing).toBe(false);
    expect(escaped.openedWith).toBeUndefined();
    const entered = handleSettingsKey('enter', false, open).newState;
    expect(entered.openedWith).toBeUndefined();
  });

  it('a state that was not opened by the editor (no opening text) is never "unchanged": Enter on an empty list field still removes it, with its toast', () => {
    const rows = settingsFor('openrouter');
    const prefer = rows.findIndex((r) => r.label === 'OpenRouter: Prefer');
    const before = config.get('openrouterPreferences');
    try {
      config.set('openrouterPreferences', { order: ['a'] });
      const r = handleSettingsKey('enter', false, initialState({ rows, selectedIndex: prefer, editing: true, editValue: '' }));
      expect(r.notify).toBe('OpenRouter: Prefer: OpenRouter decides');
      expect(config.get('openrouterPreferences')).toBeUndefined();
    } finally {
      if (before === undefined) config.delete('openrouterPreferences'); else config.set('openrouterPreferences', before);
    }
  });

  it('the save toast of a text row goes through safeText: a field set with an escape (only a state made by hand can hold one) is shown with "?"', () => {
    const r = handleSettingsKey('enter', false, text({ selectedIndex: keepAlive(), editing: true, editValue: '5m\x1b[2J' }));
    expect(r.notify).toBe('Ollama Keep-Alive: 5m?[2J');
  });

  it('Backspace takes one code point: after U+1D400 the field is what came before it, not half of its pair', () => {
    const state = text({ selectedIndex: keepAlive(), editing: true, editValue: 'a\u{1d400}' });
    expect(handleSettingsKey('backspace', false, state).newState.editValue).toBe('a');
  });
});

describe('handleSettingsKey — select cycling', () => {
  beforeEach(() => {
    config.set('agentMode', 'on');
  });

  it('right cycles forward through options and writes each', () => {
    const idx = indexOf('agentMode'); // options: on → manual → off
    let state = initialState({ selectedIndex: idx });
    expect(config.get('agentMode')).toBe('on');

    state = handleSettingsKey('right', false, state).newState;
    expect(config.get('agentMode')).toBe('manual');

    state = handleSettingsKey('right', false, state).newState;
    expect(config.get('agentMode')).toBe('off');

    // Wraps back to the first option.
    state = handleSettingsKey('right', false, state).newState;
    expect(config.get('agentMode')).toBe('on');
  });

  it('left cycles backward and wraps', () => {
    const idx = indexOf('agentMode'); // starts at 'on'
    let state = initialState({ selectedIndex: idx });

    state = handleSettingsKey('left', false, state).newState;
    // on → off (wrap backward)
    expect(config.get('agentMode')).toBe('off');
  });

  it('enter on a select setting cycles forward and emits a notify with the new label', () => {
    const idx = indexOf('agentMode');
    const r = handleSettingsKey('enter', false, initialState({ selectedIndex: idx }));
    expect(config.get('agentMode')).toBe('manual');
    expect(r.notify).toContain('Manual');
  });
});

describe('handleSettingsKey — after `codeep --yolo`', () => {
  // --yolo pins both for the process. Picking a value in the row is a
  // decision about this run too: the row must not say Always while nothing
  // asks until the process exits.
  beforeEach(() => {
    config.set('agentConfirmation', 'dangerous');
    config.set('agentInteractive', false);
    pinAgentConfirmation('never');
    pinAgentInteractive(false);
  });

  afterEach(() => {
    pinAgentConfirmation(null);
    pinAgentInteractive(null);
  });

  it('ends the pin of the setting that was changed, and only that one', () => {
    // Dangerous → Always.
    handleSettingsKey('enter', false, initialState({ selectedIndex: indexOf('agentConfirmation') }));
    expect(config.get('agentConfirmation')).toBe('always');
    expect(agentConfirmationMode()).toBe('always');
    expect(isAgentConfirmationPinned()).toBe(false);
    expect(agentInteractiveMode()).toBe(false);

    // Off → On.
    handleSettingsKey('right', false, initialState({ selectedIndex: indexOf('agentInteractive') }));
    expect(agentInteractiveMode()).toBe(true);
  });

  it('keeps both pins through a change to any other setting', () => {
    config.set('agentMode', 'on');
    handleSettingsKey('right', false, initialState({ selectedIndex: indexOf('agentMode') }));
    expect(agentConfirmationMode()).toBe('never');
    expect(agentInteractiveMode()).toBe(false);
  });
});

describe('handleSettingsKey — rate-limit side effect', () => {
  // The handler calls `updateRateLimits()` after writing to rateLimitApi or
  // rateLimitCommands. We don't assert on the rate limiter state (that's
  // covered by ratelimit.test.ts), only that the write itself succeeds and
  // the handler returns cleanly — i.e. the typed write path didn't throw.

  it('writing rateLimitApi via left/right succeeds and returns handled', () => {
    const idx = indexOf('rateLimitApi');
    config.set('rateLimitApi', 100);
    const r = handleSettingsKey('right', false, initialState({ selectedIndex: idx }));
    expect(r.handled).toBe(true);
    expect(config.get('rateLimitApi')).toBeGreaterThan(100);
  });

  it('writing rateLimitCommands via enter-edit-enter succeeds', () => {
    const idx = indexOf('rateLimitCommands');
    config.set('rateLimitCommands', 100);

    let state = initialState({ selectedIndex: idx });
    state = handleSettingsKey('enter', false, state).newState;
    state.editValue = '500';
    const r = handleSettingsKey('enter', false, state);
    expect(r.handled).toBe(true);
    expect(config.get('rateLimitCommands')).toBe(500);
  });
});

describe('the Telegram run notices row', () => {
  const KEY = 'telegramNoticeAfter';
  const row = () => GENERIC[indexOf(KEY)];
  const press = (key: string) => handleSettingsKey(key, false, initialState({ selectedIndex: indexOf(KEY) }));
  /** Stored as a hand edit, an older build or a newer one might have left it. */
  const store = (value: unknown) => config.set(KEY, value as number);
  /** What the row shows as its current option. */
  const shown = () => row().options!.find(o => o.value === row().getValue())?.label;

  beforeEach(() => store(60));
  afterEach(() => store(60));

  it('sits right after "Send terminal answers to Telegram"', () => {
    expect(indexOf(KEY)).toBe(indexOf('telegramTerminalAnswers') + 1);
    expect(row().label).toBe('Telegram run notices after');
    expect(row().type).toBe('select');
  });

  it('offers right away, 15 and 30 seconds, 1 and 5 minutes, as numbers', () => {
    expect(row().options).toEqual([
      { value: 0, label: 'Right away' },
      { value: 15, label: '15 seconds' },
      { value: 30, label: '30 seconds' },
      { value: 60, label: '1 minute' },
      { value: 300, label: '5 minutes' },
    ]);
    // toEqual treats 0 and '0' as different, but say it outright: a string
    // option never matches getValue, and the row would go wrong silently.
    expect(row().options!.every(o => typeof o.value === 'number')).toBe(true);
  });

  it('shows a minute by default, and again once the stored value is gone', () => {
    expect(row().getValue()).toBe(60);
    config.delete(KEY);
    expect(row().getValue()).toBe(60);
    expect(shown()).toBe('1 minute');
  });

  it('cycles forward writing numbers, and wraps from 5 minutes to right away', () => {
    const seen: unknown[] = [];
    for (let i = 0; i < 5; i++) {
      press('right');
      seen.push(config.get(KEY));
    }
    expect(seen).toEqual([300, 0, 15, 30, 60]);
    expect(seen.every(v => typeof v === 'number')).toBe(true);
  });

  it('cycles backward, and wraps from right away to 5 minutes', () => {
    store(0);
    press('left');
    expect(config.get(KEY)).toBe(300);
    press('left');
    expect(config.get(KEY)).toBe(60);
  });

  it('enter moves on and says to what', () => {
    const r = press('enter');
    expect(config.get(KEY)).toBe(300);
    expect(r.notify).toBe('Telegram run notices after: 5 minutes');
    expect(typeof config.get(KEY)).toBe('number');
  });

  it('reads 0 as a choice of its own, not as nothing chosen', () => {
    store(0);
    expect(row().getValue()).toBe(0);
    expect(shown()).toBe('Right away');
    press('right');
    expect(config.get(KEY)).toBe(15);
  });

  // A stored value the row does not offer shows as 1 minute, and the first key
  // press goes on from there instead of from a position the row never showed.
  it.each([
    ['a number between choices', 45],
    ['a negative number', -1],
    ['a string', 'soon'],
    ['a string that spells a choice', '30'],
  ])('shows %s as 1 minute and cycles on from it', (_what, junk) => {
    store(junk);
    expect(row().getValue()).toBe(60);
    expect(shown()).toBe('1 minute');

    press('right');
    expect(config.get(KEY)).toBe(300);

    store(junk);
    press('left');
    expect(config.get(KEY)).toBe(30);

    store(junk);
    const r = press('enter');
    expect(config.get(KEY)).toBe(300);
    expect(r.notify).toBe('Telegram run notices after: 5 minutes');
  });
});

describe('the Omarchy row', () => {
  it('is not offered off Omarchy, where it would switch nothing', () => {
    // This worker's HOME has no ~/.local/state/omarchy; Settings.omarchy.test.ts
    // covers the row where there is one. Not for any kind of provider (step 3.5c3a: the rows of every kind).
    expect(ALL_SETTING_ROWS.some(s => s.key === 'followOmarchyTheme')).toBe(false);
  });

  it('nor is the Agents panel row, which would have no panel to show Codeep in', () => {
    expect(ALL_SETTING_ROWS.some(s => s.key === 'omarchyAgentsPanel')).toBe(false);
  });

  it('nor is the live status row, which would have no plugin to read it', () => {
    expect(ALL_SETTING_ROWS.some(s => s.key === 'omarchyLiveStatus')).toBe(false);
  });
});

describe('the desktop notifications row', () => {
  // Offered where notify-send can be: Linux. Settings.desktopNotifications.test.ts
  // covers what the row does, on every platform.
  it.skipIf(process.platform === 'linux')('is not offered where there is no notify-send', () => {
    expect(ALL_SETTING_ROWS.some(s => s.key === 'desktopNotifications')).toBe(false);
  });
});

describe('select options match the values they read back', () => {
  /**
   * A select whose current value is not among its own options is broken, and
   * broken in a way that looks like it works: the row renders the raw value,
   * the toggle writes something the getter cannot recognise, and the setting
   * reads Off forever while reporting that it was turned On.
   *
   * That is exactly what shipped for `telegramApproval`, whose options were the
   * strings 'true' and 'false' while its getter returned a boolean. Nothing in
   * the type system objects: `SettingItem.getValue` returns
   * `string | number | boolean`, and `options[].value` is the same union, so
   * the two sides are free to disagree.
   *
   * Step 3.5c3a (critic F2): over the rows of EVERY kind (ALL_SETTING_ROWS), and named by label, since the five OpenRouter rows share one key. The three
   * OpenRouter choices have one `null` option, "OpenRouter decides" (the field is absent); the other options of a row share ONE type that is not null,
   * and no other row has a null option.
   */
  const SELECTS = ALL_SETTING_ROWS.filter(s => s.type === 'select').map(s => [s.label, s] as const);
  const TRI_STATE = ['OpenRouter: Fallbacks', 'OpenRouter: Data Collection', 'OpenRouter: Require Parameters'];

  it.each(SELECTS)(
    '%s offers its own current value',
    (_label, setting) => {
      const current = setting.getValue();
      const values = (setting.options ?? []).map(o => o.value);

      expect(values.length).toBeGreaterThan(1);
      // Strict membership. `includes` uses SameValueZero, so 'true' does not
      // match true - which is the whole point of the check.
      expect(values).toContain(current);
    },
  );

  it.each(SELECTS)(
    '%s keeps one type, not null, across all its other options',
    (label, setting) => {
      const values = (setting.options ?? []).map(o => o.value);
      const types = new Set(values.filter(v => v !== null).map(v => typeof v));
      expect([...types]).toHaveLength(1);
      expect(types.has('object')).toBe(false);
      const current = setting.getValue();
      if (current !== null) expect(types.has(typeof current)).toBe(true);
      // exactly one null option on the three OpenRouter choices, none anywhere else
      expect(values.filter(v => v === null)).toHaveLength(TRI_STATE.includes(label) ? 1 : 0);
    },
  );

  it('the null option is labelled OpenRouter decides, and getValue() is null exactly when it is the current option', () => {
    const tri = ALL_SETTING_ROWS.filter(s => s.options?.some(o => o.value === null));
    expect(tri.map(s => s.label)).toEqual(TRI_STATE);
    const store = config as unknown as { get(k: string): unknown; set(k: string, v: unknown): void; delete(k: string): void };
    const before = store.get('openrouterPreferences');
    try {
      for (const setting of tri) {
        expect(setting.options!.find(o => o.value === null)!.label).toBe('OpenRouter decides');
        store.delete('openrouterPreferences');
        expect(setting.getValue(), setting.label).toBeNull();
        expect(settingValueText(setting), setting.label).toBe('OpenRouter decides');
        for (const option of setting.options!.filter(o => o.value !== null)) {
          handleSettingsKey('right', false, initialState({ rows: [setting] }));
          expect(setting.getValue(), `${setting.label} ${option.label}`).toBe(option.value);
          expect(settingValueText(setting)).toBe(option.label);
        }
      }
    } finally {
      if (before === undefined) store.delete('openrouterPreferences'); else store.set('openrouterPreferences', before);
    }
  });

  it('no row but the three OpenRouter choices has a null option', () => {
    const others = ALL_SETTING_ROWS.filter(s => !TRI_STATE.includes(s.label));
    expect(others.filter(s => (s.options ?? []).some(o => o.value === null)).map(s => s.label)).toEqual([]);
  });
});

describe('the settings of Codeep 3 addresses (step 3.6a O6)', () => {
  // step 3.5c3a: for every kind of provider; the Ollama rows are offered for kind ollama only (and are among all the rows)
  it.each(KINDS)('ollamaUrl and customBaseUrl are not offered any more for kind %s: the migration wrote them into providers.json once', (kind) => {
    expect(settingsFor(kind).map((s) => s.key)).not.toContain('ollamaUrl');
    expect(settingsFor(kind).map((s) => s.key)).not.toContain('customBaseUrl');
    expect(settingsFor(kind).map((s) => s.key).includes('ollamaNativeApi')).toBe(kind === 'ollama');
  });

  it('nor among the rows of all kinds', () => {
    expect(ALL_SETTING_ROWS.map((s) => s.key)).not.toContain('ollamaUrl');
    expect(ALL_SETTING_ROWS.map((s) => s.key)).not.toContain('customBaseUrl');
    expect(ALL_SETTING_ROWS.map((s) => s.key)).toContain('ollamaNativeApi');
  });
});

// Step 3.6b O5 (owner decision Q3): the temperature may be NOT SET (null = Default: no temperature is sent). Default is the step below 0.0: Left at 0.0
// goes to it, Right from it to 0.0, Left on it stays; Enter edits from an empty field, and an empty field + Enter chooses Default again.
describe('the temperature row and its Default (step 3.6b O5)', () => {
  const idx = () => indexOf('temperature');
  const row = () => GENERIC[idx()];
  const press = (key: string) => handleSettingsKey(key, false, initialState({ selectedIndex: idx() }));
  afterEach(() => { config.set('temperature', null); });

  it('shows Default (not sent) for null, and for a stored value that is not a valid temperature', () => {
    config.set('temperature', null);
    expect(row().getValue()).toBeNull();
    expect(settingValueText(row())).toBe('Default (not sent)');
    for (const junk of ['hot', -1, 3]) {
      config.set('temperature', junk as unknown as number);
      expect(settingValueText(row()), String(junk)).toBe('Default (not sent)');
    }
    config.set('temperature', 0);
    expect(settingValueText(row())).toBe('0');
    config.set('temperature', 1.3);
    expect(settingValueText(row())).toBe('1.3');
  });

  it('Right from Default is 0.0, Left from 0.0 is Default, Left on Default stays Default', () => {
    config.set('temperature', null);
    press('right');
    expect(config.get('temperature')).toBe(0);
    press('left');
    expect(config.get('temperature')).toBeNull();
    press('left');
    expect(config.get('temperature')).toBeNull();
    press('right');
    press('right');
    expect(config.get('temperature')).toBe(0.1);
  });

  it('steps on the 0.1 grid all the way up to 2.0 and back down to Default, and stays at 2.0', () => {
    config.set('temperature', null);
    const seen: unknown[] = [];
    for (let i = 0; i < 21; i++) { press('right'); seen.push(config.get('temperature')); }
    expect(seen).toEqual([0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2]);
    press('right');
    expect(config.get('temperature')).toBe(2);
    for (let i = 0; i < 20; i++) press('left');
    expect(config.get('temperature')).toBe(0);
    press('left');
    expect(config.get('temperature')).toBeNull();
  });

  it('Right from a junk stored value starts at 0.0 (the row showed Default)', () => {
    config.set('temperature', 'hot' as unknown as number);
    press('right');
    expect(config.get('temperature')).toBe(0);
  });

  // Re-pinned in step 3.5c4b B3 (named difference (d)): Enter on the empty field Default opened with is no change, so nothing is written and no notice is
  // shown (it wrote null again and said so); an emptied field from a value is still Default with the notice (below).
  it('Enter on Default opens an empty field; Enter with it unchanged writes nothing; an emptied field + Enter is Default with the notice; a typed 0 is 0, not Default', () => {
    config.set('temperature', null);
    const open = press('enter');
    expect(open.newState.editing).toBe(true);
    expect(open.newState.editValue).toBe('');
    const writes = vi.spyOn(config, 'set');
    const chosen = handleSettingsKey('enter', false, open.newState);
    expect(writes).not.toHaveBeenCalled();
    writes.mockRestore();
    expect(chosen.newState.editing).toBe(false);
    expect(chosen.notify).toBeUndefined();
    expect(config.get('temperature')).toBeNull();

    config.set('temperature', 1.2);
    let state = press('enter').newState;
    expect(state.editValue).toBe('1.2');
    for (let i = 0; i < 3; i++) state = handleSettingsKey('backspace', false, state).newState;
    expect(state.editValue).toBe('');
    const back = handleSettingsKey('enter', false, state);
    expect(back.notify).toBe('Temperature: default (not sent)');
    expect(config.get('temperature')).toBeNull();

    state = handleSettingsKey('0', false, press('enter').newState).newState;
    const zero = handleSettingsKey('enter', false, state);
    expect(zero.notify).toBe('Temperature: 0');
    expect(config.get('temperature')).toBe(0);
  });

  it('only the temperature row has a Default: an empty Max Tokens field + Enter writes nothing', () => {
    // the rows of every kind (step 3.5c3a): an OpenRouter row that is not set says so without `unset`
    expect(ALL_SETTING_ROWS.filter((s) => s.unset !== undefined).map((s) => s.key)).toEqual(['temperature']);
    const tokens = indexOf('maxTokens');
    config.set('maxTokens', 4096);
    const r = handleSettingsKey('enter', false, initialState({ selectedIndex: tokens, editing: true, editValue: '' }));
    expect(r.notify).toBeUndefined();
    expect(config.get('maxTokens')).toBe(4096);
    // and Left at its minimum stays at the minimum
    config.set('maxTokens', 256);
    handleSettingsKey('left', false, initialState({ selectedIndex: tokens }));
    expect(config.get('maxTokens')).toBe(256);
  });
});
