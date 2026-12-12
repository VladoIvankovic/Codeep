/**
 * Key event handlers for inline UI panels.
 *
 * Each handler receives a context object that exposes only the state slices
 * and callbacks it needs, keeping the handlers decoupled from App internals.
 */

import { KeyEvent } from './Input';
import { SelectItem } from './components/SelectScreen';
import { ConfirmOptions } from './App';
import { helpCategories, keyboardShortcuts } from './components/Help';
import { spawn } from 'child_process';
import clipboardy from 'clipboardy';

// ─── Status ──────────────────────────────────────────────────────────────────

export interface StatusHandlerContext {
  close(): void;
  render(): void;
}

export function handleInlineStatusKey(event: KeyEvent, ctx: StatusHandlerContext): void {
  if (event.key === 'escape' || event.key === 'q') {
    ctx.close();
    ctx.render();
  }
}

// ─── Help ────────────────────────────────────────────────────────────────────

export interface HelpHandlerContext {
  scrollIndex: number;
  setScrollIndex(v: number): void;
  close(): void;
  render(): void;
}

export function handleInlineHelpKey(event: KeyEvent, ctx: HelpHandlerContext): void {
  if (event.key === 'escape' || event.key === 'q') {
    ctx.close();
    ctx.render();
    return;
  }

  let totalItems = 0;
  for (const cat of helpCategories) {
    totalItems += 1 + cat.items.length;
  }
  totalItems += 1 + keyboardShortcuts.length;

  if (event.key === 'down') {
    ctx.setScrollIndex(Math.min(ctx.scrollIndex + 1, Math.max(0, totalItems - 5)));
    ctx.render();
  } else if (event.key === 'up') {
    ctx.setScrollIndex(Math.max(0, ctx.scrollIndex - 1));
    ctx.render();
  } else if (event.key === 'pagedown') {
    ctx.setScrollIndex(Math.min(ctx.scrollIndex + 5, Math.max(0, totalItems - 5)));
    ctx.render();
  } else if (event.key === 'pageup') {
    ctx.setScrollIndex(Math.max(0, ctx.scrollIndex - 5));
    ctx.render();
  }
}

// ─── Menu ────────────────────────────────────────────────────────────────────

export interface MenuHandlerContext {
  index: number;
  items: SelectItem[];
  setIndex(v: number): void;
  close(callback: ((item: SelectItem) => void) | null, selected: SelectItem | null): void;
  render(): void;
}

/**
 * Optional context for type-to-filter support. Callers that supply these
 * get inline filtering: letters/digits append to `filter`, Backspace
 * deletes, first Esc clears a non-empty filter, second Esc closes.
 * Callers that omit them behave exactly as before (back-compat).
 */
export interface MenuFilterContext {
  filter: string;
  setFilter(v: string): void;
}

export function handleMenuKey(event: KeyEvent, ctx: MenuHandlerContext & Partial<MenuFilterContext>): void {
  const supportsFilter = typeof ctx.setFilter === 'function';

  if (event.key === 'escape') {
    // Two-stage Esc when filter is on: first clears the filter, second closes.
    if (supportsFilter && ctx.filter) {
      ctx.setFilter!('');
      ctx.render();
      return;
    }
    ctx.close(null, null);
    ctx.render();
    return;
  }

  if (event.key === 'up') {
    ctx.setIndex(Math.max(0, ctx.index - 1));
    ctx.render();
    return;
  }

  if (event.key === 'down') {
    ctx.setIndex(Math.min(ctx.items.length - 1, ctx.index + 1));
    ctx.render();
    return;
  }

  if (event.key === 'pageup') {
    ctx.setIndex(Math.max(0, ctx.index - 5));
    ctx.render();
    return;
  }

  if (event.key === 'pagedown') {
    ctx.setIndex(Math.min(ctx.items.length - 1, ctx.index + 5));
    ctx.render();
    return;
  }

  if (event.key === 'enter') {
    const selected = ctx.items[ctx.index];
    ctx.close(null, selected);
    ctx.render();
    return;
  }

  if (!supportsFilter) return;

  // Backspace removes the last filter char.
  if (event.key === 'backspace') {
    if (ctx.filter) {
      ctx.setFilter!(ctx.filter.slice(0, -1));
      ctx.render();
    }
    return;
  }

  // Single printable char (letters, digits, punctuation). Modifier-free,
  // non-paste. We deliberately exclude bare-space at empty filter so a
  // stray space doesn't kick the user into an unintended filtered view.
  if (!event.ctrl && !event.alt && !event.isPaste && event.key.length === 1) {
    const ch = event.key;
    if (ch === ' ' && !ctx.filter) return;
    if (/^[\S ]$/.test(ch)) {
      ctx.setFilter!((ctx.filter ?? '') + ch);
      ctx.render();
    }
  }
}

