import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@/test-utils';
import { ApiError } from '@/lib/api/errors';
import { HOST, GUEST_A, makeFunding } from '@/test/apiMocks';
import { fakeSessionToken } from '@/test/auraFixture';
import { clearSessionToken, getSessionToken, setSessionToken } from '@/lib/session';
import { clearGiftDraft, readGiftDraft, saveGiftDraft, type GiftDraft } from '@/lib/giftDraft';
import { starter } from '@/components/gift/useDesign';
import { createGiftProject, deleteGiftProject } from '@/api/gift.api';
import { fetchProject, type ProjectDetail } from '@/api/projects.api';
import { addRecipients } from '@/api/recipients.api';
import { prepareStandardFunding, sendStandardGifts } from '@/api/standard.api';
import { readLastGift } from '@/lib/giftDraft';
import { fetchFunding } from '@/api/funding.api';
import { loginWithWallet } from '@/lib/auth';
import { useSendGift } from './useSendGift';
import { storePendingDeposit } from '@/components/studio/pendingDeposit';
import { forgetPaymentLocksForTest, withPaymentLock } from '@/components/studio/paymentLock';
import { installFakeLocks } from '@/test/fakeLocks';

vi.mock('@/api/gift.api', () => ({ createGiftProject: vi.fn(), deleteGiftProject: vi.fn() }));
vi.mock('@/api/projects.api', () => ({ fetchProject: vi.fn() }));
vi.mock('@/api/recipients.api', () => ({ addRecipients: vi.fn() }));
vi.mock('@/api/standard.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/standard.api')>()),
  prepareStandardFunding: vi.fn(),
  sendStandardGifts: vi.fn(),
}));
vi.mock('@/api/funding.api', () => ({ fetchFunding: vi.fn() }));
vi.mock('@/lib/auth', () => ({ loginWithWallet: vi.fn() }));

const form = { amount: '5', email: 'bob@example.test', senderName: 'Alice', note: 'Happy birthday', expiresInMinutes: 60 };
const look = { ...starter, skin: 'emerald' as const, assetVersion: 2 as const, wrap: 'present' as const };
const EXPIRES = '2026-12-20T13:00:00.000Z';
/** The browser's IANA zone, sent with a personal gift so its email shows the sender's times. */
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const unfunded = makeFunding({ required: 5, funded: 0 });
const funded = makeFunding({ required: 5, funded: 5 });
const project = (recipients: number) =>
  ({
    id: 'proj_gift',
    ownerWallet: HOST,
    funding: null,
    recipients: Array.from({ length: recipients }, (_, i) => ({ id: `rec_${i}`, email: form.email, amount: form.amount, status: 'draft', gift: null })),
  }) as unknown as ProjectDetail;
/** What send must carry: the recipient this page shows (the draft), amount in stroops. */
const EXPECTED_BOB = [{ email: 'bob@example.test', amountAtomic: '50000000' }];

const api = {
  create: vi.mocked(createGiftProject),
  project: vi.mocked(fetchProject),
  add: vi.mocked(addRecipients),
  prepare: vi.mocked(prepareStandardFunding),
  send: vi.mocked(sendStandardGifts),
  funding: vi.mocked(fetchFunding),
  login: vi.mocked(loginWithWallet),
};

beforeEach(() => {
  setSessionToken(fakeSessionToken(HOST));
  api.create.mockResolvedValue({ id: 'proj_gift', ownerWallet: HOST });
  api.project.mockResolvedValueOnce(project(0)).mockResolvedValue(project(1));
  api.add.mockResolvedValue({ created: 1 });
  api.prepare.mockResolvedValue({ funding: unfunded, totalAtomic: '50000000', recipients: 1, newWalletMinAtomic: '30000000' });
  api.send.mockResolvedValue({ sent: 1, expiresAt: EXPIRES, funding: funded });
  api.funding.mockResolvedValue(funded);
});
afterEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  clearSessionToken();
});

/** The server's view once the gift was emailed (paid in full, its one recipient issued). */
const emailedProject = () =>
  ({
    id: 'proj_gift',
    ownerWallet: HOST,
    funding: funded,
    qrEvent: { presentation: starter },
    recipients: [{ id: 'rec_0', email: form.email, amount: form.amount, status: 'issued', gift: { expiresAt: EXPIRES, redeemedAt: null, destination: null, payout: null } }],
  }) as unknown as ProjectDetail;
const savedUnsent = () =>
  saveGiftDraft({ ...form, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: look, projectId: 'proj_gift' });
const otherLook = { ...look, skin: 'coral' as typeof look.skin };

describe('resuming a gift after a reload (Docker review, MAJOR)', () => {
  it('opens on "emailed" when the server already sent it, without preparing or sending again', async () => {
    savedUnsent();
    storePendingDeposit('proj_gift', { hash: 'c'.repeat(64), validUntil: Date.now() + 60_000 }); // reloaded while confirming
    api.project.mockReset().mockResolvedValue(emailedProject());
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.phase).toBe('sent'));
    expect(readGiftDraft(HOST)?.sent).toEqual({ expiresAt: EXPIRES });
    expect(api.prepare).not.toHaveBeenCalled();
    expect(api.send).not.toHaveBeenCalled();
    storePendingDeposit('proj_gift', null);
  });

  it('Continue with a changed look checks the server first and never prepares a sent gift', async () => {
    savedUnsent();
    clearSessionToken(); // no session at load: the check happens when the sender continues
    api.login.mockResolvedValue({ token: fakeSessionToken(HOST), publicKey: HOST } as Awaited<ReturnType<typeof loginWithWallet>>);
    api.project.mockReset().mockResolvedValue(emailedProject());
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, otherLook));
    expect(result.current.phase).toBe('sent');
    expect(result.current.error).toBeNull();
    expect(api.prepare).not.toHaveBeenCalled();
  });

  it('treats a gift_sent answer from prepare as proof the gift was sent, not as an error', async () => {
    savedUnsent();
    clearSessionToken();
    api.login.mockResolvedValue({ token: fakeSessionToken(HOST), publicKey: HOST } as Awaited<ReturnType<typeof loginWithWallet>>);
    // The first read still shows the recipient unsent (the send landed a moment later).
    api.project.mockReset().mockResolvedValueOnce(project(1)).mockResolvedValue(emailedProject());
    api.prepare.mockRejectedValue(new ApiError({ message: 'The gift has been sent', status: 409, code: 'gift_sent' }));
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, otherLook));
    expect(result.current.phase).toBe('sent');
    expect(result.current.error).toBeNull();
    expect(readGiftDraft(HOST)?.sent).toEqual({ expiresAt: EXPIRES });
  });

  it('a gift paid in full but not yet emailed is sent on Continue, without preparing it again', async () => {
    savedUnsent();
    clearSessionToken();
    api.login.mockResolvedValue({ token: fakeSessionToken(HOST), publicKey: HOST } as Awaited<ReturnType<typeof loginWithWallet>>);
    api.project.mockReset().mockResolvedValue({ ...project(1), funding: funded } as ProjectDetail);
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, otherLook));
    expect(api.prepare).not.toHaveBeenCalled();
    expect(api.send).toHaveBeenCalledWith('proj_gift', EXPECTED_BOB, { note: form.note, senderName: form.senderName, presentation: otherLook }, 60);
    expect(result.current.phase).toBe('sent');
  });
});

