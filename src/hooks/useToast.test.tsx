/**
 * Account isolation, review round 3, finding 4: toasts live outside the pages that are mounted afresh on a wallet
 * change. A toast on screen for the previous wallet goes with it, and a toast raised late by one of its pages (an
 * answer that arrived after the change) is not shown to the next wallet.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from './useToast';
import { useToast, type ToastContextType } from './useToast.helpers';
import { Toast } from '@/components/ui/Toast';
import { useWalletScope, watchWalletScope } from '@/lib/walletScope';
import { useWalletStore } from '@/stores/useWalletStore';
import { GUEST_A as B, HOST as A } from '@/test/apiMocks';

let page: ToastContextType['addToast'][] = [];
/** A page under the routes: it keeps `addToast` for an answer that may come later. */
function Page() {
  const { addToast } = useToast();
  useState(() => page.push(addToast));
  return null;
}
/** As in App.tsx: the pages are keyed by the wallet scope, the toasts are not. */
function Shell() {
  const scope = useWalletScope();
  return (
    <ToastProvider>
      <Page key={scope} />
      <Toast />
    </ToastProvider>
  );
}

describe('toasts and the wallet (review round 3, finding 4)', () => {
  beforeEach(() => {
    page = [];
    localStorage.clear();
    useWalletStore.setState({ connected: true, publicKey: A, walletType: 'freighter' });
    watchWalletScope();
  });
  afterEach(() => {
    useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined });
  });

  it("a toast shown for wallet A is gone when wallet B takes over, and A's late toast is not shown to B", () => {
    render(<Shell />);
    const fromA = page[0];
    act(() => fromA('Project "Surprise for Dana" created', 'success', 0));
    expect(screen.getByText('Project "Surprise for Dana" created')).toBeInTheDocument();

    act(() => useWalletStore.setState({ publicKey: B }));
    expect(screen.queryByText('Project "Surprise for Dana" created'), "A's toast left the screen with A").not.toBeInTheDocument();

    // A's request answers after the switch and its page raises a toast with A's project name.
    act(() => fromA('"Surprise for Dana" was kept as an unfinished draft.', 'info', 0));
    expect(screen.queryByText(/Surprise for Dana/), "A's late toast is dropped").not.toBeInTheDocument();

    // B's own pages raise toasts as usual.
    const fromB = page[page.length - 1];
    expect(fromB).not.toBe(fromA);
    act(() => fromB('Standard project created successfully!', 'success', 0));
    expect(screen.getByText('Standard project created successfully!')).toBeInTheDocument();
  });

  it('two toasts raised in the same millisecond are both shown and removed one by one', () => {
    render(<Shell />);
    act(() => {
      page[0]('First', 'info', 0);
      page[0]('Second', 'info', 0);
    });
    expect(screen.getByText('First')).toBeInTheDocument();
    expect(screen.getByText('Second')).toBeInTheDocument();
    act(() => screen.getByText('First').click());
    expect(screen.queryByText('First')).not.toBeInTheDocument();
    expect(screen.getByText('Second')).toBeInTheDocument();
  });
});

