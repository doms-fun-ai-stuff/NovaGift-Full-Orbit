#!/usr/bin/env node
// Checks the tables of docs/evidence/TESTNET-RUNS-2026-12.md against Horizon's records in horizon/. It asks no network.
//
//   node docs/evidence/archive/2026-12-28/check.mjs        (after npm ci, from anywhere in the repository)
//
// For each row of the tables it works out the transaction's number from the bytes that were signed, checks the signatures,
// compares every field of the record that those bytes decide, and writes the row's cells anew: who, to whom, how much, the fee
// offered and taken, the ledger and the time. Then it adds up every account that one of the rows opens, and compares the sum
// with the page and with what our reading program had read on the ledger after the run (sources/runs/).
//
// Nothing is left out in silence. Every line of the page that holds a "|" has to be a line of a table that it can check. Every
// field of a record is compared with the signed bytes or stands in HORIZON_SAYS. Every field of our notes is worked out anew
// from the page and the records and compared, or stands in OUR_WORD. A field that is in none of these is named, and so is a file
// that is not known. Exit 1 when anything is missing or differs, and it says what. README.md lists what nobody can check here:
// Horizon's word, our own word, and the sentences around the tables.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Address, Asset, FeeBumpTransaction, Keypair, Networks, StrKey, TransactionBuilder, hash, scValToNative, xdr } from '@stellar/stellar-sdk';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const PAGE = join(HERE, '..', '..', 'TESTNET-RUNS-2026-12.md');
const NETWORK = Networks.TESTNET;
/** The account from which Testnet's public faucet opens accounts. */
const FAUCET = 'GAIH3ULLFQ4DGSECF2AR555KZ4KNDGEKN4AFI4SU2M7B43MGK3QJZNSR';

/**
 * Stellar's library hands out decoded values in another form since its version 17. These four read both forms, so the check
 * says the same with either: a field is a method before and a plain property since, a union's arm is in switch() before and in
 * type since, and bytes are a Buffer before and since then a Uint8Array, or an object that holds one.
 */
const get = (one, name) => (typeof one[name] === 'function' ? one[name]() : one[name]);
const armOf = (union) => (typeof union.switch === 'function' ? union.switch().name : union.type);
const bytesOf = (value) => {
  const bytes = [value, value?.value, value?.bytes].find((one) => one instanceof Uint8Array);
  if (!bytes) throw new Error('no bytes where the library should give some');
  return Buffer.from(bytes);
};
const functionOf = (call) => (typeof get(call, 'functionName') === 'string' ? get(call, 'functionName') : bytesOf(get(call, 'functionName')).toString('utf8'));

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
/** Stroops as the page writes an amount: seven decimals. */
export const decimals = (stroops) => {
  const digits = (stroops < 0n ? -stroops : stroops).toString().padStart(8, '0');
  return `${stroops < 0n ? '-' : ''}${digits.slice(0, -7)}.${digits.slice(-7)}`;
};
/** An amount in the one form that the ledger's services write: digits, a point and seven digits. Anything else is no amount. */
const AMOUNT = /^(0|[1-9]\d*)\.\d{7}$/;
const stroops = (text) => {
  if (typeof text !== 'string' || !AMOUNT.test(text)) throw new Error(`${JSON.stringify(text)} is no amount in the ledger's form`);
  return BigInt(text.replace('.', ''));
};

/** The runs for which the page has a table of balances. For the others only our notes have them. */
const WITH_BALANCES = new Set([2, 3, 4, 6]);
/** The run of which our reading program kept no fingerprints of the envelopes. */
const WITHOUT_FINGERPRINTS = new Set([1]);
/** The one balance that was read before the run's last row: that row gave this account a keepsake and moved none of its money. */
const READ_EARLIER = { 1: 'keepsake owner' };
const NO_USDC = 'not set up for USDC';

/** The tables that the page may have, by their first line. */
const TABLES = {
  'Role | Public address': 'role',
  'No. | What it did | From | To | Amount | Fee bid | Fee charged | Ledger | Time (UTC) | Transaction hash': 'row',
  'Account | XLM worked out | XLM on the ledger | Agree': 'balance',
  'Account | XLM worked out | XLM on the ledger | USDC worked out | USDC on the ledger | Agree': 'balance',
};
/** Takes a line of a table into its run. False when it is not in the form that such a line has. */
const TAKE = {
  role(run, [name, key]) {
    const address = key.match(/^`([GC][A-Z2-7]{55})`$/)?.[1];
    if (!address || run.roles.has(address) || !(StrKey.isValidEd25519PublicKey(address) || StrKey.isValidContract(address))) return false;
    if (address === FAUCET && name !== 'faucet') return false;
    run.roles.set(address, name);
    return true;
  },
  row(run, [no, what, from, to, amount, bid, charged, ledger, at, last]) {
    const number = last.match(/^`([0-9a-f]{64})`$/)?.[1];
    if (!number || !/^\d+$/.test(no)) return false;
    return run.rows.push({ no, what, from, to, amount, bid, charged, ledger, at, number }) > 0;
  },
  balance(run, cells) {
    const [role, ...rest] = cells;
    const [xlm, usdc] = [rest.slice(0, 2), rest.slice(2, -1)];
    if (cells.at(-1) !== 'yes' || !xlm.every((one) => AMOUNT.test(one)) || !usdc.every((one) => one === NO_USDC || AMOUNT.test(one))) return false;
    return run.balances.push({ role, xlm, usdc }) > 0;
  },
};

