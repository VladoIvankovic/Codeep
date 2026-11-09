import { describe, it, expect, vi, afterEach } from 'vitest';
import { runLoginFlow } from './loginFlow';
import { Screen } from './Screen';
import { Input } from './Input';
import { resetPalette, setPalette } from './palette';
import { KeyNotStoredError } from '../config/configStore';

/**
 * The first-run setup screens and what redraws them. On the Omarchy box the
 * "Welcome to Codeep — Pick an AI provider" screen kept the old theme's
 * colours after a theme switch, and went blank after the terminal was
 * resized, until a key was pressed.
 */

const TEAL = '38;2;0;128;128';

type TestProvider = { id: string; name: string; description: string; noApiKey?: boolean };
const DEFAULT_PROVIDERS: TestProvider[] = [
  { id: 'alpha', name: 'Alpha', description: 'The first provider' },
  { id: 'beta', name: 'Beta', description: 'The second provider' },
];

function startFlow(
  save: (key: string) => Promise<void> = async () => {},
  hint?: string,
  select: (id: string) => boolean = () => true,
  providers: TestProvider[] = DEFAULT_PROVIDERS,
) {
  const writes: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => { writes.push(String(chunk)); return true; });
  const screen = new Screen();
  const input = new Input();
  vi.spyOn(input, 'start').mockImplementation(() => {});
  vi.spyOn(input, 'stop').mockImplementation(() => {});
  const setApiKey = vi.fn(save);
  const setProvider = vi.fn(select);
  const result = runLoginFlow({
    providers,
    setProvider,
    setApiKey,
    hint,
    screen,
    input,
  });
  const frame = () => writes.join('');
  const fresh = () => { writes.length = 0; };
  return { result, input, frame, fresh, setApiKey, setProvider };
}

afterEach(() => {
  resetPalette();
  vi.restoreAllMocks();
});

describe('Ctrl+C and Ctrl+D in setup', () => {
  // The terminal is in raw mode during setup, so without this Esc on the
  // provider list was the only way out, and nothing left the key screen.
  for (const [name, byte] of [['Ctrl+C', '\x03'], ['Ctrl+D', '\x04']] as const) {
    it(`${name} ends setup from the provider list`, async () => {
      const { result, input } = startFlow();
      input.feed(byte);
      await expect(result).resolves.toBeNull();
    });

    it(`${name} ends setup from the API-key screen`, async () => {
      const { result, input, frame } = startFlow();
      input.feed('\r');
      expect(frame()).toContain('API');
      input.feed(byte);
      await expect(result).resolves.toBeNull();
    });
  }
});

describe('the provider picker', () => {
  it('redraws itself after a resize, which clears the terminal', async () => {
    const { result, input, frame, fresh } = startFlow();
    expect(frame()).toContain('Welcome to Codeep');
    fresh();

    process.stdout.emit('resize');
    expect(frame()).toContain('\x1b[2J');
    expect(frame()).toContain('Welcome to Codeep');
    expect(frame()).toContain('Alpha');

    input.feed('\x1b');
    await expect(result).resolves.toBeNull();
  });

  it('repaints in the new colours when the palette changes', async () => {
    const { result, input, frame, fresh } = startFlow();
    expect(frame()).not.toContain(TEAL);
    fresh();

    setPalette({ primary: [0, 128, 128] });
    expect(frame()).toContain(TEAL);
    expect(frame()).toContain('Welcome to Codeep');

    input.feed('\x1b');
    await expect(result).resolves.toBeNull();
  });

  it('shows the hint it is given, through a redraw, and none otherwise', async () => {
    // main.ts gives one on a machine linked to codeep.dev (utils/accountSync.ts).
    const hint = 'Keys on codeep.dev: codeep account sync --keys';
    const linked = startFlow(undefined, hint);
    expect(linked.frame()).toContain(hint);
    linked.fresh();
    process.stdout.emit('resize');
    expect(linked.frame()).toContain(hint);
    linked.input.feed('\x1b');
    await expect(linked.result).resolves.toBeNull();
    vi.restoreAllMocks();

    const plain = startFlow();
    expect(plain.frame()).toContain('Welcome to Codeep');
    expect(plain.frame()).not.toContain('codeep account sync');
    plain.input.feed('\x1b');
    await expect(plain.result).resolves.toBeNull();
  });

  it('stops listening once setup is over', async () => {
    const { result, input, frame, fresh } = startFlow();
    input.feed('\x1b');
    await expect(result).resolves.toBeNull();
    fresh();

    setPalette({ primary: [0, 128, 128] });
    process.stdout.emit('resize');
    expect(frame()).not.toContain('Welcome to Codeep');
  });
});