// Step S05 of the new look: what the restyled notices add, and what they must not add.
describe('notices in the new look (S05)', () => {
  beforeEach(() => {
    page = [];
    localStorage.clear();
    useWalletStore.setState({ connected: true, publicKey: A, walletType: 'freighter' });
    watchWalletScope();
  });
  afterEach(() => {
    useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined });
  });

  it('each notice has a Dismiss button, and "Clear all" is offered for more than one', () => {
    render(<Shell />);
    act(() => page[0]('First', 'info', 0));
    expect(screen.queryByRole('button', { name: /Clear all/ })).not.toBeInTheDocument();
    act(() => {
      page[0]('Second', 'success', 0);
      page[0]('Third', 'error', 0);
    });
    expect(screen.getByRole('button', { name: 'Clear all (3)' })).toBeInTheDocument();

    const second = screen.getByText('Second').closest('li')!;
    fireEvent.click(second.querySelector('button[aria-label="Dismiss notification"]')!);
    expect(screen.queryByText('Second')).not.toBeInTheDocument();
    expect(screen.getByText('First')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear all (2)' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Clear all (2)' }));
    expect(screen.queryByText('First')).not.toBeInTheDocument();
    expect(screen.queryByText('Third')).not.toBeInTheDocument();
  });

  it('a notice about a project names the project and links to it', () => {
    render(
      <MemoryRouter>
        <Shell />
      </MemoryRouter>,
    );
    act(() => page[0]('Funding confirmed.', 'success', 0, { projectId: 'proj 1', projectName: 'Volunteer Night' }));
    expect(screen.getByText('Volunteer Night')).toBeInTheDocument();
    expect(screen.getByText('Funding confirmed.')).toBeInTheDocument();
    const view = screen.getByRole('link', { name: 'View' });
    expect(view).toHaveAttribute('href', '/studio/projects/proj%201');
    fireEvent.click(view);
    expect(screen.queryByText('Funding confirmed.'), 'following the link puts the notice away').not.toBeInTheDocument();
  });

  it('a swipe to the side dismisses a notice; a short drag does not, and neither does the click that ends it', () => {
    render(<Shell />);
    act(() => {
      page[0]('Stays', 'info', 0);
      page[0]('Swiped', 'info', 0);
    });
    // jsdom has no PointerEvent: a mouse event of the same name carries the position the handlers read.
    const pointer = (type: string, clientX: number) => new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX });
    /** Presses, drags and lets go; returns whether the notice was still there when the pointer was lifted. */
    const drag = (text: string, by: number) => {
      const notice = screen.getByText(text).closest('li')!;
      fireEvent(notice, pointer('pointerdown', 100));
      fireEvent(notice, pointer('pointermove', 100 + by));
      fireEvent(notice, pointer('pointerup', 100 + by));
      const stayed = notice.isConnected;
      if (stayed) fireEvent.click(notice); // a browser ends a drag with a click on the same element
      return stayed;
    };
    expect(drag('Stays', 30)).toBe(true);
    expect(screen.getByText('Stays'), 'the click that ends a short drag does not put it away').toBeInTheDocument();
    expect(drag('Swiped', -90), 'the swipe itself put it away, before any click').toBe(false);
    expect(screen.queryByText('Swiped')).not.toBeInTheDocument();
    expect(screen.getByText('Stays')).toBeInTheDocument();
  });

  it('the stack closes again once the notice whose button had the focus is gone, and after the last notice went from under the pointer', () => {
    render(<Shell />);
    act(() => {
      page[0]('One', 'info', 0);
      page[0]('Two', 'info', 0);
      page[0]('Three', 'info', 0);
    });
    const region = () => screen.getByRole('region', { name: 'Notices' });
    expect(region()).toHaveAttribute('data-expanded', 'false');

    // A press on a notice's own button gives that button the focus, which opens the stack. The notice then goes,
    // and the focused button with it: a browser sends no blur for an element that was removed.
    const dismiss = screen.getByText('Two').closest('li')!.querySelector('button')!;
    act(() => dismiss.focus());
    expect(region()).toHaveAttribute('data-expanded', 'true');
    fireEvent.click(dismiss);
    expect(screen.queryByText('Two')).not.toBeInTheDocument();
    expect(region(), 'nothing in the stack has the focus any more').toHaveAttribute('data-expanded', 'false');

    // The pointer is over the stack when "Clear all" empties it: no pointerleave is sent for a region that is gone.
    fireEvent.pointerEnter(region());
    expect(region()).toHaveAttribute('data-expanded', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Clear all (2)' }));
    act(() => {
      page[0]('Four', 'info', 0);
      page[0]('Five', 'info', 0);
    });
    expect(region(), 'the next notices come as a stack').toHaveAttribute('data-expanded', 'false');
  });

  // The browser journeys count every role="alert" on a page, write down every status and alert line a page says, and
  // find the bell's panel as a div.fixed: a notice is none of these, as before the restyle.
  it('a notice is no alert or status line, and its region is not a div with the class "fixed"', () => {
    render(<Shell />);
    act(() => {
      page[0]('Could not load', 'error', 0);
      page[0]('Saved', 'success', 0);
    });
    expect(screen.getByText('Could not load')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(document.querySelector('div.fixed')).toBeNull();
  });
});
