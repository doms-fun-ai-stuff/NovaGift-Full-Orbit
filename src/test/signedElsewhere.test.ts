// @vitest-environment node
// Stellar key operations need Node's Uint8Array, so this file runs in the node environment.
import { describe, expect, it } from 'vitest';
import { Account, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { expectNothingSignedIn, reachable, secretsOf, signedForPublic } from './signedElsewhere';

const keys = Keypair.random();
const unsigned = new TransactionBuilder(new Account(keys.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.bumpSequence({ bumpTo: '9' })).setTimeout(60).build().toXDR();
const signed = signedForPublic(unsigned, keys);
const tx = TransactionBuilder.fromXDR(signed, Networks.PUBLIC);
const signature = tx.signatures[0].signature();
const [, base64, hex] = secretsOf(signed);
/** The signature in memory of its own, not in Node's shared pool. */
const raw = new Uint8Array(signature).buffer;

// The tests that a refusal carries nothing are worth what this look can find.
describe('the look for something signed in what is thrown', () => {
  it.each<[string, unknown, string]>([
    ['the message', new Error(`refused ${signed}`), signed],
    ['the cause', new Error('refused', { cause: { answer: signed } }), signed],
    ['a transaction', { tx }, hex],
    ['a field nobody lists', Object.defineProperty({}, 'hidden', { value: base64, enumerable: false }), base64],
    ['the name of a field', { [base64]: true }, base64],
    ['a symbol', { [Symbol(base64)]: true }, base64],
    ['a value of a Map', new Map([['answer', { signed }]]), signed],
    ['a key of a Map', new Map([[signed, 1]]), signed],
    ['a Set', new Set([[signature]]), hex],
    ['bytes', { bytes: new Uint8Array(raw) }, hex],
    ['a raw ArrayBuffer', { bytes: raw }, hex],
    ['a ring', (() => { const ring: Record<string, unknown> = { signed }; ring.self = ring; return ring; })(), signed],
  ])('finds it in %s', (_where, thrown, secret) => {
    expect(reachable(thrown)).toContain(secret);
    expect(() => expectNothingSignedIn(thrown, signed)).toThrow(/nothing that was signed/);
  });

  it('and finds nothing in an error that holds words only', () => {
    expectNothingSignedIn(new Error('refused', { cause: new Map([['kind', new Set(['wrong_network'])]]) }), signed);
  });
});
