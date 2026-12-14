// components/CommandAutocomplete.ts
// `/command` autocomplete picker.
//
// Extracted from App.ts (P2 refactor) following the component convention
// (PasteDialog/MentionPicker). Appears when the input starts
// with `/` and offers matching slash commands; ↑/↓ navigate, Tab or Enter
// select (App rewrites the editor buffer with `/<command> `), Esc closes.
// Descriptions come from the command registry via COMMAND_DESCRIPTIONS —
// passed into render so this module doesn't import the registry itself.

import type { Screen } from '../Screen';
import { style, stringWidth } from '../ansi';
import { cutToCells } from '../layout';
import { PRIMARY_COLOR } from './uiConstants';
import { palette } from '../palette';

export interface CommandAutocompleteState {
  open: boolean;
  index: number;
  items: string[];
}

export function createCommandAutocompleteState(): CommandAutocompleteState {
  return { open: false, index: 0, items: [] };
}

/** Set the picker to a fresh filter result (from filterCommands). */
export function setCommandAutocomplete(
  state: CommandAutocompleteState,
  items: string[],
  index: number,
): CommandAutocompleteState {
  return { open: items.length > 0, items, index };
}

/** Close the picker and clear its items. */
export function closeCommandAutocomplete(
  state: CommandAutocompleteState,
): CommandAutocompleteState {
  return { ...state, open: false, items: [] };
}

/** Minimal key shape App's KeyEvent satisfies. */
export interface CommandAutocompleteKeyEvent {
  key: string;
}

/** What App should do after a key press. */
export type CommandAutocompleteAction =
  | { type: 'none' } // key not for us — fall through to the editor
  | { type: 'close' } // Esc — picker closes
  | { type: 'navigate'; delta: -1 | 1 }
  | { type: 'select'; command: string };

/**
 * Handle one key event while the `/command` picker is open. Returns the
 * next state plus an action; `select` carries the chosen command name so
 * App can rewrite the editor buffer (`/<command> `).
 */
export function handleCommandAutocompleteKey(
  state: CommandAutocompleteState,
  event: CommandAutocompleteKeyEvent,
): { state: CommandAutocompleteState; action: CommandAutocompleteAction } {
  switch (event.key) {
    case 'up':
      return {
        state: { ...state, index: Math.max(0, state.index - 1) },
        action: { type: 'navigate', delta: -1 },
      };
    case 'down':
      return {
        state: {
          ...state,
          index: Math.min(state.items.length - 1, state.index + 1),
        },
        action: { type: 'navigate', delta: 1 },
      };
    case 'tab':
    case 'enter':
      if (state.items.length > 0) {
        const command = state.items[state.index];
        return {
          state: closeCommandAutocomplete(state),
          action: { type: 'select', command },
        };
      }
      return { state, action: { type: 'none' } };
    default:
      return { state, action: { type: 'none' } };
  }
}

/**
 * Compute the editor buffer after selecting a command. Pure: returns the
 * next value for App to set.
 */
export function commandToBuffer(command: string): string {
  return '/' + command + ' ';
}

/**
 * Paint the `/command` picker below the status bar. `descriptions` maps
 * command name → one-line description (App passes COMMAND_DESCRIPTIONS).
 */
export function renderCommandAutocomplete(
  screen: Screen,
  state: CommandAutocompleteState,
  startY: number,
  descriptions: Record<string, string>,
): void {
  const items = state.items;
  const { width, height } = screen.getSize();
  const count = Math.min(items.length, 8, height - startY - 3);
  if (count < 1) return;
  const first = Math.max(0, Math.min(state.index - Math.floor(count / 2), items.length - count));
  const counter = `${state.index + 1} / ${items.length}`;
  screen.horizontalLine(startY, '─', palette.separator);
  screen.write(2, startY + 1, 'Command palette', PRIMARY_COLOR + style.bold);
  screen.write(width - counter.length - 2, startY + 1, counter, palette.hint);
  const column = Math.min(Math.floor(width / 2), Math.max(20, ...items.map(name => stringWidth(name) + 7)));
  items.slice(first, first + count).forEach((item, i) => {
    const active = first + i === state.index;
    const y = startY + 2 + i;
    if (active) screen.write(2, y, '❯', PRIMARY_COLOR);
    screen.write(4, y, cutToCells('/' + item, column - 5), active ? PRIMARY_COLOR + style.bold : palette.path);
    screen.write(column, y, cutToCells(descriptions[item] ?? '', width - column - 1), active ? style.bold : palette.secondaryText);
  });
  screen.write(2, startY + 2 + count, '↑↓ Move   Tab/Enter Insert   Esc Close', palette.hint);
}