describe('sending a personal gift', () => {
  it('creates the project, adds the recipient, prepares it with the look and note, waits for payment, then emails it', async () => {
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    expect(api.create).toHaveBeenCalledWith({ name: 'Gift for bob@example.test', budget: '5', idempotencyKey: expect.stringMatching(/^gift-/) });
    expect(api.add).toHaveBeenCalledWith('proj_gift', [{ name: 'bob@example.test', email: 'bob@example.test', amount: '5' }]);
    expect(api.prepare).toHaveBeenCalledWith('proj_gift', { presentation: look, note: 'Happy birthday', senderName: 'Alice', timeZone: ZONE });
    expect(result.current.phase).toBe('paying');
    expect(result.current.autoPay).toBe(true);
    expect(result.current.ownerWallet).toBe(HOST);
    expect(api.send).not.toHaveBeenCalled();

    await act(() => result.current.paid());
    expect(api.send).toHaveBeenCalledWith('proj_gift', EXPECTED_BOB, { note: form.note, senderName: form.senderName, presentation: look }, 60);
    expect(result.current.phase).toBe('sent');
    expect(readGiftDraft(HOST)).toMatchObject({ projectId: 'proj_gift', email: 'bob@example.test', sent: { expiresAt: EXPIRES } });
  });

  it('ignores a second click while a step runs: one project, one recipient', async () => {
    const { result } = renderHook(() => useSendGift(HOST));
    await act(async () => {
      void result.current.start(form, look);
      await result.current.start(form, look);
    });
    await waitFor(() => expect(result.current.phase).toBe('paying'));
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(api.add).toHaveBeenCalledTimes(1);
  });

  it('resumes after a reload from the saved project, without creating or adding again', async () => {
    const saved: GiftDraft = { ...form, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: look, projectId: 'proj_gift' };
    saveGiftDraft(saved);
    api.project.mockReset().mockResolvedValue(project(1));
    api.prepare.mockResolvedValue({ funding: funded, totalAtomic: '50000000', recipients: 1 });
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.phase).toBe('resume'));
    await act(() => result.current.start(form, look));
    expect(api.create).not.toHaveBeenCalled();
    expect(api.add).not.toHaveBeenCalled();
    expect(api.send).toHaveBeenCalledTimes(1);
    expect(result.current.phase).toBe('sent');
  });

  it('retries a lost creation answer with the same idempotency key', async () => {
    api.create.mockRejectedValueOnce(new ApiError({ message: 'Could not reach NovaGift.', isNetworkError: true }));
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    expect(result.current.error).toBe('Could not reach NovaGift.');
    expect(result.current.phase).toBe('resume');
    await act(() => result.current.start(form, look));
    const [first, second] = api.create.mock.calls.map(([input]) => input.idempotencyKey);
    expect(second).toBe(first);
  });

  it('names the Aura Points a refused look needs, and continues with another look on the same project', async () => {
    api.prepare.mockRejectedValueOnce(
      new ApiError({ message: 'locked', status: 403, code: 'skin_locked', details: { skinId: 'emerald', minAuraPoints: 50, auraPoints: 30 } }),
    );
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    expect(result.current.error).toBe(
      'Emerald unlocks at 50 Aura Points and you have 30. Choose an unlocked design, or deliver more gifts to unlock it.',
    );
    expect(result.current.designLocked).toBe(false);
    await act(() => result.current.start(form, starter));
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(api.prepare).toHaveBeenLastCalledWith('proj_gift', expect.objectContaining({ presentation: starter }));
    expect(result.current.phase).toBe('paying');
  });

  it('signs in when there is no session for this wallet, and only then', async () => {
    clearSessionToken();
    setSessionToken(fakeSessionToken(GUEST_A));
    api.login.mockResolvedValue({ token: fakeSessionToken(HOST), publicKey: HOST });
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    expect(api.login).toHaveBeenCalledTimes(1);
    expect(getSessionToken()).toBe(fakeSessionToken(HOST));
  });

  it('asks to sign in again when the session was refused', async () => {
    api.create.mockRejectedValueOnce(Object.assign(new Error('Session expired.'), { code: 'AUTH_REQUIRED' }));
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    expect(result.current.error).toBe('Your sign-in expired. Try again to sign in with your wallet.');
    // Rewritten in review round 3 (finding 3). This used to assert that the hook removed whatever session was
    // stored. That is now forbidden: the refusal may be for an earlier wallet's request, and removing the
    // stored session would sign the current wallet out. The refused session is ended where the 401 arrives,
    // and only that one (authenticatedFetch; see src/lib/accountSwitch.test.tsx). Here the API layer is a
    // stand-in that never sent a session, so the stored one is left alone.
    expect(getSessionToken()).toBe(fakeSessionToken(HOST));
  });

  it('keeps drafts per wallet, and Start over deletes the unpaid draft project', async () => {
    saveGiftDraft({ ...form, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: look, projectId: 'proj_gift' });
    vi.mocked(deleteGiftProject).mockResolvedValue({ deleted: true, projectId: 'proj_gift' });
    const { result, rerender } = renderHook(({ owner }) => useSendGift(owner), { initialProps: { owner: GUEST_A as string | null } });
    expect(result.current.draft).toBeNull();
    rerender({ owner: HOST });
    await waitFor(() => expect(result.current.draft?.projectId).toBe('proj_gift'));
    await act(() => result.current.startOver());
    expect(deleteGiftProject).toHaveBeenCalledWith('proj_gift');
    expect(result.current.phase).toBe('idle');
    expect(readGiftDraft(HOST)).toBeNull();
  });

  it('says where an undeletable draft went, and never deletes a sent gift', async () => {
    saveGiftDraft({ ...form, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: look, projectId: 'proj_gift' });
    vi.mocked(deleteGiftProject).mockRejectedValue(new ApiError({ message: 'not deletable', status: 409, code: 'project_not_deletable' }));
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.draft).not.toBeNull());
    await act(() => result.current.startOver());
    expect(result.current.error).toMatch(/stays under Studio projects/);

    saveGiftDraft({ ...form, owner: HOST, idempotencyKey: 'gift-sent-key', presentation: look, projectId: 'proj_sent', sent: { expiresAt: EXPIRES } });
    vi.mocked(deleteGiftProject).mockClear();
    // A gift emailed on an earlier visit opens as a fresh form with a link to it (Docker review), never deleted.
    const sent = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(sent.result.current.lastGift).toEqual({ projectId: 'proj_sent', email: 'bob@example.test', amount: '5', designName: expect.any(String) }));
    expect(sent.result.current.phase).toBe('idle');
    expect(readGiftDraft(HOST)).toBeNull();
    act(() => sent.result.current.reset());
    expect(sent.result.current.phase).toBe('idle');
    expect(deleteGiftProject).not.toHaveBeenCalled();
  });

  // Second funds review, finding 1 (c) and (e).
  it('(c) refuses Start over while a payment for the gift is being confirmed, and keeps the gift', async () => {
    saveGiftDraft({ ...form, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: look, projectId: 'proj_gift' });
    storePendingDeposit('proj_gift', { hash: 'a'.repeat(64), validUntil: Date.now() + 60_000 });
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.draft?.projectId).toBe('proj_gift'));
    expect(result.current.paymentPending).toBe(true);
    await act(() => result.current.startOver());
    expect(deleteGiftProject).not.toHaveBeenCalled();
    expect(result.current.error).toMatch(/payment for this gift is being confirmed/);
    expect(readGiftDraft(HOST)?.projectId).toBe('proj_gift');
    storePendingDeposit('proj_gift', null);
  });

  // Independent frontend review, P3: a wallet request nobody has answered yet leaves no stored payment, so the
  // check above did not see it and Start over could delete the gift under an approval still to come.
  describe('Start over while a wallet request for the gift is outstanding (review P3)', () => {
    const IN_PROGRESS =
      'Your wallet is being asked to approve a payment for this gift (here or in another tab), so it cannot be started over. Answer the wallet first.';
    const draftWithProject = async () => {
      saveGiftDraft({ ...form, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: look, projectId: 'proj_gift' });
      const view = renderHook(() => useSendGift(HOST));
      await waitFor(() => expect(view.result.current.draft?.projectId).toBe('proj_gift'));
      expect(view.result.current.paymentPending, 'no signed payment is stored: the wallet has not answered').toBe(false);
      return view;
    };
    afterEach(() => {
      forgetPaymentLocksForTest();
      delete (navigator as { locks?: unknown }).locks;
    });

    it('in this tab: refused, the gift and its project are kept; once the wallet has answered, Start over works', async () => {
      const { result } = await draftWithProject();
      let answer!: () => void;
      const request = withPaymentLock('proj_gift', HOST, () => new Promise<void>((resolve) => (answer = resolve))); // the wallet window is open
      await act(() => result.current.startOver());
      expect(deleteGiftProject).not.toHaveBeenCalled();
      expect(result.current.error).toBe(IN_PROGRESS);
      expect(readGiftDraft(HOST)?.projectId).toBe('proj_gift');
      answer(); // declined: nothing was paid
      await request;
      vi.mocked(deleteGiftProject).mockResolvedValue({ deleted: true, projectId: 'proj_gift' });
      await act(() => result.current.startOver());
      expect(deleteGiftProject).toHaveBeenCalledWith('proj_gift');
      expect(readGiftDraft(HOST)).toBeNull();
    });

    it("in another tab (the browser's own lock): refused the same way", async () => {
      const locks = installFakeLocks();
      const done = locks.otherTabHolds(`novagift.pay.proj_gift.${HOST}`);
      const { result } = await draftWithProject();
      await act(() => result.current.startOver());
      expect(deleteGiftProject).not.toHaveBeenCalled();
      expect(result.current.error).toBe(IN_PROGRESS);
      expect(readGiftDraft(HOST)?.projectId).toBe('proj_gift');
      done();
    });

    it('in another tab of a browser without Web Locks (the stored lease): refused while the lease is fresh, allowed once it is stale', async () => {
      const lease = `novagift.pay.proj_gift.${HOST}`;
      localStorage.setItem(lease, JSON.stringify({ id: 'another-tab', at: Date.now() }));
      const { result } = await draftWithProject();
      await act(() => result.current.startOver());
      expect(deleteGiftProject).not.toHaveBeenCalled();
      expect(result.current.error).toBe(IN_PROGRESS);
      localStorage.setItem(lease, JSON.stringify({ id: 'another-tab', at: Date.now() - 91_000 }));
      vi.mocked(deleteGiftProject).mockResolvedValue({ deleted: true, projectId: 'proj_gift' });
      await act(() => result.current.startOver());
      expect(deleteGiftProject).toHaveBeenCalledWith('proj_gift');
      localStorage.removeItem(lease);
    });

    it('a wallet request for another gift does not stand in the way', async () => {
      const { result } = await draftWithProject();
      let answer!: () => void;
      const request = withPaymentLock('proj_other', HOST, () => new Promise<void>((resolve) => (answer = resolve)));
      vi.mocked(deleteGiftProject).mockResolvedValue({ deleted: true, projectId: 'proj_gift' });
      await act(() => result.current.startOver());
      expect(deleteGiftProject).toHaveBeenCalledWith('proj_gift');
      answer();
      await request;
    });
  });

  it.each([
    [502, 'horizon_unavailable', undefined, /could not check Stellar for a payment/],
    [409, 'project_not_deletable', 'deposit_found', /cannot be counted \(it came from another wallet\)/],
    [409, 'project_not_deletable', 'deposits_unverified', /history far enough back/],
    [409, 'project_not_deletable', 'gifts_sent', /already started/],
  ])('(c) keeps the gift when the server refuses to delete it (%i %s %s), and says why', async (status, code, reason, words) => {
    saveGiftDraft({ ...form, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: look, projectId: 'proj_gift' });
    vi.mocked(deleteGiftProject).mockRejectedValue(new ApiError({ message: 'refused', status, code, details: { error: code, reason } }));
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.draft).not.toBeNull());
    await act(() => result.current.startOver());
    expect(result.current.error).toMatch(words);
    expect(readGiftDraft(HOST)?.projectId).toBe('proj_gift'); // still there to continue
  });

  // Deposit reservation: a payment the server prepared for the gift may still arrive, or has reached the ledger.
  it.each([
    ['payment_in_progress', 'The gift was not removed and stays under Studio projects, where you can finish it. A payment for it may still be on its way, so it was kept. Try again in a few minutes.'],
    ['has_money_history', 'The gift was not removed and stays under Studio projects, where you can finish it. A payment for it reached Stellar, so it is kept.'],
  ])('(c) Start over keeps the gift when the server refuses to delete it for %s, and says why in its own words', async (reason, words) => {
    saveGiftDraft({ ...form, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: look, projectId: 'proj_gift' });
    vi.mocked(deleteGiftProject).mockRejectedValue(
      new ApiError({ message: 'server words', status: 409, code: 'project_not_deletable', details: { error: 'project_not_deletable', reason, message: 'server words' } }),
    );
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.draft).not.toBeNull());
    await act(() => result.current.startOver());
    expect(result.current.error).toBe(words);
    expect(readGiftDraft(HOST)?.projectId).toBe('proj_gift'); // still there to continue
  });

  it('(c) shows the gift as funded when the check before deleting just recorded its payment', async () => {
    saveGiftDraft({ ...form, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: look, projectId: 'proj_gift' });
    vi.mocked(deleteGiftProject).mockRejectedValue(
      new ApiError({ message: 'funded', status: 409, code: 'project_not_deletable', details: { error: 'project_not_deletable', reason: 'funded' } }),
    );
    api.funding.mockResolvedValue(funded);
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.draft).not.toBeNull());
    await act(() => result.current.startOver());
    expect(result.current.error).toMatch(/found and recorded, so it was kept/);
    expect(result.current.funding?.isFullyFunded).toBe(true);
    expect(readGiftDraft(HOST)?.projectId).toBe('proj_gift');
  });

  it('(e) uses the funding from the deposit answer to send, without fetching it again', async () => {
    api.funding.mockRejectedValue(new Error('refresh failed'));
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    await act(() => result.current.paid(funded));
    expect(api.funding).not.toHaveBeenCalled();
    expect(api.send).toHaveBeenCalledWith('proj_gift', EXPECTED_BOB, { note: form.note, senderName: form.senderName, presentation: look }, 60);
    expect(result.current.phase).toBe('sent');
  });
});

