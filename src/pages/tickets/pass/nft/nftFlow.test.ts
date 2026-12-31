import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  nftCall,
  nftRefusal,
  nothingDone,
  type NftCall,
  type NftRefusal,
  type NftState,
  type NftView,
} from '@/api/ticketNft';
import { mockApi } from '@/test/apiMocks';
import {
  asksAgain,
  CONFLICT,
  initialFlow,
  isPending,
  ledgerBanner,
  nftFlow,
  NOTHING_SAVED,
  shortWallet,
  statusLine,
  STILL_SAVING,
  timeoutLine,
  UNAVAILABLE,
  UNSURE,
  type ChosenWallet,
  type NftEvent,
  type NftFlow,
  type NftStep,
} from './nftFlow';

const ADDRESS = 'G' + 'A'.repeat(49) + 'UVWXYZ';
const OTHER = 'G' + 'B'.repeat(49) + 'QRSTUV';
const CHOSEN: ChosenWallet = { address: ADDRESS, type: 'dev-wallet', test: true };
const ANOTHER: ChosenWallet = { address: OTHER, type: 'freighter', test: false };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** What the page learns from a refused call, through the real call and the real helper. */
function refusedCall(action: NftCall['action'], status: number, body: object): Promise<NftRefusal> {
  mockApi({ 'POST /api/tickets/guest/wallet/nft': { status, body } });
  const edition = 'edition-1';
  const calls: Record<NftCall['action'], NftCall> = {
    status: { action: 'status', edition },
    challenge: { action: 'challenge', edition, destination: ADDRESS },
    request: {
      action: 'request',
      edition,
      destination: ADDRESS,
      consent: 'v2',
      signedXdr: 'signed',
    },
  };
  return nftCall(calls[action]).then(() => {
    throw new Error('The call was not refused.');
  }, nftRefusal);
}

function view(over: Partial<NftView> = {}): NftView {
  return {
    available: true,
    ledger: 'simulated',
    simulated: true,
    ledgerLabel: 'Simulation (no blockchain)',
    state: 'none',
    consentVersion: 'v2',
    consentText: ['Saving is optional.'],
    message: 'You can save this keepsake as an NFT. It is optional.',
    ...over,
  };
}
const existing = (state: NftState, over: Partial<NftView> = {}) =>
  view({
    state,
    available: false,
    destination: ADDRESS,
    editionNumber: 1,
    message: 'about ' + state,
    ...over,
  });

const play = (events: NftEvent[], from: NftFlow = initialFlow) => events.reduce(nftFlow, from);

const toConsent: NftEvent[] = [{ type: 'view', nft: view() }];
const toWallet: NftEvent[] = [...toConsent, { type: 'agree', agreed: true }, { type: 'start' }];
const toConfirm: NftEvent[] = [...toWallet, { type: 'walletChosen', wallet: CHOSEN }];
const toChallenge: NftEvent[] = [...toConfirm, { type: 'confirmed' }];
const toSign: NftEvent[] = [...toChallenge, { type: 'challenged' }];
const toRequest: NftEvent[] = [...toSign, { type: 'signed' }];
const toPending: NftEvent[] = [...toRequest, { type: 'view', nft: existing('pending') }];

