/**
 * Two small answers about the address of an Ollama server (Codeep 4.0, phase 3, step 3.5a N5). Pure: no store, no environment, no network.
 *
 * `ollamaRootOf` turns the address of a provider's OpenAI-compatible entry (`http://host:11434/v1`) into the root of Ollama's own API (`http://host:11434`): trailing
 * slashes and one `/v1` removed, nothing else. `isLocalOllamaAddress` says whether the server runs on THIS machine, which decides whether `/model pull` may start
 * `ollama pull` here or must tell the user to do it on the machine that hosts the server.
 *
 * "Local" is decided by PARSING the address, never by looking for a word in it: the host of a URL is `localhost`, `127.0.0.1` or `[::1]`, exactly. A text search
 * (what `/model pull` did until 3.5a: `address.includes('localhost')`) takes `http://evil.example/localhost`, `http://localhost.evil.example` and
 * `http://user@evil.example/?127.0.0.1` for local and starts a pull on the wrong assumption. The rest of 127.0.0.0/8 is not local here (conservative: the user is
 * told to run the pull on that machine, which is true), and neither is a name with a trailing dot, an address that is not http or https, text that is no URL, or an address
 * with a space or a control character in it.
 */

const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The root of Ollama's native API for an address of the OpenAI-compatible entry: trailing slashes and one trailing `/v1` removed. */
export function ollamaRootOf(address: string): string {
  return address.replace(/\/+$/, '').replace(/\/v1$/, '');
}

// A space or a control character anywhere in the address (the same rule as `originOf`): the URL parser strips leading and trailing ones silently, but the address
// is used as TEXT (`<address>/api/tags`), where a trailing blank makes a different, invalid URL. Such an address is not vouched for (review E-1 of 3.5a).
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u0020\u007f]/;

/** Whether the server at `address` runs on this machine: the host of the parsed http(s) URL is `localhost`, `127.0.0.1` or `[::1]`. */
export function isLocalOllamaAddress(address: string): boolean {
  if (typeof address !== 'string' || UNSAFE.test(address)) return false;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  return LOCAL_HOSTS.has(url.hostname.toLowerCase());
}