describe('the API key screen', () => {
  it('redraws itself after a resize and on a palette change', async () => {
    const { result, input, frame, fresh, setApiKey } = startFlow();
    input.feed('\r');
    expect(frame()).toContain('Alpha API Key');
    fresh();

    process.stdout.emit('resize');
    expect(frame()).toContain('Alpha API Key');
    fresh();

    setPalette({ primary: [0, 128, 128] });
    expect(frame()).toContain(TEAL);
    expect(frame()).toContain('Alpha API Key');

    // A key pasted together with its Enter is saved at once.
    input.feed('test-key-1234567890\r');
    await expect(result).resolves.toBe('test-key-1234567890');
    expect(setApiKey.mock.calls).toEqual([['test-key-1234567890', 'alpha']]); // the provider the user picked, named explicitly, once
  });
});

// After "API key too short" the screen was rebuilt with an Enter that did
// nothing and an Esc that ended setup, so the only way on was to quit and
// start Codeep again.
describe('after a key is refused', () => {
  /** Settles a promise check without waiting for it: 'pending' if it has not. */
  async function state(p: Promise<unknown>): Promise<string> {
    return Promise.race([p.then(v => `resolved:${String(v)}`), new Promise<string>(r => setTimeout(() => r('pending'), 20))]);
  }

  it('takes a valid key on Enter after "API key too short"', async () => {
    const { result, input, frame, setApiKey } = startFlow();
    input.feed('\r');
    input.feed('short\r');
    expect(frame()).toContain('API key too short');
    expect(setApiKey).not.toHaveBeenCalled();

    input.feed('test-key-1234567890\r');
    await expect(result).resolves.toBe('test-key-1234567890');
    expect(setApiKey.mock.calls).toEqual([['test-key-1234567890', 'alpha']]); // the provider the user picked, named explicitly, once
  });

  it('shows the reason of a KeyNotStoredError on the key screen (the screen an unwritable machine without a keychain ends on), and the old sentence for any other failure (review K-2)', async () => {
    const flush = () => new Promise<void>((done) => setTimeout(done, 15));
    let attempt = 0;
    const { result, input, frame, fresh } = startFlow(async () => {
      attempt++;
      if (attempt === 1) throw new KeyNotStoredError('The key was not saved: REASON-OF-ITS-OWN.');
      if (attempt === 2) throw new Error('disk full');
    });
    input.feed('\r');
    input.feed('test-key-1234567890\r');
    await flush();
    expect(frame()).toContain('REASON-OF-ITS-OWN');
    expect(frame()).not.toContain('Could not save the API key');
    fresh();
    input.feed('test-key-1234567890\r');
    await flush();
    expect(frame()).toContain('Could not save the API key'); // (the box wraps the rest of the sentence onto a second line)
    expect(frame()).toContain('Please try again.');
    input.feed('test-key-1234567890\r');
    await expect(result).resolves.toBe('test-key-1234567890');
  });

  it('saves the key under the provider the user PICKED, not the first of the list', async () => {
    const { result, input, setApiKey, setProvider } = startFlow();
    input.feed('\u001b[B'); // down: Beta
    input.feed('\r');
    input.feed('test-key-1234567890\r');
    await expect(result).resolves.toBe('test-key-1234567890');
    expect(setProvider.mock.calls).toEqual([['beta']]);
    expect(setApiKey.mock.calls).toEqual([['test-key-1234567890', 'beta']]);
  });

  it('can refuse a short key more than once and still take the next one', async () => {
    const { result, input, setApiKey } = startFlow();
    input.feed('\r');
    input.feed('short\r');
    input.feed('still-short\x7f\x7f\x7f\x7f\x7f\x7f\r');
    input.feed('test-key-1234567890\r');
    await expect(result).resolves.toBe('test-key-1234567890');
    expect(setApiKey).toHaveBeenCalledTimes(1);
  });

  it('goes back to the provider list on Esc, as on the first attempt, and setup goes on', async () => {
    const { result, input, frame, fresh } = startFlow();
    input.feed('\r');
    input.feed('short\r');
    fresh();

    input.feed('\x1b');
    expect(await state(result)).toBe('pending');
    expect(frame()).toContain('Welcome to Codeep');
    expect(frame()).not.toContain('API key too short');

    // Pick the second provider this time and finish setup.
    input.feed('\x1b[B');
    input.feed('\r');
    expect(frame()).toContain('Beta API Key');
    expect(frame()).not.toContain('API key too short');
    input.feed('beta-key-1234567890\r');
    await expect(result).resolves.toBe('beta-key-1234567890');
  });

  it('shows why a key could not be saved, and Enter tries again', async () => {
    let fail = true;
    const { result, input, frame } = startFlow(async () => {
      if (fail) { fail = false; throw new Error('no keyring'); }
    });
    input.feed('\r');
    input.feed('test-key-1234567890\r');
    await Promise.resolve();
    await Promise.resolve();
    expect(frame()).toContain('Could not save the API key');
    expect(await state(result)).toBe('pending');

    input.feed('test-key-1234567890\r');
    await expect(result).resolves.toBe('test-key-1234567890');
  });
});