/**
 * The tables of the page: `runs`, one entry for each run with its accounts, its rows, its balances and the program named in it,
 * and `unread`, a sentence for every line that is drawn as a part of a table, or could be, and is none of these.
 *
 * Markdown draws a row also without the "|" at its start or its end, and even a line without any "|" when it stands directly
 * under a table. So each line with a "|" has to have the one form that is used here, and an empty line has to end each table.
 * HTML and code blocks can draw a table, or hide one, and are not taken at all.
 */
export function readPage(text) {
  const [runs, unread] = [[], []];
  let [run, table] = [null, null];
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (/^\s*(```|~~~)/.test(line) || /<[a-z!?/]/i.test(line.replace(/`[^`]*`/g, ''))) unread.push(`this line is HTML or a code block, and only plain tables can be checked: ${line.trim()}`);
    if (/^ {0,3}#{1,2}(\s|$)/.test(line)) {
      const [, no, title] = line.match(/^## Run ([1-9]\d*)\. (.+)$/) ?? [];
      run = no ? { no: Number(no), title, roles: new Map(), rows: [], balances: [], program: null } : null;
      if (run) runs.push(run);
      table = null;
      if (line.includes('|')) unread.push(`this heading holds a "|": ${line}`);
    } else if (line.includes('|')) {
      const cells = /^\|.*\|$/.test(line) ? line.slice(1, -1).split('|').map((cell) => cell.trim()) : [];
      const kind = TABLES[cells.join(' | ')];
      let taken = Boolean(run && cells.length);
      if (taken && !table && kind) table = { kind, width: cells.length, ruled: false };
      else if (taken && table && !table.ruled) taken = table.ruled = cells.length === table.width && cells.every((cell) => /^-{3,}$/.test(cell));
      else taken = Boolean(taken && table && cells.length === table.width && TAKE[table.kind](run, cells));
      if (!taken) unread.push(`this line of a table is none that can be checked: ${line.trim()}`);
    } else {
      if (table && line.trim()) unread.push(`this line stands directly under a table and is drawn as a part of it: ${line.trim()}`);
      table = null;
      if (run) run.program ??= line.match(/SHA-256 `([0-9a-f]{64})`/)?.[1] ?? null;
    }
  }
  return { runs, unread };
}

/** The run's account or contract for a part that has only one. */
const keyOf = (run, role) => [...run.roles].find(([, name]) => name.startsWith(role))?.[0];
/** What the rows call an account: its role, without a remark in brackets and without the word "account" at the end. */
const nameOf = (run, key) => (key === FAUCET ? 'faucet' : run.roles.get(key)?.replace(/ \(.*\)$/, '').replace(/ account$/, '') ?? key);
const usdcOf = (run) => new Asset('USDC', keyOf(run, 'issuer of the Testnet USDC'));
/** What an asset is called on the page. Another asset than XLM and the run's own USDC is named in full, so it matches nothing. */
const codeOf = (run, asset) => (asset.isNative() ? 'XLM' : keyOf(run, 'issuer of the Testnet USDC') && asset.equals(usdcOf(run)) ? 'USDC' : asset.toString());

/** The amount of an asset that the operation's record says went to an account (or away from it). */
function moved(record, account, asset, way) {
  return (record.asset_balance_changes ?? [])
    .filter((change) => change[way] === account && (asset.isNative() ? change.asset_type === 'native' : change.asset_code === asset.getCode() && change.asset_issuer === asset.getIssuer()))
    .reduce((sum, change) => sum + stroops(change.amount), 0n);
}

/** A contract's address, worked out from who creates it and with which salt. */
function createdContract(create) {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(new xdr.HashIdPreimageContractId({
    networkId: hash(Buffer.from(NETWORK)), contractIdPreimage: get(create, 'contractIdPreimage'),
  }));
  return Address.contract(hash(preimage.toXDR())).toString();
}

