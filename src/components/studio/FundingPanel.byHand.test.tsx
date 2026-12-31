/**
 * Walk 3.7: the details for paying by hand (their two warnings, then the network, the destination, the memo and the amount)
 * stand after "Fund with wallet", the one button most hosts need. Only the place changed. __fixtures__/funding-panel-0a4f1e5.snap.txt is the
 * snapshot of FundingPanel.unchanged.test.tsx as it was before that move; the renewed one is compared with it here,
 * piece by piece, so that nothing else can hide behind the move.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HOST, makeFunding, mockApi, TX_HASH } from '@/test/apiMocks';
import { PREPARE } from '@/test/preparedDeposit';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: { getState: () => ({ connected: true, publicKey: HOST, connect: vi.fn(), liveAddress: vi.fn().mockResolvedValue(HOST) }) },
}));

import { FundingPanel } from './FundingPanel';
import { forgetPaymentLocksForTest } from './paymentLock';
import { storePendingDeposit } from './pendingDeposit';

const read = (path: string): Record<string, string> => {
  const text = readFileSync(resolve(__dirname, path), 'utf8');
  return Object.fromEntries([...text.matchAll(/> ([^>`]+): the base's markup[^`]*`\] = `"(.*)"`;/g)].map(([, state, html]) => [state, html]));
};
const before = read('__fixtures__/funding-panel-0a4f1e5.snap.txt');
const now = read('__snapshots__/FundingPanel.unchanged.test.tsx.snap');

/** Every element that says or is something: its tag, its attributes and its own words. Bare wrappers are left out. */
function pieces(html: string): string[] {
  const root = document.createElement('div');
  root.innerHTML = html;
  return [...root.querySelectorAll('*')]
    .map((el) => {
      const words = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('|');
      const attributes = [...el.attributes].map((a) => `${a.name}=${a.value}`).join(' ');
      return words || attributes ? `<${el.tagName.toLowerCase()} ${attributes}> ${words}` : '';
    })
    .filter(Boolean)
    .sort();
}

/** What was put on the panel since, on purpose: taken out again, the rest must be what it was. */
function withoutNew(state: string, html: string): string {
  const root = document.createElement('div');
  root.innerHTML = html;
  // Review 6: an ended event takes the hash of a payment as well, in the same form as an open one.
  if (state === 'ended') {
    const form = root.querySelector('form')!;
    expect(form.outerHTML).toBe(before['not funded'].match(/<form.*<\/form>/)![0]);
    form.remove();
  }
  // Review 6, B1: one sentence beside the details of a transfer.
  root.querySelector('[data-testid="funding-keep-project"]')?.remove();
  // Only the confirmation sentence changed. Check it exactly before comparing with the archived panel.
  if (state === 'a payment being confirmed') {
    const selector = '[data-testid="funding-pending"] > p:first-child';
    const message = root.querySelector(selector)!;
    expect(message.outerHTML).toBe('<p>Your payment is being confirmed. Please do not pay again now. This page keeps checking by itself.</p>');
    const original = document.createElement('div');
    original.innerHTML = before[state];
    message.textContent = original.querySelector(selector)!.textContent;
  }
  return root.innerHTML;
}

const BY_HAND = ['funding-source', 'funding-second-way', 'funding-keep-project', 'funding-destination', 'funding-memo'];
const STAYS = ['funding-network', 'funding-amount-due'];

const show = (routes: Parameters<typeof mockApi>[0] = {}) => {
  mockApi({ ['GET /accounts/' + HOST]: { body: {} }, ...routes });
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <FundingPanel projectId="proj_1" ownerWallet={HOST} onRecorded={() => {}} funding={makeFunding()} />
    </QueryClientProvider>,
  );
};

describe('the details for paying by hand come after the button', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    forgetPaymentLocksForTest();
    storePendingDeposit('proj_1', null);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('nothing but their place changed: in every state the same elements, attributes and words as before the move', () => {
    expect(Object.keys(before)).toHaveLength(8);
    expect(Object.keys(now).sort()).toEqual(Object.keys(before).sort());
    for (const state of Object.keys(before)) {
      expect(pieces(before[state]).length, state).toBeGreaterThan(1);
      expect(pieces(withoutNew(state, now[state])), state).toEqual(pieces(before[state]));
    }
    // A panel without the block is the base's to the letter.
    for (const state of ['ended', 'loading', 'no distribution account']) expect(withoutNew(state, now[state]), state).toBe(withoutNew('', before[state]));
  });

  it('the button comes first, then the warnings, then everything that can be copied, in one block', () => {
    show();
    expect(screen.getByTestId('funding-keep-project')).toHaveTextContent(
      /^Do not change or delete this project while such a payment is on its way: without the project it can no longer be credited or refunded here\.$/,
    );
    const ids = ['fund-with-wallet', 'funding-source', 'funding-second-way', 'funding-keep-project', 'funding-network', 'funding-destination', 'funding-memo', 'funding-amount-due'];
    for (let i = 1; i < ids.length; i += 1) {
      const follows = screen.getByTestId(ids[i - 1]).compareDocumentPosition(screen.getByTestId(ids[i])) & Node.DOCUMENT_POSITION_FOLLOWING;
      expect(follows, `${ids[i]} after ${ids[i - 1]}`).toBeTruthy();
    }
    const block = screen.getByTestId('funding-source').parentElement!;
    for (const id of ids.slice(1)) expect(block).toContainElement(screen.getByTestId(id));
    expect(block).not.toContainElement(screen.getByTestId('fund-with-wallet'));
  });

  it.each([
    ['being confirmed', { hash: TX_HASH, validUntil: null }],
    ['unresolved', { hash: TX_HASH, validUntil: null, unresolved: true }],
  ])('none of it is there while a payment is %s', (_what, pending) => {
    storePendingDeposit('proj_1', pending);
    show({ 'POST /api/qr/projects/proj_1/deposits': { status: 404, body: { error: 'deposit_not_found' } } });
    expect(screen.getByTestId('fund-with-wallet')).toBeDisabled();
    for (const id of BY_HAND) expect(screen.queryByTestId(id), id).toBeNull();
    // The network and the amount stay on screen, as before, with nothing to copy.
    for (const id of STAYS) expect(screen.getByTestId(id)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Copy /)).toBeNull();
  });

  it('it leaves with the press on the button', async () => {
    show({ [PREPARE]: () => new Promise(() => {}) as never, 'GET /api/qr/projects/proj_1/funding': { body: { funding: makeFunding() } } });
    fireEvent.click(screen.getByTestId('fund-with-wallet'));
    await waitFor(() => expect(screen.queryByTestId('funding-memo')).toBeNull());
    for (const id of BY_HAND) expect(screen.queryByTestId(id), id).toBeNull();
  });
});
