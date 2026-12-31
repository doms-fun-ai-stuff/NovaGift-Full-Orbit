/**
 * The window's key for the server's deposit reservation (the Idempotency-Key of prepare and reconcile), kept for the
 * tab: one per project and paying wallet, in sessionStorage, so that a reloaded or remounted page asks with the key
 * its own reservation was made under and is handed its own transaction again. The server releases the identical
 * stored bytes to that key, so whoever holds it can only ever sign the same transaction, which lands at most once.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GUEST_A as WALLET_B, HOST as WALLET_A } from '@/test/apiMocks';
import { watchWalletScope } from '@/lib/walletScope';
import { useWalletStore } from '@/stores/useWalletStore';
import {
  forgetPreparedPayment,
  forgetReservationKey,
  forgetReservationKeys,
  keepPreparedPayment,
  keptPreparedPayment,
  keptReservationKey,
  leaveDepositNote,
  reservationKeyName,
  takeDepositNote,
} from './reservationKey';

const KEY_SHAPE = /^[A-Za-z0-9._:-]{8,128}$/;
let made = 0;
const make = () => `key-number-${(made += 1)}`;
/** sessionStorage alone refuses (private mode, a blocked storage): localStorage is left as it is. */
function sessionStorageThrows(which: 'getItem' | 'setItem') {
  const real = Storage.prototype[which];
  return vi.spyOn(Storage.prototype, which).mockImplementation(function (this: Storage, ...args: unknown[]) {
    if (this === sessionStorage) throw new DOMException('The operation is insecure.', 'SecurityError');
    return (real as (...given: unknown[]) => unknown).apply(this, args) as never;
  });
}

beforeEach(() => {
  made = 0;
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('the reservation key kept for the tab', () => {
  it('is made on first need and read back afterwards: the same key for the same project and wallet', () => {
    const first = keptReservationKey('proj_1', WALLET_A, make);
    expect(first).toBe('key-number-1');
    expect(keptReservationKey('proj_1', WALLET_A, make)).toBe(first);
    expect(made, 'made once').toBe(1);
    expect(sessionStorage.getItem(reservationKeyName('proj_1', WALLET_A))).toBe(first);
  });

  it('its storage name carries the project and the wallet, and it is never written to localStorage (other tabs do not get it)', () => {
    const key = keptReservationKey('proj_1', WALLET_A, make)!;
    const name = reservationKeyName('proj_1', WALLET_A);
    expect(name).toContain('proj_1');
    expect(name).toContain(WALLET_A);
    expect(Object.keys(sessionStorage)).toEqual([name]);
    expect(JSON.stringify({ ...localStorage })).not.toContain(key);
  });

  it('another project never reads it, and neither does another wallet: each has a key of its own', () => {
    const mine = keptReservationKey('proj_1', WALLET_A, make);
    const otherProject = keptReservationKey('proj_2', WALLET_A, make);
    expect(otherProject).not.toBe(mine);
    expect(keptReservationKey('proj_1', WALLET_A, make), 'the first is untouched by the other project').toBe(mine);
    // Another wallet is never handed it. (That wallet's first need of a key also removes this one's entries: review S3, below.)
    const otherWallet = keptReservationKey('proj_1', WALLET_B, make);
    expect([mine, otherProject]).not.toContain(otherWallet);
  });

  it('nothing is kept without a project or without a wallet', () => {
    expect(keptReservationKey('proj_1', '', make)).toBeNull();
    expect(keptReservationKey('', WALLET_A, make)).toBeNull();
    expect(sessionStorage.length).toBe(0);
    expect(made).toBe(0);
  });

  it.each([['an empty value', ''], ['too short', 'abc'], ['characters the server refuses', 'a key with spaces!'], ['far too long', 'k'.repeat(129)], ['something else that was stored there', '{"key":"abcdefgh"}']])(
    'a stored value that is not a well-formed key (%s) is discarded and replaced',
    (_what, stored) => {
      const name = reservationKeyName('proj_1', WALLET_A);
      sessionStorage.setItem(name, stored);
      const key = keptReservationKey('proj_1', WALLET_A, make);
      expect(key).toBe('key-number-1');
      expect(key).toMatch(KEY_SHAPE);
      expect(sessionStorage.getItem(name)).toBe(key);
    },
  );

  it('forgetting one leaves the others; forgetting all leaves nothing of them, and nothing else is touched', () => {
    keptReservationKey('proj_1', WALLET_A, make);
    const kept = keptReservationKey('proj_2', WALLET_A, make);
    sessionStorage.setItem('something.else', 'stays');
    forgetReservationKey('proj_1', WALLET_A);
    expect(sessionStorage.getItem(reservationKeyName('proj_1', WALLET_A))).toBeNull();
    expect(sessionStorage.getItem(reservationKeyName('proj_2', WALLET_A))).toBe(kept);
    expect(keptReservationKey('proj_1', WALLET_A, make), 'the next need makes a new one').toBe('key-number-3');
    forgetReservationKeys();
    expect(Object.keys(sessionStorage)).toEqual(['something.else']);
  });

  // Test gap 6 of the sixth browser review: the safeguard existed (the read-back) and no test saw it removed.
  // That the panel then holds its own is in depositTruth.test.tsx (point 11).
  it('gap 6: a write that is silently ignored is no kept key: the caller is told so (null)', () => {
    const real = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name: string, value: string) {
      if (this !== sessionStorage) real.call(this, name, value);
    });
    expect(keptReservationKey('proj_1', WALLET_A, make)).toBeNull();
    expect(made, 'it was tried').toBe(1);
  });

  it.each(['getItem', 'setItem'] as const)('when sessionStorage throws on %s nothing is kept and nothing breaks: the caller is told so (null)', (which) => {
    sessionStorageThrows(which);
    expect(keptReservationKey('proj_1', WALLET_A, make)).toBeNull();
    expect(() => forgetReservationKey('proj_1', WALLET_A)).not.toThrow();
    expect(() => forgetReservationKeys()).not.toThrow();
  });
});

