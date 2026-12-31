import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TicketGuest } from '@/api/tickets';
import { lateReply, mockApi, requestsOf } from '@/test/apiMocks';
import { InviteGuestsPanel } from './InviteGuestsPanel';

const invite = 'POST /api/tickets/events/event/invite';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function openTab(name: string) {
  const client = new QueryClient();
  const panel = (roster: TicketGuest[]) => (
    <QueryClientProvider client={client}>
      <InviteGuestsPanel eventId="event" open onChanged={vi.fn()} roster={roster} identityCheck={false} />
    </QueryClientProvider>
  );
  const { rerender } = render(panel([]));
  fireEvent.click(screen.getByRole('tab', { name }));
  return { listNow: (roster: TicketGuest[]) => rerender(panel(roster)) };
}

it('names the earlier CSV line shown in the table, including the header and skipped blank lines', async () => {
  mockApi({
    [invite]: { body: { created: 0, rows: [
      { row: 1, status: 'valid' },
      { row: 2, status: 'valid' },
      { row: 3, status: 'duplicate', duplicateOfRow: 1, reason: 'Same email address as row 1.' },
      { row: 4, status: 'duplicate', duplicateOfRow: 2, reason: 'Repeated email.' },
    ] } },
  });
  openTab('CSV file');
  fireEvent.change(screen.getByLabelText('Guest list'), {
    target: { value: 'name,email\nA,a@example.test\n\nB,b@example.test\nC,a@example.test\nD,b@example.test' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Check 4 rows' }));
  const rows = await screen.findAllByTestId('invite-review-row');
  expect(rows[0]).toHaveTextContent('Line 2');
  expect(rows[1]).toHaveTextContent('Line 4');
  expect(rows[2]).toHaveTextContent('Same email address as line 2.');
  expect(rows[3]).toHaveTextContent('Same email address as line 4.');
});

it('uses row numbers for Contacts and keeps reasons without a matching batch row', async () => {
  const items = [
    { id: 'a', displayName: 'First', email: 'guest@example.test' },
    { id: 'b', displayName: 'Repeat', email: 'GUEST@example.test' },
    { id: 'c', displayName: 'Listed', email: 'listed@example.test' },
  ];
  mockApi({
    'GET /api/contacts': { body: { items, total: items.length } },
    [invite]: { body: { created: 0, rows: [
      { row: 1, status: 'valid' },
      { row: 2, status: 'duplicate', duplicateOfRow: 1, reason: 'Repeated email.' },
      { row: 3, status: 'duplicate', reason: 'This email is already on the guest list.' },
    ] } },
  });
  openTab('Contacts');
  for (const option of await screen.findAllByTestId('invite-contact-option')) fireEvent.click(option);
  fireEvent.click(screen.getByRole('button', { name: 'Check 3 selected' }));
  const rows = await screen.findAllByTestId('invite-review-row');
  expect(rows[1]).toHaveTextContent('Same email address as row 1.');
  expect(rows[2]).toHaveTextContent('This email is already on the guest list.');
});

const VALID_AT = (row: number) => ({ row, status: 'valid' });
const VALID = VALID_AT(1);
const typeList = (value: string) => fireEvent.change(screen.getByLabelText('Guest list'), { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const alreadyConfirmed = () => fireEvent.click(screen.getByTestId('invite-preconfirmed'));
/** Let the page take in an answer that it should do nothing with. */
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 20))));

const PEOPLE = [
  { id: 'a', displayName: 'Ada Moss', email: 'ada@example.test' },
  { id: 'b', displayName: 'Ben Ortiz', email: 'ben@example.test' },
];
const CONTACTS = { 'GET /api/contacts': { body: { items: PEOPLE, total: PEOPLE.length } } };
/** What was asked of the server about the list so far. */
const sent = (api: ReturnType<typeof mockApi>) =>
  requestsOf(api).filter((r) => r.key === invite).map((r) => r.body as { rows: Array<{ name: string; email: string }>; confirmed: boolean; preview: boolean });
const BOTH = PEOPLE.map(({ displayName, email }) => ({ name: displayName, email }));
const onTheList = (n: number): TicketGuest => ({ id: `guest-${n}`, name: PEOPLE[n].displayName, email: PEOPLE[n].email, status: 'INVITED', delivery: 'SENT', checkedInAt: null });
const option = (n: number) => screen.getAllByTestId('invite-contact-option')[n];
async function pickBoth() {
  for (const option of await screen.findAllByTestId('invite-contact-option')) fireEvent.click(option);
}

const ADA = 'Ada Moss,ada@example.test';
const BEN = 'Ben Ortiz,ben@example.test';
const ready = { body: { created: 0, rows: [VALID] } };
const choose = (file: Pick<File, 'name' | 'size' | 'text'>) =>
  fireEvent.change(screen.getByTestId('invite-csv-file'), { target: { files: [file] } });

/** A file whose read can finish after the host has moved on. */
function slowFile() {
  let finish!: (text: string) => void;
  let fail!: () => void;
  const read = new Promise<string>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  return {
    file: { name: 'first.csv', size: 100, text: () => read },
    finish: (text: string) => act(async () => finish(text)),
    fail: () => act(async () => fail()),
  };
}

function expectClosed() {
  expect(screen.getByTestId('invite-csv-check')).toBeDisabled();
  expect(screen.queryByTestId('invite-review')).toBeNull();
  expect(screen.queryByTestId('invite-send')).toBeNull();
}

describe('the latest CSV file or edit', () => {
  it.each(['another file', 'typed text'])('ignores a slow file after %s, even after the new check', async (choice) => {
    const api = mockApi({ [invite]: [ready, { body: { created: 1, rows: [VALID] } }] });
    openTab('CSV file');
    const first = slowFile();
    choose(first.file);
    if (choice === 'typed text') typeList(BEN);
    else choose({ name: 'second.csv', size: 100, text: async () => BEN });
    fireEvent.click(await screen.findByRole('button', { name: 'Check 1 row' }));
    await screen.findByTestId('invite-send');
    await first.finish(ADA);
    expect(screen.getByLabelText('Guest list')).toHaveValue(BEN);
    expect(screen.getByTestId('invite-csv')).not.toHaveTextContent('first.csv');
    expect(screen.getByTestId('invite-review-row')).toHaveTextContent(PEOPLE[1].email);
    press('Send 1 invitation');
    await screen.findByTestId('invite-done');
    expect(sent(api)).toEqual([
      { rows: [BOTH[1]], confirmed: false, preview: true },
      { rows: [BOTH[1]], confirmed: false, preview: false },
    ]);
  });

  it('ignores an earlier file error over a good file', async () => {
    openTab('CSV file');
    const first = slowFile();
    choose(first.file);
    choose({ name: 'second.csv', size: 100, text: async () => BEN });
    await screen.findByDisplayValue(BEN);
    await first.fail();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('invite-csv-check')).toBeEnabled();
  });

  it('closes both actions while reading and after an unreadable replacement, until an edit', async () => {
    const api = mockApi({ [invite]: ready });
    openTab('CSV file');
    typeList(ADA);
    press('Check 1 row');
    await screen.findByTestId('invite-send');
    const next = slowFile();
    choose(next.file);
    expectClosed();
    fireEvent.click(screen.getByTestId('invite-csv-check'));
    await next.fail();
    expect(screen.getByRole('alert')).toHaveTextContent(/could not be read/i);
    expectClosed();
    fireEvent.click(screen.getByTestId('invite-csv-check'));
    expect(sent(api)).toHaveLength(1);
    typeList(BEN);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('invite-csv-check')).toBeEnabled();
  });

  it('keeps an oversized file refused even when a previous read succeeds later', async () => {
    const api = mockApi({ [invite]: ready });
    openTab('CSV file');
    typeList(ADA);
    const first = slowFile();
    choose(first.file);
    const text = vi.fn();
    choose({ name: 'large.csv', size: 1_000_001, text });
    expect(text).not.toHaveBeenCalled();
    expectClosed();
    await first.finish(BEN);
    expect(screen.getByRole('alert')).toHaveTextContent(/1 MB/);
    expectClosed();
    expect(sent(api)).toHaveLength(0);
  });

  it('reads the same file again and requires a fresh check even when the text matches', async () => {
    const api = mockApi({ [invite]: ready });
    openTab('CSV file');
    const file = { name: 'again.csv', size: 100, text: vi.fn(async () => ADA) };
    choose(file);
    fireEvent.click(await screen.findByRole('button', { name: 'Check 1 row' }));
    await screen.findByTestId('invite-send');
    expect(screen.getByTestId('invite-csv-file')).toHaveValue('');
    choose(file);
    await screen.findByDisplayValue(ADA);
    expect(file.text).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('invite-send')).toBeNull();
    expect(screen.getByTestId('invite-csv-check')).toBeEnabled();
    expect(sent(api)).toHaveLength(1);
  });

  it('lets the host check the replacement without waiting for an old check or showing its error', async () => {
    const first = lateReply();
    const api = mockApi({ [invite]: [first.route, ready] });
    openTab('CSV file');
    typeList(ADA);
    press('Check 1 row');
    typeList(BEN);
    expect(screen.getByTestId('invite-csv-check')).toBeEnabled();
    press('Check 1 row');
    await screen.findByTestId('invite-send');
    first.send({ status: 500, body: { error: 'internal' } });
    await settle();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('invite-review-row')).toHaveTextContent(PEOPLE[1].email);
    expect(sent(api).map((r) => r.rows)).toEqual([[BOTH[0]], [BOTH[1]]]);
  });

  it('does not revive a check after editing and restoring the text or the confirmation setting', async () => {
    mockApi({ [invite]: ready });
    openTab('CSV file');
    typeList(ADA);
    press('Check 1 row');
    await screen.findByTestId('invite-send');
    typeList(BEN);
    typeList(ADA);
    expect(screen.queryByTestId('invite-send')).toBeNull();
    press('Check 1 row');
    await screen.findByTestId('invite-send');
    alreadyConfirmed();
    alreadyConfirmed();
    expect(screen.queryByTestId('invite-send')).toBeNull();
  });

  it('refuses a whole ambiguous file before preview and clears the error on correction', async () => {
    const api = mockApi({ [invite]: ready });
    openTab('CSV file');
    typeList(ADA);
    press('Check 1 row');
    await screen.findByTestId('invite-send');
    const invalid = 'name,email\n' + ADA + '\n' + BEN + ',extra@example.test';
    choose({ name: 'extra.csv', size: 100, text: async () => invalid });
    await waitFor(() => expect(screen.getByLabelText('Guest list')).toHaveValue(invalid));
    expect(screen.getByRole('alert')).toHaveTextContent(/^Line 3 .*too many columns.*\.$/);
    expectClosed();
    typeList('name,email,E-mail\n' + BEN + ',extra@example.test');
    expect(screen.getByRole('alert')).toHaveTextContent(/^Line 1 .*email.*\.$/);
    expectClosed();
    typeList('name,email\n"Ben,ben@example.test');
    expect(screen.getByRole('alert')).toHaveTextContent(/^Line 2 .*quote.*\.$/);
    expectClosed();
    expect(sent(api)).toHaveLength(1);
    typeList(BEN);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('invite-csv-check')).toBeEnabled();
  });
});