/** From, to and amount of a call of a contract, in the page's words. */
function callCells(run, source, operation, record) {
  const from = nameOf(run, source);
  const kind = armOf(operation.func);
  if (kind === 'hostFunctionTypeUploadContractWasm') {
    const program = sha256(get(operation.func, 'wasm'));
    return { from, to: program === run.program ? 'the ledger' : `the ledger, but another program (${program})`, amount: 'none' };
  }
  if (kind === 'hostFunctionTypeCreateContract' || kind === 'hostFunctionTypeCreateContractV2') {
    return { from, to: nameOf(run, createdContract(get(operation.func, kind.endsWith('V2') ? 'createContractV2' : 'createContract'))), amount: 'none' };
  }
  const call = get(operation.func, 'invokeContract');
  const contract = nameOf(run, Address.fromScAddress(get(call, 'contractAddress')).toString());
  const name = functionOf(call);
  const args = get(call, 'args').map(scValToNative);
  if (contract === 'collection' && name === 'mint') return { from, to: nameOf(run, args[0]), amount: `token ${args[1]}` };
  if (contract === 'swap contract' && name === 'swap_exact_tokens_for_tokens') {
    const [given, least, path, to] = args;
    const assets = [Asset.native(), ...(keyOf(run, 'issuer of the Testnet USDC') ? [usdcOf(run)] : [])];
    const [sold, bought] = [path[0], path.at(-1)].map((id) => assets.find((asset) => asset.contractId(NETWORK) === id));
    if (!sold || !bought) return { from, to: nameOf(run, to), amount: 'a swap of another asset' };
    const [out, back] = [moved(record, source, sold, 'from'), moved(record, to, bought, 'to')];
    const gave = out === given ? decimals(given) : `${decimals(given)} signed for and ${decimals(out)} taken,`;
    return { from, to: nameOf(run, to), amount: `${gave} ${codeOf(run, sold)} in, ${decimals(back)} ${codeOf(run, bought)} out (signed minimum ${decimals(least)})` };
  }
  return { from, to: contract, amount: `a call of ${name}` };
}

/** From, to and amount of a transaction as the page would write them. The signed bytes are asked first, the record only for what came of them. */
export function cellsOf(run, transaction, records) {
  const all = transaction.operations.map((operation, index) => {
    const source = operation.source ?? transaction.source;
    const [from, record] = [nameOf(run, source), records[index] ?? {}];
    const pay = (to, amount) => ({ from, to: nameOf(run, to), amount });
    switch (operation.type) {
      case 'createAccount':
        return pay(operation.destination, `${operation.startingBalance} XLM`);
      case 'payment':
        return pay(operation.destination, `${operation.amount} ${codeOf(run, operation.asset)}`);
      case 'changeTrust':
        return pay(source, codeOf(run, operation.line) === 'USDC' ? 'none' : `a line for ${operation.line}`);
      case 'pathPaymentStrictReceive':
        return pay(operation.destination, `${record.source_amount} ${codeOf(run, operation.sendAsset)} in, ${operation.destAmount} ${codeOf(run, operation.destAsset)} out ` +
          `(signed maximum ${operation.sendMax} ${codeOf(run, operation.sendAsset)})`);
      case 'pathPaymentStrictSend':
        return pay(operation.destination, `${operation.sendAmount} ${codeOf(run, operation.sendAsset)} sent, ${record.amount} ${codeOf(run, operation.destAsset)} delivered ` +
          `(signed minimum ${operation.destMin})`);
      case 'invokeHostFunction':
        return callCells(run, source, operation, record);
      default:
        return pay(source, operation.type);
    }
  });
  if (all.length === 1) return all[0];
  return {
    from: [...new Set(all.map(({ from }) => from))].join(', '),
    to: all.map(({ to }) => to).join(', '),
    amount: all.map(({ to, amount }) => `${amount} to the ${to}`).join(', '),
  };
}

/**
 * The fields of a record that no signed byte decides. They are Horizon's word: whether, where and when the ledger took the
 * transaction, for which fee, and what a swap or a path payment came to. Every other field is compared with the signed bytes,
 * and a field that is in neither list is named. Of these here the web addresses (_links) and the fee's own entry (fee_meta_xdr)
 * are not read at all; each of the others has to agree with another place.
 */
export const HORIZON_SAYS = {
  transaction: ['_links', 'paging_token', 'successful', 'ledger', 'created_at', 'fee_charged', 'result_xdr', 'fee_meta_xdr'],
  operation: ['_links', 'id', 'paging_token'],
  path_payment_strict_receive: ['source_amount'],
  path_payment_strict_send: ['amount'],
  swap: ['asset_balance_changes'],
};
/** What stands in our notes and nobody can work out: how they were made, and the ledger at which a balance was read. */
export const OUR_WORD = ['writtenAfterRun', 'readAtLedger'];