// ─── Permission ──────────────────────────────────────────────────────────────

const PERMISSION_OPTIONS = ['read', 'write', 'none'] as const;
type PermissionLevel = typeof PERMISSION_OPTIONS[number];

export interface PermissionHandlerContext {
  index: number;
  setIndex(v: number): void;
  close(level: PermissionLevel): void;
  render(): void;
}

export function handleInlinePermissionKey(event: KeyEvent, ctx: PermissionHandlerContext): void {
  if (event.key === 'escape') {
    ctx.close('none');
    ctx.render();
    return;
  }

  if (event.key === 'up' || event.key === 'left') {
    ctx.setIndex(Math.max(0, ctx.index - 1));
    ctx.render();
    return;
  }

  if (event.key === 'down' || event.key === 'right') {
    ctx.setIndex(Math.min(PERMISSION_OPTIONS.length - 1, ctx.index + 1));
    ctx.render();
    return;
  }

  if (event.key === 'enter') {
    ctx.close(PERMISSION_OPTIONS[ctx.index]);
    ctx.render();
  }
}

// ─── Session Picker ──────────────────────────────────────────────────────────

export interface SessionItem {
  name: string;
  messageCount: number;
  createdAt: string;
}

export interface SessionPickerHandlerContext {
  index: number;
  items: SessionItem[];
  deleteMode: boolean;
  hasDeleteCallback: boolean;
  setIndex(v: number): void;
  setItems(items: SessionItem[]): void;
  setDeleteMode(v: boolean): void;
  close(sessionName: string | null): void;
  onDelete(sessionName: string): void;
  notify(msg: string): void;
  render(): void;
}

export function handleInlineSessionPickerKey(event: KeyEvent, ctx: SessionPickerHandlerContext): void {
  if (event.key === 'n' && !ctx.deleteMode) {
    ctx.close(null);
    ctx.render();
    return;
  }

  if (event.key === 'd' && ctx.hasDeleteCallback && ctx.items.length > 0) {
    ctx.setDeleteMode(!ctx.deleteMode);
    ctx.render();
    return;
  }

  if (event.key === 'escape') {
    if (ctx.deleteMode) {
      ctx.setDeleteMode(false);
      ctx.render();
      return;
    }
    ctx.close(null);
    ctx.render();
    return;
  }

  if (event.key === 'up') {
    ctx.setIndex(Math.max(0, ctx.index - 1));
    ctx.render();
    return;
  }

  if (event.key === 'down') {
    ctx.setIndex(Math.min(ctx.items.length - 1, ctx.index + 1));
    ctx.render();
    return;
  }

  if (event.key === 'enter' && ctx.items.length > 0) {
    const selected = ctx.items[ctx.index];

    if (ctx.deleteMode) {
      ctx.onDelete(selected.name);
      const newItems = ctx.items.filter(s => s.name !== selected.name);
      ctx.setItems(newItems);
      ctx.setIndex(Math.min(ctx.index, Math.max(0, newItems.length - 1)));
      if (newItems.length === 0) ctx.setDeleteMode(false);
      ctx.notify(`Deleted: ${selected.name}`);
      ctx.render();
      return;
    }

    ctx.close(selected.name);
    ctx.render();
  }
}