// The key is there also when nothing was ever prepared under it (a refusal, a look), so it does not say that a payment may
// still arrive. What the server released under it is kept beside it, for a page that is loaded again.
describe('the payment prepared under the key, kept beside it', () => {
  const PAYMENT = { hash: 'c'.repeat(64), amountAtomic: '60000000', validUntil: '2026-12-24T12:00:00.000Z' };
  const slotOf = (projectId: string, wallet: string) => 'novagift.reservationPayment.' + projectId + '.' + wallet;

  it('is read back for its project and wallet only, and only what a sentence needs is stored: no transaction, no key', () => {
    const key = keptReservationKey('proj_1', WALLET_A, make)!;
    expect(keptPreparedPayment('proj_1', WALLET_A), 'the key alone says nothing').toBeNull();
    keepPreparedPayment('proj_1', WALLET_A, { ...PAYMENT, xdr: 'AAAA' } as typeof PAYMENT);
    expect(keptPreparedPayment('proj_1', WALLET_A)).toEqual(PAYMENT);
    expect(keptPreparedPayment('proj_2', WALLET_A)).toBeNull();
    expect(keptPreparedPayment('proj_1', WALLET_B)).toBeNull();
    expect(JSON.parse(sessionStorage.getItem(slotOf('proj_1', WALLET_A))!)).toEqual(PAYMENT);
    expect(JSON.stringify({ ...localStorage })).toBe('{}');
    expect(keptReservationKey('proj_1', WALLET_A, make), 'the key is as it was').toBe(key);
  });

  it('it goes with its key, with every key, and alone when it is that payment which is over', () => {
    const later = { ...PAYMENT, hash: 'd'.repeat(64) };
    keepPreparedPayment('proj_1', WALLET_A, PAYMENT);
    keepPreparedPayment('proj_1', WALLET_A, later);
    expect(keptPreparedPayment('proj_1', WALLET_A), 'the last one released').toEqual(later);
    forgetPreparedPayment('proj_1', WALLET_A, PAYMENT.hash);
    expect(keptPreparedPayment('proj_1', WALLET_A), 'another payment is over, not this one').toEqual(later);
    const key = keptReservationKey('proj_1', WALLET_A, make);
    forgetPreparedPayment('proj_1', WALLET_A, later.hash);
    expect(keptPreparedPayment('proj_1', WALLET_A)).toBeNull();
    expect(keptReservationKey('proj_1', WALLET_A, make), 'its key is not touched').toBe(key);
    keepPreparedPayment('proj_1', WALLET_A, PAYMENT);
    forgetReservationKey('proj_1', WALLET_A);
    expect(keptPreparedPayment('proj_1', WALLET_A)).toBeNull();
    keepPreparedPayment('proj_1', WALLET_A, PAYMENT);
    forgetReservationKeys();
    expect(sessionStorage.length).toBe(0);
  });

  it.each([
    ['nothing readable', 'not json'],
    ['another shape', '{"hash":"abc"}'],
    ['no hash', JSON.stringify({ ...PAYMENT, hash: 'c'.repeat(63) })],
    ['no amount', JSON.stringify({ ...PAYMENT, amountAtomic: '6.5' })],
    ['no time', JSON.stringify({ ...PAYMENT, validUntil: 'soon' })],
    ['null', 'null'],
  ])('what is stored there and is not a payment (%s) is not read', (_what, stored) => {
    sessionStorage.setItem(slotOf('proj_1', WALLET_A), stored);
    expect(keptPreparedPayment('proj_1', WALLET_A)).toBeNull();
    expect(() => forgetPreparedPayment('proj_1', WALLET_A, PAYMENT.hash)).not.toThrow();
  });

  it.each(['getItem', 'setItem'] as const)('when sessionStorage throws on %s nothing breaks', (which) => {
    sessionStorageThrows(which);
    expect(() => keepPreparedPayment('proj_1', WALLET_A, PAYMENT)).not.toThrow();
    expect(keptPreparedPayment('proj_1', WALLET_A)).toBeNull();
    expect(() => forgetPreparedPayment('proj_1', WALLET_A, PAYMENT.hash)).not.toThrow();
  });

  it('nothing is kept without a project or a wallet', () => {
    keepPreparedPayment('', WALLET_A, PAYMENT);
    keepPreparedPayment('proj_1', '', PAYMENT);
    expect(sessionStorage.length).toBe(0);
  });

  it('another wallet that connects leaves nothing of it in the tab', () => {
    watchWalletScope();
    useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined });
    keepPreparedPayment('proj_1', WALLET_A, PAYMENT);
    useWalletStore.setState({ connected: true, publicKey: WALLET_B, walletType: 'freighter' } as never);
    expect(sessionStorage.length).toBe(0);
    useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined });
  });
});

