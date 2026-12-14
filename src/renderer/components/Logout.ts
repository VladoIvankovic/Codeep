/**
 * Logout panel component
 */

import { Screen } from '../Screen';
import { fg, stringWidth, style } from '../ansi';
import { KeyEvent } from '../Input';
import { palette } from '../palette';
import { drawnProviderName, LOGOUT_FIXED_ROWS, logoutWindowRows } from '../layout';

// Primary color: #f02a30 (Codeep red)

export interface LogoutProvider {
  id: string;
  name: string;
  isCurrent: boolean;
}

export interface LogoutState {
  logoutOpen: boolean;
  logoutIndex: number;
  logoutProviders: LogoutProvider[];
  logoutCallback: ((providerId: string | 'all' | null) => void) | null;
}

export interface LogoutCallbacks {
  onClose: () => void;
  onRender: () => void;
  onSelect: (result: string | 'all' | null) => void;
}

/**
 * Render inline logout picker
 */
export function renderLogoutPanel(
  screen: Screen,
  startY: number,
  width: number,
  state: LogoutState
): void {
  let y = startY;

  // Separator line
  screen.horizontalLine(y++, '─', palette.separator);

  // Title
  screen.writeLine(y++, 'Select provider to logout:', palette.path + style.bold);
  y++;

  if (state.logoutProviders.length === 0) {
    screen.writeLine(y++, 'No providers configured.', fg.yellow);
    screen.writeLine(y++, 'Press Escape to go back.', fg.gray);
    return;
  }

  // Provider options: a window of the list, centred on the mark (step 3.5c3b L5; the layout gives the panel the window, "Logout from all", "Cancel" and the hint)
  const count = state.logoutProviders.length;
  const windowRows = Math.max(1, Math.min(logoutWindowRows(count), screen.getSize().height - startY - LOGOUT_FIXED_ROWS));
  const marked = Math.min(state.logoutIndex, count - 1);
  const visibleStart = count > windowRows ? Math.max(0, Math.min(marked - Math.floor(windowRows / 2), count - windowRows)) : 0;
  const visibleEnd = Math.min(count, visibleStart + windowRows);
  for (let i = visibleStart; i < visibleEnd; i++) {
    const provider = state.logoutProviders[i];
    const isSelected = i === state.logoutIndex;
    const prefix = isSelected ? '→ ' : '  ';

    // step 3.5c4b B4: the name as /login draws it (safeText, at most 40 cells), and "(current)" one cell after it, counted in cells
    const shownName = drawnProviderName(provider.name);
    screen.write(0, y, prefix, isSelected ? palette.success : '');
    screen.write(2, y, shownName, isSelected ? palette.success + style.bold : fg.white);
    if (provider.isCurrent) {
      screen.write(2 + stringWidth(shownName) + 1, y, '(current)', palette.path);
    }
    y++;
  }

  // "All" option
  const allIndex = state.logoutProviders.length;
  const isAllSelected = state.logoutIndex === allIndex;
  screen.write(0, y, isAllSelected ? '→ ' : '  ', isAllSelected ? fg.red : '');
  screen.write(2, y, 'Logout from all providers', isAllSelected ? fg.red + style.bold : fg.yellow);
  y++;

  // "Cancel" option
  const cancelIndex = state.logoutProviders.length + 1;
  const isCancelSelected = state.logoutIndex === cancelIndex;
  screen.write(0, y, isCancelSelected ? '→ ' : '  ', isCancelSelected ? fg.blue : '');
  screen.write(2, y, 'Cancel', isCancelSelected ? fg.blue + style.bold : fg.gray);
  y++;

  y++;
  const scrollInfo = count > windowRows ? ` (${visibleStart + 1}-${visibleEnd}/${count})` : '';
  screen.writeLine(y, width >= 39 + scrollInfo.length
        ? `↑↓ Navigate • Enter Select • Esc Cancel${scrollInfo}`
        : `↑↓ Move  Enter Pick  Esc${scrollInfo}`, fg.gray);
}

/**
 * Handle logout picker keys
 */
export function handleLogoutKey(
  event: KeyEvent,
  state: LogoutState,
  callbacks: LogoutCallbacks
): void {
  // Options: providers + "all" + "cancel"
  const totalOptions = state.logoutProviders.length + 2;

  if (event.key === 'escape') {
    state.logoutOpen = false;
    state.logoutCallback = null;
    callbacks.onRender();
    return;
  }

  if (event.key === 'up') {
    state.logoutIndex = Math.max(0, state.logoutIndex - 1);
    callbacks.onRender();
    return;
  }

  if (event.key === 'down') {
    state.logoutIndex = Math.min(totalOptions - 1, state.logoutIndex + 1);
    callbacks.onRender();
    return;
  }

  if (event.key === 'enter') {
    const callback = state.logoutCallback;
    state.logoutOpen = false;
    state.logoutCallback = null;

    let result: string | 'all' | null = null;
    if (state.logoutIndex < state.logoutProviders.length) {
      result = state.logoutProviders[state.logoutIndex].id;
    } else if (state.logoutIndex === state.logoutProviders.length) {
      result = 'all';
    } else {
      result = null; // Cancel
    }

    callbacks.onRender();
    if (callback) {
      callback(result);
    }
    return;
  }
}
