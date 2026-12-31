// For chain/part-one.test.mjs and first-contact-rehearsal.mjs only: what a made-up RPC answers to the six reads, in
// the RPC's own form. It is no network and says nothing about one. The first contact itself (first-contact.mjs) and
// the tool's Part One mode (chain/part-one.mjs) use none of it.
import { createHash } from 'node:crypto';
import { SorobanDataBuilder, xdr } from '@stellar/stellar-sdk';

export const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
/** The six reads, in the order in which the Part One mode makes its ten calls (chain/part-one.mjs). */
export const PART_ONE_CALLS = Object.freeze([
  'getNetwork', // the tool's reader: which network is this
  'getHealth',
  'getLatestLedger', // the protocol
  'getTransaction', // of a hash that no transaction has: the ledger's clock
  'getNetwork', // the server's own driver asks for itself before its first read
  'getLedgerEntries', // the source account
  'getLedgerEntries', // the program
  'getLedgerEntries', // the contract instance
  'getTransaction', // the clock again, for the simulated transaction's time limit
  'simulateTransaction', // the upload, once
]);

const sha256 = (data) => createHash('sha256').update(data).digest();

/**
 * A made-up network. `world` says what it is and holds, and a test may change it between calls:
 *   passphrase, protocol, health, ledger, resourceFee (of a simulation, in stroops), simulationError (a text or null),
 *   account (does the asked account exist), program (its bytes, or null), instance (does the asked contract exist).
 * `asked` is every call that arrived, in order, as { method, params }. `answer(call)` gives the whole JSON-RPC answer
 * to one call, or null when its method is none of the six.
 */
export function standInRpc(holds = {}) {
  const world = {
    passphrase: TESTNET_PASSPHRASE, protocol: 30, health: 'healthy', ledger: 1_000, resourceFee: 2_000_000,
    simulationError: null, account: false, program: null, instance: false, ...holds,
  };
  const asked = [];

  function entryFor(key) {
    const kind = key.switch().name;
    if (kind === 'account') {
      if (!world.account) return null;
      return xdr.LedgerEntryData.account(
        new xdr.AccountEntry({
          accountId: key.account().accountId(),
          balance: xdr.Int64.fromString('100000000000'),
          seqNum: xdr.Int64.fromString('4294967296'),
          numSubEntries: 0,
          inflationDest: null,
          flags: 0,
          homeDomain: '',
          thresholds: Buffer.from([1, 0, 0, 0]),
          signers: [],
          ext: new xdr.AccountEntryExt(0),
        })
      );
    }
    if (kind === 'contractCode') {
      const hash = key.contractCode().hash();
      if (!world.program || !sha256(world.program).equals(hash)) return null;
      return xdr.LedgerEntryData.contractCode(
        new xdr.ContractCodeEntry({ ext: new xdr.ContractCodeEntryExt(0), hash, code: world.program })
      );
    }
    if (!world.instance) return null;
    return xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: new xdr.ExtensionPoint(0),
        contract: key.contractData().contract(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent(),
        val: xdr.ScVal.scvContractInstance(
          new xdr.ScContractInstance({
            executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.alloc(32, 9)),
            storage: [],
          })
        ),
      })
    );
  }

  const answers = {
    getHealth: () => ({ status: world.health, latestLedger: world.ledger, oldestLedger: 1, ledgerRetentionWindow: 17_280 }),
    getNetwork: () => ({ passphrase: world.passphrase, protocolVersion: world.protocol }),
    getLatestLedger: () => ({ id: 'a'.repeat(64), sequence: world.ledger, protocolVersion: world.protocol }),
    getLedgerEntries: ({ keys }) => ({
      latestLedger: world.ledger,
      entries: keys.flatMap((key) => {
        const ledgerKey = xdr.LedgerKey.fromXDR(key, 'base64');
        const data = entryFor(ledgerKey);
        const ttl = ledgerKey.switch().name === 'account' ? {} : { liveUntilLedgerSeq: 9_000_000 };
        return data ? [{ key, xdr: data.toXDR('base64'), lastModifiedLedgerSeq: 1, ...ttl }] : [];
      }),
    }),
    getTransaction: ({ hash }) => {
      const closedAt = Math.floor(Date.now() / 1000);
      return {
        status: 'NOT_FOUND', txHash: hash, latestLedger: world.ledger, latestLedgerCloseTime: String(closedAt), // as text, like the RPC
        oldestLedger: 1, oldestLedgerCloseTime: String(closedAt - 600),
      };
    },
    simulateTransaction: ({ transaction }) => {
      if (world.simulationError) return { latestLedger: world.ledger, error: world.simulationError };
      // An upload answers with the hash of the program inside the transaction that was really sent.
      const [operation] = xdr.TransactionEnvelope.fromXDR(transaction, 'base64').v1().tx().operations();
      const program = operation.body().invokeHostFunctionOp().hostFunction().wasm();
      return {
        latestLedger: world.ledger,
        transactionData: new SorobanDataBuilder().setResourceFee(world.resourceFee).build().toXDR('base64'),
        minResourceFee: String(world.resourceFee),
        results: [{ auth: [], xdr: xdr.ScVal.scvBytes(sha256(program)).toXDR('base64') }],
      };
    },
  };

  function answer(call) {
    if (!Object.hasOwn(answers, call?.method)) return null;
    asked.push({ method: call.method, params: call.params ?? null });
    try {
      return { jsonrpc: '2.0', id: call.id, result: answers[call.method](call.params ?? {}) };
    } catch {
      return { jsonrpc: '2.0', id: call.id, error: { code: -32603, message: 'the stand-in could not read that call' } };
    }
  }

  return { world, asked, answer };
}