// Round 3, defect 1: a resumed gift can go to a recipient the page is not showing.
describe('a gift changed in Studio after it was started', () => {
  /** The server's project after the owner edited the recipient to Carol in Studio (same 5 XLM). */
  const changedTo = (email: string, status = 'draft', amount = '5') =>
    ({
      id: 'proj_gift',
      ownerWallet: HOST,
      funding: status === 'draft' ? null : funded,
      qrEvent: { presentation: starter },
      recipients: [{ id: 'rec_0', email, amount, status, gift: status === 'draft' ? null : { expiresAt: EXPIRES, redeemedAt: null, destination: null, payout: null } }],
    }) as unknown as ProjectDetail;

  it('the reviewer\'s sequence: stops with the notice, and nothing is prepared, paid or sent', async () => {
    savedUnsent(); // started for bob, payment unfinished
    api.project.mockReset().mockResolvedValue(changedTo('carol@example.test'));
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.phase).toBe('changed'));
    expect(result.current.changed).toEqual([{ email: 'carol@example.test', amount: '5' }]);
    // Continue sending: checks again and stops again.
    await act(() => result.current.start(form, look));
    expect(result.current.phase).toBe('changed');
    expect(api.add).not.toHaveBeenCalled();
    expect(api.prepare).not.toHaveBeenCalled();
    expect(api.send).not.toHaveBeenCalled();
    expect(result.current.autoPay).toBe(false);
    expect(readGiftDraft(HOST)?.email).toBe('bob@example.test');
  });

  it('choosing the Studio version shows Carol, waits for Continue, then sends with Carol as expected', async () => {
    savedUnsent();
    api.project.mockReset().mockResolvedValue(changedTo('carol@example.test'));
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.phase).toBe('changed'));
    act(() => result.current.takeStudioVersion());
    expect(result.current.phase).toBe('resume'); // the sender presses Continue; nothing runs by itself
    expect(result.current.draft).toMatchObject({ email: 'carol@example.test', amount: '5' });
    expect(api.prepare).not.toHaveBeenCalled();
    await act(() => result.current.start(form, look));
    expect(result.current.phase).toBe('paying');
    await act(() => result.current.paid(funded));
    expect(api.send).toHaveBeenCalledWith('proj_gift', [{ email: 'carol@example.test', amountAtomic: '50000000' }], { note: form.note, senderName: form.senderName, presentation: look }, 60);
    expect(result.current.draft).toMatchObject({ email: 'carol@example.test', sent: { expiresAt: EXPIRES } });
  });

  it('a gift already emailed to Carol names Carol, never the draft\'s Bob', async () => {
    savedUnsent();
    api.project.mockReset().mockResolvedValue(changedTo('carol@example.test', 'issued'));
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.phase).toBe('sent'));
    expect(result.current.draft).toMatchObject({ email: 'carol@example.test', amount: '5' });
    expect(readLastGift(HOST)).toMatchObject({ email: 'carol@example.test' });
  });

  it('a send refused with recipients_changed reads the project again and shows the same notice', async () => {
    api.send.mockRejectedValue(new ApiError({ message: 'changed', status: 409, code: 'recipients_changed' }));
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    api.project.mockReset().mockResolvedValue(changedTo('carol@example.test'));
    await act(() => result.current.paid(funded));
    expect(result.current.phase).toBe('changed');
    expect(result.current.changed).toEqual([{ email: 'carol@example.test', amount: '5' }]);
    expect(result.current.error).toBeNull();
    expect(api.send).toHaveBeenCalledTimes(1);
  });

  it('follow-up: Start a new gift is refused while a payment for the gift is held, and the gift is kept', async () => {
    savedUnsent();
    storePendingDeposit('proj_gift', { hash: 'd'.repeat(64), validUntil: Date.now() + 60_000 });
    api.project.mockReset().mockResolvedValue(changedTo('carol@example.test'));
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.phase).toBe('changed'));
    expect(result.current.paymentPending).toBe(true);
    act(() => result.current.startNewGift());
    expect(result.current.phase).toBe('changed');
    expect(readGiftDraft(HOST)?.projectId).toBe('proj_gift');
    expect(result.current.error).toBe('A payment for this gift is still being checked, so a new gift cannot be started until it is settled.');
    storePendingDeposit('proj_gift', null);
  });

  it('follow-up: the notice knows the funds the gift already holds', async () => {
    savedUnsent();
    api.project.mockReset().mockResolvedValue({ ...changedTo('carol@example.test'), funding: funded } as ProjectDetail);
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.phase).toBe('changed'));
    expect(result.current.changedPaidAtomic).toBe(funded.fundedAtomic);
  });

  it('follow-up: a gift emailed from Studio to several recipients records them, and the last-gift link names none of the draft', async () => {
    savedUnsent();
    const issued = (id: string, email: string, amount: string) => ({ id, email, amount, status: 'issued', gift: { expiresAt: EXPIRES, redeemedAt: null, destination: null, payout: null } });
    api.project.mockReset().mockResolvedValue({
      id: 'proj_gift', ownerWallet: HOST, funding: funded,
      qrEvent: { presentation: starter },
      recipients: [issued('rec_0', 'carol@example.test', '5'), issued('rec_1', 'dave@example.test', '3'), { id: 'rec_2', email: 'erin@example.test', amount: '2', status: 'draft', gift: null }],
    } as unknown as ProjectDetail);
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.phase).toBe('sent'));
    expect(result.current.draft?.sentTo).toEqual([
      { email: 'carol@example.test', amount: '5' },
      { email: 'dave@example.test', amount: '3' },
    ]);
    expect(readLastGift(HOST)).toEqual({ projectId: 'proj_gift', email: '2 recipients', amount: '8', designName: expect.any(String) });
  });

  it('Start a new gift leaves the changed one in Studio and clears the builder', async () => {
    savedUnsent();
    api.project.mockReset().mockResolvedValue(changedTo('carol@example.test'));
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.phase).toBe('changed'));
    act(() => result.current.startNewGift());
    expect(result.current.phase).toBe('idle');
    expect(readGiftDraft(HOST)).toBeNull();
    expect(deleteGiftProject).not.toHaveBeenCalled();
  });
});

// Round 3, defect 2: the wallet is asked by itself only right after the sender's own click, never over a held payment.
describe('a read that was started before the sender went on (review N13)', () => {
  const lost = new ApiError({ message: 'Could not reach NovaGift.', isNetworkError: true });

  it('fails late, after Continue reached the payment: no error appears over a payment that works', async () => {
    savedUnsent();
    let fail!: () => void;
    api.project.mockReset().mockReturnValueOnce(new Promise((_, refuse) => (fail = () => refuse(lost)))).mockResolvedValue(project(1));
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(api.project).toHaveBeenCalledTimes(1));
    await act(() => result.current.start(form, look));
    expect(result.current.phase).toBe('paying');
    await act(async () => fail());
    expect(result.current.error).toBeNull();
    expect(result.current.phase).toBe('paying');
  });

  it('what was paid counts as unknown again while Continue reads the gift once more', async () => {
    savedUnsent();
    let answer!: () => void;
    api.project.mockReset().mockResolvedValueOnce(project(1)).mockReturnValueOnce(new Promise((done) => (answer = () => done(project(1)))));
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.moneyKnown).toBe(true));
    let going!: Promise<void>;
    await act(async () => { going = result.current.start(form, look); });
    expect(result.current.phase).toBe('working');
    expect(result.current.moneyKnown).toBe(false);
    await act(async () => { answer(); await going; });
    expect(result.current.phase).toBe('paying');
    expect(result.current.moneyKnown).toBe(true);
  });

  it('a gift being created is read by its own steps alone', async () => {
    let fail = () => {};
    api.project.mockReset().mockResolvedValueOnce(project(0)).mockImplementation(() => new Promise((_, refuse) => (fail = () => refuse(lost))));
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    expect(result.current.phase).toBe('paying');
    await act(async () => fail());
    expect(result.current.error).toBeNull();
  });
});

