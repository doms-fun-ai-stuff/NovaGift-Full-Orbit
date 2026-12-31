import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render as rtlRender, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import { HOST, makeFunding, mockApi } from '@/test/apiMocks';
import { FundingCounters } from './FundingCounters';
import { FundingPanel } from './FundingPanel';

vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => ({}) } }));

// The panel reads the public settings (the network name) through React Query.
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
const render = (ui: ReactElement) => rtlRender(ui, { wrapper });

/**
 * Round 6, O2: the amount still reserved includes payments that were signed and sent but not confirmed, which may
 * already have reached the guest. The words for it must not say "not yet paid".
 */
describe('reserved money is described as not yet confirmed, never as not yet paid', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('the Reserved counter: claimed or held, payment not yet confirmed', () => {
    render(<FundingCounters funding={makeFunding({ funded: 6, paid: 0, reserved: 3 })} />);
    const reserved = screen.getByTestId('studio-reserved').parentElement!;
    expect(reserved).toHaveTextContent('Reserved3 XLMClaimed or held, payment not yet confirmed');
    expect(reserved).not.toHaveTextContent(/not yet paid/);
  });

  it('an ended event lists what is still reserved as held for claims or awaiting confirmation', () => {
    mockApi({ [`GET /accounts/${HOST}`]: { body: {} } });
    render(
      <FundingPanel
        projectId="proj_1"
        funding={makeFunding({ funded: 6, paid: 3, reserved: 3 })}
        ownerWallet={HOST}
        onRecorded={vi.fn()}
        closed="This event has ended, so it takes no more funding."
      />,
    );
    const settled = screen.getByTestId('funding-settled');
    expect(settled).toHaveTextContent(/Held for claims or awaiting confirmation3 XLM/);
    expect(settled).not.toHaveTextContent(/Held for claims3 XLM/);
  });

  it('with nothing reserved, the closed panel lists no held amount at all', () => {
    mockApi({ [`GET /accounts/${HOST}`]: { body: {} } });
    render(<FundingPanel projectId="proj_1" funding={makeFunding({ funded: 6, paid: 6 })} ownerWallet={HOST} onRecorded={vi.fn()} closed="This event has ended, so it takes no more funding." />);
    expect(screen.getByTestId('funding-settled')).not.toHaveTextContent(/Held for claims/);
  });
});
