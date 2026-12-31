import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StrKey } from '@stellar/stellar-sdk';
import { leaksIn, probePaths, probeValues } from './request-logs.mjs';

test('probe values look like the real ones and are new every time', () => {
  const a = probeValues();
  const b = probeValues();
  assert.match(a.code, /^NG[A-HJ-NP-Z2-9]{10}$/);
  assert.match(a.token, /^[0-9a-f]{64}$/);
  assert.ok(StrKey.isValidEd25519PublicKey(a.wallet));
  assert.notEqual(a.code, b.code);
});

test('the probes are the requests a guest makes with a ticket or a Claim Pass', () => {
  const paths = probePaths({ code: 'NGCODE', token: 'tok', wallet: 'GWALLET' });
  assert.ok(paths.includes('/api/qr/NGCODE'));
  assert.ok(paths.some((p) => p.startsWith('/api/qr/payout-options?') && p.includes('address=GWALLET') && p.includes('code=NGCODE')));
  assert.ok(paths.includes('/claim-pass/tok') && paths.includes('/qr-claim?code=NGCODE'));
});

test('names the kind of value each log holds, never the value', () => {
  const logs = { gateway: 'GET /api/qr/NGSECRET1234 HTTP/1.1 404', api: 'request completed', web: 'address=GABC' };
  const leaks = leaksIn(logs, [['NGSECRET1234', 'a ticket code'], ['GABC', 'a wallet address'], ['', 'nothing']]);
  assert.deepEqual(leaks, [{ service: 'gateway', kinds: ['a ticket code'] }, { service: 'web', kinds: ['a wallet address'] }]);
  assert.ok(!JSON.stringify(leaks).includes('NGSECRET1234'));
});
