import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, screen, within } from '@testing-library/react';
import { render } from '@/test-utils';
import { explorerTxUrl } from '@/lib/soroswap';
import records from './records.json';
import Verify from './Verify';

const answer = (network: string) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ network }))));
const SIMULATION =
  'The copy of NovaGift you are using is a simulation. It makes no records on the public test network, and nothing you do in it appears here.';
const TESTNET = 'They are not your own activity. Nothing you do in this copy of NovaGift appears here.';
beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

it.each([
  ['simulated', SIMULATION],
  ['testnet', TESTNET],
])('says whose records these are: %s', async (network, line) => {
  answer(network);
  render(<Verify />);
  expect(screen.getByRole('heading', { level: 1, name: 'Testnet records' })).toBeVisible();
  expect(await screen.findByTestId('records-here')).toHaveTextContent(line);
  expect(document.body).toHaveTextContent('These are records of our own earlier runs of NovaGift on Stellar Testnet');
  expect(document.body).not.toHaveTextContent(/this version/i);
});

it('says nothing about the network of this copy before the server has named it', async () => {
  let reply = (_: Response) => {};
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => void (reply = resolve))));
  render(<Verify />);
  expect(screen.queryByTestId('records-here')).toBeNull();
  expect(document.body).not.toHaveTextContent(/simulation/i);
  await act(async () => reply(new Response(JSON.stringify({ network: 'simulated' }))));
  expect(await screen.findByTestId('records-here')).toHaveTextContent(SIMULATION);
});

it('links each transaction of the newest runs and one of each earlier entry, all through the one link builder', () => {
  answer('simulated');
  render(<Verify />);
  const shown = [...document.querySelectorAll<HTMLAnchorElement>('.tr-page a[target="_blank"]')].map((link) => link.getAttribute('href'));
  const hashes = [...records.full.flatMap((run) => run.transactions.map((one) => one.hash)), ...records.earlier.map((run) => run.lastHash)];
  expect(shown).toEqual(hashes.map(explorerTxUrl));
});

it('claims an archived copy for the earlier entries only, and marks the stopped run', () => {
  answer('simulated');
  render(<Verify />);
  const newest = screen.getByRole('region', { name: 'The newest runs' });
  expect(newest).not.toHaveTextContent(/archive/i);
  expect(newest).toHaveTextContent('was on the public test network when this page was written (1 January 2027)');
  expect(within(newest).getByRole('article', { name: 'The stopped run' })).toHaveTextContent('It is not counted as passed.');
  expect(within(newest).getAllByText('No money moved')).toHaveLength(7);
  for (const entry of within(screen.getByRole('region', { name: 'Earlier runs' })).getAllByRole('listitem')) {
    expect(entry).toHaveTextContent('with an archived copy in the repository: docs/evidence/archive/');
  }
});
