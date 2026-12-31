import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrKey } from '@stellar/stellar-sdk';
import { COLLECTION, ISSUED_HASH, deployment, mintRow, pendingRow, prisma, rows, startPilot, wallet } from './pilot-fixture.js';
import { TESTNET_PASSPHRASE, nftConfig } from '../config.js';
import type { GuestWithEvent } from '../guest-auth.js';
import { currentView, deviceView, nftView, viewFor, type NftRow } from '../view.js';

vi.mock('../db.js', async () => ({ nftDb: (await import('./pilot-fixture.js')).nftDb }));

const PAUSED = 'Saving is paused. Nothing is being sent right now. Your stub and souvenir are safe in NovaPass.';
const RESET =
  'This test network was reset, so the NFT is no longer there. Nothing new will be issued. Your stub and souvenir are safe in NovaPass.';
const UNAVAILABLE = 'Save as NFT is not available right now. Your stub and souvenir are safe in NovaPass.';
const SIMULATED_UNAVAILABLE =
  'The simulated save as NFT is not available right now. No blockchain is used. Your stub and souvenir are safe in NovaPass.';

const fetched = vi.fn(async () => {
  throw new Error('the ledger was asked');
});

beforeEach(() => {
  startPilot();
  vi.stubGlobal('fetch', fetched);
  fetched.mockClear();
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => vi.unstubAllEnvs());

const guest = async (): Promise<GuestWithEvent> => (await prisma.ticketGuest.findUnique({ where: { id: 'guest-1' } })) as GuestWithEvent;
const shown = (row: NftRow, paused = false) => nftView({ config: nftConfig(), row, paused });

const local = deployment({ ledger: 'local', networkPassphrase: 'Standalone Network ; February 2017' });
const testnet = deployment({ ledger: 'testnet' });

/** The settings of the two ledgers that are not the stand-in. No test here asks either of them anything. */
const realSettings: Record<'local' | 'testnet', Record<string, string>> = {
  local: {
    PASS_NFT_RPC_URL: 'http://127.0.0.1:9',
    PASS_NFT_NETWORK_PASSPHRASE: 'Standalone Network ; February 2017',
  },
  testnet: {
    PASS_NFT_RPC_URL: 'https://rpc.example.test',
    PASS_NFT_NETWORK_PASSPHRASE: TESTNET_PASSPHRASE,
    PASS_NFT_TESTNET_APPROVAL: 'approval-reference',
  },
};
function startOnRealLedger(kind: 'local' | 'testnet') {
  const collection = StrKey.encodeContract(Buffer.alloc(32, 7));
  const settings = { ...realSettings[kind], PASS_NFT_LEDGER: kind, PASS_NFT_COLLECTION: collection };
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  expect(nftConfig()).toMatchObject({ on: true, ledger: kind });
}

describe('what a guest reads about a request', () => {
  it('words a simulation as a simulation, never as issued', () => {
    const saved = shown(mintRow());
    expect(saved).toMatchObject({ state: 'saved', ledger: 'simulated', simulated: true, ledgerLabel: 'Simulation (no blockchain)' });
    expect(saved.message).toBe('Simulation: edition #7 is recorded for the wallet you chose. No blockchain was used.');
    const moved = shown(mintRow({ status: 'MOVED' }));
    expect(moved.message).toBe(
      'Simulation: edition #7 was recorded for the wallet you chose and has since been moved. No blockchain was used.'
    );
    for (const { message } of [saved, moved]) expect(message).not.toMatch(/issued|public/i);
  });

  it('takes the wording from the deployment of the request, not from the current setting', () => {
    expect(nftConfig()).toMatchObject({ on: true, ledger: 'simulated' });
    for (const [real, label] of [[local, 'Local test network (not public)'], [testnet, 'Stellar Testnet']] as const) {
      const saved = shown(mintRow({ ledger: real.ledger, realm: 'real', deployment: real }));
      expect(saved).toMatchObject({ simulated: false, ledgerLabel: label });
      expect(saved.message).toBe('Edition #7 was issued to your wallet and was there when we checked.');
      expect(shown(mintRow({ status: 'MOVED', deployment: real })).message).toBe(
        'Edition #7 was issued to the wallet you chose. When we checked, it had already been moved.'
      );
    }
  });

  it('gives a stored kind that is not one of the three no label, and never calls it a simulation', () => {
    for (const kind of ['__proto__', 'constructor', 'Testnet', ' simulated', '']) {
      const odd = shown(mintRow({ deployment: { ...local, ledger: kind } }));
      expect(odd).toMatchObject({ ledger: null, simulated: false, ledgerLabel: '' });
    }
  });

  it('tells an out-of-step deployment and a lost one apart', () => {
    const outOfStep = shown(mintRow({ status: 'SUSPENDED', failure: 'out_of_step', deployment: deployment({ state: 'OUT_OF_STEP' }) }));
    expect(outOfStep.state).toBe('suspended');
    expect(outOfStep.message).toBe(
      'Saving is paused because our records and the ledger do not agree. Nothing more will be sent until someone has checked. Your stub and souvenir are safe in NovaPass.'
    );
    const lost = deployment({ state: 'LOST' });
    expect(shown(mintRow({ status: 'SUSPENDED', failure: 'deployment_lost', deployment: lost })).message).toBe(RESET);
    // Found out of step first and lost later: the row keeps its first failure.
    expect(shown(mintRow({ status: 'SUSPENDED', failure: 'out_of_step', deployment: lost })).message).toBe(RESET);
    for (const status of ['SAVED', 'MOVED'] as const) {
      expect(shown(mintRow({ status, deployment: lost }))).toMatchObject({ state: 'lost', message: RESET });
    }
  });

  it('does not say that records disagree when only the settings moved on to another collection', () => {
    const left = mintRow({ status: 'SUSPENDED', failure: 'deployment_not_configured' });
    expect(shown(left)).toMatchObject({ state: 'suspended', message: PAUSED });
    // A reset network is still the stronger statement.
    expect(shown({ ...left, deployment: deployment({ state: 'LOST' }) }).message).toBe(RESET);
  });

  it('calls a blocked request paused, never failed, and promises no time', () => {
    for (const failure of ['fee_over_ceiling', 'issued_without_proof', 'stored_tx_mismatch']) {
      const blocked = shown(mintRow({ status: 'BLOCKED', failure }));
      expect(blocked).toMatchObject({ state: 'blocked', message: PAUSED });
      expect(blocked).not.toHaveProperty('paused');
    }
  });

  it('gives every failure the same answer, a refused check-in included', () => {
    const failed = shown(mintRow({ status: 'FAILED', failure: 'three_attempts' }));
    expect(failed.message).toBe('We could not save it as an NFT. Your stub and souvenir are safe in NovaPass.');
    expect(shown(mintRow({ status: 'FAILED', failure: 'one_attempt' }))).toEqual(failed);
    expect(shown(mintRow({ status: 'FAILED', failure: 'admission_denied' }))).toEqual(failed);
  });
});

describe('an unfinished request', () => {
  it('says that saving goes on while the server may sign', async () => {
    rows.mint = pendingRow();
    const view = await currentView(await guest());
    expect(view.message).toBe('Saving your keepsake. This can take a minute. You can close this and come back.');
    expect(view).not.toHaveProperty('paused');
  });

  it('says that it is paused when nothing can be signed, with the same answer for every cause', async () => {
    const causes: Record<string, () => void> = {
      'the check-in is disputed': () => (rows.dispute = 'HOLD'),
      'the check-in was refused': () => (rows.dispute = 'DENY'),
      'the pilot was switched off': () => (rows.pilot = false),
      'a key cannot be used': () => vi.stubEnv('PASS_NFT_CHALLENGE_SECRET', 'unused'),
    };
    const answers = [];
    for (const [cause, arrange] of Object.entries(causes)) {
      startPilot();
      rows.mint = pendingRow();
      arrange();
      const view = await currentView(await guest());
      expect(view, cause).toMatchObject({ state: 'pending', paused: true, message: PAUSED });
      answers.push(view);
    }
    for (const answer of answers) expect(answer).toEqual(answers[0]);
  });
});

describe('when there is no request and none can be made', () => {
  const reasons = ['not_enabled', 'misconfigured', 'not_admitted', 'under_review', 'ledger_unavailable', 'deployment_lost'] as const;
  const refused = (refusal: (typeof reasons)[number] | 'other_design') => nftView({ config: nftConfig(), row: null, refusal });

  it('says in the same sentence that it is a simulation, whatever the reason', () => {
    for (const reason of reasons) {
      expect(refused(reason), reason).toMatchObject({ available: false, simulated: true, message: SIMULATED_UNAVAILABLE });
    }
    expect(refused('other_design').message).toBe(
      'The simulated save as NFT is available for the Midnight Vinyl design only. No blockchain is used.'
    );
  });

  it.each(['local', 'testnet'] as const)('does not speak of a simulation on a real ledger: %s', (kind) => {
    startOnRealLedger(kind);
    for (const reason of reasons) {
      expect(refused(reason), reason).toMatchObject({ available: false, simulated: false, message: UNAVAILABLE });
    }
    expect(refused('other_design').message).toBe('Save as NFT is available for the Midnight Vinyl design only.');
  });
});

describe('a disputed check-in without a request', () => {
  it('reads exactly like a guest for whom the pilot is not switched on', async () => {
    rows.dispute = 'HOLD';
    const disputed = await viewFor(await guest(), { live: true });
    rows.dispute = null;
    rows.pilot = false;
    expect(disputed).toEqual(await viewFor(await guest(), { live: true }));
    expect(disputed).toMatchObject({ available: false, state: 'none', reason: 'not_enabled' });
    expect(JSON.stringify(disputed)).not.toMatch(/review|dispute/i);
  });
});

describe('without the own live session of the guest', () => {
  /** The fixed sentences: each page and each reader of the answer relies on these words. */
  const REAL = {
    pending: 'A save as NFT is in progress for this keepsake. Sign in again to see it.',
    paused: 'A save as NFT is paused for this keepsake. Sign in again to see it.',
    saved: 'This keepsake was saved as an NFT. Sign in again to see the details.',
    unfinished:
      'Saving this keepsake as an NFT did not finish. Your stub and souvenir are safe in NovaPass. Sign in again to see more.',
  };
  const SIMULATED = {
    pending: 'A simulated save is in progress for this keepsake. No blockchain is used. Sign in again to see it.',
    paused: 'A simulated save is paused for this keepsake. No blockchain is used. Sign in again to see it.',
    saved: 'A simulated save is on record for this keepsake. No blockchain was used. Sign in again to see the details.',
    unfinished:
      'A simulated save of this keepsake did not finish. Your stub and souvenir are safe in NovaPass. Sign in again to see more.',
  };
  const reserved = { txXdr: 'unsigned-bytes', txHash: ISSUED_HASH, txMaxTime: new Date('2026-12-27T20:01:30.000Z') };
  const lost = deployment({ state: 'LOST' });
  const cases: Array<[string, NftRow, string, keyof typeof REAL]> = [
    ['requested', pendingRow(), 'pending', 'pending'],
    ['submitted', pendingRow({ status: 'SUBMITTED', attempts: 1, ...reserved }), 'pending', 'pending'],
    ['saved', mintRow(), 'saved', 'saved'],
    // That it was moved is not said, in the state either.
    ['moved', mintRow({ status: 'MOVED' }), 'saved', 'saved'],
    ['failed', mintRow({ status: 'FAILED', failure: 'admission_denied' }), 'failed', 'unfinished'],
    ['blocked', mintRow({ status: 'BLOCKED', failure: 'issued_without_proof' }), 'blocked', 'unfinished'],
    ['suspended', mintRow({ status: 'SUSPENDED', failure: 'out_of_step' }), 'suspended', 'unfinished'],
    ['saved, then lost', mintRow({ deployment: lost }), 'lost', 'unfinished'],
  ];

  function reduced(view: object) {
    expect(Object.keys(view).sort()).toEqual(['message', 'state']);
    const text = JSON.stringify(view);
    // Not even the shortened form: no six characters in a row of the wallet's address.
    for (let i = 0; i + 6 <= 56; i += 1) expect(text).not.toContain(wallet.publicKey().slice(i, i + 6));
    expect(text).not.toMatch(/G[A-Z2-7]{55}/);
    expect(text).not.toMatch(/[0-9a-f]{64}/i);
    expect(text).not.toMatch(/#\d/);
    expect(text).not.toContain(COLLECTION);
    expect(text).not.toContain('novapass.invalid');
    expect(text).not.toMatch(/reason|admission|denied|review|out_of_step/i);
  }

  it.each(cases)('says the state and one sentence, and nothing else: %s', async (_name, row, state, sentence) => {
    rows.mint = row;
    const view = await viewFor(await guest(), { live: false });
    expect(view).toEqual({ state, message: SIMULATED[sentence] });
    reduced(view);
    // It is read only: nothing is moved forward, noted or asked.
    expect(rows.writes).toEqual([]);
    expect(fetched).not.toHaveBeenCalled();
  });

  it('takes the sentence from the stored deployment of the request, not from the current setting', () => {
    expect(nftConfig()).toMatchObject({ on: true, ledger: 'simulated' });
    for (const real of [local, testnet]) {
      for (const [name, row, state, sentence] of cases) {
        const stored = { ...row, deployment: { ...real, state: row.deployment.state } };
        const view = deviceView(nftConfig(), { row: stored, paused: false });
        expect(view, name).toEqual({ state, message: REAL[sentence] });
        reduced(view);
      }
      const paused = deviceView(nftConfig(), { row: pendingRow({ deployment: real }), paused: true });
      expect(paused).toEqual({ state: 'pending', message: REAL.paused });
    }
  });

  it('says that a request is paused, without the cause', async () => {
    const answers = [];
    for (const arrange of [() => (rows.dispute = 'HOLD'), () => (rows.pilot = false)]) {
      startPilot();
      rows.mint = pendingRow();
      arrange();
      const view = await viewFor(await guest(), { live: false });
      expect(view).toEqual({ state: 'pending', message: SIMULATED.paused });
      reduced(view);
      answers.push(view);
    }
    expect(answers[0]).toEqual(answers[1]);
  });

  /** The answer when there is no request: the state, this sentence and nothing else, read without a write or a call. */
  async function saysOnly(message: string, reason?: string) {
    const view = await viewFor(await guest(), { live: false });
    expect(view, reason).toEqual({ state: 'none', message });
    reduced(view);
    expect(rows.writes).toEqual([]);
    expect(fetched).not.toHaveBeenCalled();
  }

  it('says the same simulated sentence when there is no request, whatever the reason', async () => {
    const reasons: Record<string, () => void> = {
      'nothing asked yet': () => undefined,
      'not the pilot guest': () => (rows.pilot = false),
      'a disputed check-in': () => (rows.dispute = 'HOLD'),
      'a key cannot be used': () => vi.stubEnv('PASS_NFT_CHALLENGE_SECRET', 'unused'),
    };
    for (const [reason, arrange] of Object.entries(reasons)) {
      startPilot();
      arrange();
      await saysOnly(SIMULATED_UNAVAILABLE, reason);
    }
  });

  it.each(['local', 'testnet'] as const)('does not speak of a simulation when there is no request on a real ledger: %s', async (kind) => {
    startOnRealLedger(kind);
    await saysOnly(UNAVAILABLE);
  });

  it('does not guess at a simulation when the settings name no usable ledger', async () => {
    vi.stubEnv('PASS_NFT_ISSUER', 'unused');
    expect(nftConfig()).toEqual({ on: false, reason: 'misconfigured' });
    await saysOnly(UNAVAILABLE);
  });

  it('while the own live session reads everything about the request', async () => {
    rows.mint = mintRow();
    expect(await viewFor(await guest(), { live: true })).toMatchObject({
      state: 'saved',
      destination: wallet.publicKey(),
      collection: COLLECTION,
      txHash: ISSUED_HASH,
      editionNumber: 7,
      tokenUri: 'https://novapass.invalid/after-hours/7',
    });
  });
});