// ─── Confirm ─────────────────────────────────────────────────────────────────

export interface ConfirmHandlerContext {
  options: ConfirmOptions;
  selection: 'yes' | 'no' | 'extra';
  setSelection(v: 'yes' | 'no' | 'extra'): void;
  close(result: 'yes' | 'no' | 'extra'): void;
  render(): void;
}

export function handleInlineConfirmKey(event: KeyEvent, ctx: ConfirmHandlerContext): void {
  // Pasted text may literally be a key name (including "enter"). It is never a decision.
  if (event.isPaste) return;
  const hasExtra = !!ctx.options.extraOption;

  if (event.key === 'escape') {
    ctx.close('no');
    ctx.render();
    return;
  }

  if (event.key === 'right' || event.key === 'tab') {
    // cycle forward: yes → no → extra → yes
    if (ctx.selection === 'yes') ctx.setSelection('no');
    else if (ctx.selection === 'no') ctx.setSelection(hasExtra ? 'extra' : 'yes');
    else ctx.setSelection('yes');
    ctx.render();
    return;
  }

  if (event.key === 'left') {
    // cycle backward: yes → extra → no → yes
    if (ctx.selection === 'yes') ctx.setSelection(hasExtra ? 'extra' : 'no');
    else if (ctx.selection === 'no') ctx.setSelection('yes');
    else ctx.setSelection('no');
    ctx.render();
    return;
  }

  // y and n pick Yes or No. On a question that opted in (quickAnswer, and
  // the footer then says "y/n quick") the key also answers; on one that
  // approves an agent action or grants trust it only selects, and Enter
  // answers. A pasted "y" is text that landed here, not a choice.
  if (event.key === 'y' || event.key === 'n') {
    const answer = event.key === 'y' ? 'yes' : 'no';
    ctx.setSelection(answer);
    if (ctx.options.quickAnswer) ctx.close(answer);
    ctx.render();
    return;
  }

  // Not promised by the footer, and the one answer that outlives this prompt
  // ("Always Allow"): a selection, confirmed with Enter.
  if (event.key === 'a' && hasExtra) {
    ctx.setSelection('extra');
    ctx.render();
    return;
  }

  if (event.key === 'enter') {
    ctx.close(ctx.selection);
    ctx.render();
  }
}

/**
 * The key hint under a confirmation. "y/n quick" only where one key answers
 * (ConfirmOptions.quickAnswer); everywhere else y and n select, and the hint
 * must not promise more.
 */
export function confirmFooter(options: Pick<ConfirmOptions, 'quickAnswer'>): string {
  return options.quickAnswer
    ? '←/→ select • y/n quick • Enter confirm • Esc cancel'
    : '←/→ or y/n select • Enter confirm • Esc cancel';
}

// ─── Login ───────────────────────────────────────────────────────────────────

export interface LoginProvider {
  id: string;
  name: string;
  subscribeUrl?: string;
  /** No key is required (auth `none` or `bearer-optional` of the entry in use; step 3.5c3b L1). */
  noApiKey?: boolean;
  /** The key is optional (auth `bearer-optional`): the key step opens and an empty Enter stores nothing. Absent otherwise. */
  keyOptional?: boolean;
  /** The origin a key is bound to (keyOriginOf when /login opened), null when the provider has none. Absent on the Telegram token's item. */
  keyOrigin?: string | null;
  /** Why the provider is refused (it cannot be selected, or has no address): Enter does nothing new, the line under the title says it. */
  refusal?: string;
}

export interface LoginHandlerContext {
  step: 'provider' | 'apikey';
  providerIndex: number;
  providers: LoginProvider[];
  apiKey: string;
  /** The panel asks for one secret (App.showSecret, the Telegram token): Esc on the key step closes it instead of going back to a list of one. */
  secret?: boolean;
  /** The panel asks for one plain line (App.showText: an address, a model id): shown as typed, any length, empty allowed. Implies `secret`'s Esc. */
  plain?: boolean;
  setStep(v: 'provider' | 'apikey'): void;
  setProviderIndex(v: number): void;
  setApiKey(v: string): void;
  setError(msg: string): void;
  close(result: { providerId: string; apiKey: string } | null): void;
  render(): void;
}