describe("the kept keys go with the wallet's scope", () => {
  beforeEach(() => {
    useWalletStore.setState({ connected: true, publicKey: WALLET_A, walletType: 'freighter' } as never);
    watchWalletScope();
  });
  afterEach(() => {
    useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined });
  });

  it('sign-out removes every kept key of this tab', () => {
    keptReservationKey('proj_1', WALLET_A, make);
    keptReservationKey('proj_2', WALLET_A, make);
    useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined });
    expect(Object.keys(sessionStorage).filter((name) => name.startsWith('novagift.reservationKey.'))).toEqual([]);
  });

  it('a change to another wallet removes them too, so the first wallet finds none when it comes back', () => {
    const before = keptReservationKey('proj_1', WALLET_A, make);
    useWalletStore.setState({ publicKey: WALLET_B });
    expect(Object.keys(sessionStorage).filter((name) => name.startsWith('novagift.reservationKey.'))).toEqual([]);
    useWalletStore.setState({ publicKey: WALLET_A });
    expect(keptReservationKey('proj_1', WALLET_A, make)).not.toBe(before);
  });
});

// Review D2. A sentence the panel could not show because the page was replaced (the sign-in ended, and the project
// page shows the connect panel instead): one note for the project and wallet, taken once by the next panel.
describe('a note for the next panel of this project and wallet', () => {
  it("is taken once, by the same project and wallet only, and goes with the wallet's keys", () => {
    leaveDepositNote('proj_1', WALLET_A, 'sign_in_ended');
    expect(takeDepositNote('proj_1', WALLET_B)).toBeNull();
    expect(takeDepositNote('proj_2', WALLET_A)).toBeNull();
    expect(takeDepositNote('proj_1', WALLET_A)).toBe('sign_in_ended');
    expect(takeDepositNote('proj_1', WALLET_A), 'once').toBeNull();
    leaveDepositNote('proj_1', WALLET_A, 'sign_in_ended');
    forgetReservationKeys();
    expect(takeDepositNote('proj_1', WALLET_A)).toBeNull();
  });

  it('says which of the two it is: the sign-in ended, or the panel was left', () => {
    leaveDepositNote('proj_1', WALLET_A, 'panel_left');
    expect(takeDepositNote('proj_1', WALLET_A)).toBe('panel_left');
  });

  it('a note older than fifteen minutes says nothing any more', () => {
    vi.useFakeTimers();
    try {
      leaveDepositNote('proj_1', WALLET_A, 'sign_in_ended');
      vi.advanceTimersByTime(15 * 60_000 + 1);
      expect(takeDepositNote('proj_1', WALLET_A)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('anything else found there is not a note', () => {
    leaveDepositNote('proj_1', WALLET_A, 'sign_in_ended');
    const name = Object.keys(sessionStorage)[0];
    sessionStorage.setItem(name, '{"note":"pay_now","at":' + Date.now() + '}');
    expect(takeDepositNote('proj_1', WALLET_A)).toBeNull();
  });
});

// Review S3. The wallet's scope is not reset when a wallet connects in a tab that held no wallet and no session (a
// reload after the session ended, then another wallet): the previous wallet's entries stayed. They could never be
// read by the other wallet, but they must not stay either.
describe("a wallet that connects finds no other wallet's entries left in the tab", () => {
  afterEach(() => {
    useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined });
  });

  it('A left a key and a note; no session is stored; B connects: nothing of A is left, and B starts clean', () => {
    watchWalletScope();
    useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined });
    keptReservationKey('proj_1', WALLET_A, make);
    leaveDepositNote('proj_1', WALLET_A, 'sign_in_ended');
    sessionStorage.setItem('something.else', 'stays');
    useWalletStore.setState({ connected: true, publicKey: WALLET_B, walletType: 'freighter' } as never);
    expect(Object.keys(sessionStorage)).toEqual(['something.else']);
  });

  it("the same wallet connecting again keeps its own entries", () => {
    useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined });
    const mine = keptReservationKey('proj_1', WALLET_A, make);
    useWalletStore.setState({ connected: true, publicKey: WALLET_A, walletType: 'freighter' } as never);
    expect(keptReservationKey('proj_1', WALLET_A, make)).toBe(mine);
  });

  it("without any store event, the first need of a key by one wallet removes the other wallet's entries too", () => {
    keptReservationKey('proj_1', WALLET_A, make);
    keptReservationKey('proj_2', WALLET_A, make);
    const theirs = keptReservationKey('proj_1', WALLET_B, make);
    expect({ ...sessionStorage }).toEqual({ [reservationKeyName('proj_1', WALLET_B)]: theirs });
  });
});

