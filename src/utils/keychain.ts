import { logger } from './logger';
import { KeyNotStoredError, assertConfigFilePrivate, configFileProblem, configStoreKind } from '../config/configStore';

// Native keychain access goes through `@napi-rs/keyring` (Rust binary with
// prebuilt artifacts — no node-gyp, no prebuild-install). The previous
// `keytar` addon pulled deprecated `prebuild-install` and frequently broke
// on ARM Linux / new macOS releases. `@napi-rs/keyring` ships per-platform
// binaries as optionalDependencies so npm picks the right one automatically.
//
// The @napi-rs/keyring API differs from keytar's:
//   - keytar: module-level `getPassword(service, account)` etc. (async)
//   - @napi-rs/keyring: `new AsyncEntry(service, account)` instance whose
//     `getPassword()` / `setPassword(pw)` / `deletePassword()` return
//     Promises and run keychain I/O off the JS thread. (The sync `Entry`
//     variant would freeze the TUI event loop while macOS shows its
//     keychain-authorization dialog — first run after a binary change.)
//
// getPassword() resolves null for a missing entry (verified against the
// shipped binding — same contract keytar had), so SmartStorage's fallback
// order is unchanged. Lazy loading keeps a failed/broken native binary from
// blocking module import (and bun build --compile stays happy).
type KeyringEntry = {
  getPassword(): Promise<string | null>;
  setPassword(password: string): Promise<void>;
  deletePassword(): Promise<boolean>;
};
type KeyringModule = { AsyncEntry: new (service: string, account: string) => KeyringEntry };

let keyringLoad: Promise<KeyringModule | null> | undefined;
function loadKeyring(): Promise<KeyringModule | null> {
  // A concurrent first reader must not mistake an import still in flight for a missing binary.
  return keyringLoad ??= import('@napi-rs/keyring').then((kr) => kr as KeyringModule, () => null);
}

const SERVICE_NAME = 'codeep';

/**
 * Secure storage for API keys using native keychain
 * - macOS: Keychain
 * - Linux: Secret Service API (libsecret)
 * - Windows: Credential Vault
 *
 * The `name` of an entry is an OPAQUE string (step 3.4): the account is `api-key-<name>`, the plaintext fallback map is keyed by the same
 * `name`. For provider keys the name is the SLOT `<provider id>@<origin>` that config/keyStore.ts builds (SCHEMA 16.2); this layer does not
 * know what a provider or an origin is. Telegram's token is the name `telegram` (telegramCredentials.ts), which is not a provider.
 */

export interface SecureStorage {
  getApiKey(name: string): Promise<string | null>;
  setApiKey(name: string, apiKey: string): Promise<void>;
  deleteApiKey(name: string): Promise<void>;
  hasApiKey(name: string): Promise<boolean>;
  /** Native-first value for verification, even after ordinary writes have switched to plaintext. A native read failure throws. */
  getApiKeyStrict?(name: string): Promise<string | null>;
  /** Like `hasApiKey`, but a keychain read that FAILS throws instead of reading as "no key" (an access refused, an unanswered prompt). For a caller that must not
   *  take "cannot tell" for "free" (config/keyStore.ts moveSlot, step 3.5b2 review C-1). Optional — only SmartStorage implements it. */
  hasApiKeyStrict?(name: string): Promise<boolean>;
  /** Whether the OS keychain is usable (vs the plaintext-config fallback).
   *  Optional — only SmartStorage (what createSecureStorage returns) implements it. */
  isKeychainAvailable?(): Promise<boolean>;
  /**
   * The value of `name` for a reader that must not write and must not log (step 3.5c3b review F-1, C-5: `codeep provider list` and `show`): the keychain item read
   * strictly, WITHOUT the probe that writes and deletes a test item and without a log line, then the plaintext map. `answered` says whether the keychain gave an
   * answer for the item (a value, an empty value or no item); false when it could not be read, or this process already found it unusable. Optional: only
   * SmartStorage implements it.
   */
  readWithoutProbe?(name: string): Promise<{ value: string | null; answered: boolean }>;
}

/** Whether an error of the keyring says "there is no such item" (the keyring crate's NoEntry; its message reads "No matching entry found in secure storage"). */
function isNoEntry(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'NoEntry') return true;
  const message = error instanceof Error ? error.message : String(error);
  return /\bNoEntry\b|no matching entry/i.test(message);
}

