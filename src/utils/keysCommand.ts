/**
 * `codeep keys`: which environment variables may supply a key for which address (Codeep 4.0, phase 3, step 3.4; SCHEMA 16.3; decisions L5, L8, L16).
 *
 *   codeep keys list
 *   codeep keys approve <provider id> <address> <VARIABLE>
 *   codeep keys revoke  <provider id> <address> <VARIABLE>
 *
 * Not interactive (a script or CI can run it) and it never prints the value of a key or of a variable: only names, addresses and ids that the program
 * itself validated and normalised. A REFUSAL echoes nothing the user typed: a key pasted where the variable name belongs (or `$OPENAI_API_KEY`
 * expanded by the shell, the realistic slip) would otherwise land in the terminal scrollback, a screen share or a CI log (review finding G-1). `approve`
 * refuses a variable that is not one the provider's `envKey` names, an address that has no origin, a provider that is not one the program knows, and a
 * configuration that cannot keep it (the throw-away configuration of a session that could not save settings). The address is reduced to its origin
 * (scheme, host, port): the approval is for the origin, and what was approved is printed back.
 *
 * The same module words the one notice at start (`envApprovalNotice`): when the ACTIVE provider has a variable set that is not approved for the address
 * it sends to, the user is told which command approves it (or that /login stores a key for that address). Nothing else is printed about the variable.
 */
import { approveEnvKey, config, keyOriginOf, listApprovedEnvKeys, revokeEnvKey, unapprovedEnvVariable } from '../config/index.js';
import { configStoreKind } from '../config/configStore.js';
import { autoApproved, describeTriple, ENV_NAME } from '../config/keyApproval.js';
import { isSlotId, originOf } from '../config/keyOrigin.js';
import { declaredProviders, providerFor } from '../config/providerRegistry.js';

export interface KeysIO {
  log: (line: string) => void;
  error: (line: string) => void;
  env: Readonly<Record<string, string | undefined>>;
}

const defaultIO = (): KeysIO => ({ log: (line) => console.log(line), error: (line) => console.error(line), env: process.env });

export const KEYS_USAGE = [
  'Usage:',
  '  codeep keys list',
  '  codeep keys approve <provider id> <address> <VARIABLE>',
  '  codeep keys revoke <provider id> <address> <VARIABLE>',
  '',
  'An environment variable supplies a key only for an address it is approved for. A built-in provider reads its own variables at its own address without',
  'any approval; every other (provider, address, variable) needs `approve`. A key stored with /login needs none: it is bound to its address already.',
].join('\n');

/** The command words (not the address, which the user typed) for the notice and `list`. */
export function approveCommand(id: string, origin: string, variable: string): string {
  return `codeep keys approve ${id} ${origin} ${variable}`;
}

/**
 * The one notice at start (L8, L16): the ACTIVE provider has a variable of its `envKey` set that is not approved for the address it sends to.
 * Null when there is nothing to say. The text names the provider, the address and the variable's NAME, never its value; the wording is a proposal.
 */
export function envApprovalNotice(providerId: string): string | null {
  const origin = keyOriginOf(providerId);
  if (origin === null) return null;
  const variable = unapprovedEnvVariable(providerId, origin);
  if (variable === null) return null;
  return `Environment variable ${variable} is set but is not approved for ${origin}. Approve it: \`${approveCommand(providerId, origin, variable)}\`, or store a key for this address with /login.`;
}

function list(io: KeysIO): number {
  const approved = listApprovedEnvKeys();
  io.log('Approved by you (provider, address, variable):');
  if (approved.length === 0) io.log('  none');
  for (const triple of approved) io.log(`  ${describeTriple(triple)}`);
  io.log('A built-in provider reads its own variables at its own address without approval.');
  const waiting: string[] = [];
  for (const provider of declaredProviders()) {
    const origin = keyOriginOf(provider.id);
    if (origin === null) continue;
    const variable = unapprovedEnvVariable(provider.id, origin);
    if (variable !== null) waiting.push(approveCommand(provider.id, origin, variable));
  }
  if (waiting.length > 0) {
    io.log('Set in this environment but not approved for the address the provider sends to now:');
    for (const command of waiting) io.log(`  ${command}`);
  }
  return 0;
}

/** Checks the three words of `approve` / `revoke`. Returns the triple, or the sentence to print. */
function parseTriple(args: string[]): { id: string; origin: string; variable: string } | string {
  if (args.length !== 3) return KEYS_USAGE;
  const [id, address, variable] = args;
  // None of these sentences repeats what was typed (G-1). Past the first check `id` is one of OUR provider ids, so it may be named.
  if (!isSlotId(id) || providerFor(id) === null) return `The first word is not a provider this version knows (${declaredProviders().map((p) => p.id).join(', ')}).`;
  const origin = originOf(address);
  if (origin === null) return 'The second word is not an http or https address.';
  if (!ENV_NAME.test(variable)) return 'The third word is not the name of an environment variable (capital letters, digits and underscores).';
  if (!providerFor(id)!.envKey.includes(variable)) {
    return `The third word is not one of the variables ${id} reads (${providerFor(id)!.envKey.join(', ') || 'none'}).`;
  }
  return { id, origin, variable };
}

/** Runs `codeep keys ...`; resolves with the exit code (0 done, 1 refused, 2 usage). */
export async function runKeysCommand(args: string[], io: KeysIO = defaultIO()): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === undefined || sub === 'list') {
    if (rest.length > 0) { io.error(KEYS_USAGE); return 2; }
    return list(io);
  }
  if (sub === '--help' || sub === '-h' || sub === 'help') { io.log(KEYS_USAGE); return 0; }
  if (sub !== 'approve' && sub !== 'revoke') { io.error(`Unknown keys command.\n${KEYS_USAGE}`); return 2; }
  const triple = parseTriple(rest);
  if (typeof triple === 'string') { io.error(triple); return triple === KEYS_USAGE ? 2 : 1; }
  if (configStoreKind(config) === 'ephemeral') {
    io.error('Nothing was changed: this session cannot save settings (the configuration folder is not writable), so an approval has nowhere to be kept.');
    return 1;
  }
  const text = describeTriple(triple);
  if (sub === 'approve') {
    if (autoApproved(triple.id, triple.origin, triple.variable)) {
      io.log(`Already approved without asking: ${text} (a built-in provider at its own address).`);
      return 0;
    }
    try {
      approveEnvKey(triple);
    } catch (error) {
      io.error(`Nothing was changed: ${error instanceof Error ? error.message : 'the approval could not be saved.'}`);
      return 1;
    }
    io.log(`Approved: ${text}`);
    return 0;
  }
  if (autoApproved(triple.id, triple.origin, triple.variable)) {
    io.error(`Not changed: ${text} is a built-in provider at its own address, which needs no approval and cannot be revoked.`);
    return 1;
  }
  if (!listApprovedEnvKeys().some((t) => t.id === triple.id && t.origin === triple.origin && t.variable === triple.variable)) {
    io.error(`Not changed: ${text} was not approved.`);
    return 1;
  }
  revokeEnvKey(triple);
  io.log(`Revoked: ${text}`);
  return 0;
}