describe('an explicit press ends the reads that were started before it (review 4, S5)', () => {
  const lost = new ApiError({ message: 'Could not reach NovaGift.', isNetworkError: true });
  const partPaid = () => ({ ...project(1), funding: makeFunding({ required: 5, funded: 2 }) }) as ProjectDetail;
  /** Reload: the page's own read is on its way, and Continue is pressed; each read is answered by the test. */
  async function continued() {
    savedUnsent();
    const answers: Array<{ done: (p: ProjectDetail) => void; refuse: (e: unknown) => void }> = [];
    api.project.mockReset().mockImplementation(() => new Promise((done, refuse) => answers.push({ done, refuse })));
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(answers).toHaveLength(1));
    let going!: Promise<void>;
    await act(async () => { going = result.current.start(form, look); });
    expect(answers).toHaveLength(2);
    return { result, older: answers[0], own: answers[1], finish: async (p: ProjectDetail) => { await act(async () => { answers[1].done(p); await going; }); } };
  }

  it('an older "nothing paid" does not turn "checking" into "approve" while the press reads the gift', async () => {
    const { result, older, finish } = await continued();
    await act(async () => older.done(project(1)));
    expect([result.current.phase, result.current.moneyKnown]).toEqual(['working', false]);
    await finish({ ...project(1), funding: funded } as ProjectDetail); // the deposit had landed meanwhile
    expect(result.current.phase).toBe('sent');
    expect(api.prepare).not.toHaveBeenCalled();
  });

  it('an older list with another recipient does not stand over what the press read', async () => {
    const { result, older, finish } = await continued();
    const other = { ...project(1), recipients: [{ ...project(1).recipients[0], email: 'carol@example.test' }] } as ProjectDetail;
    await act(async () => older.done(other));
    expect([result.current.phase, result.current.changed]).toEqual(['working', null]);
    await finish(project(1)); // changed back before the press
    expect([result.current.phase, result.current.changed]).toEqual(['paying', null]);
  });

  it('an older failure says nothing, and the read of the press decides', async () => {
    const { result, older, finish } = await continued();
    await act(async () => older.refuse(lost));
    expect(result.current.error).toBeNull();
    await finish(partPaid());
    expect([result.current.phase, result.current.moneyKnown, result.current.error]).toEqual(['paying', true, null]);
  });

  it('a rest that was read before counts as unknown while the press reads it again', async () => {
    savedUnsent();
    let answer!: (p: ProjectDetail) => void;
    api.project.mockReset().mockResolvedValueOnce(partPaid()).mockReturnValueOnce(new Promise((done) => (answer = done)));
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.phase).toBe('paying'));
    expect(result.current.moneyKnown).toBe(true);
    let going!: Promise<void>;
    await act(async () => { going = result.current.start(form, look); });
    expect([result.current.phase, result.current.moneyKnown]).toEqual(['working', false]);
    await act(async () => { answer({ ...project(1), funding: funded } as ProjectDetail); await going; });
    expect(result.current.phase).toBe('sent');
  });

  it.each(['the payment step reports a payment', 'Start over is refused'])('also when %s: an older read that fails afterwards says nothing', async (press) => {
    savedUnsent();
    let fail!: () => void;
    api.project.mockReset().mockReturnValueOnce(new Promise((_, refuse) => (fail = () => refuse(lost)))).mockResolvedValue(project(1));
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(api.project).toHaveBeenCalledTimes(1));
    if (press === 'Start over is refused') {
      vi.mocked(deleteGiftProject).mockRejectedValueOnce(new ApiError({ message: 'Kept', status: 409, code: 'project_not_deletable', details: { reason: 'has_money_history' } }));
      await act(() => result.current.startOver());
      expect(result.current.error).toMatch(/reached Stellar/);
    } else await act(() => result.current.paid(makeFunding({ required: 5, funded: 2 })));
    const { error, phase, funding } = result.current;
    await act(async () => fail());
    expect([result.current.error, result.current.phase, result.current.funding]).toEqual([error, phase, funding]);
  });

  it('back on a wallet whose gift was read before, what was paid is read again', async () => {
    savedUnsent();
    api.project.mockReset().mockResolvedValueOnce(project(1)).mockReturnValue(new Promise(() => {}));
    const { result, rerender } = renderHook(({ owner }) => useSendGift(owner), { initialProps: { owner: HOST } });
    await waitFor(() => expect(result.current.moneyKnown).toBe(true));
    rerender({ owner: GUEST_A });
    expect(result.current.phase).toBe('idle');
    rerender({ owner: HOST });
    await waitFor(() => expect(result.current.phase).toBe('resume'));
    expect(result.current.moneyKnown).toBe(false);
  });
});

describe('the one recipient was removed in Studio before the payment (review 4, S3)', () => {
  const emptied = (funding: ProjectDetail['funding'] = null) => ({ ...project(0), funding }) as ProjectDetail;

  it.each([
    ['its payment had been prepared', { ...form, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: look, projectId: 'proj_gift' }, unfunded],
    ['this form had added the recipient, and preparing failed', null, null],
  ])('%s: the page says so and waits for a choice; Continue adds nobody', async (_why, saved, funding) => {
    if (saved) saveGiftDraft(saved);
    else {
      api.prepare.mockRejectedValueOnce(new ApiError({ message: 'Could not reach NovaGift.', isNetworkError: true }));
      const first = renderHook(() => useSendGift(HOST));
      await act(() => first.result.current.start(form, look));
      expect(api.add).toHaveBeenCalledTimes(1);
      first.unmount();
    }
    api.add.mockClear();
    api.prepare.mockClear();
    api.project.mockReset().mockResolvedValue(emptied(funding));
    clearSessionToken(); // nothing is read before the press
    api.login.mockResolvedValue({ token: fakeSessionToken(HOST), publicKey: HOST } as Awaited<ReturnType<typeof loginWithWallet>>);
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.phase).toBe('resume'));
    await act(() => result.current.start(form, look));
    expect([result.current.phase, result.current.changed]).toEqual(['changed', []]);
    for (const call of [api.add, api.prepare, api.send]) expect(call).not.toHaveBeenCalled();
    expect(result.current.autoPay).toBe(false);
    act(() => result.current.startNewGift());
    expect(result.current.phase).toBe('idle');
  });

  it('it shows as soon as the page has read the project, with what was already paid', async () => {
    savedUnsent();
    api.project.mockReset().mockResolvedValue(emptied(funded));
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.phase).toBe('changed'));
    expect([result.current.changed, result.current.changedPaidAtomic]).toEqual([[], '50000000']);
  });

  it('a project that never had its recipient still gets the one of this form', async () => {
    api.add.mockRejectedValueOnce(new ApiError({ message: 'Could not reach NovaGift.', isNetworkError: true }));
    api.project.mockReset().mockResolvedValue(project(0));
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    expect(result.current.phase).toBe('resume');
    await act(() => result.current.start(form, look));
    expect(api.add).toHaveBeenCalledTimes(2);
    expect(result.current.phase).toBe('paying');
  });
});