class KeychainStorage implements SecureStorage {
  private getAccountName(name: string): string {
    return `api-key-${name}`;
  }

  async getApiKey(name: string): Promise<string | null> {
    try {
      const kr = await loadKeyring();
      if (!kr) return null;
      const account = this.getAccountName(name);
      const entry = new kr.AsyncEntry(SERVICE_NAME, account);
      // @napi-rs/keyring declares Promise<string | undefined> (a missing item may resolve undefined): one answer for "no item" here, null, so `hasApiKey` and every
      // caller that compares with null see a missing item as missing (step 3.5b2 final check; readStrict below does the same)
      const value: unknown = await entry.getPassword();
      return typeof value === 'string' ? value : null;
    } catch (error) {
      logger.debug(`Failed to get API key from keychain: ${error}`);
      return null;
    }
  }

  async setApiKey(name: string, apiKey: string): Promise<void> {
    try {
      const kr = await loadKeyring();
      if (!kr) throw new Error('keyring unavailable');
      const account = this.getAccountName(name);
      const entry = new kr.AsyncEntry(SERVICE_NAME, account);
      await entry.setPassword(apiKey);
    } catch (error) {
      throw new Error(`Failed to store API key in keychain: ${error}`);
    }
  }

  async deleteApiKey(name: string): Promise<void> {
    try {
      const kr = await loadKeyring();
      if (!kr) return;
      const account = this.getAccountName(name);
      const entry = new kr.AsyncEntry(SERVICE_NAME, account);
      await entry.deletePassword();
    } catch (error) {
      logger.debug(`Failed to delete API key from keychain: ${error}`);
    }
  }

  async hasApiKey(name: string): Promise<boolean> {
    const key = await this.getApiKey(name);
    return key !== null && key.length > 0;
  }

  /**
   * The read without the swallow: null only for a MISSING item; any other failure (and a keyring that cannot be loaded) throws. @napi-rs/keyring declares
   * `getPassword(): Promise<string | undefined>` (a Rust `Option<String>`: a missing item resolves `undefined`), while its doc comment still speaks of a NoEntry error: both mean
   * "no item here" and give null, so a real move to an empty address is not refused for the wrong reason (step 3.5b2, a question of the final check).
   */
  async readStrict(name: string): Promise<string | null> {
    const kr = await loadKeyring();
    if (!kr) throw new Error('keyring unavailable');
    try {
      const value: unknown = await new kr.AsyncEntry(SERVICE_NAME, this.getAccountName(name)).getPassword();
      return typeof value === 'string' ? value : null;
    } catch (error) {
      if (isNoEntry(error)) return null;
      throw error;
    }
  }
}

/**
 * Fallback to plain text storage in config
 * Used when keychain is not available or fails
 */
class FallbackStorage implements SecureStorage {
  private config: any;

  constructor(config: any) {
    this.config = config;
  }

  async getApiKey(name: string): Promise<string | null> {
    const keys = this.config.get('apiKeys') || {};
    // Only the map's own entries: a provider named `constructor`, `toString` or
    // `__proto__` would otherwise be answered by Object.prototype — a function
    // or an object, handed back as an API key (and `Object.length` passes for a
    // non-empty one in hasApiKey). A stored value that is not a string is not a
    // key either.
    const key: unknown = Object.prototype.hasOwnProperty.call(keys, name) ? keys[name] : undefined;
    return typeof key === 'string' && key ? key : null;
  }