const assetFields = (asset, before = '') => (asset.isNative()
  ? { [`${before}asset_type`]: 'native' }
  : { [`${before}asset_type`]: asset.getAssetType(), [`${before}asset_code`]: asset.getCode(), [`${before}asset_issuer`]: asset.getIssuer() });

/** What the signed bytes say about the transaction, under the record's own names. */
function transactionFields(number, transaction, envelope) {
  const { memo, timeBounds } = transaction;
  const text = memo.type === 'none' ? {} : { memo: Buffer.from(memo.value).toString('utf8'), memo_bytes: Buffer.from(memo.value).toString('base64') };
  return {
    id: number, hash: number, envelope_xdr: envelope, source_account: transaction.source, source_account_sequence: transaction.sequence, fee_account: transaction.source,
    max_fee: transaction.fee, operation_count: transaction.operations.length, memo_type: memo.type, ...text,
    signatures: transaction.signatures.map((signature) => bytesOf(get(signature, 'signature')).toString('base64')),
    // An end of 0 means that there is none, and Horizon then leaves it out.
    ...(timeBounds ? { preconditions: { timebounds: { min_time: timeBounds.minTime, ...(timeBounds.maxTime === '0' ? {} : { max_time: timeBounds.maxTime }) } } } : {}),
  };
}

/** Two kinds of value that Horizon writes shorter than the ledger's own definition does. */
const SPELLED = { scvString: 'Str', scvSymbol: 'Sym' };
/** What the signed bytes say about a call of a contract, or about its program or its creation. */
function callFields(func) {
  const kind = armOf(func);
  const values = (list) => list.map((value) => ({ value: value.toXDR('base64'), type: SPELLED[armOf(value)] ?? armOf(value).replace(/^scv/, '') }));
  const all = { function: `HostFunctionType${kind[0].toUpperCase()}${kind.slice(1)}`, parameters: null, address: '', salt: '' };
  if (kind === 'hostFunctionTypeInvokeContract') {
    const call = get(func, 'invokeContract');
    return { ...all, parameters: values([xdr.ScVal.scvAddress(get(call, 'contractAddress')), xdr.ScVal.scvSymbol(functionOf(call)), ...get(call, 'args')]) };
  }
  if (kind !== 'hostFunctionTypeCreateContractV2') return all;
  const create = get(func, 'createContractV2'), from = get(get(create, 'contractIdPreimage'), 'fromAddress');
  return { ...all, parameters: values(get(create, 'constructorArgs')), address: Address.fromScAddress(get(from, 'address')).toString(), salt: BigInt(`0x${bytesOf(get(from, 'salt')).toString('hex')}`).toString() };
}

/** What the signed bytes say about one operation, under the record's own names. */
function operationFields(number, transaction, operation) {
  const source = operation.source ?? transaction.source;
  const type = operation.type.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
  const all = { transaction_successful: true, transaction_hash: number, source_account: source, type, type_i: get(xdr.OperationType, operation.type).value };
  const pay = { ...all, from: source, to: operation.destination };
  const path = () => operation.path.map((asset) => assetFields(asset));
  switch (operation.type) {
    case 'createAccount':
      return { ...all, funder: source, account: operation.destination, starting_balance: operation.startingBalance };
    case 'payment':
      return { ...pay, amount: operation.amount, ...assetFields(operation.asset) };
    case 'changeTrust':
      return { ...all, trustor: source, trustee: operation.line.getIssuer(), limit: operation.limit, ...assetFields(operation.line) };
    case 'pathPaymentStrictReceive':
      return { ...pay, amount: operation.destAmount, source_max: operation.sendMax, path: path(), ...assetFields(operation.destAsset), ...assetFields(operation.sendAsset, 'source_') };
    case 'pathPaymentStrictSend':
      return { ...pay, source_amount: operation.sendAmount, destination_min: operation.destMin, path: path(), ...assetFields(operation.destAsset), ...assetFields(operation.sendAsset, 'source_') };
    case 'invokeHostFunction':
      return { ...all, ...callFields(operation.func), ...(isSwap(operation) ? {} : { asset_balance_changes: null }) };
    default:
      return all;
  }
}
const isSwap = ({ type, func }) => type === 'invokeHostFunction' && armOf(func) === 'hostFunctionTypeInvokeContract' && functionOf(get(func, 'invokeContract')).startsWith('swap');

/** Each field of the record that is not what the signed bytes say, and each that neither they nor Horizon's list speak of. */
function fieldProblems(record, signed, said, where) {
  const text = (value) => (value === undefined ? 'nothing' : JSON.stringify(value));
  const short = (value) => (text(value).length > 90 ? `${text(value).slice(0, 90)}…` : text(value));
  return [...new Set([...Object.keys(record), ...Object.keys(signed)])].filter((field) => !said.includes(field) && text(record[field]) !== text(signed[field]))
    .map((field) => `${where}'s ${field} is ${short(record[field])}, and the signed bytes say ${short(signed[field])}`);
}