export function handleLoginKey(event: KeyEvent, ctx: LoginHandlerContext): void {
  if (ctx.step === 'provider') {
    if (event.key === 'escape') {
      ctx.close(null);
      ctx.render();
      return;
    }
    if (event.key === 'up') {
      ctx.setProviderIndex(Math.max(0, ctx.providerIndex - 1));
      ctx.render();
      return;
    }
    if (event.key === 'down') {
      ctx.setProviderIndex(Math.max(0, Math.min(ctx.providers.length - 1, ctx.providerIndex + 1)));
      ctx.render();
      return;
    }
    if (event.key === 'enter') {
      const selected = ctx.providers[ctx.providerIndex];
      // nothing to pick (an empty list), or a refused provider: the line under the title already says why (step 3.5c3b L2)
      if (selected === undefined || selected.refusal !== undefined) {
        ctx.render();
        return;
      }
      if (selected.noApiKey && !selected.keyOptional) {
        // auth `none` (Ollama): no key step, nothing is stored (L4)
        ctx.close({ providerId: selected.id, apiKey: '' });
        ctx.render();
      } else {
        ctx.setStep('apikey');
        ctx.setApiKey('');
        ctx.setError('');
        ctx.render();
      }
    }
    return;
  }

  // apikey step
  if (event.key === 'escape') {
    if (ctx.secret) {
      ctx.close(null); // the Telegram token: there is no list to go back to (step 3.5c3b L2, critic F7)
      ctx.render();
      return;
    }
    ctx.setStep('provider');
    ctx.setApiKey('');
    ctx.setError('');
    ctx.render();
    return;
  }

  if (event.key === 'enter') {
    const selected = ctx.providers[ctx.providerIndex];
    if (selected === undefined) { ctx.render(); return; }
    if (ctx.plain) {
      ctx.close({ providerId: selected.id, apiKey: ctx.apiKey.trim() });
      ctx.render();
      return;
    }
    if (ctx.apiKey === '' && selected.keyOptional === true && !ctx.secret) {
      // `bearer-optional` (the custom endpoint): an empty Enter stores nothing; the callback says what stays (L4)
      ctx.close({ providerId: selected.id, apiKey: '' });
      ctx.render();
      return;
    }
    if (ctx.apiKey.length < 10) {
      ctx.setError('API key too short (min 10 characters)');
      ctx.render();
      return;
    }
    ctx.close({ providerId: ctx.providers[ctx.providerIndex].id, apiKey: ctx.apiKey });
    ctx.render();
    return;
  }

  if (event.key === 'backspace') {
    ctx.setApiKey(ctx.apiKey.slice(0, -1));
    ctx.setError('');
    ctx.render();
    return;
  }

  if (event.ctrl && event.key === 'v') {
    clipboardy.read().then(text => {
      if (text) {
        ctx.setApiKey(text.trim());
        ctx.setError('');
        ctx.render();
      }
    }).catch(() => {
      ctx.setError('Could not read clipboard');
      ctx.render();
    });
    return;
  }

  if (event.ctrl && event.key === 'b') {
    const provider = ctx.providers[ctx.providerIndex];
    if (provider.subscribeUrl) {
      try {
        const cmd = process.platform === 'darwin' ? 'open'
          : process.platform === 'win32' ? 'start'
          : 'xdg-open';
        const child = spawn(cmd, [provider.subscribeUrl], { detached: true, stdio: 'ignore' });
        child.unref();
      } catch { /* ignore */ }
    }
    return;
  }

  if (event.isPaste && event.key.length > 1) {
    ctx.setApiKey(ctx.apiKey + event.key.trim());
    ctx.setError('');
    ctx.render();
    return;
  }

  if (event.key.length === 1 && !event.ctrl) {
    ctx.setApiKey(ctx.apiKey + event.key);
    ctx.setError('');
    ctx.render();
  }
}
