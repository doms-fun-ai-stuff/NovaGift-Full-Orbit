// One label per account (account-labels.mjs), checked on the archived evidence
// of the live session of 2026-12-20 (read only) and on made-up collisions.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import { ROOT } from '../../rig/lib/config.mjs';
import { loadEvidence } from '../audit.mjs';
import { aliasText, labelAccounts, roleOf, termIn } from './account-labels.mjs';
import { mergeSession } from './session.mjs';

const RUNS = join(ROOT, 'docs', 'evidence', 'archive', '2026-12-20', 'runs');
const FILES = ['extension-testnet.json', 'open-and-track-testnet.json', 'persona-testnet.json', 'rig-testnet-front-door.json', 'rig-testnet-standard.json', 'rig-testnet.json', 'round-trip-testnet.json'];

test('the live session of 2026-12-20: every account has one label, and no label names two accounts', () => {
  const snapshot = JSON.parse(readFileSync(join(RUNS, 'snapshot.json'), 'utf8'));
  const { labels } = mergeSession({ snapshot, evidences: FILES.map((name) => loadEvidence(join(RUNS, name))) });
  const byTail = Object.fromEntries([...labels].map(([key, l]) => [key.slice(-4), l.label]));
  assert.deepEqual(byTail, {
    SJFI: 'host',
    E4QR: 'distribution',
    I7FF: 'guestA',
    '3WWK': 'guestB (...3WWK)',
    A3KO: 'webAuth',
    ASGJ: 'guestC (...ASGJ)',
    LXMS: 'roundTripA',
    XE7T: 'roundTripB',
    '57L2': 'extensionHost',
    DU3W: 'open-and-track.recipient1',
    FFVQ: 'open-and-track.recipient2',
    '6T2T': 'persona.guestC (...6T2T)',
    '5BJQ': 'front-door-gift.recipient',
    KXJH: 'standard-gifts.newAccount',
    EOY7: 'volunteer-night.guestB (...EOY7)',
    NII7: 'volunteer-night.usdcGuest',
  });
  assert.equal(new Set([...labels.values()].map((l) => l.label)).size, 16, 'sixteen accounts, sixteen labels');
  const gcIz = [...labels.values()].find((l) => l.publicKey.endsWith('3WWK'));
  assert.match(aliasText(gcIz), /persona\.guestB in persona-testnet\.json/);
  const gbpn = [...labels.values()].find((l) => l.publicKey.endsWith('EOY7'));
  assert.equal(aliasText(gbpn), 'guestB in rig-testnet.json', 'the journey\'s own name is kept beside the label');
  const host = [...labels.values()].find((l) => l.label === 'host');
  assert.match(aliasText(host), /sender in rig-testnet-front-door\.json/);
});

test('a role two accounts share carries the key tail on both, longer when the last four characters match', () => {
  const one = Keypair.random().publicKey();
  let two = Keypair.random().publicKey();
  two = two.slice(0, -4) + one.slice(-4); // not a valid key, but the labeller only compares text
  const labels = labelAccounts({
    snapshot: { accounts: { guestB: { publicKey: one } } },
    evidences: [{ name: 'rig.json', record: { scope: 'volunteer-night', accounts: { guestB: two, host: Keypair.random().publicKey() } } }],
  });
  const a = labels.get(one).label;
  const b = labels.get(two).label;
  assert.notEqual(a, b);
  assert.match(a, /^guestB \(\.\.\.[A-Z2-7]{5,}\)$/);
  assert.match(b, /^volunteer-night\.guestB \(\.\.\.[A-Z2-7]{5,}\)$/);
  assert.equal([...labels.values()].find((l) => l.label === 'volunteer-night.host').shared, false, 'a role nobody else has needs no tail');
  assert.equal(roleOf('persona.guestC'), 'guestC');
});

test('note terms match whole words in any case', () => {
  assert.equal(termIn('extension: NovaGift pays ticket QR-001 to guest C', 'guest C'), true);
  assert.equal(termIn('persona: Guest B pays for a gift', 'guest B'), true);
  assert.equal(termIn('setup: volunteer-night.usdcGuest created', 'guest C'), false, 'not inside another word');
  assert.equal(termIn('gift extension-test.QR-001', 'QR-001'), true);
  assert.equal(termIn('ticket QR-0012', 'QR-001'), false);
});