describe('an invisible mark at the edge of an address', () => {
  const email = '\uFEFFada@example.test';
  const invalid = { body: { created: 0, rows: [{ row: 1, status: 'invalid', reason: 'Email address is not valid.' }] } };

  it('reaches the server check intact when adding one guest', async () => {
    const api = mockApi({ [invite]: invalid });
    openTab('One guest');
    fireEvent.change(screen.getByLabelText('Guest name'), { target: { value: 'Ada' } });
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: email } });
    press('Send invitation');
    await screen.findByTestId('invite-one-result');
    expect(sent(api)[0].rows[0].email).toBe(email);
  });

  it('reaches preview intact when picking a contact', async () => {
    const items = [{ ...PEOPLE[0], email }];
    const api = mockApi({ 'GET /api/contacts': { body: { items, total: 1 } }, [invite]: invalid });
    openTab('Contacts');
    fireEvent.click(await screen.findByTestId('invite-contact-option'));
    press('Check 1 selected');
    await screen.findByTestId('invite-review-row');
    expect(sent(api)[0].rows[0].email).toBe(email);
    expect(screen.getByTestId('invite-send')).toBeDisabled();
  });
});

describe('a list is sent only as it was checked', () => {
  it('a list typed while another one is being checked does not take over that answer', async () => {
    const check = lateReply();
    const api = mockApi({ [invite]: check.route });
    openTab('CSV file');
    typeList('Ada Moss,ada@example.test');
    press('Check 1 row');
    typeList('Ben Ortiz,ben@example.test');
    check.send({ body: { created: 0, rows: [VALID] } });
    await settle();
    expect(screen.queryByTestId('invite-review')).toBeNull();
    expect(screen.queryByTestId('invite-send')).toBeNull();
    expect(screen.getByRole('button', { name: 'Check 1 row' })).toBeEnabled();
    expect(requestsOf(api)).toHaveLength(1);
  });

  it('a check made for invitations does not become one for confirmed places', async () => {
    const check = lateReply();
    mockApi({ [invite]: check.route });
    openTab('CSV file');
    typeList('Ada Moss,ada@example.test');
    press('Check 1 row');
    alreadyConfirmed();
    check.send({ body: { created: 0, rows: [VALID] } });
    await settle();
    expect(screen.queryByTestId('invite-send')).toBeNull();
    expect(screen.getByRole('button', { name: 'Check 1 row' })).toBeEnabled();
  });

  it('a contact taken off the selection while it is being checked is not shown as checked', async () => {
    const check = lateReply();
    mockApi({ ...CONTACTS, [invite]: check.route });
    openTab('Contacts');
    await pickBoth();
    press('Check 2 selected');
    fireEvent.click(screen.getAllByTestId('invite-contact-option')[0]);
    check.send({ body: { created: 0, rows: [VALID, { row: 2, status: 'valid' }] } });
    await settle();
    expect(screen.queryByTestId('invite-send')).toBeNull();
    expect(screen.getByRole('button', { name: 'Check 1 selected' })).toBeEnabled();
  });

  it.each([false, true])('is not ready to be sent while the same rows are checked again for the other setting (confirmed first: %s)', async (confirmedFirst) => {
    const again = lateReply();
    const api = mockApi({ [invite]: [{ body: { created: 0, rows: [VALID] } }, again.route] });
    openTab('CSV file');
    if (confirmedFirst) alreadyConfirmed();
    typeList('Ada Moss,ada@example.test');
    press('Check 1 row');
    await screen.findByTestId('invite-send');
    alreadyConfirmed();
    expect(screen.queryByTestId('invite-send')).toBeNull();
    press('Check 1 row');
    alreadyConfirmed();
    expect(screen.queryByTestId('invite-send')).toBeNull();
    again.send({ body: { created: 0, rows: [VALID] } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check 1 row' })).toBeEnabled());
    expect(screen.queryByTestId('invite-send')).toBeNull();
    expect(sent(api).map((r) => [r.confirmed, r.preview])).toEqual([[confirmedFirst, true], [!confirmedFirst, true]]);
  });
});

describe('a list that could not be sent', () => {
  it('keeps the selected contacts and asks for a new check, instead of offering to send nobody', async () => {
    const both = [VALID, { row: 2, status: 'valid' }];
    const api = mockApi({
      ...CONTACTS,
      [invite]: [{ body: { created: 0, rows: both } }, { status: 500, body: { error: 'internal' } }, { body: { created: 0, rows: both } }],
    });
    openTab('Contacts');
    await pickBoth();
    press('Check 2 selected');
    fireEvent.click(await screen.findByTestId('invite-send'));
    await screen.findByTestId('invite-error');
    expect(screen.queryByTestId('invite-send')).toBeNull();
    press('Check 2 selected');
    expect(await screen.findByTestId('invite-send')).toHaveTextContent('Send 2 invitations');
    expect(sent(api)).toEqual([
      { rows: BOTH, confirmed: false, preview: true },
      { rows: BOTH, confirmed: false, preview: false },
      { rows: BOTH, confirmed: false, preview: true },
    ]);
  });

  it('lets a contact be taken off the selection that turns out to be on the list already', async () => {
    mockApi({ ...CONTACTS, [invite]: [{ body: { created: 0, rows: [VALID, { row: 2, status: 'valid' }] } }, { status: 500, body: { error: 'internal' } }] });
    const { listNow } = openTab('Contacts');
    await pickBoth();
    press('Check 2 selected');
    fireEvent.click(await screen.findByTestId('invite-send'));
    await screen.findByTestId('invite-error');
    // The answer was lost, but Ada had been added: the list, read again, has her.
    listNow([onTheList(0)]);
    expect(option(0)).toBeEnabled();
    fireEvent.click(option(0));
    expect(option(0)).not.toBeChecked();
    expect(option(0)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Check 1 selected' })).toBeEnabled();
  });
});

describe('only the guests that the check called ready', () => {
  it('are sent, and the receipt has each result beside its own row', async () => {
    const checked = [
      { row: 1, status: 'duplicate', reason: 'This email is already on the guest list.' },
      VALID_AT(2),
      { row: 3, status: 'full', reason: 'No place left.' },
      VALID_AT(4),
    ];
    const api = mockApi({
      [invite]: [
        { body: { created: 0, rows: checked } },
        { body: { created: 1, rows: [{ row: 1, status: 'valid' }, { row: 2, status: 'invalid', reason: 'This email is not accepted.' }] } },
      ],
    });
    openTab('CSV file');
    alreadyConfirmed();
    typeList('Ada Moss,ada@example.test\nBen Ortiz,ben@example.test\nCleo Park,cleo@example.test\nDev Rao,dev@example.test');
    press('Check 4 rows');
    fireEvent.click(await screen.findByRole('button', { name: 'Add 2 confirmed and email tickets' }));
    expect(await screen.findByTestId('invite-done')).toHaveTextContent('1 guest added as confirmed.');
    // A place that became free meanwhile is not taken by Cleo, of whom the button did not speak.
    expect(sent(api).at(-1)?.rows.map((r) => r.name)).toEqual(['Ben Ortiz', 'Dev Rao']);
    const rows = screen.getAllByTestId('invite-review-row');
    expect(rows.map((r) => r.getAttribute('data-status'))).toEqual(['duplicate', 'valid', 'full', 'invalid']);
    expect(rows[3]).toHaveTextContent('Line 4');
    expect(rows[3]).toHaveTextContent('This email is not accepted.');
  });
});

describe('what stays selected after sending', () => {
  it('nobody who was added, also when the tick was taken off and set again meanwhile', async () => {
    const answer = lateReply();
    mockApi({ ...CONTACTS, [invite]: [{ body: { created: 0, rows: [VALID, VALID_AT(2)] } }, answer.route] });
    openTab('Contacts');
    await pickBoth();
    press('Check 2 selected');
    fireEvent.click(await screen.findByTestId('invite-send'));
    fireEvent.click(option(0));
    fireEvent.click(option(0));
    answer.send({ body: { created: 2, rows: [VALID, VALID_AT(2)] } });
    await screen.findByTestId('invite-done');
    await waitFor(() => expect(option(1)).not.toBeChecked());
    expect(option(0)).not.toBeChecked();
  });

  it('the contact there was no place for any more, and the one picked in the meantime', async () => {
    const answer = lateReply();
    const three = [...PEOPLE, { id: 'c', displayName: 'Cleo Park', email: 'cleo@example.test' }];
    const api = mockApi({
      'GET /api/contacts': { body: { items: three, total: 3 } },
      [invite]: [{ body: { created: 0, rows: [VALID, { row: 2, status: 'valid' }] } }, answer.route, { body: { created: 0, rows: [VALID, { row: 2, status: 'valid' }] } }],
    });
    openTab('Contacts');
    await screen.findAllByTestId('invite-contact-option');
    alreadyConfirmed(); // only a confirmed guest takes a place
    fireEvent.click(option(0));
    fireEvent.click(option(1));
    press('Check 2 selected');
    fireEvent.click(await screen.findByTestId('invite-send'));
    fireEvent.click(option(2));
    answer.send({ body: { created: 1, rows: [VALID, { row: 2, status: 'full', reason: 'No place left.' }] } });
    expect(await screen.findByTestId('invite-done')).toHaveTextContent('1 guest added');
    expect([0, 1, 2].map((n) => (option(n) as HTMLInputElement).checked)).toEqual([false, true, true]);
    press('Check 2 selected');
    await screen.findByTestId('invite-send');
    expect(sent(api).map((r) => [r.confirmed, r.preview])).toEqual([[true, true], [true, false], [true, true]]);
    expect(sent(api).at(-1)?.rows.map((r) => r.name)).toEqual(['Ben Ortiz', 'Cleo Park']);
  });
});

describe('the receipt of a list that was sent', () => {
  it.each([
    [false, '1 guest added and invited.'],
    [true, '1 guest added as confirmed.'],
  ])('goes on saying what was sent when "Already confirmed" is switched afterwards (sent as confirmed: %s)', async (confirmed, words) => {
    const api = mockApi({ [invite]: [{ body: { created: 0, rows: [VALID] } }, { body: { created: 1, rows: [VALID] } }] });
    openTab('CSV file');
    if (confirmed) alreadyConfirmed();
    typeList('Ada Moss,ada@example.test');
    press('Check 1 row');
    fireEvent.click(await screen.findByTestId('invite-send'));
    const receipt = await screen.findByTestId('invite-done');
    // Whether an email went out is not known here: the list of the guests has it.
    const said = `${words} Each guest's email status is in the list below.`;
    expect(receipt.textContent).toBe(said);
    expect(sent(api).at(-1)).toEqual({ rows: [{ name: 'Ada Moss', email: 'ada@example.test' }], confirmed, preview: false });
    const title = screen.getByTestId('invite-panel').textContent;
    alreadyConfirmed();
    expect(screen.getByTestId('invite-panel').textContent).not.toBe(title); // the switch did change the page
    expect(screen.getByTestId('invite-done').textContent).toBe(said);
  });
});