describe('nftFlow: saving a keepsake', () => {
  it('goes from the first status to saved, one step at a time', () => {
    expect(play([]).step).toBe('loading');
    expect(play(toConsent)).toMatchObject({ step: 'consent', agreed: false, notice: '' });
    expect(play(toWallet)).toMatchObject({ step: 'wallet', wallet: null });
    const chosen = { wallet: CHOSEN };
    expect(play(toConfirm)).toMatchObject({ step: 'confirm', ...chosen });
    expect(play(toChallenge)).toMatchObject({ step: 'challenge', ...chosen });
    expect(play(toSign).step).toBe('sign');
    expect(play(toRequest).step).toBe('request');
    const pending = play(toPending);
    expect(pending.step).toBe('result');
    expect(isPending(pending)).toBe(true);
    expect(pending.wallet).toEqual(CHOSEN);
    const saved = play([{ type: 'view', nft: existing('saved') }], pending);
    expect(isPending(saved)).toBe(false);
    expect(statusLine(saved)).toBe('about saved');
  });

  it('needs the consent before a wallet is asked for', () => {
    expect(play([...toConsent, { type: 'start' }]).step).toBe('consent');
    const withdrawn = play([
      ...toConsent,
      { type: 'agree', agreed: true },
      { type: 'agree', agreed: false },
      { type: 'start' },
    ]);
    expect(withdrawn.step).toBe('consent');
  });

  it('shows the chosen address and goes no further before it is confirmed', () => {
    const chosen = play(toConfirm);
    expect(statusLine(chosen)).toBe('This keepsake will be sent to GAAAAA…UVWXYZ');
    for (const event of [{ type: 'challenged' }, { type: 'signed' }] as NftEvent[])
      expect(nftFlow(chosen, event)).toBe(chosen);
    // And there is nothing to confirm before a wallet is chosen.
    const choosing = play(toWallet);
    expect(nftFlow(choosing, { type: 'confirmed' })).toBe(choosing);
  });

  it('asks for the consent and the wallet again after "Use another wallet"', () => {
    const back = play([...toConfirm, { type: 'abandoned' }]);
    expect(back).toMatchObject({ step: 'consent', agreed: false, wallet: null });
    expect(back.notice).toBe(NOTHING_SAVED);
    const other = play(
      [
        { type: 'agree', agreed: true },
        { type: 'start' },
        { type: 'walletChosen', wallet: ANOTHER },
      ],
      back
    );
    expect(other).toMatchObject({ step: 'confirm', wallet: ANOTHER });
  });

  it('never says saved unless the server does', () => {
    const steps = [
      [],
      toConsent,
      toWallet,
      toConfirm,
      toChallenge,
      toSign,
      toRequest,
      toPending,
    ];
    for (const events of steps) {
      const flow = play(events);
      expect(flow.nft?.state).not.toBe('saved');
      expect(statusLine(flow)).not.toMatch(/\bsaved\b|issued/i);
    }
    // Neither a signature nor the end of the polling is an outcome.
    const timedOut = play([...toPending, { type: 'timeout' }]);
    expect(timedOut).toMatchObject({ step: 'result', timedOut: true, nft: { state: 'pending' } });
  });
});

describe('nftFlow: the line while the wallet has its turn', () => {
  const toOwnChallenge: NftEvent[] = [
    ...toWallet,
    { type: 'walletChosen', wallet: ANOTHER },
    { type: 'confirmed' },
  ];

  it.each<[NftStep, NftEvent[], string]>([
    ['wallet', toWallet, 'Waiting for your wallet…'],
    ['challenge', toOwnChallenge, 'Preparing the request for your wallet…'],
    [
      'sign',
      [...toOwnChallenge, { type: 'challenged' }],
      'Waiting for you to answer in your wallet…',
    ],
  ])("speaks of the guest's own wallet in the step %s", (step, events, line) => {
    vi.stubEnv('VITE_DEV_WALLET', 'false');
    const flow = play(events);
    expect(flow.step).toBe(step);
    expect(statusLine(flow)).toBe(line);
  });

  // The test wallet signs a keepsake at once, whatever its simulated prompt is set to.
  // While it is chosen nothing is signed yet: that step says "Opening", the two after it "Signing".
  it.each<[NftStep, string, NftEvent[], string]>([
    ['wallet', 'false', toWallet, "Opening this copy's test wallet…"],
    ['wallet', 'true', toWallet, "Opening this copy's test wallet…"],
    ['challenge', 'false', toChallenge, "Signing with this copy's test wallet…"],
    ['challenge', 'true', toChallenge, "Signing with this copy's test wallet…"],
    ['sign', 'false', toSign, "Signing with this copy's test wallet…"],
    ['sign', 'true', toSign, "Signing with this copy's test wallet…"],
  ])('asks nobody to answer in the test wallet in the step %s (its prompt: %s)', (step, prompt, events, line) => {
    vi.stubEnv('VITE_DEV_WALLET', 'true');
    vi.stubEnv('VITE_DEV_WALLET_PROMPT', prompt);
    const flow = play(events);
    expect(flow.step).toBe(step);
    expect(statusLine(flow)).toBe(line);
  });
});