  async setApiKey(name: string, apiKey: string, previouslyNative = false): Promise<void> {
    // A key goes into the PLAIN configuration only when that file is private (SCHEMA 16.2, step 3.4 decision L11) and the configuration is a
    // real one: in the throw-away configuration of a session that could not save settings (config/configStore.ts, `ephemeral`) nothing
    // secret is written to a file.
    if (configStoreKind(this.config) === 'ephemeral') {
      throw new KeyNotStoredError('The key was not saved: this session cannot save settings, and the system keychain is not available. Set it in the environment instead.');
    }
    assertConfigFilePrivate(this.config);
    // Remember a downgrade before writing a plaintext twin. A later process whose probe fails
    // must not take an empty plaintext map for proof that the native key was removed.
    if (previouslyNative && this.config.get('keychainWriteFellBack') !== true) this.config.set('keychainWriteFellBack', true);
    // A copy, with the entry defined as an own data property rather than
    // assigned: `keys['__proto__'] = apiKey` calls the prototype setter, which
    // drops a string silently (the key is lost) and, given an object, would
    // swap the map's prototype. Defining it stores the name like any other and
    // leaves Object.prototype alone.
    const before = this.config.get('apiKeys') || {};
    const keys = { ...before };
    Object.defineProperty(keys, name, { value: apiKey, enumerable: true, writable: true, configurable: true });
    this.config.set('apiKeys', keys);
    // `conf` replaced the file atomically (a new file, mode 0600 as asked, or the target of a link): look again. A file that is still open to
    // others now (a filesystem without modes) must not keep the key.
    const problem = configFileProblem(this.config);
    if (problem !== null) {
      this.config.set('apiKeys', { ...before });
      throw new KeyNotStoredError(`The key was not saved in the configuration file: ${problem}.`);
    }
  }

  async deleteApiKey(name: string): Promise<void> {
    const current = this.config.get('apiKeys') || {};
    // Nothing to remove: the configuration is not rewritten. A write is an atomic replace of the whole file, and SmartStorage calls this after EVERY keychain
    // write (to take a plaintext twin out): the first 4.0 start of a user with 24 providers made 48 of them for nothing (review L-1).
    if (!Object.prototype.hasOwnProperty.call(current, name)) return;
    const keys = { ...current };
    // Own entries only, which is all `delete` ever removes; the copy above keeps
    // an own `__proto__` entry an own entry.
    delete keys[name];
    this.config.set('apiKeys', keys);
  }

  async hasApiKey(name: string): Promise<boolean> {
    const key = await this.getApiKey(name);
    return key !== null && key.length > 0;
  }
}

/**
 * Smart storage that tries keychain first, falls back to config
 */
class SmartStorage implements SecureStorage {
  private keychain: KeychainStorage;
  private fallback: FallbackStorage;
  private config: any;
  private useKeychain: boolean = true;
  private keychainProbe?: Promise<boolean>;
  private warnedLegacyKeytar: boolean = false;

  constructor(config: any) {
    this.keychain = new KeychainStorage();
    this.fallback = new FallbackStorage(config);
    this.config = config;
  }

  // Refusing a later set doesn't make native items disappear or mean reads/deletes will fail.
  // Share only the initial probe, never serialize credential operations behind another write.
  private initiallyAvailable(): Promise<boolean> {
    return this.keychainProbe ??= this.testKeychain();
  }

  private async testKeychain(): Promise<boolean> {
    try {
      const testKey = '__codeep_test__';
      const kr = await loadKeyring();
      if (!kr) throw new Error('keyring unavailable');
      const entry = new kr.AsyncEntry(SERVICE_NAME, testKey);
      await entry.setPassword('test');
      await entry.deletePassword();
      return true;
    } catch {
      this.useKeychain = false;
      logger.warn(
        'System keychain is unavailable. API keys will be stored as plaintext in the config file. ' +
        'Consider installing libsecret (Linux) or ensuring Keychain Access is available (macOS).'
      );
      return false;
    }
  }

  async isKeychainAvailable(): Promise<boolean> {
    await this.initiallyAvailable();
    return this.useKeychain;
  }

  async getApiKey(name: string): Promise<string | null> {
    await this.initiallyAvailable();

    if (this.useKeychain) {
      const key = await this.keychain.getApiKey(name);
      if (key) return key;
    }
    const fromFallback = await this.fallback.getApiKey(name);
    // Migration note (Linux/Windows only): keys stored by the old keytar
    // addon live under a different credential-store naming than keyring-rs
    // uses, so they're invisible here — and the plaintext copies were
    // already purged by the keysSecured migration. Nothing to silently
    // recover; tell the user once so a missing key isn't a mystery.
    // (macOS is unaffected — both libraries share the same Keychain items.)
    if (fromFallback === null && !this.warnedLegacyKeytar
        && process.platform !== 'darwin' && this.useKeychain
        && this.config?.get?.('keysSecured') === true) {
      this.warnedLegacyKeytar = true;
      logger.warn(
        'API keys saved by Codeep ≤ 2.14 (keytar) can\'t be read by the new keychain backend on this OS. ' +
        'Re-add the affected key with /login — it will be stored under the new backend.'
      );
    }
    return fromFallback;
  }

