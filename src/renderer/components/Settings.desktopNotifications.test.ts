/**
 * The "Desktop notifications" row, wherever the suite runs.
 *
 * It is offered on Linux with notify-send on PATH, which this machine may be
 * neither, and its current value depends on whether Omarchy is here — so
 * both are put in the test's hands. What is under test is the row: that it
 * shows what is in force while nothing is set, and that choosing writes an
 * explicit boolean.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const machine = vi.hoisted(() => ({ auto: true }));

vi.mock('../desktopAttention', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../desktopAttention')>();
  const { config } = await import('../../config/index');
  return {
    ...actual,
    desktopNotificationsOffered: () => true,
    // What the real one does on Linux, with Omarchy a thing a test can say.
    desktopNotificationsEnabled: () => {
      const setting = config.get('desktopNotifications');
      return typeof setting === 'boolean' ? setting : machine.auto;
    },
  };
});

import { config } from '../../config/index';
import { settingsFor, handleSettingsKey } from './Settings';

// Step 3.5c3a A6: the rows of a generic provider (the kind of the default provider); this row does not depend on the kind.
const SETTINGS = settingsFor('generic');
const row = () => SETTINGS.findIndex(s => s.key === 'desktopNotifications');
const state = () => ({ rows: SETTINGS, selectedIndex: row(), editing: false, editValue: '' });

beforeEach(() => {
  config.delete('desktopNotifications');
  machine.auto = true;
});

afterEach(() => {
  config.delete('desktopNotifications');
});

describe('Desktop notifications', () => {
  it('is offered, and shows what is in force while nothing is set', () => {
    const setting = SETTINGS[row()];
    expect(setting.label).toBe('Desktop notifications');
    expect(setting.options).toEqual([{ value: true, label: 'On' }, { value: false, label: 'Off' }]);
    expect(config.get('desktopNotifications')).toBeUndefined();
    machine.auto = true;
    expect(setting.getValue()).toBe(true);
    machine.auto = false;
    expect(setting.getValue()).toBe(false);
  });

  it('offers its own current value, in one type', () => {
    const setting = SETTINGS[row()];
    const values = (setting.options ?? []).map(o => o.value);
    expect(values).toContain(setting.getValue());
    expect(new Set(values.map(v => typeof v))).toEqual(new Set(['boolean']));
  });

  it('turns an unset On into an explicit Off, with Enter and with the arrow keys', () => {
    machine.auto = true;
    const result = handleSettingsKey('enter', false, state());
    expect(result.notify).toBe('Desktop notifications: Off');
    expect(config.get('desktopNotifications')).toBe(false);

    config.delete('desktopNotifications');
    handleSettingsKey('right', false, state());
    expect(config.get('desktopNotifications')).toBe(false);

    config.delete('desktopNotifications');
    handleSettingsKey('left', false, state());
    expect(config.get('desktopNotifications')).toBe(false);
  });

  it('turns an unset Off into an explicit On', () => {
    machine.auto = false;
    const result = handleSettingsKey('enter', false, state());
    expect(result.notify).toBe('Desktop notifications: On');
    expect(config.get('desktopNotifications')).toBe(true);
  });

  it('goes back and forth between the two once set', () => {
    config.set('desktopNotifications', true);
    handleSettingsKey('enter', false, state());
    expect(config.get('desktopNotifications')).toBe(false);
    handleSettingsKey('enter', false, state());
    expect(config.get('desktopNotifications')).toBe(true);
  });
});

// Step 3.5c3a review F-1: on a machine that offers the row (here by the mock above, on every platform), it comes after the rows of the kind, for every kind.
describe('Desktop notifications and the rows of each kind', () => {
  it('is the last row for a generic, google, openrouter and ollama provider, after the rows of the kind', () => {
    for (const kind of ['generic', 'google', 'openrouter', 'ollama'] as const) {
      const keys = settingsFor(kind).map(s => s.key as string);
      const at = keys.indexOf('desktopNotifications');
      expect(at, kind).toBe(keys.length - 1 - keys.slice(at + 1).filter(k => k.startsWith('omarchy') || k === 'followOmarchyTheme').length);
      const kindRows = kind === 'openrouter' ? keys.filter(k => k === 'openrouterPreferences') : kind === 'ollama' ? keys.filter(k => k.startsWith('ollama')) : [];
      expect(kindRows.length, kind).toBe(kind === 'openrouter' ? 5 : kind === 'ollama' ? 3 : 0);
      const lastKindRow = Math.max(-1, ...keys.map((k, i) => (k === 'openrouterPreferences' || k.startsWith('ollama') ? i : -1)));
      expect(lastKindRow, kind).toBeLessThan(at);
      expect(keys.indexOf('syncKeysToCloud'), kind).toBeLessThan(at);
    }
  });
});
