/** Sentences of a project's page that hold only in some states: each is read here in the state where it was wrong, and in one where it was right. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HOST, makeFunding, makeProjectResponse, makeStandardProjectResponse, mockApi } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import ProjectDetails from './ProjectDetails';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean }) => unknown) => select({ connected: true }), { getState: () => ({}) }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

const open = (id: string, project: unknown, funding: unknown, more: Parameters<typeof mockApi>[0] = {}) => {
  mockApi({
    [`GET /api/qr/projects/${id}`]: { body: project },
    [`GET /api/qr/projects/${id}/funding`]: { body: { funding } },
    [`GET /api/outbox/projects/${id}/payouts`]: { body: { payouts: [] } },
    [`GET /api/qr/projects/${id}/claim-passes`]: { body: { claimPasses: [] } },
    [`GET /accounts/${HOST}`]: { body: {} },
    ...more,
  });
  renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: `/studio/projects/${id}` });
};
/** An event with 6 XLM, unless the test says otherwise; `endsIn` in minutes, `held` saved spots, `released` ones that ran out or were given back. */
const openEvent = (status: string, { endsIn = 60, held = 0, released = 0, money = { funded: 6 } as Parameters<typeof makeFunding>[0] } = {}) => {
  const funding = makeFunding(money);
  const response = makeProjectResponse({ status, funding });
  const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  Object.assign(response.project.qrEvent, { startAt: at(-120), endAt: at(endsIn), redemptionEndsAt: at(endsIn + 1440) });
  Object.assign(response.claimPassStats, { issued: held, expired: released, total: held + released });
  open('proj_1', response, funding);
};
const poster = async () => (await screen.findByTestId('poster-guest-line')).textContent;
/** What the list of payouts says, without its heading and the time of its reading. */
const payouts = () => document.querySelector('#payouts section > p')?.textContent;

describe("a project's page says what holds in the state the project is in", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each(['FUNDED', 'ACTIVE'])('the poster of an event that takes claims (%s) says how a guest gets the gift', async (status) => {
    openEvent(status);
    expect(await poster()).toBe('Scan the personal ticket your host emails or hands you to claim your 3 XLM.');
  });

  it.each([
    ['ended by the host', 'ENDED', {}],
    ['past its end', 'ACTIVE', { endsIn: -1 }],
    ['past its end and never activated', 'FUNDED', { endsIn: -1 }],
    ['ended, with a saved spot that was released, whose link no longer works', 'ENDED', { released: 1 }],
  ])('the poster of an event %s asks nobody to scan, and promises the email link only to a spot still reserved', async (_, status, more) => {
    openEvent(status, more);
    expect(await poster()).toBe('Ticket claims have closed. If your spot is still reserved, check your email link for when to collect.');
  });

  it.each([
    ['open', 'ACTIVE', { endsIn: 60 }, 'No payouts yet. They appear here as guests claim.'],
    ['ended, with a saved spot still open', 'ENDED', { held: 1, money: { funded: 6, reserved: 3 } }, 'No payouts yet. They appear here as guests claim.'],
    ['ended, with money and no spot open', 'ENDED', {}, 'No payouts. If you request a refund, it will appear here.'],
    ['past its end, with money and no spot open', 'ACTIVE', { endsIn: -1 }, 'No payouts. If you request a refund, it will appear here.'],
    ['ended and never funded', 'ENDED', { money: { funded: 0 } }, 'No payouts.'],
  ])('an event without a payout, %s', async (_, status, more, words) => {
    openEvent(status, more);
    await poster();
    await waitFor(() => expect(payouts()).toBe(words));
  });

  it("a gift project's funding card speaks of a project, never of an event", async () => {
    const funding = makeFunding({ required: 9 });
    open('proj_std', makeStandardProjectResponse({ funding }), funding);
    const card = (await screen.findByTestId('funding-source')).closest('section')!;
    expect(card).toHaveTextContent("It must come from this project's wallet");
    expect(card).toHaveTextContent("Only pay from this project's own wallet");
    expect(card.textContent).not.toMatch(/\bevent\b/i);
  });

  const HASH = 'a'.repeat(64);
  it.each([
    ['a gift project', 'proj_std', 'project'],
    ['an event', 'proj_1', 'event'],
  ])('what a look for payments and a pasted transaction find is said with the word of the card: %s', async (_, id, word) => {
    const funding = makeFunding({ required: 9 });
    const project = id === 'proj_std' ? makeStandardProjectResponse({ funding }) : makeProjectResponse({ status: 'DRAFT', funding });
    const read = (scan: Record<string, unknown>) => ({ body: { recorded: 0, refused: 0, complete: true, funding, ...scan } });
    open(id, project, funding, {
      [`POST /api/qr/projects/${id}/deposits/scan`]: read({ recorded: 1, refused: 1 }),
      [`POST /api/qr/projects/${id}/deposits`]: { body: { deposit: makeFunding({ funded: 6 }).deposits[0], funding, alreadyRecorded: true } },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('deposit-scan'));
    const card = screen.getByTestId('deposit-scan').closest('section')!;
    await waitFor(() => expect(card).toHaveTextContent(`Found and recorded a payment for this ${word}.`));
    expect(card).toHaveTextContent(
      `A payment with this ${word}'s memo arrived from a different wallet, so it cannot be counted. Only payments from the ${word}'s own wallet are credited.`,
    );
    await user.type(screen.getByTestId('deposit-hash-input'), HASH);
    await user.click(screen.getByTestId('deposit-hash-submit'));
    expect(await screen.findByText(new RegExp(`^That deposit was already recorded for this ${word}\\.`))).toBeInTheDocument();
  });
});