/** What came of a swap or a path payment is Horizon's word, but it has to keep to what was signed for, and to the ledger's result. */
function outcomeProblems(operation, source, said, result) {
  if (operation.type.startsWith('pathPayment')) {
    const problems = [];
    const done = get(get(get(result, 'tr'), 'value'), 'success');
    const same = (asset, one) => asset.equals(Asset.fromOperation(one));
    // What the pools and offers bought of the asset that was sent, and what the last of them delivered.
    const taken = get(done, 'offers').map((claim) => get(claim, 'value')).filter((claim) => same(operation.sendAsset, get(claim, 'assetBought'))).reduce((sum, claim) => sum + BigInt(String(get(claim, 'amountBought'))), 0n);
    if (taken !== stroops(said.source_amount) || BigInt(String(get(get(done, 'last'), 'amount'))) !== stroops(said.amount)) problems.push('the ledger\'s result names other amounts than the record');
    if (operation.sendMax && stroops(said.source_amount) > stroops(operation.sendMax)) problems.push('more was taken than was signed for');
    if (operation.destMin && stroops(said.amount) < stroops(operation.destMin)) problems.push('less was delivered than was signed for');
    return problems;
  }
  if (!isSwap(operation)) return [];
  const [given, least, path, to] = get(get(operation.func, 'invokeContract'), 'args').map(scValToNative);
  const [out, back, ...more] = said.asset_balance_changes ?? [];
  if (!back || more.length) return ['its two movements are not those of a swap by this account'];
  // Whole, field by field: only the pool's address and the amount that came back are Horizon's word.
  const assets = [out, back].map((one) => (one.asset_type === 'native' ? Asset.native() : new Asset(one.asset_code, one.asset_issuer)));
  const whole = [
    { ...assetFields(assets[0]), type: 'transfer', from: source, to: out.to, amount: decimals(given) },
    { ...assetFields(assets[1]), type: 'transfer', from: out.to, to, amount: back.amount },
  ];
  if (assets.some((asset, index) => asset.contractId(NETWORK) !== path.at(index ? -1 : 0)) || JSON.stringify([out, back]) !== JSON.stringify(whole)) return ['its two movements are not those of a swap by this account'];
  return stroops(back.amount) < least ? ['the swap gave less than was signed for'] : [];
}

/** What is wrong with a record on its own: its number, its signatures, and each field that the signed bytes decide. */
export function recordProblems(number, record, operations) {
  const problems = [];
  const transaction = TransactionBuilder.fromXDR(record.envelope_xdr, NETWORK);
  if (transaction instanceof FeeBumpTransaction) return { problems: ['it is a fee bump, and the page has none'], transaction: null };
  const worked = bytesOf(transaction.hash());
  if (worked.toString('hex') !== number) problems.push(`the signed bytes give the number ${worked.toString('hex')}`);
  // Who has to have signed: the account whose transaction it is, and each account that an operation acts for.
  const signers = [...new Set([transaction.source, ...transaction.operations.map((operation) => operation.source ?? transaction.source)])];
  const signed = transaction.signatures.map((signature) => signers.map((key) => Keypair.fromPublicKey(key)).find((key) => bytesOf(key.signatureHint()).equals(bytesOf(get(signature, 'hint'))) && key.verify(worked, bytesOf(get(signature, 'signature'))))?.publicKey());
  if (signed.includes(undefined)) problems.push('a signature is by none of its accounts');
  for (const key of signers) if (!signed.includes(key)) problems.push(`the signature of ${key} is missing`);
  problems.push(...fieldProblems(record, transactionFields(number, transaction, record.envelope_xdr), HORIZON_SAYS.transaction, 'the record'));
  const result = xdr.TransactionResult.fromXDR(record.result_xdr, 'base64');
  if (record.successful !== true || armOf(get(result, 'result')) !== 'txSuccess') problems.push('the record does not say that it succeeded');
  if (String(record.fee_charged) !== String(get(result, 'feeCharged'))) problems.push('the record names another fee than the ledger\'s result');
  if (BigInt(record.fee_charged) > BigInt(transaction.fee)) problems.push('a higher fee was taken than was signed for');
  if (BigInt(record.paging_token) >> 32n !== BigInt(record.ledger)) problems.push('the record\'s paging_token is of another ledger');
  const results = get(get(result, 'result'), 'value') ?? [];
  if (results.length !== transaction.operations.length) return { problems: [...problems, 'the ledger\'s result is not one for these operations'], transaction };
  if (operations.length !== transaction.operations.length || operations.some((one) => one.transaction_hash !== number)) {
    return { problems: [...problems, 'the operations are not those of this transaction'], transaction };
  }
  transaction.operations.forEach((operation, index) => {
    const said = operations[index];
    const own = { ...operationFields(number, transaction, operation), created_at: record.created_at };
    const allowed = [...HORIZON_SAYS.operation, ...(HORIZON_SAYS[isSwap(operation) ? 'swap' : own.type] ?? [])];
    problems.push(...fieldProblems(said, own, allowed, `operation ${index + 1}`), ...outcomeProblems(operation, operation.source ?? transaction.source, said, results[index]));
    const id = String(BigInt(record.paging_token) + BigInt(index + 1));
    if (said.id !== id || said.paging_token !== id) problems.push(`operation ${index + 1}'s id and paging_token are not those that follow the transaction's`);
  });
  return { problems, transaction };
}

