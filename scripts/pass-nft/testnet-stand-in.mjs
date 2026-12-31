// For testnet-rehearsal.mjs and testnet-stand-in.test.mjs only: a made-up network on which a finished setup's contract
// is deployed and can mint. It is the fake network of the chain tool's tests (chain/fake-network.mjs), which answers
// every call of the server's driver and of the key-less reader but one, and here is what that one needs:
//   simulateTransaction of `mint`   the authorization of the contract's issuer, which is the transaction's source account,
//                                   for exactly this call, and a price for its resources; or the contract's own refusal
//                                   of a number that is issued, which has no price;
//   sendTransaction of a mint       takes it and says PENDING, or DUPLICATE for one that it has already;
//   a ledger soon after             has the transaction in it, and the token its owner; the issuer is charged once. Until
//                                   then getTransaction says NOT_FOUND. Which ledger that is, is a parameter (TIMINGS):
//                                   the next one, or a later one, as on a network that is busy. Ledgers close by a
//                                   clock (begin and end), not with each question.
// THE PRICE OF A MINT DEPENDS ON WHETHER A TOKEN IS ISSUED. The contract's mint extends the collection's own life to about
// 30 days, but only when less than about 29 are left (extend_ttl on the instance, contracts/novapass-keepsake/src/lib.rs).
// After a setup it is short, so the first mint that lands pays the rent for all of that time and is dear, and the mints
// soon after it are cheap. Here that is two fixed prices, by one question: is a token of the collection issued? That is a
// model and not Testnet's price. Nor is it modelled here that a mint which fails in a ledger extends nothing and gets its
// rent back: this stand-in charges a failed one like any other.
// It is no network and no blockchain. Its answers are modelled on the Stellar library's types and on what the server's
// driver asks for (ledger-rpc.ts), so a pass against it says nothing about how Stellar Testnet behaves.
import assert from 'node:assert/strict';
import { Address, SorobanDataBuilder, Transaction, xdr } from '@stellar/stellar-sdk';
import { FakeNetwork, hostFunctionOf, resultOf } from './chain/fake-network.mjs';

/** What the setup leaves the issuer for its fees, and the recipient: 1 XLM. */
const ISSUER_STROOPS = '300000000';
const RECIPIENT_STROOPS = '10000000';

/**
 * What is asked for the resources of a mint, in stroops, while no token of the collection is issued: the mint extends
 * the collection's own life then, and the rent for that is nearly the whole price.
 */
export const FIRST_MINT_STROOPS = 52_000_000;
/** The same once a token is issued: the collection's life is long enough by then, and a mint pays for its own entries. */
export const LATER_MINT_STROOPS = 150_000;

/**
 * When a mint that was taken gets into a ledger: ledgers close `secondsPerLedger` apart, and it is in the one that
 * closes as number `ledgersUntilIn` after it was taken. The two that the rehearsal uses are chosen around the server's
 * own pause: a transaction that is not found is sent again, the very same bytes, more than five seconds after they were
 * sent last (RESEND_MS in decide.ts). The server looks only when the page asks for the status, about four seconds after
 * the answer before (ASK_AGAIN_MS in nftFlow.ts), because the rig of this journey has no sweep of its own. So its first
 * look comes after about four seconds, too early for a repeat, and its second after about eight, which repeats.
 */
export const TIMINGS = Object.freeze({
  /** In the next ledger, so at most 4 seconds after it was sent: the server has no reason to send it again. */
  quick: Object.freeze({ secondsPerLedger: 4, ledgersUntilIn: 1 }),
  /** Not found for 16 to 20 seconds, well within the 90 for which a mint is valid: the server sends it again. */
  slow: Object.freeze({ secondsPerLedger: 4, ledgersUntilIn: 5 }),
});

/** The mint in these bytes, as { contract, args, call }, or null when they hold anything else. */
function mintIn(envelopeXdr) {
  const operation = hostFunctionOf(envelopeXdr);
  if (operation.switch().name !== 'hostFunctionTypeInvokeContract') return null;
  const call = operation.invokeContract();
  if (call.functionName().toString() !== 'mint') return null;
  const [to, number] = call.args();
  return { call, contract: Address.fromScAddress(call.contractAddress()).toString(), to: Address.fromScVal(to).toString(), number: number.u32() };
}

