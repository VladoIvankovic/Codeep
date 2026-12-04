import { afterEach, describe, expect, it, vi } from 'vitest';
import { runLoginFlow, type LoginFlowOptions } from './loginFlow';
import { firstRunProviders, type LoginFlowProvider, type LoginTarget } from './firstRunProviders';
import { sourceOfElements } from '../config/providerFile';
import { resetProviderSource, setProviderSource } from '../config/providerRegistry';
import { KeyNotStoredError } from '../config/configStore';
import { Screen } from './Screen';
import { Input } from './Input';
import { resetPalette, setPalette } from './palette';

const key = 'test-key-1234567890';
const enter = '\r', esc = '\x1b', down = '\x1b[B';
const item = (id: string, keyMode: LoginTarget['keyMode'] = 'required', origin = `https://${id}.example`): Extract<LoginFlowProvider, { target: LoginTarget }> => ({
  id, name: id.toUpperCase(), description: `${id} provider`, target: { protocol: 'openai', origin, keyMode },
});
const unavailable = { id: 'off', name: 'Off', description: '', target: null, refusal: 'No usable address.' } as const;
const defaults = [item('alpha'), item('beta')];

function start(providers: readonly LoginFlowProvider[] = defaults, hint?: string) {
  const writes: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { writes.push(String(chunk)); return true; });
  const screen = new Screen();
  const input = new Input();
  vi.spyOn(input, 'start').mockImplementation(() => {});
  vi.spyOn(input, 'stop').mockImplementation(() => {});
  const setApiKey = vi.fn<LoginFlowOptions['setApiKey']>().mockResolvedValue(undefined);
  const setProvider = vi.fn<LoginFlowOptions['setProvider']>().mockReturnValue(true);
  const rereadProviders = vi.fn<LoginFlowOptions['rereadProviders']>().mockResolvedValue(providers);
  const result = runLoginFlow({ providers, hint, screen, input, setProvider, setApiKey, rereadProviders });
  return { result, screen, input, send: (bytes: string) => input.feed(bytes), setApiKey, setProvider, rereadProviders,
    frame: () => writes.splice(0).join('') };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}
const flush = () => new Promise<void>(done => setImmediate(done));

