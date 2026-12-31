// @vitest-environment node
/**
 * The simulated wallet prompt of the rig's dev wallet: what it reads out of a transaction, and how it sits
 * beside the test seam. Real transactions built here; keys are generated here and never printed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Account, Asset, Keypair, LiquidityPoolAsset, LiquidityPoolFeeV18, Memo, Networks, Operation, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';
import { describeSigningRequest, devWalletPromptOn, isSignInChallenge } from './devWalletPrompt';

const owner = Keypair.random();
const distribution = Keypair.random();
const issuer = Keypair.random();
const USDC = new Asset('USDC', issuer.publicKey());
const short = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;
const WALLET = { account: owner.publicKey(), simulated: true };
const NOW = Date.parse('2026-12-23T12:00:00.000Z');

type Build = { source?: string; fee?: string; memo?: Memo; maxTime?: number | null; sequence?: string };
function build(operations: ReturnType<typeof Operation.payment>[], { source = owner.publicKey(), fee = '100', memo, maxTime = NOW / 1000 + 30, sequence = '41' }: Build = {}) {
  const builder = new TransactionBuilder(new Account(source, sequence), { fee, networkPassphrase: Networks.TESTNET, ...(memo ? { memo } : {}) });
  for (const op of operations) builder.addOperation(op);
  if (maxTime === null) builder.setTimeout(0);
  else builder.setTimebounds(0, maxTime);
  return builder.build().toXDR();
}
const conversion = (over: Partial<Parameters<typeof Operation.pathPaymentStrictReceive>[0]> = {}, tx: Build = {}) =>
  build([Operation.pathPaymentStrictReceive({ sendAsset: USDC, sendMax: '1.206', destination: owner.publicKey(), destAsset: Asset.native(), destAmount: '6', path: [], ...over })], tx);
const payment = (over: Partial<Parameters<typeof Operation.payment>[0]> = {}, tx: Build = {}) =>
  build([Operation.payment({ destination: distribution.publicKey(), asset: Asset.native(), amount: '6', ...over })], { memo: Memo.text('NG-ABCDEFGHIJ'), ...tx });
const read = (xdr: string, wallet = WALLET) => describeSigningRequest(xdr, Networks.TESTNET, wallet, NOW);

describe('what the simulated wallet reads out of the transaction it is asked to sign', () => {
  it('the conversion: at most this much USDC into exactly this much XLM, into the same account, issuer shortened, no memo', () => {
    const view = read(conversion());
    expect(view.kind).toBe('conversion');
    expect(view.summary).toBe('Convert at most 1.2060000 USDC into exactly 6 XLM, into this same account.');
    expect(view.notes).toContain(`USDC issued by ${short(issuer.publicKey())}.`);
    expect(view.memo).toBeNull();
    expect(view.signingAccount).toBe(owner.publicKey());
    expect(view.feeAtomic).toBe('100');
    expect(view.validUntilMs).toBe(NOW + 30_000);
    expect(view.warnings).toEqual([]);
  });

  it('the amounts are the transaction\'s own, to the stroop', () => {
    const view = read(conversion({ sendMax: '0.0000007', destAmount: '1234.5670001' }));
    expect(view.summary).toBe('Convert at most 0.0000007 USDC into exactly 1234.5670001 XLM, into this same account.');
  });

  it('the payment: this much XLM to this account, with the memo', () => {
    const view = read(payment());
    expect(view.kind).toBe('payment');
    expect(view.summary).toBe(`Pay 6 XLM to ${short(distribution.publicKey())}.`);
    expect(view.destination).toBe(distribution.publicKey());
    expect(view.memo).toBe('NG-ABCDEFGHIJ');
    expect(view.memoType).toBe('text');
    expect(view.warnings).toEqual([]);
  });

  it('a payment without a memo says so, and a payment in another asset names the asset and its issuer', () => {
    const plain = read(payment({}, { memo: Memo.none() }));
    expect(plain.memo).toBeNull();
    const usdc = read(payment({ asset: USDC, amount: '2.5' }));
    expect(usdc.summary).toBe(`Pay 2.5000000 USDC to ${short(distribution.publicKey())}.`);
    expect(usdc.notes).toContain(`USDC issued by ${short(issuer.publicKey())}.`);
  });

  it('the network is named, and the local simulation is said to be one', () => {
    expect(read(conversion()).network).toEqual({ name: 'Local simulation', simulated: true, passphrase: Networks.TESTNET });
    expect(read(conversion(), { ...WALLET, simulated: false }).network).toEqual({ name: 'Stellar Testnet', simulated: false, passphrase: Networks.TESTNET });
    const unknown = describeSigningRequest(conversion(), 'Some Other Network', { ...WALLET, simulated: false }, NOW);
    // Parsed under another passphrase the same bytes are still shown; the wallet says it does not know the network.
    expect(unknown.network.name).toBe('A network this wallet does not know');
    expect(unknown.warnings.join(' ')).toMatch(/network this wallet does not know/);
  });

  it('any other transaction is never approved blind: its operations are named and it carries a plain warning', () => {
    const view = read(
      build([
        Operation.payment({ destination: distribution.publicKey(), asset: Asset.native(), amount: '1' }),
        Operation.setOptions({ signer: { ed25519PublicKey: distribution.publicKey(), weight: 1 } }) as never,
      ]),
    );
    expect(view.kind).toBe('other');
    expect(view.summary).toBe('This transaction has 2 operations that this simulated wallet does not put into plain words.');
    expect(view.operations).toEqual(['payment', 'change account settings or signers (setOptions)']);
    expect(view.warnings[0]).toBe('Approving signs all of it, exactly as built. Decline unless you know what every operation does.');
  });

  const GENERAL_WARNING = 'Approving signs all of it, exactly as built. Decline unless you know what every operation does.';
  const line = (over: Partial<Parameters<typeof Operation.changeTrust>[0]> = {}) => Operation.changeTrust({ asset: USDC, ...over }) as never;

  it('one line for an asset: which asset, whose, and the reserve, without the warning for what it cannot put into words', () => {
    const view = read(build([line()]));
    expect(view.summary).toBe(`Let this account hold USDC issued by ${short(issuer.publicKey())}; Stellar keeps 0.5 XLM of its balance locked as a reserve for that.`);
    expect(view.warnings).toEqual([]);
    expect(view.notes).toEqual([]);
    expect(view.operations).toEqual(['add, change or remove an asset line (changeTrust)']);
    // A line that may hold only so much says how much.
    expect(read(build([line({ limit: '25' })])).notes).toEqual(['It may hold at most 25.0000000 USDC.']);
    // What is unusual about it is still said.
    expect(read(build([line()], { maxTime: null })).warnings).toEqual(['It has no time limit: once signed it could be sent at any later time.']);
  });

  it.each<[string, () => string]>([
    ['removes a line', () => build([line({ limit: '0' })])],
    ['opens two lines', () => build([line(), line({ asset: new Asset('EURC', issuer.publicKey()) })])],
    ['opens a line and pays', () => build([line(), Operation.payment({ destination: distribution.publicKey(), asset: Asset.native(), amount: '1' })])],
    ['opens a line of another account', () => build([line({ source: distribution.publicKey() })])],
    ['opens a line for shares of a liquidity pool', () => build([line({ asset: new LiquidityPoolAsset(Asset.native(), USDC, LiquidityPoolFeeV18) })])],
    [
      'wraps a line in a fee bump',
      () => {
        const inner = TransactionBuilder.fromXDR(build([line()]), Networks.TESTNET) as Transaction;
        inner.sign(owner);
        return TransactionBuilder.buildFeeBumpTransaction(owner, '200', inner, Networks.TESTNET).toXDR();
      },
    ],
  ])('a transaction that %s keeps the warning', (_what, xdr) => {
    const view = read(xdr());
    expect(view.summary).toMatch(/that this simulated wallet does not put into plain words\.$/);
    expect(view.warnings).toContain(GENERAL_WARNING);
  });

  it('a conversion that is not into the same account, or a payment sent as another account, is "other", not a tidy sentence', () => {
    expect(read(conversion({ destination: distribution.publicKey() })).kind).toBe('other');
    expect(read(payment({ source: distribution.publicKey() })).kind).toBe('other');
    expect(read(conversion({ destAsset: USDC, sendAsset: Asset.native() })).kind).toBe('other');
  });

  it('warns when the transaction is not this wallet\'s account\'s, has no time limit, or bids an unusual fee', () => {
    const foreign = read(conversion({ destination: distribution.publicKey() }, { source: distribution.publicKey() }));
    expect(foreign.warnings.join(' ')).toContain(`This transaction is from ${short(distribution.publicKey())}, not from this wallet's account`);
    const open = read(payment({}, { maxTime: null }));
    expect(open.validUntilMs).toBeNull();
    expect(open.warnings).toContain('It has no time limit: once signed it could be sent at any later time.');
    const dear = read(payment({}, { fee: '2000000' }));
    expect(dear.feeAtomic).toBe('2000000');
    expect(dear.warnings.join(' ')).toMatch(/network fee is far above the usual 0\.00001 XLM/);
  });

  it('a conversion through other assets says how many', () => {
    const view = read(conversion({ path: [new Asset('EURC', issuer.publicKey())] }));
    expect(view.kind).toBe('conversion');
    expect(view.notes.join(' ')).toMatch(/through 1 other asset/);
  });

  it('nothing shown comes from anywhere but the transaction: a different transaction reads differently in every field', () => {
    const other = Keypair.random();
    const a = read(payment());
    const b = describeSigningRequest(payment({ destination: other.publicKey(), amount: '7.5' }, { memo: Memo.text('NG-OTHER'), fee: '200', maxTime: NOW / 1000 + 90 }), Networks.TESTNET, WALLET, NOW);
    expect(b.summary).toBe(`Pay 7.5 XLM to ${short(other.publicKey())}.`);
    expect([b.destination, b.memo, b.feeAtomic, b.validUntilMs]).toEqual([other.publicKey(), 'NG-OTHER', '200', NOW + 90_000]);
    expect(a.summary).not.toBe(b.summary);
  });

  it('a sign-in challenge is recognised strictly: nothing but data entries, the first named "<domain> auth", with a time limit', () => {
    const server = Keypair.random();
    const challenge = ({ sequence = '0', extra = false, name = 'localhost auth', timeout = 300 } = {}) => {
      const builder = new TransactionBuilder(new Account(server.publicKey(), sequence), { fee: '100', networkPassphrase: Networks.TESTNET })
        .addOperation(Operation.manageData({ name, value: 'x'.repeat(48), source: owner.publicKey() }))
        .addOperation(Operation.manageData({ name: 'web_auth_domain', value: 'localhost', source: server.publicKey() }));
      if (extra) builder.addOperation(Operation.payment({ destination: distribution.publicKey(), asset: Asset.native(), amount: '1', source: owner.publicKey() }));
      return builder.setTimeout(timeout).build().toXDR();
    };
    // The standard's sequence number 0 (account sequence -1), and the 1 this repository's server issues.
    expect(isSignInChallenge(challenge({ sequence: '-1' }), Networks.TESTNET)).toBe(true);
    expect(isSignInChallenge(challenge({ sequence: '0' }), Networks.TESTNET)).toBe(true);
    // Anything that could move money, or is not named as a sign-in, or has no time limit, is an ordinary request.
    expect(isSignInChallenge(challenge({ extra: true }), Networks.TESTNET)).toBe(false);
    expect(isSignInChallenge(challenge({ name: 'something else' }), Networks.TESTNET)).toBe(false);
    expect(isSignInChallenge(challenge({ timeout: 0 }), Networks.TESTNET)).toBe(false);
    expect(isSignInChallenge(payment(), Networks.TESTNET)).toBe(false);
    expect(isSignInChallenge('not a transaction', Networks.TESTNET)).toBe(false);
  });
});

describe('when the prompt is on', () => {
  const on = { DEV: true, VITE_DEV_WALLET: 'true', VITE_NETWORK: 'testnet', VITE_DEV_WALLET_PROMPT: 'true' };
  it('only on the dev server, with the dev wallet active, and only when the setting is exactly "true"', () => {
    expect(devWalletPromptOn(on)).toBe(true);
    for (const value of ['TRUE', '1', 'yes', ' true', '', undefined]) expect(devWalletPromptOn({ ...on, VITE_DEV_WALLET_PROMPT: value })).toBe(false);
    expect(devWalletPromptOn({ ...on, DEV: false })).toBe(false);
    expect(devWalletPromptOn({ ...on, VITE_DEV_WALLET: 'false' })).toBe(false);
    expect(devWalletPromptOn({ ...on, VITE_NETWORK: 'mainnet' })).toBe(false);
  });
});

const LS_SECRET = 'novagift_dev_wallet_secret';
const LS_NEXT = 'novagift_dev_wallet_next_signature';

function installMemoryStorage(name: 'localStorage' | 'sessionStorage') {
  const data = new Map<string, string>();
  vi.stubGlobal(name, {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
  });
}

/** The real wallet store with the real dev wallet, as the rig's page uses them. */
async function devWallet(prompt: string | undefined) {
  vi.resetModules();
  installMemoryStorage('localStorage');
  installMemoryStorage('sessionStorage');
  vi.stubEnv('VITE_DEV_WALLET', 'true');
  vi.stubEnv('VITE_NETWORK', 'testnet');
  vi.stubEnv('VITE_HORIZON_URL', 'http://127.0.0.1:8000');
  if (prompt !== undefined) vi.stubEnv('VITE_DEV_WALLET_PROMPT', prompt);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  vi.spyOn(console, 'info').mockImplementation(() => {});
  localStorage.setItem(LS_SECRET, owner.secret());
  const { useWalletStore } = await import('@/stores/useWalletStore');
  const promptModule = await import('./devWalletPrompt');
  const { signedBy } = await import('@/lib/wallet/signature');
  const { classifyWalletError } = await import('@/lib/wallet/walletProblems');
  await useWalletStore.getState().init();
  const sign = (xdr: string) => {
    const state = { settled: false as boolean, signed: false, error: null as unknown };
    const done = useWalletStore.getState().signXdr(xdr, owner.publicKey()).then(
      (signedXdr) => {
        state.settled = true;
        state.signed = signedBy(TransactionBuilder.fromXDR(signedXdr, Networks.TESTNET), owner.publicKey());
      },
      (error) => {
        state.settled = true;
        state.error = error;
      },
    );
    return { state, done };
  };
  return { sign, prompt: promptModule, classifyWalletError };
}
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('the dev wallet with the prompt on (VITE_DEV_WALLET_PROMPT=true)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('asks before it signs: nothing is signed until the request is approved, and what it asks is the transaction', async () => {
    const { sign, prompt } = await devWallet('true');
    const xdr = conversion({}, { maxTime: Math.floor(Date.now() / 1000) + 30 });
    const { state, done } = sign(xdr);
    await tick();
    expect(state.settled).toBe(false);
    const asked = prompt.pendingRequest();
    expect(asked?.view.kind).toBe('conversion');
    expect(asked?.view.summary).toBe('Convert at most 1.2060000 USDC into exactly 6 XLM, into this same account.');
    expect(asked?.view.network.name).toBe('Local simulation');
    expect(asked?.view.walletAccount).toBe(owner.publicKey());
    prompt.answerRequest(asked!.id, true);
    await done;
    expect(state).toMatchObject({ settled: true, signed: true, error: null });
    expect(prompt.pendingRequest()).toBeNull();
  });

  it('Decline answers exactly as the seam\'s "decline" does: the words a wallet uses, classified as a refusal', async () => {
    const seam = await devWallet('true');
    localStorage.setItem(LS_NEXT, 'decline');
    const viaSeam = seam.sign(payment());
    await viaSeam.done;

    const { sign, prompt, classifyWalletError } = await devWallet('true');
    const viaPrompt = sign(payment());
    await tick();
    prompt.answerRequest(prompt.pendingRequest()!.id, false);
    await viaPrompt.done;

    expect(viaPrompt.state.signed).toBe(false);
    expect((viaPrompt.state.error as Error).message).toBe((viaSeam.state.error as Error).message);
    expect(classifyWalletError(viaPrompt.state.error)?.kind).toBe('rejected');
  });

  it('a planted "decline" wins without a prompt, once; the signature after it is asked about', async () => {
    const { sign, prompt, classifyWalletError } = await devWallet('true');
    localStorage.setItem(LS_NEXT, 'decline');
    const first = sign(payment());
    await first.done;
    expect(classifyWalletError(first.state.error)?.kind).toBe('rejected');
    expect(prompt.pendingRequest()).toBeNull();
    // A time limit that is still ahead: Approve at or after the limit approves nothing (section 8, ruling 1).
    const second = sign(payment({}, { maxTime: Math.floor(Date.now() / 1000) + 30 }));
    await tick();
    expect(prompt.pendingRequest()).not.toBeNull();
    prompt.answerRequest(prompt.pendingRequest()!.id, true);
    await second.done;
    expect(second.state.signed).toBe(true);
  });

  // Until the second review this read: 'a planted "delay" signs after its time without a prompt'. With the
  // prompt on, something left in a browser's storage made the walkthrough's wallet sign unseen (the review's
  // minor finding on devWalletSeam.ts). A delay now only delays: the person is asked all the same.
  it('a planted "delay" only delays: after its time the person is still asked, and nothing is signed before they approve; a planted "lost" never signs and never prompts', async () => {
    const { sign, prompt } = await devWallet('true');
    vi.useFakeTimers();
    localStorage.setItem(LS_NEXT, 'delay:5000');
    const late = sign(payment({}, { maxTime: Math.floor(Date.now() / 1000) + 60 }));
    await vi.advanceTimersByTimeAsync(4_999);
    expect(late.state.settled).toBe(false);
    expect(prompt.pendingRequest()).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(late.state.settled, 'not signed by itself after the delay').toBe(false);
    expect(prompt.pendingRequest()?.view.kind).toBe('payment');
    prompt.answerRequest(prompt.pendingRequest()!.id, true);
    await late.done;
    expect(late.state.signed).toBe(true);
    expect(prompt.pendingRequest()).toBeNull();

    localStorage.setItem(LS_NEXT, 'lost:3000');
    const lost = sign(payment());
    await vi.advanceTimersByTimeAsync(3_000);
    await lost.done;
    expect(lost.state.signed).toBe(false);
    expect((lost.state.error as { problem?: { kind: string } }).problem?.kind).toBe('no_answer');
    expect(prompt.pendingRequest()).toBeNull();
  });

  it('two requests at once are asked one after the other, each answered for itself', async () => {
    const { sign, prompt } = await devWallet('true');
    const ahead = { maxTime: Math.floor(Date.now() / 1000) + 30 };
    const a = sign(conversion({}, ahead));
    const b = sign(payment({}, ahead));
    await tick();
    expect(prompt.pendingRequest()?.view.kind).toBe('conversion');
    prompt.answerRequest(prompt.pendingRequest()!.id, false);
    await a.done;
    expect(a.state.signed).toBe(false);
    expect(b.state.settled).toBe(false);
    expect(prompt.pendingRequest()?.view.kind).toBe('payment');
    prompt.answerRequest(prompt.pendingRequest()!.id, true);
    await b.done;
    expect(b.state.signed).toBe(true);
  });

  it('an answer for a request that is not the one on screen changes nothing', async () => {
    const { sign, prompt } = await devWallet('true');
    const a = sign(payment());
    await tick();
    const id = prompt.pendingRequest()!.id;
    prompt.answerRequest(id + 99, true);
    await tick();
    expect(a.state.settled).toBe(false);
    prompt.answerRequest(id, false);
    await a.done;
    prompt.answerRequest(id, true); // answered already: a second answer is nothing
    expect(a.state.signed).toBe(false);
  });

  it('signing in is not a payment and is not asked about: the sign-in challenge is signed as before', async () => {
    const { sign, prompt } = await devWallet('true');
    const server = Keypair.random();
    // Built as this repository's server builds it (server/src/lib/sep10.ts): the server's account, sequence 1.
    const challenge = new TransactionBuilder(new Account(server.publicKey(), '0'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.manageData({ name: 'localhost auth', value: 'x'.repeat(48), source: owner.publicKey() }))
      .setTimeout(300)
      .build()
      .toXDR();
    const answer = sign(challenge);
    await answer.done;
    expect(answer.state.signed).toBe(true);
    expect(prompt.pendingRequest()).toBeNull();
  });

  it('a transaction that only looks like a sign-in (a payment beside the data entry) is asked about', async () => {
    const { sign, prompt } = await devWallet('true');
    const server = Keypair.random();
    const disguised = new TransactionBuilder(new Account(server.publicKey(), '0'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.manageData({ name: 'localhost auth', value: 'x'.repeat(48), source: owner.publicKey() }))
      .addOperation(Operation.payment({ destination: distribution.publicKey(), asset: Asset.native(), amount: '50', source: owner.publicKey() }))
      .setTimeout(300)
      .build()
      .toXDR();
    const answer = sign(disguised);
    await tick();
    expect(answer.state.settled).toBe(false);
    const asked = prompt.pendingRequest()!;
    expect(asked.view.kind).toBe('other');
    expect(asked.view.operations).toEqual(['write a data entry on the account', 'payment']);
    expect(asked.view.warnings.length).toBeGreaterThan(0);
    prompt.answerRequest(asked.id, false);
    await answer.done;
    expect(answer.state.signed).toBe(false);
  });
});

