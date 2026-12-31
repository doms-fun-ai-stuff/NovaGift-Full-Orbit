// @vitest-environment node
/**
 * The dev wallet's test seam (rig only): a browser test can make the next signature decline, arrive late or
 * never arrive, and switch the wallet to a second planted account. Real wallet store and real dev wallet;
 * keys are generated here and never printed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

const LS_SECRET = 'novagift_dev_wallet_secret';
const LS_SECOND = 'novagift_dev_wallet_secret_2';
const LS_ACCOUNT = 'novagift_dev_wallet_account';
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

const a = Keypair.random();
const b = Keypair.random();
const unsigned = (source = a.publicKey()) =>
  new TransactionBuilder(new Account(source, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: b.publicKey(), asset: Asset.native(), amount: '1' }))
    .setTimeout(120)
    .build()
    .toXDR();

async function devWalletStore() {
  const { useWalletStore } = await import('@/stores/useWalletStore');
  const { signedBy } = await import('@/lib/wallet/signature');
  await useWalletStore.getState().init();
  const signer = async (xdr: string) => {
    const tx = TransactionBuilder.fromXDR(await useWalletStore.getState().signXdr(xdr, a.publicKey()), Networks.TESTNET);
    return { byA: signedBy(tx, a.publicKey()), byB: signedBy(tx, b.publicKey()) };
  };
  return { store: useWalletStore, signer };
}

describe('dev wallet test seam, with the dev wallet active', () => {
  beforeEach(() => {
    vi.resetModules();
    installMemoryStorage('localStorage');
    installMemoryStorage('sessionStorage');
    vi.stubEnv('VITE_DEV_WALLET', 'true');
    vi.stubEnv('VITE_NETWORK', 'testnet');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    vi.spyOn(console, 'info').mockImplementation(() => {});
    localStorage.setItem(LS_SECRET, a.secret());
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('with nothing planted it signs at once with the first account, as before', async () => {
    const { store, signer } = await devWalletStore();
    expect(await signer(unsigned())).toEqual({ byA: true, byB: false });
    expect(await store.getState().liveAddress()).toBe(a.publicKey());
  });

  it('decline: the next signature is refused the way a wallet refuses, once', async () => {
    const { store, signer } = await devWalletStore();
    localStorage.setItem(LS_NEXT, 'decline');
    const { classifyWalletError } = await import('@/lib/wallet/walletProblems');
    const refusal = await store.getState().signXdr(unsigned(), a.publicKey()).catch((e) => e);
    expect(classifyWalletError(refusal)?.kind).toBe('rejected');
    // One-shot: the instruction is used up, the signature after it is normal.
    expect(localStorage.getItem(LS_NEXT)).toBeNull();
    expect(await signer(unsigned())).toEqual({ byA: true, byB: false });
  });

  it('delay: the next signature arrives only after the given time', async () => {
    const { store } = await devWalletStore();
    vi.useFakeTimers();
    localStorage.setItem(LS_NEXT, 'delay:5000');
    let answered = false;
    const pending = store.getState().signXdr(unsigned(), a.publicKey()).then((xdr) => {
      answered = true;
      return xdr;
    });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(answered).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(typeof (await pending)).toBe('string');
    expect(answered).toBe(true);
  });

  it('lost: the next signature never arrives; the page hears "no answer" and gets no signed transaction', async () => {
    const { store } = await devWalletStore();
    vi.useFakeTimers();
    localStorage.setItem(LS_NEXT, 'lost:3000');
    const outcome = store.getState().signXdr(unsigned(), a.publicKey()).then(
      () => 'signed',
      (e) => e,
    );
    await vi.advanceTimersByTimeAsync(3_000);
    const error = await outcome;
    const { WalletProblemError } = await import('@/lib/wallet/walletProblems');
    expect(error).toBeInstanceOf(WalletProblemError);
    expect(error.problem.kind).toBe('no_answer');
  });

  it('an instruction it does not know is ignored and removed, never treated as an approval rule', async () => {
    const { signer } = await devWalletStore();
    localStorage.setItem(LS_NEXT, 'approve-everything-forever');
    expect(await signer(unsigned())).toEqual({ byA: true, byB: false });
    expect(localStorage.getItem(LS_NEXT)).toBeNull();
  });

  it('switch: with a second account planted and selected, the wallet reports and signs with that account', async () => {
    const { store, signer } = await devWalletStore();
    localStorage.setItem(LS_SECOND, b.secret());
    localStorage.setItem(LS_ACCOUNT, '2');
    // Like a real wallet whose account was changed in the wallet app: the live read notices, the store follows.
    expect(await store.getState().liveAddress()).toBe(b.publicKey());
    expect(store.getState().publicKey).toBe(b.publicKey());
    expect(await signer(unsigned())).toEqual({ byA: false, byB: true });
    // Switching back.
    localStorage.removeItem(LS_ACCOUNT);
    expect(await store.getState().liveAddress()).toBe(a.publicKey());
    expect(await signer(unsigned())).toEqual({ byA: true, byB: false });
  });

  it('a test that replaces the planted key itself (the older way to switch) is noticed too: the live read reports the new account', async () => {
    const { store, signer } = await devWalletStore();
    expect(store.getState().publicKey).toBe(a.publicKey());
    localStorage.setItem(LS_SECRET, b.secret());
    // Before Option C the store kept reporting the first account here and only the signature check caught it.
    expect(await store.getState().liveAddress()).toBe(b.publicKey());
    expect(await signer(unsigned())).toEqual({ byA: false, byB: true });
  });

  it('switch: selecting the second account without planting one changes nothing (no account is ever invented)', async () => {
    const { store, signer } = await devWalletStore();
    localStorage.setItem(LS_ACCOUNT, '2');
    expect(await store.getState().liveAddress()).toBe(a.publicKey());
    expect(await signer(unsigned())).toEqual({ byA: true, byB: false });
    expect(localStorage.getItem(LS_SECOND)).toBeNull();
  });

  it('switch: after a reload the wallet connects as the selected account', async () => {
    localStorage.setItem(LS_SECOND, b.secret());
    localStorage.setItem(LS_ACCOUNT, '2');
    const { store } = await devWalletStore();
    expect(store.getState().publicKey).toBe(b.publicKey());
  });
});

describe('dev wallet test seam, with the dev wallet not active', () => {
  beforeEach(() => {
    vi.resetModules();
    installMemoryStorage('localStorage');
    installMemoryStorage('sessionStorage');
    vi.stubEnv('VITE_DEV_WALLET', 'false');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('planted instructions are never read: signing goes to the real wallet path and the keys stay untouched', async () => {
    localStorage.setItem(LS_SECRET, a.secret());
    localStorage.setItem(LS_SECOND, b.secret());
    localStorage.setItem(LS_ACCOUNT, '2');
    localStorage.setItem(LS_NEXT, 'decline');
    const { useWalletStore } = await import('@/stores/useWalletStore');
    await useWalletStore.getState().init();
    expect(useWalletStore.getState().walletType).not.toBe('dev-wallet');
    expect(useWalletStore.getState().publicKey).toBe('');
    // No wallet is connected, so the real path refuses; the seam's "decline" was not what refused it.
    await expect(useWalletStore.getState().signXdr(unsigned(), a.publicKey())).rejects.toThrow(/No wallet connected/);
    expect(localStorage.getItem(LS_NEXT)).toBe('decline');
  });
});

// The port onto the reservation base: the wallet store asks the page's own `mayAsk` FIRST, as for every wallet, and
// only then reaches the seam (placed as in the prototype, the seam ran without that check). Third review of the
// prototype, Serious 6: the check runs again immediately before the prompt opens, and the prompt opens only for
// the account the transaction was prepared for.
describe('the seam behind the page\'s own check (mayAsk), with the simulated prompt on', () => {
  beforeEach(() => {
    vi.resetModules();
    installMemoryStorage('localStorage');
    installMemoryStorage('sessionStorage');
    vi.stubEnv('VITE_DEV_WALLET', 'true');
    vi.stubEnv('VITE_NETWORK', 'testnet');
    vi.stubEnv('VITE_DEV_WALLET_PROMPT', 'true');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    vi.spyOn(console, 'info').mockImplementation(() => {});
    localStorage.setItem(LS_SECRET, a.secret());
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const prompt = async () => (await import('@/lib/wallet/devWalletPrompt')).pendingRequest();

  it('cannot sign when mayAsk says no: nothing is signed, no prompt opens, and a planted instruction is not even read', async () => {
    const { store } = await devWalletStore();
    const { SignNotWantedError } = await import('@/lib/wallet/signNotWanted');
    localStorage.setItem(LS_NEXT, 'delay:10');
    const mayAsk = vi.fn(() => false);
    await expect(store.getState().signXdr(unsigned(), a.publicKey(), mayAsk)).rejects.toBeInstanceOf(SignNotWantedError);
    expect(mayAsk).toHaveBeenCalledTimes(1);
    expect(await prompt(), 'no prompt').toBeNull();
    expect(localStorage.getItem(LS_NEXT), 'the seam was never reached').toBe('delay:10');
  });

  it('mayAsk is asked again immediately before the prompt opens: a page that moved on during a late wallet gets no prompt', async () => {
    const { store } = await devWalletStore();
    const { SignNotWantedError } = await import('@/lib/wallet/signNotWanted');
    vi.useFakeTimers();
    localStorage.setItem(LS_NEXT, 'delay:4000');
    let wanted = true;
    const mayAsk = vi.fn(() => wanted);
    const outcome = store.getState().signXdr(unsigned(), a.publicKey(), mayAsk).catch((error) => error);
    await vi.advanceTimersByTimeAsync(2000);
    wanted = false; // the account changed, or the panel is gone, while the wallet was late
    await vi.advanceTimersByTimeAsync(2500);
    expect(await outcome).toBeInstanceOf(SignNotWantedError);
    expect(mayAsk).toHaveBeenCalledTimes(2);
    expect(await prompt(), 'the prompt never opened').toBeNull();
  });

  it('while mayAsk says yes the prompt opens, and nothing is signed until a person approves', async () => {
    const { store } = await devWalletStore();
    const { answerRequest, pendingRequest } = await import('@/lib/wallet/devWalletPrompt');
    const mayAsk = vi.fn(() => true);
    const signing = store.getState().signXdr(unsigned(), a.publicKey(), mayAsk);
    await vi.waitFor(() => expect(pendingRequest()).not.toBeNull());
    expect(mayAsk).toHaveBeenCalledTimes(2);
    answerRequest(pendingRequest()!.id, true);
    const tx = TransactionBuilder.fromXDR(await signing, Networks.TESTNET);
    expect(tx.signatures).toHaveLength(1);
  });

  it('the prompt does not open for another account than the one the transaction was prepared for, and nothing is signed', async () => {
    const { store } = await devWalletStore();
    const { classifyWalletError } = await import('@/lib/wallet/walletProblems');
    // The wallet was switched to its second account after the page prepared a transaction for the first.
    localStorage.setItem(LS_SECOND, b.secret());
    localStorage.setItem(LS_ACCOUNT, '2');
    const refusal = await store.getState().signXdr(unsigned(), a.publicKey(), () => true).catch((error) => error);
    expect(classifyWalletError(refusal)?.kind).toBe('account_changed');
    expect(await prompt(), "the previous account's request is never shown").toBeNull();
  });
});