/**
 * A call of a contract as it is in a transaction, whatever its function: the contract, the function's name and, when
 * its first word is one, the token's number. Null for anything else.
 */
function callIn(envelopeXdr) {
  const operation = hostFunctionOf(envelopeXdr);
  if (operation.switch().name !== 'hostFunctionTypeInvokeContract') return null;
  const call = operation.invokeContract();
  const [first] = call.args();
  return {
    contract: Address.fromScAddress(call.contractAddress()).toString(),
    name: call.functionName().toString(),
    number: first?.switch().name === 'scvU32' ? first.u32() : null,
  };
}

/** The issuer's authorization of this very call, by the signature of the transaction's source account. */
const authorizationOf = (call) =>
  new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call),
      subInvocations: [],
    }),
  });

/** A simulation's answer with this price in its two places. The fake network itself has one price for every simulation. */
const pricedAt = (stroops, answer) => ({
  ...answer,
  transactionData: new SorobanDataBuilder(answer.transactionData).setResourceFee(stroops).build().toXDR('base64'),
  minResourceFee: String(stroops),
});

export class MintingNetwork extends FakeNetwork {
  clockRuns = false; // the clock below closes the ledgers, and not each getTransaction
  closedAt = Math.floor(Date.now() / 1000);
  oldestClosedAt = this.closedAt - 3_600;
  /** Taken by sendTransaction, and in no ledger yet: each with how many ledgers still have to close until it is in one. */
  accepted = [];
  /** By a transaction's hash: how often a ledger took it, counted where that happens, and what the issuer paid for it in all. */
  applied = new Map();
  charged = new Map();
  /** Every further arrival of a transaction that the network has: its hash, and whether a ledger had it by then. */
  repeats = [];
  /**
   * Every simulated call of a contract that is no mint, which is how a token is read: the function's name, the
   * token's number, and whether that token was issued here when it was asked.
   */
  reads = [];
  /**
   * Every simulated mint that was given a price, in the order in which they were asked: the token's number, and what was
   * asked for the resources in stroops. A simulation that the contract refuses has no price and is not here.
   */
  priced = [];
  #ledgersUntilIn;
  #clock = null;

  /**
   * `setup` is what readSetup answers (testnet-settings.mjs): its two accounts exist here, and its contract is deployed.
   * The timing is one of TIMINGS, or a test's own.
   */
  constructor(setup, { secondsPerLedger, ledgersUntilIn } = TIMINGS.quick) {
    super(setup.settings.passphrase);
    for (const number of [secondsPerLedger, ledgersUntilIn]) {
      assert.ok(Number.isSafeInteger(number) && number >= 1, 'a timing is two whole numbers from 1 on');
    }
    this.secondsPerLedger = secondsPerLedger;
    this.#ledgersUntilIn = ledgersUntilIn;
    const { issuer, baseUri, name, symbol, wasmSha256 } = setup.settings;
    this.createAccount(issuer, { balance: ISSUER_STROOPS });
    this.createAccount(setup.recipient, { balance: RECIPIENT_STROOPS });
    this.contracts.set(setup.collection, { wasmSha256, issuer, baseUri, name, symbol, owners: new Map() });
  }

  /** Ledgers close from now on, until `end`. */
  begin() {
    this.#clock = setInterval(() => this.closeLedger(), this.secondsPerLedger * 1000);
  }

