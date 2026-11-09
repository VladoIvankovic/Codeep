/**
 * What the keys corpus (keys.ts, step 3.4 V0) fakes: the OS keychain, and nothing else that corpusMocks.ts does not fake already.
 *
 * `@napi-rs/keyring` is replaced for the whole test file (keys.test.ts: vi.mock), so a corpus case can never reach the real keychain of the
 * machine. The account names are whatever the code under test asks for; the fake does not care what they look like (it is a Map), which is
 * also why it cannot say anything about a real keychain with an account containing `://` and `@` (report: not verified).
 */

/** "service::account" -> password. Every account the code under test touches lives here and nowhere else. */
export const keyring = {
  accounts: new Map<string, string>(),
  /** Every (service, account) pair ever asked for, in order, for the "no real keychain" assertion. */
  asked: [] as string[],
};

const at = (service: string, account: string): string => `${service}::${account}`;

export class FakeEntry {
  constructor(private readonly service: string, private readonly account: string) {
    keyring.asked.push(at(service, account));
  }
  async getPassword(): Promise<string | null> {
    return keyring.accounts.get(at(this.service, this.account)) ?? null;
  }
  async setPassword(password: string): Promise<void> {
    keyring.accounts.set(at(this.service, this.account), password);
  }
  async deletePassword(): Promise<boolean> {
    return keyring.accounts.delete(at(this.service, this.account));
  }
}

export const keyringModule = { AsyncEntry: FakeEntry };

/** The accounts of service `codeep` (without the service), sorted; the probe entry of SmartStorage is never left behind, but is skipped anyway. */
export function codeepAccounts(): string[] {
  return [...keyring.accounts.keys()]
    .filter((k) => k.startsWith('codeep::'))
    .map((k) => k.slice('codeep::'.length))
    .filter((a) => a !== '__codeep_test__')
    .sort();
}

export function resetKeyring(): void {
  keyring.accounts.clear();
}
