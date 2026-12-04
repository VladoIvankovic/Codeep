/** First-run setup. No provider request, key check over the network, or change of selection while browsing. */
import { KeyNotStoredError } from '../config/configStore';
import { Screen } from './Screen';
import { Input } from './Input';
import { LoginScreen, renderProviderSelect } from './components/Login';
import type { LoginFlowProvider, LoginTarget } from './firstRunProviders';
import { onPaletteChange } from './palette';

export type LoginFlowResult = 'configured' | 'cancelled' | 'unavailable';

export interface LoginFlowOptions {
  providers: readonly LoginFlowProvider[];
  /** Re-read/install providers.json without reconciling the saved selection. Reject if the fresh view cannot be installed. */
  rereadProviders: () => Promise<readonly LoginFlowProvider[]>;
  /** Synchronous commit. Keep model/protocol if id is already active; otherwise select its registry default. */
  setProvider: (id: string) => boolean;
  /** Store locally at exactly this slot; do not look up the active provider/origin here. */
  setApiKey: (key: string, providerId: string, origin: string) => Promise<void>;
  hint?: string;
  screen?: Screen;
  input?: Input;
}

export function runLoginFlow(options: LoginFlowOptions): Promise<LoginFlowResult> {
  let providers = options.providers;
  if (!providers.some(p => p.target !== null)) return Promise.resolve('unavailable');

  return new Promise(resolve => {
    const screen = options.screen ?? new Screen();
    const input = options.input ?? new Input();
    let index = 0;
    let notice: string | undefined;
    let form: LoginScreen | null = null;
    let busy = false;
    let write: { origin: string; state: 'pending' | 'cancelling' | 'saved' } | null = null;

    function render() {
      if (form) form.render();
      else renderProviderSelect(screen, providers, index, notice ?? options.hint);
    }
    function back(message?: string) {
      form?.dispose();
      form = null;
      busy = false;
      write = null;
      notice = message;
      render();
    }
    function finish(result: LoginFlowResult, receipt?: string) {
      form?.dispose();
      form = null;
      stopKeys();
      stopRepainting();
      input.stop();
      screen.cleanup();
      if (receipt) process.stdout.write(`${receipt}\n`);
      resolve(result);
    }

    function cancelSetup() {
      if (write && write.state !== 'saved') {
        // main exits on 'cancelled'. Keep raw input and the promise alive until the backend AND its slot index settle.
        if (write.state === 'pending') {
          write.state = 'cancelling';
          form?.wait('Cancelling. Waiting for the local key write…');
        }
        return;
      }
      finish('cancelled', write ? `Key saved locally for ${write.origin}. Provider not switched.` : undefined);
    }

    function open(item: LoginFlowProvider, target: LoginTarget, error?: string) {
      form?.dispose();
      busy = false;
      write = null;
      const current = new LoginScreen(screen, input, {
        providerName: item.name, subscribeUrl: item.subscribeUrl, target, error,
        onCancel: () => back(),
        onSubmit: key => { void submit(key); },
      });
      form = current;
      render();

      // Reads may finish after Esc, even after a different form for the same id has opened. Only the submitting form may act.
      async function stillMatches(): Promise<boolean> {
        const fresh = await options.rereadProviders();
        if (form !== current) return false;
        providers = fresh;
        if (!fresh.some(p => p.target !== null)) { finish('unavailable'); return false; }
        const at = fresh.findIndex(p => p.id === item.id);
        index = Math.max(0, at);
        const next = fresh[at]?.target;
        return next?.origin === target.origin && next.protocol === target.protocol && next.keyMode === target.keyMode;
      }
      async function submit(key: string) {
        if (busy || form !== current) return;
        if ((key || target.keyMode === 'required') && key.length < 10) {
          open(item, target, 'API key too short (min 10 characters)');
          return;
        }
        busy = true;
        current.wait('Checking providers.json…');
        try {
          const matches = await stillMatches();
          if (form !== current) return;
          if (!matches) { back('Provider changed. Nothing saved. Choose again.'); return; }
          if (key !== '') {
            write = { origin: target.origin, state: 'pending' };
            current.wait('Saving locally; Esc cancels the provider switch.');
            try { await options.setApiKey(key, item.id, target.origin); }
            catch (error) {
              if (write.state === 'cancelling') finish('cancelled', 'Local key save failed. Provider not switched.');
              else if (form === current) open(item, target, error instanceof KeyNotStoredError ? error.message : 'Could not save the API key (secure storage unavailable). Please try again.');
              return;
            }
            const cancelled = write.state === 'cancelling';
            write.state = 'saved';
            if (cancelled) { cancelSetup(); return; }
            // Storage can prompt or block. The key stays at the shown origin, even if the file changed during that write.
            const unchanged = await stillMatches();
            if (form !== current) return;
            if (!unchanged) { back('Key saved at shown origin. Provider changed; not switched.'); return; }
          }
          if (!options.setProvider(item.id)) {
            back(write ? 'Key saved at shown origin. Provider not selected.' : 'Provider not selected. Choose again.');
            return;
          }
          finish('configured');
        } catch {
          if (form === current) back(write ? 'Key saved at shown origin. Could not confirm selection.' : 'Could not confirm provider. Nothing saved. Choose again.');
        }
      }
    }

    screen.init();
    screen.onResize(render);
    const stopRepainting = onPaletteChange(render);
    const stopKeys = input.onKey(event => {
      if (event.ctrl && (event.key === 'c' || event.key === 'd')) { cancelSetup(); return; }
      if (busy) {
        if (!event.isPaste && event.key === 'escape') {
          if (write) cancelSetup(); else back();
        }
        return;
      }
      if (form) { form.handleKey(event); return; }
      if (event.isPaste) return;
      if (event.key === 'escape') { finish('cancelled'); return; }
      if (event.key === 'up' || event.key === 'down') {
        index = Math.max(0, Math.min(providers.length - 1, index + (event.key === 'up' ? -1 : 1)));
        notice = undefined;
        render();
      } else if (event.key === 'enter') {
        const picked = providers[index];
        if (picked?.target) open(picked, picked.target);
        else { notice = picked?.refusal ?? 'No providers available. Fix providers.json and restart.'; render(); }
      }
    });
    input.start();
    render();
  });
}