describe('a payment that was being checked is settled elsewhere (review 4, S9)', () => {
  const held = { hash: 'e'.repeat(64), validUntil: Date.now() + 60_000 };
  afterEach(() => storePendingDeposit('proj_gift', null));
  /** Back on the page while an earlier visit still records the payment: the gift reads as unpaid, its payment as held. */
  async function whileRecorded() {
    savedUnsent();
    storePendingDeposit('proj_gift', held);
    api.project.mockReset().mockResolvedValue(project(1));
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.moneyKnown).toBe(true));
    expect([result.current.phase, result.current.paymentPending]).toEqual(['resume', true]);
    return result;
  }

  it('the project is read again, and until then nothing is called due', async () => {
    const result = await whileRecorded();
    let answer!: (p: ProjectDetail) => void;
    api.project.mockReset().mockReturnValue(new Promise((done) => (answer = done)));
    act(() => storePendingDeposit('proj_gift', null));
    expect([result.current.paymentPending, result.current.moneyKnown]).toEqual([false, false]);
    expect(api.project).toHaveBeenCalledTimes(1);
    await act(async () => answer({ ...project(1), funding: funded } as ProjectDetail));
    expect([result.current.phase, result.current.moneyKnown, result.current.funding]).toEqual(['resume', true, funded]);
    await act(() => result.current.start(form, look));
    expect(api.prepare).not.toHaveBeenCalled();
    expect(api.send).toHaveBeenCalledTimes(1);
  });

  it('the earlier visit has sent the gift by then: it shows as sent', async () => {
    const result = await whileRecorded();
    api.project.mockResolvedValue(emailedProject());
    await act(async () => storePendingDeposit('proj_gift', null));
    expect(result.current.phase).toBe('sent');
  });

  it('the project cannot be read: the page says so and still calls nothing due', async () => {
    const result = await whileRecorded();
    api.project.mockRejectedValue(new ApiError({ message: 'Could not reach NovaGift.', isNetworkError: true }));
    await act(async () => storePendingDeposit('proj_gift', null));
    expect([result.current.phase, result.current.moneyKnown, result.current.error]).toEqual(['resume', false, 'Could not reach NovaGift.']);
  });

  it('settled in another tab while the payment step of a gift made here is on screen: read again too', async () => {
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    expect(result.current.phase).toBe('paying');
    act(() => storePendingDeposit('proj_gift', held));
    api.project.mockClear().mockResolvedValue({ ...project(1), funding: funded } as ProjectDetail);
    await act(async () => storePendingDeposit('proj_gift', null));
    expect(api.project).toHaveBeenCalledTimes(1);
    expect([result.current.phase, result.current.moneyKnown, result.current.funding]).toEqual(['resume', true, funded]);
  });

  it('settled while a press reads the gift: no second read beside it', async () => {
    const result = await whileRecorded();
    let answer!: (p: ProjectDetail) => void;
    api.project.mockReset().mockReturnValue(new Promise((done) => (answer = done)));
    let going!: Promise<void>;
    await act(async () => { going = result.current.start(form, look); });
    await act(async () => storePendingDeposit('proj_gift', null));
    expect(api.project).toHaveBeenCalledTimes(1);
    expect(result.current.moneyKnown).toBe(false);
    await act(async () => { answer({ ...project(1), funding: funded } as ProjectDetail); await going; });
    expect(result.current.phase).toBe('sent');
  });

  it('settled by the payment step on this page: its own answer sends the gift, once, without another read', async () => {
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    act(() => storePendingDeposit('proj_gift', held));
    api.project.mockClear();
    await act(async () => {
      storePendingDeposit('proj_gift', null);
      await result.current.paid(funded);
    });
    expect(api.project).not.toHaveBeenCalled();
    expect(api.send).toHaveBeenCalledTimes(1);
    expect([result.current.phase, result.current.error]).toEqual(['sent', null]);
  });
});

describe('a creation that is asked for again (review 4, S4)', () => {
  const lost = new ApiError({ message: 'Could not reach NovaGift.', isNetworkError: true });
  /** A read the test answers itself. */
  const held = () => {
    let done!: (value: ProjectDetail) => void, refuse!: (error: unknown) => void;
    const promise = new Promise<ProjectDetail>((yes, no) => ([done, refuse] = [yes, no]));
    return { promise, done, refuse };
  };

  it('after a lost answer the gift may exist and be paid: that counts as unknown until it is read, also when the read fails', async () => {
    const [first, second] = [held(), held()];
    api.create.mockRejectedValueOnce(lost);
    api.project.mockReset().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    expect([result.current.phase, result.current.moneyKnown]).toEqual(['resume', false]);

    let going!: Promise<void>;
    await act(async () => { going = result.current.start(form, look); });
    expect(api.project).toHaveBeenCalledTimes(1); // the key gave the first project back; its money is being read
    expect([result.current.phase, result.current.moneyKnown]).toEqual(['working', false]);
    await act(async () => { first.refuse(lost); await going; });
    expect([result.current.phase, result.current.moneyKnown]).toEqual(['resume', false]);

    await act(async () => { going = result.current.start(form, look); });
    await act(async () => { second.done({ ...project(1), funding: funded } as ProjectDetail); await going; });
    expect(api.prepare).not.toHaveBeenCalled(); // paid already: sent, and nothing asked of the wallet
    expect(result.current.phase).toBe('sent');
  });

  it('a gift of an earlier visit without a project is unknown too, also while signing in', async () => {
    saveGiftDraft({ ...form, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: look });
    clearSessionToken();
    api.login.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.phase).toBe('resume'));
    expect(result.current.moneyKnown).toBe(false);
    await act(async () => { void result.current.start(form, look); });
    expect([result.current.step, result.current.moneyKnown]).toEqual(['Signing in with your wallet…', false]);
    expect(api.create).not.toHaveBeenCalled();
  });

  it('a first press asks for the payment as before, also after a sign-in that was declined: nothing was created yet', async () => {
    clearSessionToken();
    api.login.mockRejectedValueOnce(new Error('declined')).mockResolvedValue({ token: fakeSessionToken(HOST), publicKey: HOST } as Awaited<ReturnType<typeof loginWithWallet>>);
    const read = held();
    api.project.mockReset().mockReturnValueOnce(read.promise).mockResolvedValue(project(1));
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    expect([result.current.phase, result.current.moneyKnown]).toEqual(['resume', true]);
    let going!: Promise<void>;
    await act(async () => { going = result.current.start(form, look); });
    expect([result.current.draft?.projectId, result.current.moneyKnown]).toEqual(['proj_gift', true]); // made just now
    await act(async () => { read.done(project(0)); await going; });
    expect([result.current.phase, result.current.autoPay]).toEqual(['paying', true]);
  });
});

describe('automatic payment request', () => {
  it.each([
    ['pending', { hash: 'd'.repeat(64), validUntil: Date.now() + 60_000 }],
    ['unresolved', { hash: 'd'.repeat(64), validUntil: Date.now() - 60_000, unresolved: true }],
  ])('is not armed when a payment for the gift is %s', async (_state, held) => {
    savedUnsent();
    storePendingDeposit('proj_gift', held);
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    expect(result.current.phase).toBe('paying');
    expect(result.current.autoPay).toBe(false);
    storePendingDeposit('proj_gift', null);
  });

  it('is armed after the sender\'s click when nothing is held, and used up once', async () => {
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    expect(result.current.autoPay).toBe(true);
    act(() => result.current.autoPayUsed());
    expect(result.current.autoPay).toBe(false);
  });
});

// Review round 4, items A3 and B.
describe('review round 4 (front door)', () => {
  const funded5for7 = () =>
    ({
      id: 'proj_gift',
      ownerWallet: HOST,
      funding: makeFunding({ required: 5, funded: 5 }), // prepared and paid for 5 XLM, then changed to 7 in Studio
      recipients: [{ id: 'rec_0', email: 'bob@example.test', amount: '7', status: 'draft', gift: null }],
    }) as unknown as ProjectDetail;

  it('B: Continue with the Studio version on a funded gift prepares again (keeping the look), shows the rest due and waits for the click', async () => {
    savedUnsent();
    api.project.mockReset().mockResolvedValue(funded5for7());
    api.send.mockRejectedValue(new ApiError({ message: 'changed', status: 409, code: 'prepare_again' }));
    api.prepare.mockResolvedValue({ funding: makeFunding({ required: 7, funded: 5 }), totalAtomic: '70000000', recipients: 1, newWalletMinAtomic: '30000000' });
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.phase).toBe('changed'));
    act(() => result.current.takeStudioVersion());
    await act(() => result.current.start(form, look));
    expect(api.prepare).toHaveBeenCalledTimes(1);
    expect(api.prepare).toHaveBeenCalledWith('proj_gift', {}); // nothing about the look: the stored one stays
    expect(result.current.phase).toBe('paying');
    expect(result.current.funding).toMatchObject({ fundedAtomic: '50000000', isFullyFunded: false });
    expect(result.current.autoPay).toBe(false); // never an automatic wallet request
    expect(result.current.error).toBeNull();
  });

  it('A3: Pay again on the front door is remembered with the gift', async () => {
    savedUnsent();
    api.project.mockReset().mockResolvedValue(project(1));
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.draft).not.toBeNull());
    act(() => result.current.markPaidAgain());
    expect(readGiftDraft(HOST)?.paidAgain).toBe(true);
    expect(result.current.draft?.paidAgain).toBe(true);
  });
});

describe('review round 4: a payment recorded after the gift was emailed', () => {
  it('changes nothing: the gift is not emailed again', async () => {
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    await act(() => result.current.paid(funded));
    expect(result.current.phase).toBe('sent');
    await act(() => result.current.paid(makeFunding({ required: 5, funded: 10 }))); // e.g. the replaced payment, found later
    expect(api.send).toHaveBeenCalledTimes(1);
    expect(result.current.draft?.sent).toEqual({ expiresAt: EXPIRES });
  });
});

describe('review round 5 (front door)', () => {
  /** Paid 5 XLM, then lowered to 3 XLM in Studio: the ledger still reads 5 until it is prepared again. */
  const lowered = (email = 'bob@example.test') =>
    ({
      id: 'proj_gift',
      ownerWallet: HOST,
      funding: makeFunding({ required: 5, funded: 5 }),
      recipients: [{ id: 'rec_0', email, amount: '3', status: 'draft', gift: null }],
    }) as unknown as ProjectDetail;

  it('item 5: a Studio edit between prepare-again and its send is handled exactly as send() does', async () => {
    savedUnsent();
    api.project.mockReset().mockResolvedValue(lowered());
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.phase).toBe('changed'));
    act(() => result.current.takeStudioVersion());
    api.send
      .mockRejectedValueOnce(new ApiError({ message: 'prepare', status: 409, code: 'prepare_again' }))
      .mockRejectedValueOnce(new ApiError({ message: 'The recipients changed since this page was loaded', status: 409, code: 'recipients_changed' }));
    api.prepare.mockResolvedValue({ funding: makeFunding({ required: 3, funded: 5 }), totalAtomic: '30000000', recipients: 1, newWalletMinAtomic: '30000000' });
    // Continue reads the project as shown (Bob); after the refused send it reads Carol (edited in Studio meanwhile).
    api.project.mockReset().mockResolvedValueOnce(lowered()).mockResolvedValue(lowered('carol@example.test'));
    await act(() => result.current.start(form, look));
    expect(api.prepare).toHaveBeenCalledWith('proj_gift', {});
    expect(api.send).toHaveBeenCalledTimes(2);
    expect(result.current.phase).toBe('changed');
    expect(result.current.changed).toEqual([{ email: 'carol@example.test', amount: '3' }]);
    expect(result.current.error).toBeNull();
  });

});