/**
 * From the second review. On build 0b421dd every test of this
 * block fails: Approve signed whatever the clock said (the window's own once-a-second drawing was the only
 * guard), and a request outlived the account and the session it was opened for.
 */
describe('the prompt reads the clock when Approve is pressed, and follows the account and the session', () => {
  const LS_ACCOUNT = 'novagift_dev_wallet_account';
  const LS_SECOND = 'novagift_dev_wallet_secret_2';
  /** A session token as the browser's storage holds it; only its subject is read. Not a working token. */
  const sessionOf = (account: string) => `h.${Buffer.from(JSON.stringify({ sub: account })).toString('base64url')}.s`;
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('Approve pressed at the time limit, or after it, approves nothing: the request stays, marked, and only Decline answers it', async () => {
    const { sign, prompt } = await devWallet('true');
    const limit = Math.floor(Date.now() / 1000) + 30;
    const asked = sign(conversion({}, { maxTime: limit }));
    await tick();
    const id = prompt.pendingRequest()!.id;
    // The window last drew itself before the limit; the press comes at the limit. The press is what counts.
    expect(prompt.answerRequest(id, true, limit * 1000)).toBe('late');
    await tick();
    expect(asked.state.settled, 'nothing was signed').toBe(false);
    expect(prompt.pendingRequest()).toMatchObject({ id, late: true });
    expect(prompt.answerRequest(id, true, limit * 1000 + 120)).toBe('late');
    expect(asked.state.settled).toBe(false);
    expect(prompt.answerRequest(id, false)).toBe('answered');
    await asked.done;
    expect(asked.state.signed).toBe(false);
    expect(prompt.pendingRequest()).toBeNull();
  });

  it('one millisecond before the limit Approve still signs (whether that signature may be used is the page\'s decision)', async () => {
    const { sign, prompt } = await devWallet('true');
    const limit = Math.floor(Date.now() / 1000) + 30;
    const asked = sign(conversion({}, { maxTime: limit }));
    await tick();
    expect(prompt.answerRequest(prompt.pendingRequest()!.id, true, limit * 1000 - 1)).toBe('answered');
    await asked.done;
    expect(asked.state.signed).toBe(true);
  });

  it('the press reads the clock itself: with no argument, a limit that has passed on this device\'s clock is refused', async () => {
    const { sign, prompt } = await devWallet('true');
    const asked = sign(payment()); // its time limit is 12:00:30 on 23 December 2026, long past
    await tick();
    expect(prompt.answerRequest(prompt.pendingRequest()!.id, true)).toBe('late');
    expect(asked.state.settled).toBe(false);
    prompt.answerRequest(prompt.pendingRequest()!.id, false);
    await asked.done;
  });

  it('the wallet is switched to another account while the request is open: it closes by itself, unsigned, and the page hears "account changed"', async () => {
    const { sign, prompt } = await devWallet('true');
    vi.useFakeTimers();
    const asked = sign(payment({}, { maxTime: Math.floor(Date.now() / 1000) + 60 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(prompt.pendingRequest()).not.toBeNull();
    const other = Keypair.random();
    localStorage.setItem(LS_SECOND, other.secret());
    localStorage.setItem(LS_ACCOUNT, '2');
    // Nobody presses anything, and no event tells the page: the wallet looks for itself.
    await vi.advanceTimersByTimeAsync(prompt.OWNER_CHECK_MS);
    await asked.done;
    expect(prompt.pendingRequest(), 'the window is gone').toBeNull();
    expect(asked.state.signed).toBe(false);
    expect((asked.state.error as { problem?: { kind: string } }).problem?.kind).toBe('account_changed');
    expect((asked.state.error as Error).message).toContain('closed the request without signing');
  });

  it('Approve pressed in the instant after the account was switched: nothing is signed, by either account', async () => {
    const { sign, prompt } = await devWallet('true');
    const asked = sign(payment({}, { maxTime: Math.floor(Date.now() / 1000) + 60 }));
    await tick();
    const id = prompt.pendingRequest()!.id;
    localStorage.setItem(LS_SECOND, Keypair.random().secret());
    localStorage.setItem(LS_ACCOUNT, '2');
    expect(prompt.answerRequest(id, true)).toBe('closed');
    await asked.done;
    expect(asked.state.signed).toBe(false);
    expect((asked.state.error as { problem?: { kind: string } }).problem?.kind).toBe('account_changed');
  });

  it.each([
    ['ends (signed out, here or in another tab)', () => localStorage.removeItem('auth_token')],
    ['becomes another account\'s', () => localStorage.setItem('auth_token', sessionOf(Keypair.random().publicKey()))],
  ])('the Studio session %s while the request is open: it closes by itself, unsigned', async (_what, change) => {
    const { sign, prompt } = await devWallet('true');
    localStorage.setItem('auth_token', sessionOf(owner.publicKey()));
    vi.useFakeTimers();
    const asked = sign(payment({}, { maxTime: Math.floor(Date.now() / 1000) + 60 }));
    await vi.advanceTimersByTimeAsync(prompt.OWNER_CHECK_MS * 2);
    expect(prompt.pendingRequest(), 'still open while nothing changed').not.toBeNull();
    change();
    await vi.advanceTimersByTimeAsync(prompt.OWNER_CHECK_MS);
    await asked.done;
    expect(prompt.pendingRequest()).toBeNull();
    expect(asked.state.signed).toBe(false);
    expect((asked.state.error as { problem?: { kind: string } }).problem?.kind).toBe('account_changed');
  });

  it('with two requests waiting, an account change closes both, and the wallet stops looking once nothing waits', async () => {
    const { sign, prompt } = await devWallet('true');
    vi.useFakeTimers();
    const ahead = { maxTime: Math.floor(Date.now() / 1000) + 60 };
    const a = sign(conversion({}, ahead));
    const b = sign(payment({}, ahead));
    await vi.advanceTimersByTimeAsync(0);
    localStorage.setItem(LS_SECOND, Keypair.random().secret());
    localStorage.setItem(LS_ACCOUNT, '2');
    await vi.advanceTimersByTimeAsync(prompt.OWNER_CHECK_MS);
    await Promise.all([a.done, b.done]);
    expect([a.state.signed, b.state.signed]).toEqual([false, false]);
    expect(prompt.pendingRequest()).toBeNull();
    expect(vi.getTimerCount(), 'no timer is left running').toBe(0);
  });
});

// Review 13, finding 5. A request nobody answered stayed open past its transaction's own time limit, and with it the
// page's payment lock: no tab of this browser could pay or check until somebody pressed Decline.
describe('nobody answers, and the transaction\'s time is over: the wallet closes the request itself, unsigned', () => {
  const ends = (seconds: number) => ({ maxTime: Math.floor(Date.now() / 1000) + seconds });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('at the limit and not before; the page hears that the time was over, not that somebody declined', async () => {
    const { sign, prompt, classifyWalletError } = await devWallet('true');
    vi.useFakeTimers({ now: Math.ceil(Date.now() / 1000) * 1000 });
    const asked = sign(payment({}, ends(120)));
    await vi.advanceTimersByTimeAsync(119_900);
    expect(prompt.pendingRequest(), 'its time is not over').not.toBeNull();
    expect(asked.state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    await asked.done;
    expect(prompt.pendingRequest(), 'the window is gone').toBeNull();
    expect(asked.state.signed).toBe(false);
    expect(classifyWalletError(asked.state.error)).toEqual({ kind: 'expired', message: "Your wallet closed its request without signing: by this device's clock, its time limit passed before you answered." });
    expect(vi.getTimerCount(), 'no timer is left running').toBe(0);
  });

  it('each request by its own limit, also one that is still waiting for its turn; the other stays', async () => {
    const { sign, prompt } = await devWallet('true');
    vi.useFakeTimers({ now: Math.ceil(Date.now() / 1000) * 1000 });
    const first = sign(conversion({}, ends(60)));
    const second = sign(payment({}, ends(30)));
    await vi.advanceTimersByTimeAsync(30_100);
    await second.done;
    expect(second.state.signed).toBe(false);
    expect(prompt.pendingRequest()?.view.kind, 'the one on screen is still good').toBe('conversion');
    expect(first.state.settled).toBe(false);
    prompt.answerRequest(prompt.pendingRequest()!.id, true);
    await first.done;
    expect(first.state.signed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('Approve pressed at the very limit approves nothing, and the request is closed a moment later all the same', async () => {
    const { sign, prompt } = await devWallet('true');
    vi.useFakeTimers({ now: Math.ceil(Date.now() / 1000) * 1000 });
    const limit = ends(30);
    const asked = sign(payment({}, limit));
    await vi.advanceTimersByTimeAsync(29_990);
    expect(prompt.answerRequest(prompt.pendingRequest()!.id, true, limit.maxTime * 1000)).toBe('late');
    await vi.advanceTimersByTimeAsync(20);
    await asked.done;
    expect(asked.state.signed).toBe(false);
    expect(prompt.pendingRequest()).toBeNull();
  });

  it('a request without a time limit waits for its answer', async () => {
    const { sign, prompt } = await devWallet('true');
    vi.useFakeTimers();
    const asked = sign(payment({}, { maxTime: null }));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(prompt.pendingRequest()).not.toBeNull();
    prompt.answerRequest(prompt.pendingRequest()!.id, true);
    await asked.done;
    expect(asked.state.signed).toBe(true);
  });
});

describe('the dev wallet with the prompt off', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([[undefined], ['false'], ['TRUE'], ['1']])('VITE_DEV_WALLET_PROMPT=%s: it signs at once and silently, as today', async (value) => {
    const { sign, prompt } = await devWallet(value);
    const answer = sign(conversion());
    await answer.done;
    expect(answer.state.signed).toBe(true);
    expect(prompt.pendingRequest()).toBeNull();
  });
});

beforeEach(() => {
  vi.useRealTimers();
});