/** Every place in which two values differ, however deep. A field that only one of them has is one. */
function differences(noted, worked, path = '') {
  const open = (value) => value !== null && typeof value === 'object';
  if (!open(noted) || !open(worked) || Array.isArray(noted) !== Array.isArray(worked)) return noted === worked ? [] : [{ path, noted, worked }];
  return [...new Set([...Object.keys(worked), ...Object.keys(noted)])].flatMap((key) => differences(noted[key], worked[key], path ? `${path}.${key}` : key));
}

/** The whole file of a run in sources/runs/, worked out from the page and the records. Only OUR_WORD is taken from the file itself. */
function notesOf(run, kept, sums, extract) {
  const named = (first) => Object.fromEntries([...run.roles].filter(([key]) => key[0] === first).map(([key, role]) => [role, key]));
  const read = extract.balancesReadAfterTheRun ?? {};
  return {
    version: 1, kind: 'novagift-rehearsal-run', label: `run ${run.no}: ${run.title}`, mode: 'testnet', networkPassphrase: NETWORK, writtenAfterRun: extract.writtenAfterRun,
    firstTransactionAt: kept[0]?.record.created_at, lastTransactionAt: kept.at(-1)?.record.created_at, accounts: named('G'), contracts: named('C'),
    transactions: kept.map(({ row, transaction, record }) => ({
      no: Number(row.no), label: `run ${run.no}, ${row.no}: ${row.what}`, kind: transaction.operations.some(({ source }) => source === FAUCET) ? 'friendbot' : 'transaction',
      hash: row.number, ledger: record.ledger, envelopeSha256: WITHOUT_FINGERPRINTS.has(run.no) ? null : sha256(Buffer.from(record.envelope_xdr, 'base64')),
      feeChargedStroops: Number(record.fee_charged), resultCode: 0, source: transaction.source, sequence: transaction.sequence, feeMaxStroops: Number(transaction.fee), at: record.created_at,
    })),
    balancesReadAfterTheRun: Object.fromEntries([...sums].map(([key, sum]) => [key, {
      role: run.roles.get(key), readAtLedger: read[key]?.readAtLedger, exists: true, xlmStroops: String(sum.xlm), sequence: String(sum.sequence), ...(sum.line ? { usdcStroops: String(sum.usdc) } : {}),
    }])),
  };
}

/** What stands in our notes of a run and is not what the page and the records say. */
function noteProblems(run, kept, sums, extract) {
  if (extract === null || typeof extract !== 'object' || Array.isArray(extract)) return ['the file is not the notes of a run'];
  const text = (value) => (value === undefined ? 'not there' : JSON.stringify(value));
  const problems = differences(extract, notesOf(run, kept, sums, extract)).map(({ path, noted, worked }) => `${path} is ${text(noted)}, and by the page and the records it is ${text(worked)}`);
  if (Object.values(extract.writtenAfterRun ?? {}).filter((one) => typeof one === 'string').length !== 4 || Object.keys(extract.writtenAfterRun).join() !== 'at,by,from,note') problems.push('writtenAfterRun does not say at, by, from and note');
  const end = kept.at(-1)?.record.ledger;
  for (const [key, sum] of sums) {
    const at = extract.balancesReadAfterTheRun?.[key]?.readAtLedger;
    const least = READ_EARLIER[run.no] === nameOf(run, key) ? sum.last : end;
    if (!Number.isInteger(at) || at < least) problems.push(`the balance of ${nameOf(run, key)} was read at ledger ${text(at)}, before ${least}`);
  }
  return problems;
}

/**
 * What the rows did to each account that one of them opens, by its key: `xlm` and `usdc` in stroops, whether it can hold USDC
 * (`line`), the ledger of the last row that moved anything of it (`last`), and its sequence number after the rows. An account
 * begins with the ledger's number times 2^32, and each transaction of its own sets its number.
 */