// Outside review B2: the project's ledger keeps the total it was last prepared for, until it is prepared again.
describe('a gift whose amount changed after its funding was prepared (review B2)', () => {
  /** Prepared for 10 XLM, 5 of it paid; then the recipient's amount was lowered in Studio, and nothing was prepared again. */
  const prepared10paid5 = (amount: string) =>
    ({
      id: 'proj_gift',
      ownerWallet: HOST,
      funding: makeFunding({ required: 10, funded: 5 }),
      recipients: [{ id: 'rec_0', email: 'bob@example.test', amount, status: 'draft', gift: null }],
    }) as unknown as ProjectDetail;
  const saved = (amount: string) =>
    saveGiftDraft({ ...form, amount, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: look, projectId: 'proj_gift' });
  const preparedFor = (required: number) =>
    api.prepare.mockResolvedValue({ funding: makeFunding({ required, funded: 5 }), totalAtomic: String(required * 10_000_000), recipients: 1, newWalletMinAtomic: '30000000' });

  it('what was paid covers the new amount: Continue prepares it again and emails it, and never offers a payment', async () => {
    saved('10');
    api.project.mockReset().mockResolvedValue(prepared10paid5('5'));
    preparedFor(5);
    const shown: string[] = []; // every phase the page went through
    const { result } = renderHook(() => {
      const sender = useSendGift(HOST);
      shown.push(sender.phase);
      return sender;
    });
    await waitFor(() => expect(result.current.phase).toBe('changed'));
    act(() => result.current.takeStudioVersion());
    await act(() => result.current.start(form, look));
    expect(shown).not.toContain('paying');
    expect(api.prepare.mock.calls).toEqual([['proj_gift', {}]]); // money is in: nothing about the look
    expect(api.send).toHaveBeenCalledTimes(1);
    expect(api.send).toHaveBeenCalledWith('proj_gift', EXPECTED_BOB, { note: form.note, senderName: form.senderName, presentation: look }, 60);
    expect(result.current.phase).toBe('sent');
    expect(result.current.autoPay).toBe(false);
  });

  it('opened again with the old total still on the project: waits for Continue, with no payment on screen', async () => {
    saved('5'); // the Studio version was taken before the page was left
    api.project.mockReset().mockResolvedValue(prepared10paid5('5'));
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.funding).not.toBeNull());
    expect(result.current.phase).toBe('resume');
    expect(result.current.designLocked).toBe(true); // money is in
  });

  it('part of the new amount is still due: only the difference the server confirmed is shown, and the click is the sender\'s', async () => {
    saved('7');
    api.project.mockReset().mockResolvedValue(prepared10paid5('7'));
    preparedFor(7);
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    expect(api.prepare.mock.calls).toEqual([['proj_gift', {}]]);
    expect(result.current.phase).toBe('paying');
    expect(result.current.funding?.deposit?.amountDueAtomic).toBe('20000000');
    expect(result.current.autoPay).toBe(false);
    expect(api.send).not.toHaveBeenCalled();
  });

  it('when it cannot be prepared again, the old total is not offered: the sender can try again', async () => {
    saved('5');
    api.project.mockReset().mockResolvedValue(prepared10paid5('5'));
    api.prepare.mockRejectedValue(new ApiError({ message: 'The server did not answer', status: 503 }));
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    expect(result.current.phase).toBe('resume');
    expect(result.current.error).not.toBeNull();
    expect(api.send).not.toHaveBeenCalled();
  });
});

// Outside review S4: another tab or person changes the list after this page read it.
describe('a total that changed elsewhere never reaches the wallet unseen (review S4)', () => {
  const bob = { id: 'rec_0', email: 'bob@example.test', amount: '5', status: 'draft', gift: null };
  const carol = { id: 'rec_1', email: 'carol@example.test', amount: '5', status: 'draft', gift: null };
  const listing = (rows: unknown[], funding: ReturnType<typeof makeFunding> | null = null) =>
    ({ id: 'proj_gift', ownerWallet: HOST, funding, recipients: rows }) as unknown as ProjectDetail;
  const both = [{ email: 'bob@example.test', amount: '5' }, { email: 'carol@example.test', amount: '5' }];
  const total = (required: number, funded = 0) => ({ funding: makeFunding({ required, funded }), totalAtomic: String(required * 10_000_000), recipients: 2, newWalletMinAtomic: '30000000' });

  it('a recipient added between the page\'s read and its prepare: the list is shown, and the wallet is not asked', async () => {
    savedUnsent();
    clearSessionToken(); // nothing is read before Continue
    api.login.mockResolvedValue({ token: fakeSessionToken(HOST), publicKey: HOST } as Awaited<ReturnType<typeof loginWithWallet>>);
    api.project.mockReset().mockResolvedValueOnce(listing([bob])).mockResolvedValue(listing([bob, carol], makeFunding({ required: 10, funded: 0 })));
    api.prepare.mockResolvedValue(total(10));
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    expect(result.current.phase).toBe('changed');
    expect(result.current.changed).toEqual(both);
    expect(result.current.autoPay).toBe(false);
    expect(api.send).not.toHaveBeenCalled();
  });

  it('the list cannot be read after that: no payment is offered, and the next try reads it first', async () => {
    savedUnsent();
    clearSessionToken();
    api.login.mockResolvedValue({ token: fakeSessionToken(HOST), publicKey: HOST } as Awaited<ReturnType<typeof loginWithWallet>>);
    api.project.mockReset().mockResolvedValueOnce(listing([bob])).mockRejectedValueOnce(new Error('Offline'));
    api.prepare.mockResolvedValue(total(10));
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    expect(result.current.phase).toBe('resume');
    expect(result.current.autoPay).toBe(false);
    expect(result.current.error).not.toBeNull();
    api.project.mockResolvedValue(listing([bob, carol], makeFunding({ required: 10, funded: 0 })));
    await act(() => result.current.start(form, look));
    expect(result.current.phase).toBe('changed');
    expect(api.prepare).toHaveBeenCalledTimes(1);
  });

  it('changed and changed back meanwhile: Continue waits for the sender, and the wallet is not asked by itself', async () => {
    savedUnsent();
    clearSessionToken();
    api.login.mockResolvedValue({ token: fakeSessionToken(HOST), publicKey: HOST } as Awaited<ReturnType<typeof loginWithWallet>>);
    api.project.mockReset().mockResolvedValue(listing([bob], null));
    api.prepare.mockResolvedValueOnce(total(10));
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    expect(result.current.phase).toBe('resume');
    expect(result.current.autoPay).toBe(false);
    await act(() => result.current.start(form, look)); // prepared for 5 XLM now
    expect(result.current.phase).toBe('paying');
    expect(result.current.autoPay).toBe(true);
  });

  it('the payment step hears a new total while it is on screen: the list is shown in its place', async () => {
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    expect(result.current.phase).toBe('paying');
    api.project.mockReset().mockResolvedValue(listing([bob, carol], makeFunding({ required: 10, funded: 0 })));
    await act(() => result.current.paid(makeFunding({ required: 10, funded: 0 }))); // what it read before asking the wallet
    expect(result.current.phase).toBe('changed');
    expect(result.current.changed).toEqual(both);
    expect(api.send).not.toHaveBeenCalled();
  });

  it('a recipient added while a part-paid gift is prepared again is shown before any rest is due', async () => {
    saveGiftDraft({ ...form, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: look, projectId: 'proj_gift' });
    api.project.mockReset()
      .mockResolvedValueOnce(listing([bob], makeFunding({ required: 8, funded: 3 }))) // on opening the page
      .mockResolvedValueOnce(listing([bob], makeFunding({ required: 8, funded: 3 }))) // on Continue
      .mockResolvedValue(listing([bob, carol], makeFunding({ required: 10, funded: 3 })));
    api.prepare.mockResolvedValue(total(10, 3));
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.funding).not.toBeNull());
    await act(() => result.current.start(form, look));
    expect(result.current.phase).toBe('changed');
    expect(result.current.changed).toEqual(both);
    expect(result.current.changedPaidAtomic).toBe('30000000');
  });
});