describe('nftFlow: leaving a wallet step', () => {
  it.each<[string, NftEvent[]]>([
    ['wallet', toWallet],
    ['confirm', toConfirm],
    ['challenge', toChallenge],
    ['sign', toSign],
  ])('returns from "%s" to a clean consent', (step, events) => {
    const before = play(events);
    expect(before.step).toBe(step);
    expect(play([{ type: 'abandoned' }], before)).toEqual({
      ...initialFlow,
      step: 'consent',
      nft: view(),
      notice: NOTHING_SAVED,
    });
    expect(play([{ type: 'abandoned', reason: 'Why.' }], before).notice).toBe(
      'Why. ' + NOTHING_SAVED
    );
  });

  it('cannot be cancelled once the request is on its way', () => {
    const sent = play(toRequest);
    expect(play([{ type: 'abandoned' }], sent)).toBe(sent);
  });

  it('ignores answers that arrive after the guest cancelled', () => {
    const cancelled = play([...toChallenge, { type: 'abandoned' }]);
    const late: NftEvent[] = [
      { type: 'walletChosen', wallet: CHOSEN },
      { type: 'confirmed' },
      { type: 'challenged' },
      { type: 'signed' },
      { type: 'refused', message: 'late' },
      { type: 'view', nft: existing('pending') },
      { type: 'loadFailed', message: 'late' },
      { type: 'unsure' },
      { type: 'timeout' },
    ];
    for (const event of late) expect(nftFlow(cancelled, event)).toBe(cancelled);
  });
});

describe('nftFlow: refusals', () => {
  it.each(['challenge_expired', 'wrong_signer', 'destination_unsupported', 'validation_failed'])(
    'asks for the consent again after %s',
    (code) => {
      const flow = play([...toRequest, { type: 'refused', code, message: 'Because.' }]);
      expect(flow).toMatchObject({ step: 'consent', agreed: false, wallet: null });
      expect(flow.notice).toBe('Because. ' + NOTHING_SAVED);
    }
  );

  it.each<['challenge' | 'request', NftEvent[]]>([
    ['challenge', toChallenge],
    ['request', toRequest],
  ])('names only the other wallet when the %s meets its request', async (action, events) => {
    const message = 'This keepsake already has a request for another wallet. It cannot be changed.';
    const refusal = await refusedCall(action, 409, {
      error: 'destination_conflict',
      message,
      conflict: { wallet: 'GBBBBB…QRSTUV' },
    });
    const flow = play([...events, { type: 'refused', ...refusal }]);
    expect(flow).toEqual({
      ...initialFlow,
      step: 'conflict',
      nft: view(), // still the guest's own last view: no request
      otherWallet: 'GBBBBB…QRSTUV',
      notice: message,
    });
    expect(statusLine(flow)).toBe(message);
  });

  it('shows the message when this browser has no live session', () => {
    const message = 'Open this ticket from your own link to save it as an NFT.';
    const flow = play([...toChallenge, { type: 'refused', code: 'session_required', message }]);
    expect(flow.step).toBe('refused');
    expect(statusLine(flow)).toBe(message);
  });

  it('follows the view a refusal carries', () => {
    const closed = view({ available: false, reason: 'ledger_unavailable', message: 'Not now.' });
    const refused = (nft: NftView): NftEvent => ({
      type: 'refused',
      code: 'nft_unavailable',
      message: 'No.',
      nft,
    });
    expect(play([...toRequest, refused(closed)])).toMatchObject({
      step: 'unavailable',
      notice: NOTHING_SAVED,
    });
    // Another tab made the request first.
    expect(play([...toChallenge, refused(existing('pending'))])).toMatchObject({
      step: 'result',
      notice: '',
    });
  });

  it('asks the server when the answer to the request was lost', () => {
    const lost = play([...toRequest, { type: 'unsure' }]);
    expect(lost.step).toBe('loading');
    expect(lost.notice).toBe(UNSURE);
    expect(play([{ type: 'view', nft: existing('pending') }], lost).step).toBe('result');
    const none = play([{ type: 'view', nft: view() }], lost);
    expect(none).toMatchObject({ step: 'consent', notice: UNSURE });
    expect(none.notice).not.toContain(NOTHING_SAVED);
  });
});

