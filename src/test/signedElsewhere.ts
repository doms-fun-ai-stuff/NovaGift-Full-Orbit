import { expect } from 'vitest';
import { Networks, TransactionBuilder, type Keypair } from '@stellar/stellar-sdk';

type Signature = typeof import('@/lib/wallet/signature');

/** Which question about a signature was asked, in order: is it for our network, is it for the public one. */
export const looks: Array<'ours' | 'public'> = [];

/** The real lib/wallet/signature, for vi.mock, with every question noted in `looks`. */
export const recordingLooks = (real: Signature): Signature => ({
  signedBy: (...asked) => {
    looks.push('ours');
    return real.signedBy(...asked);
  },
  signedForPublicNetwork: (...asked) => {
    looks.push('public');
    return real.signedForPublicNetwork(...asked);
  },
});

/** What a wallet hands back that was asked for a signature on our network and signed for the public one. */
export function signedForPublic(xdr: string, keys: Keypair): string {
  const tx = TransactionBuilder.fromXDR(xdr, Networks.PUBLIC);
  tx.sign(keys);
  return tx.toXDR();
}

const textOf = (bytes: Buffer) => `${bytes.toString('base64')} ${bytes.toString('hex')}`;
/** By name, not instanceof: jsdom brings classes of its own. */
const isA = (value: object, name: string) => Object.prototype.toString.call(value) === `[object ${name}]`;

/**
 * Every text and every run of bytes that can be reached from a value: message, stack, cause, fields nobody lists, the
 * names of fields, and what a Map or a Set holds. What only a function or a private field knows cannot be seen.
 */
export function reachable(value: unknown, seen = new Set<unknown>()): string {
  if (value === null || typeof value !== 'object') return String(value);
  if (seen.has(value)) return '';
  seen.add(value);
  if (ArrayBuffer.isView(value)) return textOf(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
  if (isA(value, 'ArrayBuffer') || isA(value, 'SharedArrayBuffer')) return textOf(Buffer.from(value as ArrayBuffer));
  const inside: unknown[] = Reflect.ownKeys(value).flatMap((key) => [key, (value as Record<PropertyKey, unknown>)[key]]);
  if (isA(value, 'Map')) inside.push(...[...(value as Map<unknown, unknown>)].flat());
  if (isA(value, 'Set')) inside.push(...(value as Set<unknown>));
  return inside.map((one) => reachable(one, seen)).join(' ');
}

/** The signed transaction and each signature on it, as `reachable` writes them. */
export function secretsOf(signedXdr: string): string[] {
  const signatures = TransactionBuilder.fromXDR(signedXdr, Networks.PUBLIC).signatures.map((s) => s.signature());
  return [signedXdr, ...signatures.flatMap((signature) => [signature.toString('base64'), signature.toString('hex')])];
}

/** A signature for the public network is a real one there: what is thrown holds neither the signed transaction nor a signature on it. */
export function expectNothingSignedIn(thrown: unknown, signedXdr: string): void {
  const secrets = secretsOf(signedXdr);
  expect(secrets.length, 'it was signed').toBeGreaterThan(1);
  const carried = reachable(thrown);
  for (const secret of secrets) expect(carried.includes(secret), 'nothing that was signed is carried along').toBe(false);
}