export function balancesOf(run, kept) {
  const sums = new Map();
  let ledger = 0;
  const add = (key, asset, amount) => {
    if (!sums.has(key)) return;
    sums.get(key)[asset.isNative() ? 'xlm' : 'usdc'] += amount;
    sums.get(key).last = ledger;
  };
  for (const { transaction, record, operations } of kept) {
    ledger = record.ledger;
    if (sums.has(transaction.source)) sums.get(transaction.source).sequence = transaction.sequence;
    transaction.operations.forEach((operation, index) => {
      const source = operation.source ?? transaction.source;
      const said = operations[index];
      const move = (asset, from, to, sent, got = sent) => {
        add(from, asset, -sent);
        add(to, asset, got);
      };
      if (operation.type === 'createAccount') {
        sums.set(operation.destination, { xlm: 0n, usdc: 0n, line: false, last: ledger, sequence: BigInt(ledger) << 32n });
        move(Asset.native(), source, operation.destination, stroops(operation.startingBalance));
      } else if (operation.type === 'changeTrust') {
        if (sums.has(source) && codeOf(run, operation.line) === 'USDC') sums.get(source).line = stroops(operation.limit) > 0n;
      } else if (operation.type === 'payment') move(operation.asset, source, operation.destination, stroops(operation.amount));
      else if (operation.type.startsWith('pathPayment')) {
        add(source, operation.sendAsset, -stroops(said.source_amount));
        add(operation.destination, operation.destAsset, stroops(said.amount));
      } else if (operation.type === 'invokeHostFunction') {
        for (const change of said.asset_balance_changes ?? []) {
          move(change.asset_type === 'native' ? Asset.native() : new Asset(change.asset_code, change.asset_issuer), change.from, change.to, stroops(change.amount));
        }
      }
    });
    add(record.fee_account, Asset.native(), -BigInt(record.fee_charged));
  }
  return sums;
}

/** Whether the page, the records and our notes speak of the same runs and transactions, each of them once and in its order. */
function setProblems(runs, numbers, extracts) {
  const problems = [];
  const once = (list, what) => {
    for (const one of new Set(list.filter((each, index) => list.indexOf(each) !== index))) problems.push(`the page has ${what(one)} more than once`);
  };
  const same = (page, kept, onlyPage, onlyKept) => {
    problems.push(...page.filter((one) => !kept.includes(one)).map(onlyPage), ...kept.filter((one) => !page.includes(one)).map(onlyKept));
  };
  once(runs.map(({ no }) => no), (no) => `run ${no}`);
  same(runs.map(({ no }) => no), [...extracts.keys()], (no) => `run ${no} has no file in sources/runs/`, (no) => `run ${no} is not on the page, and sources/runs/ has it`);
  const shown = runs.flatMap(({ rows }) => rows.map(({ number }) => number));
  once(shown, (number) => `the transaction ${number}`);
  same([], numbers.filter((number) => !shown.includes(number)), () => '', (number) => `the transaction ${number} is not on the page, and horizon/ has it`);
  for (const run of runs) {
    once([...run.roles.keys()].map((key) => nameOf(run, key)), (name) => `run ${run.no}: the name "${name}"`);
    run.rows.forEach(({ no }, index) => {
      if (no !== String(index + 1)) problems.push(`run ${run.no}: row ${no} stands where row ${index + 1} should`);
    });
  }
  return problems;
}

/**
 * Compares everything. `recordOf(number, kind)` gives a record or null, and `numbers` are those that there is any record of;
 * `extracts` are the files of sources/runs/, by the run's number. Returns { lines, problems, counts }.
 */