// Review T2. A real reload is a new page: the wallet store starts with no wallet and restores it, and that is where the
// wallet's scope decides whether the tab's entries survive. Fresh modules stand for the new page; the tab's
// sessionStorage is what a reload keeps.
describe('across a real reload: fresh modules, the same sessionStorage', () => {
  const reloaded = async () => {
    vi.resetModules();
    const store = (await import('@/stores/useWalletStore')).useWalletStore;
    const scope = await import('@/lib/walletScope');
    const keys = await import('./reservationKey');
    store.setState({ connected: false, publicKey: '', walletType: undefined });
    scope.watchWalletScope();
    return { store, scope, keys };
  };

  it('the same wallet is restored: its key is still there, and the wallet\'s scope was not reset by the restore', async () => {
    const before = await reloaded();
    before.store.setState({ connected: true, publicKey: WALLET_A, walletType: 'freighter' } as never);
    const key = before.keys.keptReservationKey('proj_1', WALLET_A, make);
    const after = await reloaded(); // the page is loaded again: no wallet yet
    expect(after.keys.reservationKeyName('proj_1', WALLET_A) in { ...sessionStorage }).toBe(true);
    const scopeBefore = after.scope.walletScopeNow();
    after.store.setState({ connected: true, publicKey: WALLET_A, walletType: 'freighter' } as never); // restored
    expect(after.scope.walletScopeNow(), 'a first connection in a tab that held nothing for anyone else resets nothing').toBe(scopeBefore);
    expect(after.keys.keptReservationKey('proj_1', WALLET_A, make)).toBe(key);
    after.store.setState({ connected: false, publicKey: '', walletType: undefined });
  });

  it('another wallet is restored instead: it finds nothing of the first wallet, and gets a key of its own', async () => {
    const before = await reloaded();
    before.store.setState({ connected: true, publicKey: WALLET_A, walletType: 'freighter' } as never);
    const key = before.keys.keptReservationKey('proj_1', WALLET_A, make);
    const after = await reloaded();
    after.store.setState({ connected: true, publicKey: WALLET_B, walletType: 'freighter' } as never);
    expect(Object.keys(sessionStorage).filter((name) => name.startsWith('novagift.reservation'))).toEqual([]);
    const theirs = after.keys.keptReservationKey('proj_1', WALLET_B, make);
    expect(theirs).not.toBe(key);
    after.store.setState({ connected: false, publicKey: '', walletType: undefined });
  });
});
