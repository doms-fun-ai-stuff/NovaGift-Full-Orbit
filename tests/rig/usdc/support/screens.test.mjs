// node --import tsx --test tests/rig/usdc/support/screens.test.mjs
// The review of 24 December 2026 found that the runner took a receipt's hash by a search for 64 characters: when the
// hash was cut, the comparison of the whole receipt was left out without a word. A figure is now read or the case fails.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';
import { ledgerName } from '../../../../src/lib/ledgerName.ts';
import { lookFirst } from '../../../../src/lib/payoutDelivery.ts';
import { ledgerWords } from '../../support/rig.ts';
import * as screens from './screens.mjs';

const HASH = 'ab'.repeat(32);
const G = 'G' + 'A'.repeat(55);

test('a receipt whose hash is cut or missing fails, whatever else it says', () => {
  const rows = { received: '6 XLM', spent: '1.2000000 USDC', fee: '0.00001 XLM', tx: HASH };
  assert.deepEqual(screens.conversionReceipt(rows), { page: 'host', of: 'conversion', tx: HASH, amountXlm: '6', spentUsdc: '1.2000000', feeXlm: '0.00001', to: null });
  // The reviewer's receipt: 9 USDC on screen where the ledger says 1.2, and "truncated" for a hash.
  for (const tx of ['truncated', '', HASH.slice(0, 63), `${HASH.slice(0, 6)}…${HASH.slice(-6)}`, HASH.toUpperCase()])
    assert.throws(() => screens.conversionReceipt({ ...rows, spent: '9.0000000 USDC', tx }), /receipt of the conversion shows no complete transaction hash/, tx);
  assert.throws(() => screens.conversionReceipt({ ...rows, spent: '' }), /what the conversion cost is not on screen/);
  assert.throws(() => screens.conversionReceipt({ ...rows, received: '6 USDC' }), /what the conversion gave/);

  const paid = (hash) => `Paid: 3 XLM\nSent to GABC…WXYZ\nTransaction hash\n${hash}\nRecorded on the local simulation, so there is no public explorer page for it.`;
  assert.deepEqual(screens.giftReceipt('maya', paid(HASH)), { page: 'maya', of: 'gift', tx: HASH, amountXlm: '3', spentUsdc: null, feeXlm: null, to: 'GABC…WXYZ' });
  assert.throws(() => screens.giftReceipt('maya', paid(HASH.slice(0, 20))), /receipt of a gift shows no complete transaction hash: 20 characters/);
  assert.throws(() => screens.giftReceipt('maya', 'Payment on its way'), /receipt of a gift is not on screen/);

  const headline = 'Deposit of 6 XLM verified on the local simulation.';
  const verified = (hash) => `${headline} Transaction ${hash} (no public explorer page)`;
  assert.deepEqual(screens.depositReceipt(verified(HASH), 'simulation').tx, HASH);
  assert.equal(screens.depositReceipt(verified(HASH), 'simulation').amountXlm, '6');
  assert.throws(() => screens.depositReceipt(verified(''), 'simulation'), /verified deposit shows no complete transaction hash/);
  // The page's other two notices of a verified deposit name no amount, and are the same on both ledgers. Their words are read
  // from the page's own source.
  const source = readFileSync(new URL('../../../../src/components/studio/depositWords.ts', import.meta.url), 'utf8');
  const before = /const alreadyRecorded = [^`]*`([^`]+)`/.exec(source)[1];
  const approved = /const SIGNED_AND_RECORDED = '([^']+)'/.exec(source)[1];
  for (const words of [...['event', 'project', 'gift'].map((named) => before.replace('${named}', named)), approved]) {
    for (const [ledger, after] of [['simulation', ' (on the local simulation, so there is no public explorer page)'], ['testnet', '']]) {
      const receipt = screens.depositReceipt(`${words} Transaction ${HASH}${after}`, ledger);
      assert.deepEqual([receipt.of, receipt.tx, receipt.amountXlm, receipt.ledger], ['deposit', HASH, null, null], words);
    }
    assert.throws(() => screens.depositReceipt(`${words} Transaction ${HASH.slice(0, 40)}`, 'simulation'), /no complete transaction hash/, words);
  }
  assert.throws(() => screens.depositReceipt(`No unrecorded payment for this event was found. Transaction ${HASH}`, 'simulation'), /is not on screen/);
});

test('the lasting record of a payment from USDC is read whole: three amounts and both transactions', () => {
  const [conversion, deposit] = ['ab12cd…34ef56', '0a1b2c…3d4e5f'];
  const said = (marked) => `Paid from USDC: you spent 1.2 USDC${marked} for 6 XLM, and deposited 6 XLM for this event.\n28 Dec 2026, 18:20\nConversion ${conversion}\nDeposit ${deposit}`;
  for (const marked of [' (simulated)', '']) assert.deepEqual(screens.usdcRecord(said(marked)), { spentUsdc: '1.2', boughtXlm: '6', depositedXlm: '6', conversionTx: conversion, depositTx: deposit });
  for (const [from, to] of [['1.2 USDC', '1.2 XLM'], [conversion, conversion.slice(0, 9)], [`\nDeposit ${deposit}`, ''], ['you spent', 'you will spend']])
    assert.throws(() => screens.usdcRecord(said('').replace(from, to)), /record of a payment from USDC is not on screen/, to);
});

test('a quote is read row by row, by its value and its unit', () => {
  const rows = { receive: '6 XLM', estimate: '1.2000000 USDC', max: '1.2060000 USDC', fee: '0.00001 XLM', depositFee: 'about 0.00001 XLM' };
  assert.deepEqual(screens.quoteTerms(rows), { receiveXlm: '6', estimateUsdc: '1.2000000', maxUsdc: '1.2060000', feeXlm: '0.00001', depositFeeXlm: '0.00001' });
  for (const [row, text] of [['receive', '6'], ['max', '1.206 XLM'], ['fee', 'about 0.00001 XLM'], ['estimate', '—'], ['depositFee', '0.00001 XLM']])
    assert.throws(() => screens.quoteTerms({ ...rows, [row]: text }), /is not on screen in the expected words/, row);
});

test("the wallet's window is read whole: amounts, fee, account, receiver and memo", () => {
  const fee = 'NETWORK FEE\nAt most 0.00001 XLM, paid by the signing account on top of the amount above.';
  const account = `SIGNING ACCOUNT\n${G}\nThis wallet's account.`;
  const convert = { kind: 'conversion', summary: 'Convert at most 1.2060000 USDC into exactly 6 XLM, into this same account.', destination: '', memo: 'MEMO\nNo memo.', fee, account };
  assert.deepEqual(screens.walletWindow(convert), { kind: 'conversion', amountXlm: '6', maxUsdc: '1.2060000', feeXlm: '0.00001', from: G, to: null, memo: null });
  assert.throws(() => screens.walletWindow({ ...convert, memo: 'MEMO\nNG-ABCD (text)' }), /memo in the wallet's window/);
  assert.throws(() => screens.walletWindow({ ...convert, summary: 'Pay 6 XLM to GABC…WXYZ.' }), /wallet's window is not on screen/);
  const pay = { kind: 'payment', summary: 'Pay 6 XLM to GAAA…AAAA.', destination: `To this account, in full:\n${G}\nA wallet cannot know whose account this is.`, memo: 'MEMO\nNG-ABCD (text)', fee, account };
  assert.deepEqual(screens.walletWindow(pay), { kind: 'payment', amountXlm: '6', maxUsdc: null, feeXlm: '0.00001', from: G, to: G, memo: 'NG-ABCD' });
  assert.throws(() => screens.walletWindow({ ...pay, memo: 'MEMO\nNo memo.' }), /memo in the wallet's window/);
  assert.throws(() => screens.walletWindow({ ...pay, account: 'SIGNING ACCOUNT\nGAAA…AAAA' }), /signing account/);
  assert.throws(() => screens.walletWindow({ ...pay, summary: 'Pay 6 USDC to GAAA…AAAA.' }), /wallet's window is not on screen/);
  assert.throws(() => screens.walletWindow({ ...pay, summary: 'Pay 6 XLM to GBBB…BBBB.' }), /names two different receivers/);
});

test('what a person reads counts, not the attribute behind it', () => {
  const row = (words) => `3 XLM to GABC…WXYZ · Ticket ${words} 2b83e3…d90a76`;
  assert.throws(() => screens.payoutRow('confirmed', row('Not confirmed')), /reads "failed" and is marked "confirmed"/);
  assert.throws(() => screens.payoutRow('confirmed', row('Signed, being sent')), /reads "submitted"/);
  assert.equal(screens.payoutRow('failed', row('Not confirmed')).status, 'failed');
  assert.throws(() => screens.refundLine('confirmed', 'Refund of 3 XLM: did not go through. The XLM is still held for you; Try again sends it.'), /reads "failed" and is marked "confirmed"/);
  assert.throws(() => screens.refundLine('confirmed', 'Refund of 3 XLM: could not be confirmed yet.'), /reads "failed"/);
  assert.throws(() => screens.refundLine('confirmed', 'Refund of 3 XLM: anything else.'), /refund is not on screen/);
});

test("the lists on the event's page", () => {
  assert.deepEqual(screens.depositRow('6 XLM · ledger 13\n2b83e3…d90a76'), { amountXlm: '6', ledger: 13, tx: '2b83e3…d90a76' });
  assert.throws(() => screens.depositRow('6 XLM · ledger 13'), /verified deposit in the list/);
  assert.deepEqual(screens.payoutRow('confirmed', '3 XLM to GABC…WXYZ · Saved spot\nConfirmed\n2b83e3…d90a76'), { kind: 'Saved spot', status: 'confirmed', amountXlm: '3', to: 'GABC…WXYZ', tx: '2b83e3…d90a76' });
  assert.deepEqual(screens.payoutRow('queued', '3 XLM to GABC…WXYZ · Ticket\nQueued').tx, null);
  assert.throws(() => screens.payoutRow('confirmed', '3 XLM to GABC…WXYZ · Gift\nConfirmed'), /payout in the list/);
  assert.deepEqual(screens.refundLine('confirmed', 'Refund of 3 XLM: confirmed on Stellar.', 'testnet'), { status: 'confirmed', amountXlm: '3', ledger: 'testnet' });
  assert.deepEqual(screens.refundLine('confirmed', 'Refund of 3 XLM: confirmed on the local simulation.', 'simulation'), { status: 'confirmed', amountXlm: '3', ledger: 'simulation' });
  assert.deepEqual(screens.refundLine('queued', 'Refund of 3 XLM: on its way, queued to be sent.', 'testnet').status, 'queued');
});

const RUNS = { simulation: 'simulated', testnet: 'testnet' }; // the run's ledger, and the server's word for it
const other = (ledger) => Object.keys(RUNS).find((name) => name !== ledger);

test('a refund that is said to be on another ledger, or on none, is refused', () => {
  const said = (words) => `Refund of 3 XLM: ${words}`;
  const transaction = ` Transaction ${HASH}`;
  assert.throws(() => screens.refundLine('confirmed', said('confirmed on Stellar.') + transaction, 'simulation'), /is said to be on testnet, and this run is on the simulation/);
  assert.throws(() => screens.refundLine('confirmed', said('confirmed on the local simulation.') + transaction, 'testnet'), /is said to be on the simulation, and this run is on testnet/);
  for (const ledger of Object.keys(RUNS)) {
    assert.throws(() => screens.refundLine('confirmed', said('confirmed.') + transaction, ledger), /names no ledger/, ledger);
    // A name that stands after the sentence is not the sentence's.
    assert.throws(() => screens.refundLine('confirmed', `${said('confirmed.')}${transaction} (on ${ledgerName(RUNS[ledger])})`, ledger), /names no ledger/, ledger);
    assert.throws(() => screens.refundLine('submitted', said('on its way, waiting to be confirmed.'), ledger), /names no ledger/, ledger);
  }
  assert.throws(() => screens.refundLine('queued', said('on its way, queued to be sent.'), 'simulation'), /names no ledger/);
  for (const forgotten of [undefined, 'sim', 'Stellar']) assert.throws(() => screens.refundLine('confirmed', said('confirmed on Stellar.'), forgotten), /which ledger/, String(forgotten));
});

test('a deposit that is said to be on another ledger, or on none, is refused', () => {
  // The page's own function, taken out of its source, and what the card writes after it.
  const page = readFileSync(new URL('../../../../src/components/studio/depositWords.ts', import.meta.url), 'utf8');
  const [made] = /const verifiedText = [^]*?\n\};/.exec(page);
  const verifiedText = new Function('ledgerName', 'formatXlm', `${ts.transpile(made)}; return verifiedText;`)(ledgerName, (atomic) => `${Number(atomic) / 10_000_000} XLM`);
  const notice = (named, after = '') => `${verifiedText('60000000', named)} Transaction ${HASH}${after}`;
  assert.deepEqual([RUNS.simulation, RUNS.testnet, null].map((named) => verifiedText('60000000', named)), [
    'Deposit of 6 XLM verified on the local simulation.', 'Deposit of 6 XLM verified on Stellar.', 'Deposit of 6 XLM verified.',
  ]);
  for (const [ledger, named] of Object.entries(RUNS)) {
    assert.deepEqual(screens.depositReceipt(notice(named), ledger), { page: 'host', of: 'deposit', tx: HASH, amountXlm: '6', spentUsdc: null, feeXlm: null, to: null, ledger });
    assert.throws(() => screens.depositReceipt(notice(named), other(ledger)), /the verified deposit is said to be on .+, and this run is on/, ledger);
    assert.throws(() => screens.depositReceipt(notice(null), ledger), /the verified deposit names no ledger/, ledger);
  }
  // As the page said it on the simulation until 28 December: Stellar in the headline, the simulation after the hash.
  assert.throws(() => screens.depositReceipt(notice('testnet', ' (on the local simulation, so there is no public explorer page)'), 'simulation'), /is said to be on testnet, and this run is on the simulation/);
  for (const forgotten of [undefined, 'sim', 'Stellar']) assert.throws(() => screens.depositReceipt(notice('testnet'), forgotten), /which ledger/, String(forgotten));
});

test("every sentence that the page can say of a refund is read, on the ledger it is about, and refused on the other", () => {
  // The page's own functions, taken out of its source: what it says is not written down here a second time.
  const page = readFileSync(new URL('../../../../src/components/studio/RefundPanel.tsx', import.meta.url), 'utf8');
  const [functions] = /const statusText = [^]*?(?=\n\nconst NOTHING_LEFT)/.exec(page);
  const { statusText, signedFailedText } = new Function('ledgerName', 'lookFirst', `${ts.transpile(functions)}; return { statusText, signedFailedText };`)(ledgerName, lookFirst);
  const sentences = (named) => [...Object.entries(statusText(named)), ['failed', signedFailedText(named)]].map(([status, words]) => [status, `Refund of 3 XLM: ${words}.`]);
  for (const [ledger, named] of Object.entries(RUNS)) {
    assert.equal(sentences(named).length, 5);
    for (const [status, sentence] of sentences(named)) {
      const names = sentence.includes(ledgerName(named));
      assert.deepEqual(screens.refundLine(status, sentence, ledger), { status, amountXlm: '3', ledger: names ? ledger : null }, sentence);
      if (names) assert.throws(() => screens.refundLine(status, sentence, other(ledger)), /is said to be on/, sentence);
    }
  }
  // Without the server's word the page names none. Only what did not go through at all is the same sentence on every ledger.
  for (const [status, sentence] of sentences(null)) {
    if (sentence.includes('did not go through.')) continue;
    assert.throws(() => screens.refundLine(status, sentence, 'simulation'), /names no ledger/, sentence);
  }
});

test('the journeys name the ledger as the app does', () => {
  const read = (path) => readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8');
  for (const [mode, named] of [['sim', 'simulated'], ['testnet', 'testnet']]) assert.equal(ledgerWords({ mode }), ledgerName(named));
  assert.ok(read('src/lib/refundStatus.ts').includes("${refund} was confirmed${where ? ` on ${where}` : ''}."));
  for (const spec of ['bound-gift', 'username-gift']) assert.match(read(`tests/rig/rehearsal/${spec}.spec.ts`), /The refund of 3 XLM was confirmed on \$\{ledgerWords\(rig\)\}\./, spec);
  for (const spec of ['rehearsal/gift-recipient', 'usdc/v1-fund-from-usdc']) assert.match(read(`tests/rig/${spec}.spec.ts`), /`Deposit of (?:3|\$\{dueXlm\}) XLM verified on \$\{ledgerWords\(rig\)\}\.`/, spec);
  // What a receipt no longer says once the money is there: a word that the app never says would prove nothing.
  const [, notYet] = /const NOT_YET = \/(.+)\/;/.exec(read('tests/rig/rehearsal/thanks-receipt.spec.ts'));
  assert.ok(read('src/components/guest/PayoutReceipt.tsx').includes('has not reached ${where} yet'));
  for (const named of Object.values(RUNS)) assert.match(`is queued and has not reached ${ledgerName(named)} yet.`, new RegExp(notYet));
});