describe('nftFlow: a request for another wallet than the one chosen here', () => {
  const lost: NftEvent[] = [...toRequest, { type: 'unsure' }];
  const ways: [string, NftEvent[]][] = [
    ['the answer to the request', toRequest],
    ['a later check', toPending],
    ['the check after a lost answer', lost],
    [
      'a second check after a lost answer',
      [...lost, { type: 'loadFailed', message: 'Offline.' }, { type: 'load' }],
    ],
    ['"Check again"', [...toPending, { type: 'timeout' }, { type: 'load' }]],
  ];

  it.each(ways)('is a conflict when it comes with %s', (_name, events) => {
    for (const state of ['pending', 'saved', 'moved'] as const) {
      const first = existing(state, { destination: OTHER, message: 'about the first wallet' });
      const flow = play([...events, { type: 'view', nft: first }]);
      const shown = { step: 'conflict', wallet: null, otherWallet: 'GBBBBB…QRSTUV' };
      expect(flow).toMatchObject(shown);
      expect(statusLine(flow)).toBe(CONFLICT);
      // Neither its sentence nor its full address is kept anywhere.
      expect(JSON.stringify(flow)).not.toContain('about the first wallet');
      expect(JSON.stringify(flow)).not.toContain(OTHER);
    }
  });

  it.each(ways)('is told apart from the own request that comes with %s', (_name, events) => {
    const flow = play([...events, { type: 'view', nft: existing('saved') }]);
    expect(flow).toMatchObject({ step: 'result', otherWallet: '', nft: { state: 'saved' } });
  });

  it('is a conflict when another refusal carries it', async () => {
    const refusal = await refusedCall('challenge', 409, {
      error: 'nft_unavailable',
      message: 'No.',
      nft: existing('saved', { destination: OTHER }),
    });
    const flow = play([...toChallenge, { type: 'refused', ...refusal }]);
    expect(flow).toMatchObject({ step: 'conflict', otherWallet: 'GBBBBB…QRSTUV' });
  });

  it('is simply shown when no wallet was chosen on this page', () => {
    const first = existing('saved', { destination: OTHER });
    expect(play([{ type: 'view', nft: first }])).toMatchObject({ step: 'result', nft: first });
  });
});

describe('nftFlow: the two-key view of a remembered device', () => {
  const states = ['pending', 'saved', 'failed', 'blocked', 'suspended', 'lost'] as const;
  const message = 'Sign in again to see it.';
  const lost: NftEvent[] = [...toRequest, { type: 'unsure' }];

  // The guest's session can end at any of these moments.
  it.each<[string, NftEvent[]]>([
    ['on opening', []],
    ['in a check of a pending request', toPending],
    ['after "Check again"', [...toPending, { type: 'timeout' }, { type: 'load' }]],
    ['after a lost answer, with a wallet chosen', lost],
  ])('is its sentence and nothing else when it comes %s', (_name, events) => {
    for (const state of states) {
      const flow = play([...events, { type: 'view', nft: { state, message } }]);
      expect(flow).toMatchObject({ step: 'result', notice: '', otherWallet: '', busy: '' });
      expect(statusLine(flow)).toBe(message);
      expect(ledgerBanner(flow.nft)).toBe('');
      // It is not waited for, so no time can run out either.
      expect(asksAgain(flow)).toBe(false);
      expect(nftFlow(flow, { type: 'timeout' })).toBe(flow);
      expect(timeoutLine(flow)).toBe('');
    }
  });

  it.each<[string, NftEvent[]]>([
    ['on opening', []],
    ['after a lost answer', lost],
  ])('asks for nothing and shows what it was sent without a request, %s', (_name, events) => {
    const simulated =
      'The simulated save as NFT is not available right now. No blockchain is used. Your stub and souvenir are safe in NovaPass.';
    for (const [sent, shown] of [
      [simulated, simulated],
      [UNAVAILABLE, UNAVAILABLE],
      ['', UNAVAILABLE], // never blank, and no guess at a simulation
    ] as const) {
      const flow = play([...events, { type: 'view', nft: { state: 'none', message: sent } }]);
      expect(flow).toMatchObject({ step: 'unavailable', notice: '' });
      expect(statusLine(flow)).toBe(shown);
      expect(ledgerBanner(flow.nft)).toBe('');
      expect(asksAgain(flow)).toBe(false);
    }
  });

  it.each<Partial<NftView>>([
    { consentText: [] },
    { consentText: undefined },
    { consentVersion: undefined },
  ])('never asks for a consent without its text and version (%j)', (over) => {
    expect(play([{ type: 'view', nft: view(over) }]).step).toBe('unavailable');
  });
});

