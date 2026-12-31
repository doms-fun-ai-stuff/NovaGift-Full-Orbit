/**
 * A gift started on the front page and then changed in Studio, where a wallet is involved (feature 04).
 * The gift is the same only while it is bound to the same wallet, or to none: the same email and amount bound to
 * another wallet, and bound against not bound, are a changed gift. And a wallet is confirmed where it is entered,
 * so "Continue with the Studio version" does nothing when either side is bound: that gift is finished in Studio.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@/test-utils';
import { GUEST_A, GUEST_B, HOST, makeFunding } from '@/test/apiMocks';
import { fakeSessionToken } from '@/test/auraFixture';
import { clearSessionToken, setSessionToken } from '@/lib/session';
import { readGiftDraft, saveGiftDraft, type GiftDraft } from '@/lib/giftDraft';
import { starter } from '@/components/gift/useDesign';
import { createGiftProject } from '@/api/gift.api';
import { fetchProject, type ProjectDetail } from '@/api/projects.api';
import { addRecipients } from '@/api/recipients.api';
import { prepareStandardFunding, sendStandardGifts } from '@/api/standard.api';
import { addBoundRecipients, sendBoundGifts } from '@/api/boundGift.api';
import { useSendGift } from './useSendGift';

vi.mock('@/api/gift.api', () => ({ createGiftProject: vi.fn(), deleteGiftProject: vi.fn() }));
vi.mock('@/api/projects.api', () => ({ fetchProject: vi.fn() }));
vi.mock('@/api/recipients.api', () => ({ addRecipients: vi.fn() }));
vi.mock('@/api/standard.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/standard.api')>()),
  prepareStandardFunding: vi.fn(),
  sendStandardGifts: vi.fn(),
}));
vi.mock('@/api/boundGift.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/boundGift.api')>()),
  addBoundRecipients: vi.fn(),
  sendBoundGifts: vi.fn(),
}));
vi.mock('@/api/funding.api', () => ({ fetchFunding: vi.fn() }));
vi.mock('@/lib/auth', () => ({ loginWithWallet: vi.fn() }));

const NETWORK = 'Test SDF Network ; September 2015';
const EMAIL = 'maya@inbox.test';
type Row = { email?: string; wallet?: string; boundNetwork?: string; amount?: string };
/** The project as Studio left it: one unsent recipient. */
const project = (row: Row) =>
  ({
    id: 'proj_gift', ownerWallet: HOST, funding: null,
    recipients: [{ id: 'rec_0', name: 'Maya (test persona)', amount: '5', asset: 'XLM', status: 'draft', gift: null, ...row }],
  }) as unknown as ProjectDetail;
/** The gift as this browser saved it when it was started on the front page. */
const saved = (over: Partial<GiftDraft>) =>
  saveGiftDraft({
    amount: '5', email: '', senderName: 'Jules (test persona)', note: '', expiresInMinutes: 60, owner: HOST, idempotencyKey: 'gift-saved-key',
    presentation: starter, projectId: 'proj_gift', ...over,
  });
const toWallet = (wallet: string) => ({ email: '', wallet, network: NETWORK, recipientName: 'Maya (test persona)' });
const nothingWentOn = () => {
  for (const call of [createGiftProject, addRecipients, addBoundRecipients, prepareStandardFunding, sendStandardGifts, sendBoundGifts]) expect(call).not.toHaveBeenCalled();
};
/** The page after a reload: it reads the project once and shows where the gift is. */
async function reloaded(row: Row) {
  vi.mocked(fetchProject).mockResolvedValue(project(row));
  const hook = renderHook(() => useSendGift(HOST));
  await waitFor(() => expect(fetchProject).toHaveBeenCalled());
  await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
  return hook.result;
}

beforeEach(() => {
  setSessionToken(fakeSessionToken(HOST));
  vi.mocked(prepareStandardFunding).mockResolvedValue({ funding: makeFunding({ required: 5, funded: 0 }), totalAtomic: '50000000', recipients: 1 });
});
afterEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  clearSessionToken();
});