// Outside review B1. Since review 4 the server honours a creation key for as long as its project exists, however old it is.
describe('a gift taken further in another tab after its creation answer was lost here (review B1)', () => {
  const started = (): GiftDraft => ({ ...form, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: look });
  /** This tab: the gift was started, and the answer that names its project never arrived. */
  const olderTab = async () => {
    saveGiftDraft(started());
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(result.current.phase).toBe('resume'));
    expect(result.current.draft?.projectId).toBeUndefined();
    return result;
  };

  it('sent from the other tab: Continue here shows it as sent, and makes no second project', async () => {
    const result = await olderTab();
    saveGiftDraft({ ...started(), projectId: 'proj_gift', sent: { expiresAt: EXPIRES } });
    api.project.mockReset().mockResolvedValue(emailedProject());
    await act(() => result.current.start(form, look));
    expect(api.create).not.toHaveBeenCalled();
    expect(api.prepare).not.toHaveBeenCalled();
    expect(api.send).not.toHaveBeenCalled();
    expect(result.current.phase).toBe('sent');
    expect(readGiftDraft(HOST)).toMatchObject({ projectId: 'proj_gift', sent: { expiresAt: EXPIRES } });
  });

  it('only created there: Continue here goes on with that project', async () => {
    const result = await olderTab();
    saveGiftDraft({ ...started(), projectId: 'proj_gift' });
    api.project.mockReset().mockResolvedValue(project(1));
    await act(() => result.current.start(form, look));
    expect(api.create).not.toHaveBeenCalled();
    expect(api.project).toHaveBeenCalledTimes(1); // by the press alone
    expect(api.prepare).toHaveBeenCalledWith('proj_gift', expect.anything());
    expect(result.current.phase).toBe('paying');
  });

  it('changed there since: what it reads now is shown here before anything is paid', async () => {
    const result = await olderTab();
    saveGiftDraft({ ...started(), amount: '9', projectId: 'proj_gift' });
    api.project.mockReset().mockResolvedValue({ ...project(1), recipients: [{ id: 'rec_0', email: form.email, amount: '9', status: 'draft', gift: null }] } as unknown as ProjectDetail);
    await act(() => result.current.start(form, look));
    expect(api.create).not.toHaveBeenCalled();
    expect(result.current.phase).toBe('changed');
    expect(result.current.changed).toEqual([{ email: 'bob@example.test', amount: '9' }]);
  });

  it('another gift stored meanwhile is not taken for this one', async () => {
    const result = await olderTab();
    saveGiftDraft({ ...started(), idempotencyKey: 'gift-other-key', projectId: 'proj_other' });
    await act(() => result.current.start(form, look));
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: 'gift-saved-key' }));
    expect(result.current.draft?.projectId).toBe('proj_gift');
  });

  it('sent and left there, tried again here two days later: the server gives the first project back, and it shows as sent (review 4, B1)', async () => {
    const result = await olderTab();
    clearGiftDraft(HOST); // the other tab sent it and went on to the next gift: nothing is stored of this one any more
    api.project.mockReset().mockResolvedValue(emailedProject());
    await act(() => result.current.start(form, look));
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: 'gift-saved-key' }));
    expect(result.current.phase).toBe('sent');
    expect(result.current.draft).toMatchObject({ projectId: 'proj_gift', email: 'bob@example.test', sent: { expiresAt: EXPIRES } });
    for (const call of [api.add, api.prepare, api.send]) expect(call).not.toHaveBeenCalled();
    expect(result.current.autoPay).toBe(false);
  });
});

// Rehearsal P2 and P3: the stored draft is one per wallet and shared by every tab, so its sent mark can be another gift's.
describe('gifts open in two tabs (rehearsal P2 and P3)', () => {
  it('P2: another gift emailed from another tab meanwhile does not stop this paid gift being emailed', async () => {
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    expect(result.current.phase).toBe('paying');
    // The other tab started a second gift and emailed it: the one stored draft is now that gift, marked sent.
    saveGiftDraft({ ...form, email: 'carol@example.test', owner: HOST, idempotencyKey: 'gift-other-key', presentation: look, projectId: 'proj_other', sent: { expiresAt: EXPIRES } });
    await act(() => result.current.paid(funded));
    expect(api.send).toHaveBeenCalledTimes(1);
    expect(api.send).toHaveBeenCalledWith('proj_gift', EXPECTED_BOB, { note: form.note, senderName: form.senderName, presentation: look }, 60);
    expect(result.current.phase).toBe('sent');
    expect(result.current.draft).toMatchObject({ projectId: 'proj_gift', email: 'bob@example.test', sent: { expiresAt: EXPIRES } });
  });

  it('P3: the same gift emailed from another tab meanwhile ends on "emailed" here, with no second email and without asking the wallet', async () => {
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    act(() => result.current.autoPayUsed()); // the payment step used the auto-start up: the other tab held the wallet request
    expect(result.current.phase).toBe('paying');
    // The other tab paid and emailed it: the stored draft is this gift, marked sent.
    saveGiftDraft({ ...(readGiftDraft(HOST) as GiftDraft), sent: { expiresAt: EXPIRES } });
    // Sending again sends nothing new: the server answers "sent 0" with the expiry of the gift it sent (the send route).
    api.project.mockReset().mockResolvedValue(emailedProject());
    api.send.mockResolvedValue({ sent: 0, expiresAt: EXPIRES, funding: funded });
    await act(() => result.current.paid(funded)); // what the payment step reports when it reads that nothing is due any more
    expect(api.project).toHaveBeenCalledWith('proj_gift');
    expect(result.current.phase).toBe('sent'); // the payment step is gone, so nothing asks for 5 XLM
    expect(result.current.draft).toMatchObject({ projectId: 'proj_gift', email: 'bob@example.test', sent: { expiresAt: EXPIRES } });
    expect(api.send.mock.calls).toEqual([['proj_gift', EXPECTED_BOB, { note: form.note, senderName: form.senderName, presentation: look }, 60]]); // one request, answered "sent 0": no second email
    expect(result.current.autoPay).toBe(false);
    expect(api.login).not.toHaveBeenCalled();
    expect(result.current.error).toBeNull();
  });
});

it('stops after a design conflict and shows the current words and design before a new send', async () => {
  const { result } = renderHook(() => useSendGift(HOST));
  await act(() => result.current.start(form, look));
  api.send.mockRejectedValueOnce(new ApiError({ code: 'design_changed', status: 409, message: 'Review the gift.' }));
  const current = { senderName: 'Jules', note: 'Welcome', presentation: otherLook };
  api.project.mockResolvedValue({ ...project(1), funding: funded, qrEvent: current as ProjectDetail['qrEvent'] });
  await act(() => result.current.paid(funded));
  expect(result.current.draft).toMatchObject(current);
  expect(result.current.phase).toBe('resume');
  expect(result.current.error).toMatch(/review/i);
  expect(api.send).toHaveBeenCalledTimes(1);
  await act(() => result.current.start(form, otherLook));
  expect(api.send).toHaveBeenLastCalledWith('proj_gift', EXPECTED_BOB, current, 60);
  expect(api.prepare).toHaveBeenCalledTimes(1);
});

it.each(['draft', 'unreadable'])('a zero send with a %s project never marks the draft sent', async state => {
  const { result } = renderHook(() => useSendGift(HOST));
  await act(() => result.current.start(form, look));
  api.send.mockResolvedValue({ sent: 0, expiresAt: EXPIRES, funding: funded });
  api.project.mockReset().mockResolvedValue({ ...project(1), funding: funded });
  if (state === 'unreadable') api.project.mockRejectedValue(new Error('offline'));
  await act(() => result.current.paid(funded));
  expect(api.project).toHaveBeenCalledTimes(1);
  // Sending nothing new means that it had been sent: until a read finds that gift, the page does not know (review S1).
  expect(result.current.phase).toBe('unknown');
  expect(readGiftDraft(HOST)?.sendPending).toBe(true);
  expect(readGiftDraft(HOST)?.sent).toBeUndefined();
  expect(api.send).toHaveBeenCalledTimes(1);
});

it('does not offer to leave a project while the delete is still in flight', async () => {
  savedUnsent();
  api.project.mockReset().mockResolvedValue(project(1));
  const { result } = renderHook(() => useSendGift(HOST));
  await waitFor(() => expect(result.current.draft).not.toBeNull());
  let release!: () => void;
  const wait = new Promise<void>(done => { release = done; });
  vi.mocked(deleteGiftProject).mockImplementation(async () => { await wait; throw new Error('offline'); });
  let done!: Promise<void>;
  act(() => { done = result.current.startOver(); });
  await waitFor(() => expect(deleteGiftProject).toHaveBeenCalled());
  expect(result.current.startOverRefused).toBe(false);
  await act(async () => { release(); await done; });
  expect(result.current.startOverRefused).toBe(true);
});

it('takes refund figures from the send refusal when another tab requested the money back', async () => {
  const { result } = renderHook(() => useSendGift(HOST));
  await act(() => result.current.start(form, look));
  const funding = { ...makeFunding({ required: 5, funded: 5, refunded: 5 }), isFullyFunded: false };
  api.send.mockRejectedValueOnce(new ApiError({ message: 'Deposit again', status: 409, code: 'funding_required', details: { funding } }));
  await act(() => result.current.paid(funded));
  expect(result.current.funding?.refundedAtomic).toBe('50000000');
  expect(result.current.error).toBeNull();
  expect(result.current.autoPay).toBe(false);
});

it.each(['incomplete', 'server error'])('checks an %s send answer before treating the gift as sent', async kind => {
  const { result } = renderHook(() => useSendGift(HOST));
  await act(() => result.current.start(form, look));
  if (kind === 'incomplete') api.send.mockResolvedValueOnce({} as Awaited<ReturnType<typeof sendStandardGifts>>);
  else api.send.mockRejectedValueOnce(new ApiError({ message: 'Server error', code: 'internal_error', status: 500 }));
  api.project.mockReset().mockRejectedValue(new Error('Offline'));
  await act(() => result.current.paid(funded));
  expect(result.current.phase).toBe('unknown');
  expect(readGiftDraft(HOST)?.sent).toBeUndefined();
  await act(async () => {
    result.current.startNewGift();
    await result.current.startOver();
    await result.current.paid(funded);
    await result.current.start(form, look);
  });
  expect(result.current.phase).toBe('unknown');
  expect(api.send).toHaveBeenCalledTimes(1);
  expect(api.prepare).toHaveBeenCalledTimes(1);
  expect(api.create).toHaveBeenCalledTimes(1);
});

it('checks a coded transport timeout before offering to send again', async () => {
  const { result } = renderHook(() => useSendGift(HOST));
  await act(() => result.current.start(form, look));
  api.send.mockRejectedValueOnce(new ApiError({ code: 'timeout', message: 'Timed out', isNetworkError: true }));
  api.project.mockReset().mockResolvedValue(emailedProject());
  await act(() => result.current.paid(funded));
  expect(result.current.phase).toBe('sent');
  expect(api.project).toHaveBeenCalledTimes(1);
  expect(api.send).toHaveBeenCalledTimes(1);
});