it('has a sentence for a 429 that comes without one', async () => {
  const { message, code } = await refusedCall('status', 429, {});
  expect(nothingDone(code)).toBe(true);
  expect(message).toMatch(/wait a minute/i);
});

describe.each<[string, number, string]>([
  ['nft_busy', 503, 'Please try again in a moment.'],
  ['rate_limited', 429, 'Too many requests. Wait a minute before trying again.'],
])('nftFlow: a call the server turned away with %s', (error, status, sentence) => {
  const turnedAway = (action: NftCall['action']) =>
    refusedCall(action, status, { error, message: sentence });
  const read = async (): Promise<NftEvent> => {
    const { message, code } = await turnedAway('status');
    return { type: 'loadFailed', message, code };
  };

  it.each<['challenge' | 'request', NftEvent[]]>([
    ['challenge', toChallenge],
    ['request', toRequest],
  ])('goes back to an unchanged confirm screen after the %s', async (action, events) => {
    const flow = play([...events, { type: 'refused', ...(await turnedAway(action)) }]);
    expect(flow).toEqual({ ...play(toConfirm), notice: sentence });
    expect(flow).toMatchObject({ step: 'confirm', agreed: true, wallet: CHOSEN });
    // The same button works again, and the sentence goes away with it.
    const again = nftFlow(flow, { type: 'confirmed' });
    expect(again).toEqual(play(toChallenge));
  });

  it('changes nothing on screen when a check while pending meets it', async () => {
    const pending = play(toPending);
    expect(nftFlow(pending, await read())).toBe(pending);
    expect(asksAgain(pending)).toBe(true);
  });

  it('puts the request back on screen when "Check again" meets it', async () => {
    const pending = play(toPending);
    const flow = play([{ type: 'timeout' }, { type: 'load' }, await read()], pending);
    expect(flow).toEqual(pending);
    expect(asksAgain(flow)).toBe(true);
  });

  it.each<[string, NftEvent[]]>([
    ['the first read', []],
    ['the read after a lost answer', [...toRequest, { type: 'unsure' }]],
  ])('keeps loading and asks again when %s meets it', async (_name, events) => {
    const before = play(events);
    expect(asksAgain(before)).toBe(false);
    const flow = nftFlow(before, await read());
    expect(flow).toEqual({ ...before, busy: sentence });
    expect(statusLine(flow)).toBe(statusLine(before));
    expect(asksAgain(flow)).toBe(true);
    // The next answer counts as usual, and what the guest was told before is still there.
    const answered = nftFlow(flow, { type: 'view', nft: view() });
    expect(answered).toMatchObject({ step: 'consent', notice: before.notice, busy: '' });
    // After three minutes the page says so and offers "Check again".
    const givenUp = nftFlow(flow, { type: 'timeout' });
    expect(givenUp).toMatchObject({ step: 'error', notice: sentence, wallet: before.wallet });
    expect(asksAgain(givenUp)).toBe(false);
  });
});