  end() {
    clearInterval(this.#clock);
  }

  /** The owner of a number, or null while it is not issued. */
  ownerOf(collection, number) {
    return this.contracts.get(collection).owners.get(number) ?? null;
  }

  simulateTransaction(params) {
    const mint = mintIn(params.transaction);
    if (!mint) {
      const read = callIn(params.transaction);
      if (read) this.reads.push({ name: read.name, number: read.number, issued: this.contracts.get(read.contract)?.owners.has(read.number) === true });
      return super.simulateTransaction(params);
    }
    const contract = this.contracts.get(mint.contract);
    const refused = (error) => ({ latestLedger: this.ledger, error: `HostError: ${error}` });
    if (!contract) return refused('Error(Storage, MissingValue)');
    if (contract.owners.has(mint.number)) return refused('Error(Contract, #1)');
    if (new Transaction(params.transaction, this.passphrase).source !== contract.issuer) return refused('Error(Auth, InvalidAction)');
    const stroops = contract.owners.size === 0 ? FIRST_MINT_STROOPS : LATER_MINT_STROOPS;
    this.priced.push({ number: mint.number, stroops });
    return pricedAt(stroops, this.simulated(xdr.ScVal.scvVoid(), [authorizationOf(mint.call)]));
  }

  /**
   * A network takes a transaction once, however often it hears it: a further arrival is answered with DUPLICATE, changes
   * nothing and costs nothing. That is a model, not something seen on a network. It is based on this: DUPLICATE is one of
   * the words that the RPC has for this answer (signAndSend in chain/chain.mjs lists the four), the server's driver takes
   * it like PENDING (submit in ledger-rpc.ts), and the pilot's stand-in ledger answers the same (sim-ledger.mjs). The
   * model is weaker for a transaction that is in a ledger ALREADY: a real node may have another word for that one, since
   * its sequence number is used by then. So `repeats` tells the two apart, and the rehearsal asks for a repeat of one
   * that still waited.
   */
  sendTransaction(params) {
    const hash = new Transaction(params.transaction, this.passphrase).hash().toString('hex');
    const inLedger = this.transactions.has(hash);
    if (inLedger || this.accepted.some((one) => one.hash === hash)) {
      this.repeats.push({ hash, inLedger });
      return { status: 'DUPLICATE', hash, latestLedger: this.ledger, latestLedgerCloseTime: String(this.closedAt) };
    }
    return super.sendTransaction(params); // looks at the signature, and gives it to `apply`
  }

  /**
   * Takes a signed mint for a later ledger. What a real network would refuse at once is a mistake of this rehearsal, so
   * it is one of `errors` here: the server is never to send such a transaction.
   */
  apply(tx, envelopeXdr, hash) {
    const mint = mintIn(envelopeXdr);
    const source = this.accounts.get(tx.source);
    assert.ok(mint, 'only mints are sent to this network');
    assert.equal(tx.source, this.contracts.get(mint.contract)?.issuer, 'the contract\'s issuer is the source');
    assert.equal(tx.sequence, String(BigInt(source.sequence) + 1n), 'the source\'s next sequence number');
    assert.ok(Number(tx.timeBounds.minTime) <= this.closedAt && this.closedAt < Number(tx.timeBounds.maxTime), 'within its time');
    assert.ok(BigInt(tx.fee) <= BigInt(source.balance), 'the source can pay the fee');
    this.accepted.push({ tx, envelopeXdr, hash, mint, ledgersLeft: this.#ledgersUntilIn });
  }

  closeLedger() {
    super.closeLedger();
    for (const one of this.accepted.splice(0)) {
      if (this.closedAt > Number(one.tx.timeBounds.maxTime)) continue; // its time is over: no ledger can have it any more
      one.ledgersLeft -= 1;
      if (one.ledgersLeft > 0) this.accepted.push(one);
      else this.#putIn(one);
    }
  }

  /** The ledger that has just closed has this transaction in it: its effect, its sequence number and its fee. */
  #putIn({ tx, envelopeXdr, hash, mint }) {
    const { owners } = this.contracts.get(mint.contract);
    const source = this.accounts.get(tx.source);
    const status = owners.has(mint.number) ? 'FAILED' : 'SUCCESS';
    const feeCharged = this.feeCharged(tx); // the fake network's rule: a little less than the most that it may cost
    if (status === 'SUCCESS') owners.set(mint.number, mint.to);
    source.sequence = tx.sequence;
    source.balance = String(BigInt(source.balance) - BigInt(feeCharged));
    this.applied.set(hash, (this.applied.get(hash) ?? 0) + 1);
    this.charged.set(hash, (this.charged.get(hash) ?? 0) + feeCharged);
    const resultXdr = resultOf(tx, { succeeded: status === 'SUCCESS', feeCharged });
    this.transactions.set(hash, { status, ledger: this.ledger, createdAt: String(this.closedAt), envelopeXdr, resultXdr });
  }
}
