/**
 * The front page after a gift was sent (S25): when the recipient's payment is confirmed while the sender is still
 * here, the header's Aura Points follow at once, as they do on the project page.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@/test-utils';
import { confirmedPayout, HOST, makeFunding, mockApi, requestsOf } from '@/test/apiMocks';
import { makeAura, signInHost, signOutHost } from '@/test/auraFixture';
import AuraPointsChip from '@/components/ui/AuraPointsChip';
import { starter } from '@/components/gift/useDesign';
import { SENT_GIFT_POLL_MS } from '@/components/studio/useAuraRefreshAfterSend';
import { saveGiftDraft } from '@/lib/giftDraft';
import { fetchProject, type ProjectDetail } from '@/api/projects.api';
import { Create } from './Create';

vi.mock('@/hooks/useStudioAuthBootstrap', () => ({ useStudioAuthBootstrap: () => ({}) }));
vi.mock('@/api/projects.api', () => ({ fetchProject: vi.fn() }));

afterEach(() => {
  cleanup();
  signOutHost();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('the sent panel follows its gift: once it is paid the points go from 0 to 10 without a reload or the next poll', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let paid = false;
  const api = mockApi({
    'GET /api/aura': () => ({ body: makeAura(paid ? 1 : 0) }),
    'GET /api/outbox/projects/proj_gift/payouts': () => ({ body: { payouts: paid ? [confirmedPayout()] : [] } }),
  });
  signInHost();
  // The gift was paid for and emailed; this browser's draft says so as soon as the page has asked the server.
  saveGiftDraft({ amount: '5', email: 'bob@example.test', senderName: 'Jules (test persona)', note: '', expiresInMinutes: 60, owner: HOST, idempotencyKey: 'gift-key', presentation: starter, projectId: 'proj_gift' });
  vi.mocked(fetchProject).mockResolvedValue({
    id: 'proj_gift', ownerWallet: HOST, funding: makeFunding({ required: 5, funded: 5 }),
    recipients: [{ id: 'rec_0', email: 'bob@example.test', amount: '5', status: 'issued', gift: { expiresAt: null, redeemedAt: null, destination: null, payout: null } }],
  } as unknown as ProjectDetail);
  render(
    <>
      <AuraPointsChip onConnect={vi.fn()} />
      <Create />
    </>
  );
  expect(await screen.findByTestId('gift-sent')).toBeVisible();
  await waitFor(() => expect(screen.getByTestId('aura-points')).toHaveTextContent(/^0$/));
  await waitFor(() => expect(requestsOf(api).map((r) => r.key)).toContain('GET /api/outbox/projects/proj_gift/payouts'));

  paid = true;
  await act(() => vi.advanceTimersByTimeAsync(SENT_GIFT_POLL_MS + 100));
  await waitFor(() => expect(screen.getByTestId('aura-points')).toHaveTextContent(/^10$/));
});
