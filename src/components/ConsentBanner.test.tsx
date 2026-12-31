import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConsentProvider } from '@/contexts/ConsentContext';
import { CONSENT_STORAGE_KEY } from '@/contexts/ConsentContext.helpers';
import { ConsentBanner } from './ConsentBanner';

const show = () =>
  render(
    <ConsentProvider>
      <ConsentBanner />
    </ConsentProvider>,
  );
const box = () => screen.queryByRole('region', { name: 'We respect your privacy' });
const stored = () => JSON.parse(localStorage.getItem(CONSENT_STORAGE_KEY) ?? 'null')?.preferences;

describe('ConsentBanner', () => {
  beforeEach(() => localStorage.clear());

  it('is a part of the page at its end: it lies over nothing, so nothing has to make room for it', async () => {
    show();
    expect(box()).toBeInTheDocument();
    expect(box()!.className).not.toMatch(/(^|\s)(fixed|absolute|sticky)(\s|$)/);
    expect(document.body.style.paddingBottom).toBe('');
  });

  it('names what the app keeps, and nothing that it does not do', () => {
    show();
    expect(box()).toHaveTextContent(/your wallet connection, your sign-in and the gifts you have started/);
    expect(box()).toHaveTextContent(/server’s log may note when a wallet connects or signs/);
    expect(box()).not.toHaveTextContent(/analytics|marketing|personali[sz]e|cookie|usage|PIPEDA/i);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Necessary Only', 'Keep my choices too']);
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it.each([
    ['Necessary Only', false],
    ['Keep my choices too', true],
  ])('"%s" is one press, is remembered, and allows only what it says', async (name, functional) => {
    const first = show();
    await userEvent.click(screen.getByRole('button', { name }));
    expect(box()).not.toBeInTheDocument();
    expect(stored()).toEqual({ necessary: true, functional, analytics: false, marketing: false });
    first.unmount();
    show();
    expect(box()).not.toBeInTheDocument();
  });
});