describe('nftFlow: opening the sheet', () => {
  it.each<NftState>(['pending', 'saved', 'moved', 'failed', 'blocked', 'suspended', 'lost'])(
    'shows an existing request that is %s, with no consent and no wallet step',
    (state) => {
      // The server may still say that new requests are possible.
      const flow = play([{ type: 'view', nft: existing(state, { available: true }) }]);
      expect(flow.step).toBe('result');
      expect(statusLine(flow)).toBe('about ' + state);
      for (const event of [{ type: 'agree', agreed: true }, { type: 'start' }] as NftEvent[])
        expect(nftFlow(flow, event)).toBe(flow);
    }
  );

  it.each(['not_enabled', 'other_design', 'deployment_lost', 'editions_exhausted'] as const)(
    'shows the reason when nothing can be requested (%s)',
    (reason) => {
      const nft = view({ available: false, reason, message: 'Not available.' });
      const flow = play([{ type: 'view', nft }]);
      expect(flow).toMatchObject({ step: 'unavailable', notice: '' });
      expect(statusLine(flow)).toBe('Not available.');
    }
  );

  it('starts from a fresh status every time', () => {
    const again = play([...toPending, { type: 'timeout' }, { type: 'load' }]);
    expect(again).toEqual({ ...initialFlow, nft: existing('pending'), wallet: CHOSEN });
    expect(play([{ type: 'view', nft: existing('saved') }], again).nft?.state).toBe('saved');
  });

  it('offers another try when the status cannot be read', () => {
    const failed = play([{ type: 'loadFailed', message: 'Could not reach NovaGift.' }]);
    expect(failed.step).toBe('error');
    expect(statusLine(failed)).toBe('Could not reach NovaGift.');
    expect(play([{ type: 'load' }, ...toConsent], failed).step).toBe('consent');
    const ended = play([{ type: 'loadFailed', code: 'session_ended', message: 'Ended.' }]);
    expect(ended.step).toBe('refused');
  });
});

describe('nftFlow: while a request is pending', () => {
  const pending = play(toPending);

  it('keeps showing pending when one check fails', () => {
    expect(nftFlow(pending, { type: 'loadFailed', message: 'Offline.' })).toBe(pending);
    const ended: NftEvent = { type: 'loadFailed', code: 'session_ended', message: 'Ended.' };
    expect(nftFlow(pending, ended).step).toBe('refused');
  });

  it('times out only while pending', () => {
    expect(nftFlow(pending, { type: 'timeout' }).timedOut).toBe(true);
    const saved = nftFlow(pending, { type: 'view', nft: existing('saved') });
    expect(nftFlow(saved, { type: 'timeout' })).toBe(saved);
  });

  it('does not call a paused request "still saving"', () => {
    const message = 'Saving is paused. Nothing is being sent right now.';
    const paused = existing('pending', { paused: true, message });
    const later = play([{ type: 'view', nft: paused }, { type: 'timeout' }], pending);
    expect(later.timedOut).toBe(true);
    expect(statusLine(later)).toBe(message);
    expect(timeoutLine(later)).toBe('');
    expect(timeoutLine(nftFlow(pending, { type: 'timeout' }))).toBe(STILL_SAVING);
    expect(timeoutLine(pending)).toBe('');
  });
});

describe('labels', () => {
  it('keeps the simulation banner in every step once the server has answered', () => {
    const banner = 'Simulation. No blockchain transaction is made.';
    const seen = new Set<NftStep>();
    const paths: NftEvent[][] = [
      toConsent,
      toWallet,
      toConfirm,
      toChallenge,
      toSign,
      toRequest,
      toPending,
      [...toPending, { type: 'load' }],
      [...toPending, { type: 'load' }, { type: 'loadFailed', message: 'Offline.' }],
      [...toRequest, { type: 'refused', code: 'destination_conflict', message: 'No.' }],
      [...toRequest, { type: 'refused', code: 'session_required', message: 'No.' }],
      [{ type: 'view', nft: view({ available: false }) }],
    ];
    for (const events of paths) {
      const flow = play(events);
      seen.add(flow.step);
      expect(ledgerBanner(flow.nft)).toBe(banner);
    }
    expect(seen.size).toBe(12);
  });

  it('names a local network and leaves the public test network to its label', () => {
    const local = view({ simulated: false, ledger: 'local' });
    expect(ledgerBanner(local)).toBe('Local test network. Not public.');
    expect(ledgerBanner(view({ simulated: false, ledger: 'testnet' }))).toBe('');
    expect(ledgerBanner(null)).toBe('');
  });

  it('shortens an address to its first and last six characters', () => {
    expect(shortWallet(ADDRESS)).toBe('GAAAAA…UVWXYZ');
    expect(shortWallet('short')).toBe('short');
  });
});