  async setApiKey(name: string, apiKey: string): Promise<void> {
    const initiallyNative = await this.initiallyAvailable();

    if (this.useKeychain) {
      try {
        await this.keychain.setApiKey(name, apiKey);
      } catch (error) {
        this.useKeychain = false;
        logger.warn(
          `Keychain write failed for '${name}'. API key will be stored as plaintext in config. Error: ${error}`
        );
        return this.fallback.setApiKey(name, apiKey, initiallyNative);
      }
      // A failure removing a plaintext twin is a config error, not a refused native write.
      await this.fallback.deleteApiKey(name);
      return this.forgetFallBackWhenClean();
    }
    await this.fallback.setApiKey(name, apiKey, initiallyNative);
  }

  private async mustCheckNative(): Promise<boolean> {
    return await this.initiallyAvailable() || this.config.get('keychainWriteFellBack') === true;
  }

  /**
   * keychainWriteFellBack says a plaintext entry may stand in for a native item that a session without the keychain cannot see. It can go once no
   * plaintext entry is left, in a session whose keychain works and has not refused a write: every downgraded entry has then been written to the
   * keychain or removed there. Kept for ever, it would make every later logout in a session without the keychain report a failure.
   */
  private async forgetFallBackWhenClean(): Promise<void> {
    if (this.config.get('keychainWriteFellBack') !== true || !this.useKeychain || !await this.initiallyAvailable()) return;
    const map: unknown = this.config.get('apiKeys');
    if (map !== null && typeof map === 'object' && Object.keys(map).length > 0) return;
    this.config.set('keychainWriteFellBack', false);
  }

  async deleteApiKey(name: string): Promise<void> {
    if (await this.mustCheckNative()) {
      await this.keychain.deleteApiKey(name);
    }
    await this.fallback.deleteApiKey(name);
    await this.forgetFallBackWhenClean();
  }

  async hasApiKey(name: string): Promise<boolean> {
    await this.initiallyAvailable();
    
    if (this.useKeychain) {
      const hasKeychain = await this.keychain.hasApiKey(name);
      if (hasKeychain) return true;
    }
    return this.fallback.hasApiKey(name);
  }

  /** See SecureStorage.readWithoutProbe. Never throws. */
  async readWithoutProbe(name: string): Promise<{ value: string | null; answered: boolean }> {
    let answered = false;
    if (this.useKeychain) {
      try {
        const key = await this.keychain.readStrict(name); // throws on a failure (no log); null for no item
        answered = true;
        if (typeof key === 'string' && key.length > 0) return { value: key, answered };
      } catch { /* cannot tell: the plaintext map below is all there is to read */ }
    }
    try {
      return { value: await this.fallback.getApiKey(name), answered };
    } catch {
      return { value: null, answered };
    }
  }

  async getApiKeyStrict(name: string): Promise<string | null> {
    if (await this.mustCheckNative()) {
      const key = await this.keychain.readStrict(name);
      if (key) return key;
    }
    return this.fallback.getApiKey(name);
  }

  async hasApiKeyStrict(name: string): Promise<boolean> {
    return (await this.getApiKeyStrict(name)) !== null;
  }
}

/**
 * Migrate existing plain-text API keys to keychain
 */
export async function migrateApiKeysToKeychain(config: any): Promise<void> {
  const storage = new SmartStorage(config);
  const apiKeys = config.get('apiKeys') || {};
  
  for (const [name, apiKey] of Object.entries(apiKeys)) {
    if (typeof apiKey === 'string' && apiKey.length > 0) {
      try {
        await storage.setApiKey(name, apiKey);
        logger.info(`Migrated API key for ${name} to secure storage`);
      } catch (error) {
        logger.error(`Failed to migrate API key for ${name}`);
      }
    }
  }
}

// Export singleton
export function createSecureStorage(config: any): SecureStorage {
  return new SmartStorage(config);
}