export function checkAll({ page, recordOf, numbers, extracts }) {
  const { runs, unread } = readPage(page);
  const lines = [];
  const problems = [...unread, ...setProblems(runs, numbers, extracts)];
  const counts = { rows: 0, agree: 0, fingerprints: 0, balances: 0 };
  for (const run of runs) {
    const before = problems.length;
    const [extract, kept] = [extracts.get(run.no), []];
    for (const row of run.rows) {
      const say = (what) => problems.push(`run ${run.no}, row ${row.no}: ${what}`);
      const wrong = problems.length;
      counts.rows += 1;
      const [record, listed] = [recordOf(row.number, 'transaction'), recordOf(row.number, 'operations')];
      if (!record || !listed) {
        say('its record is missing');
        continue;
      }
      const operations = listed._embedded.records;
      if (Object.keys(listed).join() !== '_links,_embedded' || Object.keys(listed._embedded).join() !== 'records') say('the list of its operations holds something more');
      try {
        const { problems: own, transaction } = recordProblems(row.number, record, operations);
        own.forEach(say);
        if (!transaction) continue;
        kept.push({ row, transaction, record, operations });
        const cells = { ...cellsOf(run, transaction, operations), bid: transaction.fee, charged: String(record.fee_charged), ledger: String(record.ledger), at: record.created_at };
        for (const [cell, value] of Object.entries(cells)) if (row[cell] !== value) say(`${cell}: the page says "${row[cell]}", the record "${value}"`);
      } catch (error) {
        say(`it cannot be read: ${error.message}`);
      }
      if (problems.length === wrong) counts.agree += 1;
    }
    let added = 0;
    const worked = kept.length === run.rows.length;
    const sums = worked ? balancesOf(run, kept) : new Map();
    for (const [key, sum] of sums) {
      const role = nameOf(run, key);
      const say = (what) => problems.push(`run ${run.no}, balance of ${role}: ${what}`);
      const wrong = problems.length;
      const usdcSum = sum.line ? decimals(sum.usdc) : NO_USDC;
      const shown = run.balances.filter((one) => one.role === role);
      for (const { xlm, usdc } of shown) {
        if (xlm.some((one) => one !== decimals(sum.xlm))) say(`the page says ${xlm.join(' and ')} XLM, the rows add up to ${decimals(sum.xlm)}`);
        if (usdc.some((one) => one !== usdcSum) || (sum.line && !usdc.length)) say(`the page says ${usdc.join(' and ') || 'nothing'} for USDC, the rows say ${usdcSum}`);
      }
      if (shown.length > 1) say('the page has it more than once');
      if (!shown.length && WITH_BALANCES.has(run.no)) say('the page has none');
      const read = extract?.balancesReadAfterTheRun?.[key];
      const agrees = read?.xlmStroops === String(sum.xlm) && read?.usdcStroops === (sum.line ? String(sum.usdc) : undefined);
      if (problems.length === wrong && agrees) added += 1;
    }
    if (worked && extracts.has(run.no)) problems.push(...noteProblems(run, kept, sums, extract).map((what) => `run ${run.no}, our notes: ${what}`));
    counts.fingerprints += kept.filter(({ row, record }) => [extract?.transactions].flat().some((one) => one?.hash === row.number && one.envelopeSha256 === sha256(Buffer.from(record.envelope_xdr, 'base64')))).length;
    for (const { role } of worked ? run.balances : []) {
      if (![...sums.keys()].some((key) => nameOf(run, key) === role)) problems.push(`run ${run.no}, balance of ${role}: no row opens such an account, so it cannot be worked out`);
    }
    counts.balances += added;
    lines.push(`Run ${run.no}: ${run.rows.length} rows, ${added} balances: ${problems.length === before ? 'all agree' : 'NOT ALL AGREE'}`);
  }
  if (!counts.rows) problems.push('the page has no table that this can read');
  return { lines, problems, counts };
}

/** Whether a file is written in the one form that its content has: so no field stands in it twice, of which a program sees only the last. */
export const inOneForm = (text) => [1, 2].some((indent) => `${JSON.stringify(JSON.parse(text), null, indent)}\n` === text);

/** The records and extracts of this folder. */
export function readFolder(folder = HERE) {
  const json = (...path) => {
    const text = readFileSync(join(folder, ...path), 'utf8');
    if (!inOneForm(text)) throw new Error(`${path.join('/')} is not written in the one form that its content has`);
    return JSON.parse(text);
  };
  const strange = [...readdirSync(join(folder, 'horizon')).filter((name) => !/^[0-9a-f]{64}\.(transaction|operations)\.json$/.test(name)), ...readdirSync(join(folder, 'sources')).filter((name) => name !== 'runs')];
  if (strange.length) throw new Error(`no file that is known here: ${strange.join(', ')}`);
  const extracts = new Map();
  for (const name of readdirSync(join(folder, 'sources', 'runs')).sort()) {
    const no = Number(name.match(/^run-(\d+)-[a-z-]+\.json$/)?.[1]);
    if (!no || extracts.has(no)) throw new Error(`sources/runs/${name} is not the one file of a run`);
    extracts.set(no, json('sources', 'runs', name));
  }
  return {
    numbers: [...new Set(readdirSync(join(folder, 'horizon')).map((name) => name.split('.')[0]))],
    recordOf: (number, kind) => (existsSync(join(folder, 'horizon', `${number}.${kind}.json`)) ? json('horizon', `${number}.${kind}.json`) : null),
    extracts,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { lines, problems, counts } = checkAll({ page: readFileSync(PAGE, 'utf8'), ...readFolder() });
  for (const line of [...lines, ...problems.map((problem) => `DIFFERS: ${problem}`)]) console.log(line);
  console.log(`${counts.agree} of ${counts.rows} transactions agree with the page; ${counts.fingerprints} have the very bytes that were read after the run; ${counts.balances} balances add up.`);
  console.log(problems.length ? 'FAILED' : 'PASSED');
  process.exitCode = problems.length ? 1 : 0;
}