describe('a gift to a wallet, changed in Studio', () => {
  it('the same email and amount, bound to another wallet, is a changed gift; nothing goes on, and the Studio version cannot be taken from here', async () => {
    saved(toWallet(GUEST_A));
    const result = await reloaded({ wallet: GUEST_B, boundNetwork: NETWORK });
    expect(result.current.phase).toBe('changed');
    expect(result.current.changed).toEqual([{ email: '', amount: '5', wallet: GUEST_B }]);

    act(() => result.current.takeStudioVersion());
    expect(result.current.phase).toBe('changed');
    expect(result.current.changed).toEqual([{ email: '', amount: '5', wallet: GUEST_B }]);
    expect(readGiftDraft(HOST)).toMatchObject({ wallet: GUEST_A, network: NETWORK, email: '', amount: '5' });
    nothingWentOn();
  });

  it('Continue finds the same: the wallet the sender confirmed here is not the one the project now holds, so nothing is prepared, paid or sent', async () => {
    saved(toWallet(GUEST_A));
    const result = await reloaded({ wallet: GUEST_B, boundNetwork: NETWORK });
    const draft = readGiftDraft(HOST) as GiftDraft;
    await act(async () => void (await result.current.start(draft, draft.presentation)));
    expect(result.current.phase).toBe('changed');
    expect(result.current.changed).toEqual([{ email: '', amount: '5', wallet: GUEST_B }]);
    nothingWentOn();
  });

  it('bound here, not bound there (the same address kept only as a note): changed, and the Studio version cannot be taken from here', async () => {
    saved(toWallet(GUEST_A));
    // In Studio the recipient was replaced by an ordinary one that carries the same address for the sender's records.
    const result = await reloaded({ wallet: GUEST_A });
    expect(result.current.phase).toBe('changed');
    expect(result.current.changed).toEqual([{ email: '', amount: '5' }]);

    act(() => result.current.takeStudioVersion());
    expect(result.current.phase).toBe('changed');
    expect(readGiftDraft(HOST)).toMatchObject({ wallet: GUEST_A, network: NETWORK });
    nothingWentOn();
  });

  it('not bound here, bound there (same email and amount): changed, and the Studio version cannot be taken from here', async () => {
    saved({ email: EMAIL });
    const result = await reloaded({ email: EMAIL, wallet: GUEST_B, boundNetwork: NETWORK });
    expect(result.current.phase).toBe('changed');
    expect(result.current.changed).toEqual([{ email: EMAIL, amount: '5', wallet: GUEST_B }]);

    act(() => result.current.takeStudioVersion());
    expect(result.current.phase).toBe('changed');
    const draft = readGiftDraft(HOST) as GiftDraft;
    expect([draft.email, draft.wallet, draft.network]).toEqual([EMAIL, undefined, undefined]);
    nothingWentOn();
  });

  it('bound to the same wallet on both sides: the same gift, which waits for Continue', async () => {
    saved(toWallet(GUEST_A));
    const result = await reloaded({ wallet: GUEST_A, boundNetwork: NETWORK });
    expect(result.current.phase).toBe('resume');
    expect(result.current.changed).toBeNull();
  });

  it('an emailed gift whose recipient carries a wallet only as a note is the same gift, as before', async () => {
    saved({ email: EMAIL });
    const result = await reloaded({ email: EMAIL, wallet: GUEST_B });
    expect(result.current.phase).toBe('resume');
    expect(result.current.changed).toBeNull();
  });

  it('an emailed gift whose email or amount changed can still take the Studio version, as before', async () => {
    saved({ email: EMAIL });
    const result = await reloaded({ email: 'carol@inbox.test', amount: '7' });
    expect(result.current.phase).toBe('changed');
    act(() => result.current.takeStudioVersion());
    expect(result.current.phase).toBe('resume');
    expect(readGiftDraft(HOST)).toMatchObject({ email: 'carol@inbox.test', amount: '7' });
  });
});

it('B-1 a deliberate second 3 XLM gift to the same username gets its own key, project and send', async () => {
  const form = { ...toWallet(GUEST_A), username: 'Maya_2', amount: '3', senderName: 'Jules', note: '', expiresInMinutes: 60 };
  const funding = makeFunding({ required: 3, funded: 3 });
  vi.mocked(createGiftProject).mockResolvedValueOnce({ id: 'first', ownerWallet: HOST }).mockResolvedValueOnce({ id: 'second', ownerWallet: HOST });
  vi.mocked(fetchProject).mockResolvedValue({ ...project({}), recipients: [] });
  vi.mocked(addBoundRecipients).mockResolvedValue({ created: 1 });
  vi.mocked(prepareStandardFunding).mockResolvedValue({ funding, totalAtomic: '30000000', recipients: 1 });
  vi.mocked(sendBoundGifts).mockResolvedValue({ sent: 1, expiresAt: '2026-12-30T12:00:00Z', funding });
  const { result } = renderHook(() => useSendGift(HOST));
  await act(async () => { await result.current.start(form, starter); });
  expect(result.current.phase).toBe('sent');
  act(() => result.current.reset());
  await act(async () => { await result.current.start(form, starter); });
  expect(result.current.phase).toBe('sent');
  expect(new Set(vi.mocked(createGiftProject).mock.calls.map(([input]) => input.idempotencyKey)).size).toBe(2);
  expect(vi.mocked(sendBoundGifts).mock.calls.map(([id]) => id)).toEqual(['first', 'second']);
  for (const [, expected] of vi.mocked(sendBoundGifts).mock.calls) {
    expect(expected).toEqual([{ email: '', amountAtomic: '30000000', wallet: GUEST_A, network: NETWORK, username: 'Maya_2' }]);
  }
});

it.each([{}, { recipientName: 'Maya' }, { recipientName: 'Maya', username: 'Maya_2' }])(
  'creates a wallet project without any recipient detail for %j', async fields => {
    vi.mocked(createGiftProject).mockRejectedValueOnce(new Error('Stop after creation request'));
    const { result } = renderHook(() => useSendGift(HOST));
    await act(async () => result.current.start({
      wallet: GUEST_A, network: NETWORK, amount: '3', email: '', note: '', senderName: 'Jules', expiresInMinutes: 60, ...fields,
    }, starter));
    expect(vi.mocked(createGiftProject).mock.calls[0][0].name).toBe('Gift to a wallet');
  },
);