// Step 3.3e (F2, E12): setProvider says whether the provider could be selected
describe('a provider the CLI cannot select', () => {
  it('leaves the screen on the provider choice: nothing is selected, no key is asked for, no key is saved', async () => {
    let selectable = false;
    const { result, input, frame, fresh, setApiKey, setProvider } = startFlow(undefined, undefined, () => selectable);
    fresh();
    input.feed('\r');
    expect(setProvider).toHaveBeenCalledTimes(1);
    expect(setProvider).toHaveBeenLastCalledWith('alpha');
    expect(frame()).not.toContain('API'); // still no API key screen
    input.feed('test-key-1234567890\r'); // typed on the picker: not a key
    expect(setApiKey).not.toHaveBeenCalled();
    // the same screen goes on once the provider can be selected: down to Beta, Enter
    selectable = true;
    input.feed('\x1b[B');
    input.feed('\r');
    expect(setProvider).toHaveBeenLastCalledWith('beta');
    expect(frame()).toContain('API');
    input.feed('test-key-1234567890\r');
    await expect(result).resolves.toBe('test-key-1234567890');
    expect(setApiKey).toHaveBeenCalledTimes(1);
  });

  it('a provider that can be selected goes on to the key screen as before', async () => {
    const { result, input, frame, setProvider } = startFlow();
    input.feed('\r');
    expect(setProvider).toHaveBeenCalledWith('alpha');
    expect(frame()).toContain('API');
    input.feed('\x03');
    await expect(result).resolves.toBeNull();
  });
});

// Step 3.3e (review D-1): a provider that needs no key (Ollama, a custom endpoint) skips the key screen and the flow still ends with a
// NON-null result: the caller treats null as "setup cancelled". Until now only a static scan pinned it; this runs the picker.
describe('a provider that needs no key', () => {
  it('skips the key screen, saves no key, and ends setup with a value (null would mean the user cancelled)', async () => {
    const { result, input, frame, setApiKey, setProvider } = startFlow(undefined, undefined, undefined, [
      { id: 'local', name: 'Local', description: 'Runs on this machine', noApiKey: true },
      ...DEFAULT_PROVIDERS,
    ]);
    input.feed('\r');
    expect(setProvider).toHaveBeenCalledWith('local');
    expect(frame()).not.toContain('API key');
    const value = await result;
    expect(value).not.toBeNull();
    expect(typeof value).toBe('string');
    expect(setApiKey).not.toHaveBeenCalled();
  });

  it('a provider that needs a key still asks for it (the control of the test above)', async () => {
    const { result, input, setApiKey } = startFlow(undefined, undefined, undefined, [
      { id: 'local', name: 'Local', description: 'Runs on this machine', noApiKey: true },
      ...DEFAULT_PROVIDERS,
    ]);
    input.feed('\x1b[B'); // down to Alpha
    input.feed('\r');
    input.feed('test-key-1234567890\r');
    await expect(result).resolves.toBe('test-key-1234567890');
    expect(setApiKey).toHaveBeenCalledTimes(1);
  });
});
