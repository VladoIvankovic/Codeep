/**
 * An address that would carry a key in clear text to another computer (SCHEMA 3, the `baseUrl` row: an `http://` address whose host is not loopback "produces a
 * warning at load and again before a key is first sent to it"). The one reading for `codeep provider` (utils/providerCommand.ts) and /login, which shows the
 * warning in both of its steps, before the key is first sent (step 3.5c3b L2). Pure: no store, no environment, no network.
 */
import { isLoopbackHost } from '../providers/index';

/** Whether `address` is `http://` to a host that is not this computer (an unparsable address is not: it has no host to warn about). */
export function isPlainHttp(address: string): boolean {
  if (!address.startsWith('http://')) return false;
  try { return !isLoopbackHost(new URL(address).hostname); } catch { return false; }
}

/** The words of the warning after the address it names (the words of `codeep provider`, providerCommand.ts). */
export const PLAIN_HTTP_WARNING = 'is http:// and not on this computer: a key sent there travels unencrypted.';