afterEach(() => {
  resetPalette();
  resetProviderSource();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('firstRunProviders reads the installed registry, without choosing another entry', () => {
  const dual = { id: 'dual', name: 'Dual', protocols: [
    { protocol: 'openai-chat', baseUrl: 'https://first.example/v1', auth: 'bearer' },
    { protocol: 'anthropic', baseUrl: 'http://second.example:8080/v1', auth: 'bearer-optional' },
  ] };
  it('uses the active protocol, otherwise the starting protocol; omits disabled entries and refuses unstorable ones', () => {
    setProviderSource(sourceOfElements([dual,
      { id: 'broken', name: 'Broken', protocols: [{ protocol: 'typo', baseUrl: 'https://broken.example' }] },
      { id: 'responses', name: 'Responses', protocols: [{ protocol: 'openai-responses', baseUrl: 'https://responses.example' }] },
      { id: 'local', name: 'Local', protocols: [{ protocol: 'openai-chat', baseUrl: 'http://localhost:8000/v1', auth: 'none' }] },
    ]));
    const providers = firstRunProviders('dual', 'anthropic');
    expect(providers.map(p => p.id)).toEqual(['dual', 'responses', 'local']);
    expect(providers[0].target).toEqual({ protocol: 'anthropic', origin: 'http://second.example:8080', keyMode: 'optional' });
    expect(providers[1]).toMatchObject({ target: null, refusal: expect.stringMatching(/Responses/) });
    expect(providers[2].target).toEqual({ protocol: 'openai', origin: 'http://localhost:8000', keyMode: 'none' });
    expect(firstRunProviders('other', 'anthropic')[0].target).toEqual({ protocol: 'openai', origin: 'https://first.example', keyMode: 'required' });
    expect(firstRunProviders('dual', 'invalid')[0].target).toBeNull();
  });
  it('does not borrow the origin of the default entry when the selected protocol has no address', () => {
    setProviderSource(sourceOfElements([{ ...dual, protocols: [dual.protocols[0], { protocol: 'anthropic', baseUrl: '', auth: 'none' }] }]));
    expect(firstRunProviders('dual', 'anthropic')).toMatchObject([{ id: 'dual', target: null }]);
  });
});

describe('setup navigation and lifecycle', () => {
  for (const cancel of [esc, '\x03', '\x04']) {
    it(`cancels from the picker without writes (${JSON.stringify(cancel)})`, async () => {
      const f = start(); f.send(cancel);
      await expect(f.result).resolves.toBe('cancelled');
      expect(f.setProvider).not.toHaveBeenCalled(); expect(f.setApiKey).not.toHaveBeenCalled();
      expect(f.rereadProviders).not.toHaveBeenCalled();
    });
  }
  for (const cancel of ['\x03', '\x04']) {
    it(`cancels during key entry without switching (${JSON.stringify(cancel)})`, async () => {
      const f = start(); f.send(down); f.send(enter); f.send(key); f.send(cancel);
      await expect(f.result).resolves.toBe('cancelled');
      expect(f.setProvider).not.toHaveBeenCalled(); expect(f.setApiKey).not.toHaveBeenCalled();
    });
  }
  it('redraws the current step and linked-machine hint on resize/theme change, and detaches at exit', async () => {
    const hint = 'Keys on codeep.dev: codeep account sync --keys';
    const f = start(defaults, hint); expect(f.frame()).toContain(hint);
    process.stdout.emit('resize'); expect(f.frame()).toContain('Welcome to Codeep');
    setPalette({ primary: [0, 128, 128] }); expect(f.frame()).toContain('38;2;0;128;128');
    f.send(enter); f.frame(); process.stdout.emit('resize'); expect(f.frame()).toContain('ALPHA API Key');
    resetPalette(); expect(f.frame()).toContain('https://alpha.example');
    f.send(esc); expect(f.frame()).toContain(hint); f.send(esc); await f.result; f.frame();
    process.stdout.emit('resize'); setPalette({ primary: [0, 128, 128] }); f.send(enter);
    expect(f.frame()).toBe(''); expect(f.setProvider).not.toHaveBeenCalled();
  });
  it.each([{ providers: [] }, { providers: [unavailable] }])('does not start terminal input for an entirely unavailable registry (%#)', async ({ providers }) => {
    const f = start(providers); await expect(f.result).resolves.toBe('unavailable');
    expect(f.input.start).not.toHaveBeenCalled(); expect(f.frame()).toBe(''); f.screen.cleanup();
  });
  it('marks a refused item and stays on the picker when it is chosen', async () => {
    const f = start([unavailable, ...defaults]); f.send(enter);
    expect(f.frame()).toContain('No usable address.'); f.send(key + enter);
    expect(f.setProvider).not.toHaveBeenCalled(); expect(f.setApiKey).not.toHaveBeenCalled();
    f.send(down); f.send(enter); expect(f.frame()).toContain('ALPHA API Key'); f.send('\x03'); await f.result;
  });
});

describe('local-only configuration', () => {
  it('requires a nonempty key, handles short-key retries/back, and binds only to the confirmed id/origin', async () => {
    const network = vi.fn(); vi.stubGlobal('fetch', network);
    const f = start(); f.send(enter); f.send(enter); f.send('short' + enter);
    expect(f.frame()).toContain('API key too short'); expect(f.rereadProviders).not.toHaveBeenCalled();
    f.send(esc); f.send(down); f.send(enter); expect(f.frame()).toContain('https://beta.example');
    expect(f.setProvider).not.toHaveBeenCalled(); f.send(key + enter); f.send(enter);
    await expect(f.result).resolves.toBe('configured');
    expect(f.setApiKey.mock.calls).toEqual([[key, 'beta', 'https://beta.example']]);
    expect(f.setProvider.mock.calls).toEqual([['beta']]); expect(f.frame()).not.toContain(key);
    expect(network).not.toHaveBeenCalled();
  });
  it('explains a save failure without switching; retry uses the same confirmation rules', async () => {
    const f = start();
    f.setApiKey.mockRejectedValueOnce(new KeyNotStoredError('The key was not saved: PRIVATE FILE REQUIRED.'))
      .mockRejectedValueOnce(new Error(key));
    f.send(enter); f.send(key + enter); await flush(); expect(f.frame()).toContain('PRIVATE FILE REQUIRED');
    f.send(key + enter); await flush(); const frame = f.frame(); expect(frame).toContain('Could not save the API key');
    expect(frame).not.toContain(key); expect(f.setProvider).not.toHaveBeenCalled();
    f.send(key + enter); await expect(f.result).resolves.toBe('configured');
  });
  it.each(['', key])('an optional key can be omitted or bound (%#)', async value => {
    const f = start([item('opt', 'optional', 'http://remote.example:8000')]);
    f.send(enter); const frame = f.frame(); expect(frame).toContain('Optional key');
    expect(frame).toContain('http://remote.example:8000'); expect(frame).toContain('unencrypted');
    f.send(value + enter); await expect(f.result).resolves.toBe('configured');
    expect(f.setProvider.mock.calls).toEqual([['opt']]);
    expect(f.setApiKey.mock.calls).toEqual(value === '' ? [] : [[key, 'opt', 'http://remote.example:8000']]);
  });
  it('keyless confirmation shows the origin and never accepts/stores a pasted key', async () => {
    const f = start([item('local', 'none', 'http://localhost:8000')]);
    f.send(enter); const frame = f.frame(); expect(frame).toContain('No API key'); expect(frame).toContain('http://localhost:8000');
    expect(frame).not.toContain('unencrypted'); expect(frame).not.toContain('Ctrl+V');
    f.send(esc); expect(f.setProvider).not.toHaveBeenCalled(); f.send(enter); f.send(key); f.send(enter);
    await expect(f.result).resolves.toBe('configured'); expect(f.setApiKey).not.toHaveBeenCalled();
    expect(f.setProvider.mock.calls).toEqual([['local']]);
  });
});

describe('reread before bind and selection', () => {
  for (const [reason, fresh] of [
    ['moved origin', [item('alpha', 'required', 'https://other.example')]], ['removed provider', [item('other')]],
    ['refused provider', [{ ...unavailable, id: 'alpha' }, item('other')]], ['changed auth', [item('alpha', 'none')]],
    ['changed protocol', [{ ...item('alpha'), target: { protocol: 'anthropic', origin: 'https://alpha.example', keyMode: 'required' } }]],
  ] as const) {
    it(`discards the typed key on ${reason}`, async () => {
      const f = start(); f.rereadProviders.mockResolvedValue(fresh); f.send(enter); f.send(key + enter); await flush();
      expect(f.frame()).toContain('Nothing saved'); expect(f.setApiKey).not.toHaveBeenCalled(); expect(f.setProvider).not.toHaveBeenCalled();
      if (reason === 'moved origin') {
        f.send(enter); expect(f.frame()).toContain('https://other.example'); f.send(enter);
        expect(f.setApiKey).not.toHaveBeenCalled(); f.send('fresh-key-123' + enter);
        await expect(f.result).resolves.toBe('configured'); expect(f.setApiKey.mock.calls).toEqual([['fresh-key-123', 'alpha', 'https://other.example']]);
      } else { f.send(esc); await f.result; }
    });
  }
  it.each(['optional', 'none'] as const)('rereads even without a key (%s)', async mode => {
    const f = start([item('one', mode)]); f.rereadProviders.mockResolvedValue([item('one', 'required')]);
    f.send(enter); f.send(enter); await flush(); expect(f.frame()).toContain('Nothing saved');
    expect(f.setProvider).not.toHaveBeenCalled(); expect(f.setApiKey).not.toHaveBeenCalled(); f.send(esc); await f.result;
  });
  it('returns to startup recovery when the file becomes entirely unusable during entry', async () => {
    const f = start(); f.rereadProviders.mockResolvedValue([]); f.send(enter); f.send(key + enter);
    await expect(f.result).resolves.toBe('unavailable');
    expect(f.setProvider).not.toHaveBeenCalled(); expect(f.setApiKey).not.toHaveBeenCalled();
  });
  it('fails closed on a read error; does not print the thrown message', async () => {
    const f = start(); f.rereadProviders.mockRejectedValue(new Error(key)); f.send(enter); f.send(key + enter); await flush();
    const frame = f.frame(); expect(frame).not.toContain(key); expect(frame).toContain('Could not confirm provider');
    expect(f.setProvider).not.toHaveBeenCalled(); expect(f.setApiKey).not.toHaveBeenCalled(); f.send(esc); await f.result;
  });
  it('Esc during reread abandons that submit, even when the same provider is reopened', async () => {
    const read = deferred<readonly LoginFlowProvider[]>(); const f = start(); f.rereadProviders.mockReturnValueOnce(read.promise);
    f.send(enter); f.send(key + enter); f.send(enter); f.send(esc); f.send(enter);
    read.resolve(defaults); await flush(); expect(f.rereadProviders).toHaveBeenCalledTimes(1);
    expect(f.setApiKey).not.toHaveBeenCalled(); expect(f.setProvider).not.toHaveBeenCalled(); f.send('\x03'); await f.result;
  });
  for (const [name, cancel] of [['Esc', esc], ['Ctrl+C', '\x03'], ['Ctrl+D', '\x04']]) {
    it.each(['succeeds', 'fails'])(`${name} defers startup exit until the pending key write %s`, async outcome => {
      const save = deferred<void>(), f = start(); f.setApiKey.mockReturnValue(save.promise);
      // This continuation is the startup boundary: main can exit the process as soon as it runs.
      const exit = vi.fn(); const startup = f.result.then(exit);
      f.send(enter); f.send(key + enter); await flush(); expect(f.setApiKey).toHaveBeenCalledTimes(1);
      f.send(cancel); f.send(cancel); f.send(enter); await flush();
      expect(exit).not.toHaveBeenCalled(); expect(f.input.stop).not.toHaveBeenCalled();
      expect(f.frame()).toContain('Waiting for the local key write');
      if (outcome === 'succeeds') save.resolve(); else save.reject(new Error(key));
      await startup;
      expect(exit.mock.calls).toEqual([['cancelled']]); expect(f.input.stop).toHaveBeenCalledTimes(1);
      const receipt = f.frame();
      expect(receipt).toContain(outcome === 'succeeds' ? 'Key saved locally for https://alpha.example.' : 'Local key save failed.');
      expect(receipt).toContain('Provider not switched.'); expect(receipt).not.toContain(key);
      expect(f.setProvider).not.toHaveBeenCalled(); expect(f.rereadProviders).toHaveBeenCalledTimes(1);
    });
  }
  it('can exit immediately before storage starts, even while the initial reread is pending', async () => {
    const read = deferred<readonly LoginFlowProvider[]>(), f = start(); f.rereadProviders.mockReturnValue(read.promise);
    f.send(enter); f.send(key + enter); f.send('\x03'); await expect(f.result).resolves.toBe('cancelled');
    read.resolve(defaults); await flush(); expect(f.setApiKey).not.toHaveBeenCalled(); expect(f.setProvider).not.toHaveBeenCalled();
  });
  it('reports a completed save on cancellation during the final reread, without waiting for or switching after that read', async () => {
    const read = deferred<readonly LoginFlowProvider[]>(), f = start();
    f.rereadProviders.mockResolvedValueOnce(defaults).mockReturnValueOnce(read.promise);
    f.send(enter); f.send(key + enter); await flush(); expect(f.rereadProviders).toHaveBeenCalledTimes(2);
    f.send(esc); await expect(f.result).resolves.toBe('cancelled'); expect(f.frame()).toContain('Key saved locally for https://alpha.example.');
    read.resolve(defaults); await flush(); expect(f.frame()).toBe(''); expect(f.setProvider).not.toHaveBeenCalled();
  });
  it('does not switch if the file changed during local storage', async () => {
    const f = start(); f.rereadProviders.mockResolvedValueOnce(defaults).mockResolvedValueOnce([item('alpha', 'required', 'https://changed.example')]);
    f.send(enter); f.send(key + enter); await flush(); expect(f.setApiKey.mock.calls).toEqual([[key, 'alpha', 'https://alpha.example']]);
    expect(f.setProvider).not.toHaveBeenCalled(); expect(f.frame()).toContain('Provider changed; not switched');
    f.send(esc); await f.result;
  });
  it('refused commit is not a successful configuration', async () => {
    const f = start([item('local', 'none')]); f.setProvider.mockReturnValue(false); f.send(enter); f.send(enter); await flush();
    expect(f.frame()).toContain('Provider not selected'); expect(f.setApiKey).not.toHaveBeenCalled(); f.send(esc);
    await expect(f.result).resolves.toBe('cancelled');
  });
});