// Outside review S1 and S35. The server's half is proven in server/src/__tests__/bound-gift.db.test.ts ("the same gift sent again
// while its first send is still running"): of two sends of one project one makes the gift, in either order.
describe('a send whose answer was lost', () => {
  const paidDraftProject = () => ({ ...project(1), funding: funded }) as ProjectDetail;
  const lost = () => new ApiError({ message: 'No connection', isNetworkError: true });
  /** The page after a reload while the first send was still running: the project still reads as a draft, paid for. */
  const reloaded = async () => {
    saveGiftDraft({ ...form, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: look, projectId: 'proj_gift', sendPending: true });
    api.project.mockReset().mockResolvedValue(paidDraftProject());
    const { result } = renderHook(() => useSendGift(HOST));
    await waitFor(() => expect(api.project).toHaveBeenCalled());
    await act(async () => {});
    return result;
  };
  const stillUnknown = (result: { current: ReturnType<typeof useSendGift> }) => {
    expect(result.current.phase).toBe('unknown');
    expect(readGiftDraft(HOST)?.sendPending).toBe(true);
  };

  it('after a reload, a read that finds no gift proves nothing: the first send may still be running', async () => {
    const result = await reloaded();
    stillUnknown(result);
    act(() => result.current.startNewGift());
    await act(() => result.current.startOver());
    await act(() => result.current.start(form, look));
    stillUnknown(result);
    expect(api.send).not.toHaveBeenCalled();
    expect(deleteGiftProject).not.toHaveBeenCalled();
    api.project.mockResolvedValue(emailedProject()); // the first send has gone out meanwhile
    await act(() => result.current.checkAgain());
    expect(result.current.phase).toBe('sent');
    expect(api.send).not.toHaveBeenCalled();
  });

  it('without a reload, the same: the answer was lost and the project still reads as a draft', async () => {
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    api.send.mockRejectedValueOnce(lost());
    api.project.mockReset().mockResolvedValue(paidDraftProject());
    await act(() => result.current.paid(funded));
    stillUnknown(result);
    await act(() => result.current.checkAgain());
    stillUnknown(result);
    expect(result.current.error).toMatch(/first try may still be on its way/);
    expect(api.send).toHaveBeenCalledTimes(1);
  });

  it('sent again: the same project, list, design and expiry; when it goes out now, the gift is sent', async () => {
    const result = await reloaded();
    await act(() => result.current.sendAgain());
    expect(api.send.mock.calls).toEqual([['proj_gift', EXPECTED_BOB, { note: form.note, senderName: form.senderName, presentation: look }, 60]]);
    expect(result.current.phase).toBe('sent');
    expect(readGiftDraft(HOST)).toMatchObject({ projectId: 'proj_gift', sent: { expiresAt: EXPIRES } });
    expect(readGiftDraft(HOST)?.sendPending).toBeUndefined();
    expect(api.create).not.toHaveBeenCalled();
    expect(api.prepare).not.toHaveBeenCalled();
  });

  it('sent again after the first one went out: nothing new is sent, and the read shows that gift', async () => {
    const result = await reloaded();
    api.send.mockResolvedValue({ sent: 0, expiresAt: EXPIRES, funding: funded });
    api.project.mockResolvedValue(emailedProject());
    await act(() => result.current.sendAgain());
    expect(result.current.phase).toBe('sent');
    expect(result.current.draft).toMatchObject({ email: 'bob@example.test', amount: '5', sent: { expiresAt: EXPIRES } });
  });

  it.each([
    ['wallet_not_activated', 400], ['bound_gifts_disabled', 403], ['project_not_found', 404], ['username_changed', 409], ['project_changed', 409],
  ])('sent again and refused for the gift itself (%s): that settles it, and the sender can go on', async (code, status) => {
    const result = await reloaded();
    api.send.mockRejectedValue(new ApiError({ message: 'Refused because of ' + code, code, status }));
    await act(() => result.current.sendAgain());
    expect(result.current.phase).toBe('resume');
    expect(result.current.error).toBe('Refused because of ' + code);
    expect(result.current.funding?.isFullyFunded).toBe(true);
    expect(readGiftDraft(HOST)?.sendPending).toBeUndefined();
  });

  it('sent again and refused because the list was changed in Studio: that settles it, and the list is shown', async () => {
    const result = await reloaded();
    api.send.mockRejectedValue(new ApiError({ message: 'changed', code: 'recipients_changed', status: 409 }));
    api.project.mockResolvedValue({ ...paidDraftProject(), recipients: [{ id: 'rec_0', email: 'carol@example.test', amount: '5', status: 'draft', gift: null }] } as unknown as ProjectDetail);
    await act(() => result.current.sendAgain());
    expect(result.current.phase).toBe('changed');
    expect(readGiftDraft(HOST)?.sendPending).toBeUndefined();
  });

  it.each([
    ['horizon_unavailable', 503], ['not_checked', 503], ['rate_limited', 429], ['forbidden', 403],
  ])('sent again and turned away before the gift was looked at (%s): nothing is known about the first one yet', async (code, status) => {
    const result = await reloaded();
    api.send.mockRejectedValue(new ApiError({ message: 'Try later; nothing was sent', code, status }));
    await act(() => result.current.sendAgain());
    stillUnknown(result);
    expect(result.current.error).toMatch(/still do not know about the first/);
    expect(result.current.error).not.toMatch(/nothing was sent/i);
  });

  it('sent again when the sign-in has ended: still unknown, and it asks to sign in', async () => {
    const result = await reloaded();
    api.send.mockRejectedValue(Object.assign(new Error('Session expired'), { code: 'AUTH_REQUIRED' }));
    await act(() => result.current.sendAgain());
    stillUnknown(result);
    expect(result.current.error).toMatch(/sign-in expired/i);
  });

  it('a first send refused for the sign-in was not sent: the sender can try again', async () => {
    const { result } = renderHook(() => useSendGift(HOST));
    await act(() => result.current.start(form, look));
    api.send.mockRejectedValueOnce(Object.assign(new Error('Session expired'), { code: 'AUTH_REQUIRED' }));
    await act(() => result.current.paid(funded));
    expect(result.current.phase).toBe('resume');
    expect(result.current.error).toMatch(/sign-in expired/i);
    expect(readGiftDraft(HOST)?.sendPending).toBeUndefined();
  });

  it('sent again to a project that must be prepared again: prepared, then sent once more, and never "not sent" in between', async () => {
    const result = await reloaded();
    api.send.mockRejectedValueOnce(new ApiError({ message: 'prepare', code: 'prepare_again', status: 409 }));
    api.prepare.mockRejectedValueOnce(new ApiError({ message: 'No connection', isNetworkError: true }));
    await act(() => result.current.sendAgain());
    stillUnknown(result);
    api.send.mockRejectedValueOnce(new ApiError({ message: 'prepare', code: 'prepare_again', status: 409 }));
    api.prepare.mockResolvedValue({ funding: funded, totalAtomic: '50000000', recipients: 1, newWalletMinAtomic: '30000000' });
    await act(() => result.current.sendAgain());
    expect(result.current.phase).toBe('sent');
  });

  describe('when an answer never comes (review S35)', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });
    const never = () => new Promise<never>(() => {});

    it('a check that is never answered ends in "we do not know yet"', async () => {
      saveGiftDraft({ ...form, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: look, projectId: 'proj_gift', sendPending: true });
      api.project.mockReset().mockImplementation(never);
      const { result } = renderHook(() => useSendGift(HOST));
      let checked!: Promise<void>;
      act(() => { checked = result.current.checkAgain(); });
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(result.current.step).toMatch(/Checking/);
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      await act(() => checked);
      stillUnknown(result);
      expect(result.current.step).toBeNull();
      expect(result.current.error).toMatch(/could not be read/);
    });

    it('a send that is never answered is checked, and ends the same way', async () => {
      const { result } = renderHook(() => useSendGift(HOST));
      await act(() => result.current.start(form, look));
      api.send.mockImplementation(never);
      api.project.mockReset().mockResolvedValue(paidDraftProject());
      let sending!: Promise<void>;
      act(() => { sending = result.current.paid(funded); });
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      await act(() => sending);
      stillUnknown(result);
      expect(result.current.step).toBeNull();
    });
  });
});

it('leaves a lost answer for the sender to check when the wallet switched during send', async () => {
  const { result, rerender } = renderHook((owner: string) => useSendGift(owner), { initialProps: HOST });
  await act(() => result.current.start(form, look));
  let lose!: (err: Error) => void;
  api.send.mockReturnValueOnce(new Promise((_, reject) => { lose = reject; }));
  let pending!: Promise<void>;
  act(() => { pending = result.current.paid(funded); });
  expect(api.send).toHaveBeenCalledTimes(1);
  expect(readGiftDraft(HOST)?.sendPending).toBe(true);
  setSessionToken(fakeSessionToken(GUEST_A));
  rerender(GUEST_A);
  api.project.mockClear();
  await act(async () => { lose(new Error('Offline')); await pending; });
  expect(api.project).not.toHaveBeenCalled();
  expect(result.current.draft).toBeNull();
  expect(readGiftDraft(HOST)?.sendPending).toBe(true);
  setSessionToken(fakeSessionToken(HOST));
  api.project.mockResolvedValue(emailedProject());
  rerender(HOST);
  await waitFor(() => expect(result.current.phase).toBe('sent'));
  expect(api.send).toHaveBeenCalledTimes(1);
});
