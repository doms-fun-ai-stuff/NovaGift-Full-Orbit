/**
 * What Send in Studio waits for: a change to a recipient that is typed but not saved, a saved one the page has not
 * read back yet, and a step 1 that has to be done again. Sending meanwhile would use the list as it was before.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GUEST_A, HOST, makeFunding, makeRecipientRow, makeStandardProjectResponse, mockApi, requestsOf, SETTINGS_KEY, TEST_SETTINGS } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import ProjectDetails from './ProjectDetails';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean }) => unknown) => select({ connected: true }), { getState: () => ({}) }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

const PROJECT = 'GET /api/qr/projects/proj_std';
const SEND = 'POST /api/qr/projects/proj_std/standard/send';
const PREPARE = 'POST /api/qr/projects/proj_std/standard/prepare';
const PAYOUTS = 'GET /api/outbox/projects/proj_std/payouts';
const EDIT = 'PATCH /api/recipients/rec_1';
const REMOVE = 'DELETE /api/recipients/rec_1';
const OLD = 'guest1@example.test';
const NEW = 'maya@example.test';
const wallet = {
  id: 'rec_w', name: 'Lee', email: null, wallet: GUEST_A, amount: '3', assetCode: 'XLM', channel: 'EMAIL', status: 'DRAFT', claimPassId: null,
  metadata: { bound: { network: 'Test SDF Network ; September 2015' } }, pass: null,
};
const sentPass = { status: 'ISSUED', expiresAt: '2026-12-26T00:00:00Z', redeemedAt: null, walletAddress: null, payout: null };

/** The server's own list and ledger: the page reads them, and only a request that arrives changes them. */
function server(rows: Record<string, unknown>[], funding = makeFunding({ required: 3 * rows.length, funded: 3 * rows.length })) {
  const state = { rows, funding, unreadable: false, boundGifts: true, refuseEdit: false, payoutsDown: false, sent: undefined as number | undefined };
  const held = new Map<string, Promise<void>>();
  const api = mockApi({
    [SETTINGS_KEY]: () => ({ body: { ...TEST_SETTINGS, boundGifts: state.boundGifts } }),
    [PROJECT]: () => (state.unreadable ? { status: 502, body: { error: 'bad_gateway' } } : { body: makeStandardProjectResponse({ funding: state.funding, recipients: state.rows, status: 'ACTIVE' }) }),
    'GET /api/recipients/proj_std': () => ({ body: { recipients: state.rows } }),
    'GET /api/qr/projects/proj_std/funding': () => ({ body: { funding: state.funding } }),
    [PAYOUTS]: () => (state.payoutsDown ? { status: 502, body: { error: 'bad_gateway' } } : { body: { payouts: [] } }),
    'GET /api/bound-gifts/sent/proj_std': { body: { gifts: [] } },
    [`GET /accounts/${HOST}`]: { body: {} },
    [EDIT]: (body) => {
      if (state.refuseEdit) return { status: 409, body: { error: 'duplicate_email' } };
      state.rows = state.rows.map((row) => (row.id === 'rec_1' ? { ...row, ...(body as object) } : row));
      return { body: { recipient: state.rows[0] } };
    },
    ...Object.fromEntries(['rec_1', 'rec_w'].map((id) => [`DELETE /api/recipients/${id}`, () => {
      state.rows = state.rows.filter((row) => row.id !== id);
      return { body: { success: true } };
    }])),
    // The ledger is set to what the recipients add up to; what was paid stays.
    [PREPARE]: () => {
      const required = state.rows.reduce((sum, row) => sum + Number(row.amount), 0);
      state.funding = makeFunding({ required, funded: Number(state.funding.fundedAtomic) / 1e7 });
      return { body: { funding: state.funding, totalAtomic: state.funding.requiredAtomic, recipients: state.rows.length } };
    },
    [SEND]: () => {
      state.rows = state.rows.map((row) => ({ ...row, status: 'ISSUED', pass: sentPass }));
      return { body: { sent: state.sent ?? state.rows.length, expiresAt: '2026-12-31T12:00:00Z', funding: state.funding } };
    },
  });
  // A request to a held address waits on its way until it is let go.
  const answer = api.getMockImplementation()!;
  api.mockImplementation(async (input, init) => {
    await held.get(`${init?.method ?? 'GET'} ${new URL(String(input), 'http://localhost').pathname}`);
    return answer(input, init);
  });
  const hold = (key: string) => {
    let release!: () => void;
    held.set(key, new Promise<void>((done) => (release = done)));
    return async () => {
      held.delete(key);
      await act(async () => release());
    };
  };
  return { state, hold, sends: () => requestsOf(api).filter((r) => r.key === SEND).map((r) => r.body), asked: (key: string) => requestsOf(api).filter((r) => r.key === key).length,
    edits: () => requestsOf(api).filter((r) => r.key === EDIT).map((r) => r.body) };
}
const open = () => renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_std' });
const firstRow = () => screen.getAllByTestId('recipient-row')[0];
const press = (name: string) => userEvent.click(within(firstRow()).getByRole('button', { name }));
const retype = async (label: string, value: string) => {
  const field = within(firstRow()).getByLabelText(label);
  await userEvent.clear(field);
  await userEvent.type(field, value);
};
const refresh = () => userEvent.click(screen.getByRole('button', { name: 'Refresh' }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Send waits for a change to the recipients (B4)', () => {
  it('an address typed over the old one but not saved: Send does nothing until Save or Cancel', async () => {
    const api = server([makeRecipientRow(1)]);
    open();
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await press('Edit');
    await retype('Email', NEW);
    await userEvent.click(screen.getByTestId('standard-send'));
    expect(api.sends(), 'the gift goes to an address the sender has just replaced').toEqual([]);
    expect(screen.getByTestId('standard-send')).toBeDisabled();
    expect(screen.getByText('Save or cancel the change to the recipient before sending.')).toBeInTheDocument();
    await press('Cancel');
    expect(screen.getByTestId('standard-send')).toBeEnabled();
    expect(screen.queryByText('Save or cancel the change to the recipient before sending.')).toBeNull();
  });

  it('while the change is saved and until the list was read back, Send waits; then it sends to the new address only', async () => {
    const api = server([makeRecipientRow(1), makeRecipientRow(2)]);
    open();
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await press('Edit');
    await retype('Email', NEW);
    const save = api.hold(EDIT);
    await press('Save');
    await userEvent.click(screen.getByTestId('standard-send'));
    expect(api.sends(), 'sent while the change was on its way').toEqual([]);

    const read = api.hold(PROJECT);
    await save();
    await waitFor(() => expect(api.state.rows[0].email).toBe(NEW));
    await waitFor(() => expect(screen.queryByLabelText('Email')).toBeNull());
    await userEvent.click(screen.getByTestId('standard-send'));
    expect(api.sends(), 'sent before the saved list was read back').toEqual([]);
    expect(screen.getByTestId('standard-send')).toBeDisabled();

    await read();
    await waitFor(() => expect(within(firstRow()).getByText(NEW)).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await userEvent.click(screen.getByTestId('standard-send'));
    await waitFor(() => expect(api.sends()).toHaveLength(1));
    expect(api.sends()[0].expected).toEqual([{ email: NEW, amountAtomic: '30000000' }, { email: 'guest2@example.test', amountAtomic: '30000000' }]);
  });

  it('a saved change of the amount alone: Send waits until the list shows the new amount', async () => {
    const api = server([makeRecipientRow(1)]);
    open();
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await press('Edit');
    await retype('Amount (XLM)', '1');
    const read = api.hold(PROJECT);
    await press('Save');
    await waitFor(() => expect(api.state.rows[0].amount).toBe('1'));
    await waitFor(() => expect(screen.queryByLabelText('Amount (XLM)')).toBeNull());
    // The page still shows the amount from before, which the funding matches: only the change holds Send back.
    expect(within(firstRow()).getByText('3 XLM')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('standard-send'));
    expect(api.sends(), 'sent before the new amount was read back').toEqual([]);
    expect(screen.getByTestId('standard-send')).toBeDisabled();
    expect(screen.getByText('Sending waits until the changed list of recipients has been read again.')).toBeInTheDocument();

    await read();
    await waitFor(() => expect(within(firstRow()).getByText('1 XLM')).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText(/Sending waits until/)).toBeNull());
  });

  it('a saved change whose list could not be read again keeps Send waiting and offers to read it', async () => {
    const api = server([makeRecipientRow(1)]);
    open();
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await press('Edit');
    await retype('Email', NEW);
    api.state.unreadable = true;
    const asked = api.asked(PROJECT);
    await press('Save');
    await waitFor(() => expect(api.asked(PROJECT)).toBeGreaterThan(asked));
    expect(await within(firstRow()).findByText(OLD), 'the page still shows the list from before').toBeInTheDocument();
    expect(screen.getByTestId('standard-send')).toBeDisabled();
    api.state.unreadable = false;
    await userEvent.click(screen.getByRole('button', { name: 'Read the list again' }));
    await waitFor(() => expect(within(firstRow()).getByText(NEW)).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
  });

  it('saving without a change to the address or the amount leaves nothing to wait for', async () => {
    server([makeRecipientRow(1)]);
    open();
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await press('Edit');
    await retype('Email', OLD.toUpperCase());
    await retype('Amount (XLM)', '3.0');
    await press('Save');
    await waitFor(() => expect(screen.queryByLabelText('Email')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
  });

  it('a recipient being removed is never sent to: Send waits for the answer and for the list without them', async () => {
    const api = server([makeRecipientRow(1), makeRecipientRow(2)]);
    open();
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await press('Remove');
    const remove = api.hold(REMOVE);
    await press('Remove Guest 1?');
    await userEvent.click(screen.getByTestId('standard-send'));
    expect(api.sends(), 'sent while the removal was on its way').toEqual([]);
    const read = api.hold(PROJECT);
    await remove();
    await waitFor(() => expect(api.state.rows).toHaveLength(1));
    await userEvent.click(screen.getByTestId('standard-send'));
    expect(api.sends(), 'sent before the list without them was read back').toEqual([]);
    await read();
    await waitFor(() => expect(screen.getAllByTestId('recipient-row')).toHaveLength(1));
  });

  it('the editor closes when the list is locked, and holds nothing back', async () => {
    const api = server([makeRecipientRow(1)]);
    open();
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await press('Edit');
    await retype('Email', NEW);
    api.state.rows = [{ ...makeRecipientRow(1), status: 'ISSUED', pass: sentPass }]; // sent from another window
    await refresh();
    expect(await screen.findByText(/The list is locked because gifts were sent/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Email')).toBeNull();
    expect(within(firstRow()).getByText(OLD)).toBeInTheDocument();
    expect(screen.queryByText('Save or cancel the change to the recipient before sending.')).toBeNull();
  });

  it('the confirmation of a gift to a wallet waits the same way for the other rows', async () => {
    const api = server([makeRecipientRow(1), wallet]);
    open();
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await userEvent.click(screen.getByTestId('standard-send'));
    await waitFor(() => expect(screen.getByTestId('bound-confirm-send')).toBeEnabled());
    await press('Edit');
    await retype('Email', NEW);
    await userEvent.click(screen.getByTestId('bound-confirm-send'));
    expect(api.sends()).toEqual([]);
    expect(screen.getByTestId('bound-confirm-send')).toBeDisabled();
    expect(screen.getByTestId('bound-confirm-back')).toBeEnabled();
    await press('Cancel');
    expect(screen.getByTestId('bound-confirm-send')).toBeEnabled();
  });
});

// Review 4, S1: Edit opened again before the list was read back began with the address from before, and saved it again.
describe('a second change to a recipient before the first one is read back', () => {
  const WAITS = 'Sending waits until the changed list of recipients has been read again.';
  /** The email was corrected and saved; the list on screen still has the old one, and its next read is on its way. */
  async function corrected(label = 'Email', value = NEW) {
    const api = server([makeRecipientRow(1), makeRecipientRow(2)]);
    open();
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await press('Edit');
    await retype(label, value);
    const read = api.hold(PROJECT);
    await press('Save');
    await waitFor(() => expect(screen.queryByLabelText('Email')).toBeNull());
    expect(within(firstRow()).getByText(OLD)).toBeInTheDocument();
    return { ...api, read };
  }

  it('starts from the saved address and sends only the new name: the gift goes to the corrected address', async () => {
    const api = await corrected();
    await press('Edit');
    expect(within(firstRow()).getByLabelText('Email')).toHaveValue(NEW);
    await retype('Name', 'Maya');
    await press('Save');
    await waitFor(() => expect(screen.queryByLabelText('Email')).toBeNull());
    expect(api.edits()).toEqual([{ email: NEW }, { name: 'Maya' }]);
    expect(api.state.rows[0]).toMatchObject({ name: 'Maya', email: NEW });
    expect(screen.getByTestId('standard-send')).toBeDisabled();
    await api.read();
    await waitFor(() => expect(within(firstRow()).getByText(NEW)).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await userEvent.click(screen.getByTestId('standard-send'));
    await waitFor(() => expect(api.sends()).toHaveLength(1));
    expect(api.sends()[0].expected[0]).toEqual({ email: NEW, amountAtomic: '30000000' });
  });

  it('a saved name is what the editor shows next, and Cancel leaves Send waiting for the list', async () => {
    const api = await corrected('Name', 'Maya');
    await press('Edit');
    expect(within(firstRow()).getByLabelText('Name')).toHaveValue('Maya');
    await press('Cancel');
    expect(screen.getByText(WAITS)).toBeInTheDocument();
    expect(screen.getByTestId('standard-send')).toBeDisabled();
    await api.read();
    await waitFor(() => expect(within(firstRow()).getByText('Maya')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
  });

  it('a second change that is refused does not undo the wait for the first', async () => {
    const api = await corrected();
    api.state.refuseEdit = true;
    await press('Edit');
    await retype('Email', 'guest2@example.test');
    await press('Save');
    expect(await within(firstRow()).findByRole('alert')).toHaveTextContent(/already on the list/);
    await press('Cancel');
    expect(screen.getByTestId('standard-send')).toBeDisabled();
    await press('Edit');
    expect(within(firstRow()).getByLabelText('Email')).toHaveValue(NEW);
  });

  it('an editor opened before another window corrected the address does not put the old one back', async () => {
    const api = server([makeRecipientRow(1)]);
    open();
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await press('Edit');
    api.state.rows = [{ ...makeRecipientRow(1), email: NEW }];
    await refresh(); // the page reads the corrected list under the open editor
    await waitFor(() => expect(api.asked(PROJECT)).toBeGreaterThan(1));
    await act(async () => {});
    await press('Save'); // nothing was typed: there is nothing to save
    await waitFor(() => expect(screen.queryByLabelText('Email')).toBeNull());
    expect(api.edits()).toEqual([]);
    await press('Edit');
    await retype('Name', 'Maya');
    await press('Save');
    await waitFor(() => expect(api.edits()).toEqual([{ name: 'Maya' }]));
    await waitFor(() => expect(within(firstRow()).getByText(NEW)).toBeInTheDocument());
  });

  it('changed back in another window before it was read: Edit and Save says once more what the row must read, and Send goes on', async () => {
    const api = await corrected();
    api.state.rows = [makeRecipientRow(1), makeRecipientRow(2)];
    await api.read();
    await userEvent.click(screen.getByRole('button', { name: 'Read the list again' }));
    expect(screen.getByTestId('standard-send')).toBeDisabled();
    await press('Edit');
    expect(within(firstRow()).getByLabelText('Email')).toHaveValue(NEW);
    await press('Save');
    await waitFor(() => expect(within(firstRow()).getByText(NEW)).toBeInTheDocument());
    expect(api.edits()).toEqual([{ email: NEW }, { email: NEW }]);
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
  });
});

// Review 4, N1.
describe('two rows changed at the same time', () => {
  const row = (i: number) => within(screen.getAllByTestId('recipient-row')[i]);
  /** Row 1 is being saved; row 2 was opened meanwhile and something is typed in it. */
  async function bothOpen() {
    const api = server([makeRecipientRow(1), makeRecipientRow(2)]);
    open();
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await press('Edit');
    await retype('Email', NEW);
    const save = api.hold(EDIT);
    await press('Save');
    await userEvent.click(row(1).getByRole('button', { name: 'Edit' }));
    await userEvent.type(row(1).getByLabelText('Name'), ' Lee');
    return { ...api, save };
  }

  it('saving one closes only its own editor: what is typed in the other stays, and Send waits for it', async () => {
    const api = await bothOpen();
    await api.save();
    await waitFor(() => expect(row(0).getByText(NEW)).toBeInTheDocument());
    expect(row(1).getByLabelText('Name')).toHaveValue('Guest 2 Lee');
    expect(screen.getByTestId('standard-send')).toBeDisabled();
    expect(screen.getByText('Save or cancel the change to the recipient before sending.')).toBeInTheDocument();
    await userEvent.click(row(1).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
  });

  it('a change that was refused says so in its own row, also when another row was opened meanwhile', async () => {
    const api = await bothOpen();
    api.state.refuseEdit = true;
    await api.save();
    expect(await row(0).findByRole('alert')).toHaveTextContent(/already on the list/);
    expect(row(0).getByLabelText('Email')).toHaveValue(NEW);
    expect(row(1).getByLabelText('Name')).toHaveValue('Guest 2 Lee');
    expect(screen.getByTestId('standard-send')).toBeDisabled();
  });
});

describe('Send waits for the list after a send', () => {
  it('gifts just sent are not offered again while the list still shows them as unsent', async () => {
    const api = server([makeRecipientRow(1)]);
    open();
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    const read = api.hold(PROJECT);
    await userEvent.click(screen.getByTestId('standard-send'));
    expect(await screen.findByText(/^Sent 1 gift\./)).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('standard-send'));
    expect(api.sends()).toHaveLength(1);
    expect(screen.getByTestId('standard-send')).toBeDisabled();
    expect(screen.getByText('Sending waits until the changed list of recipients has been read again.')).toBeInTheDocument();
    await read();
    expect(await screen.findByText('Every gift has been sent.')).toBeInTheDocument();
  });

  // Review 4, S7. The money of a sent gift is held for its recipient: the server would refuse to give it back.
  it.each([
    ['this send', 'slow', 1], ['this send', 'failing', 1], ['another window', 'slow', 0], ['another window', 'failing', 0],
  ])('gifts sent by %s, with the next reading %s: their money shows as reserved and is not offered to be taken back', async (_who, reading, sent) => {
    const api = server([makeRecipientRow(1)]);
    open();
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    expect(screen.getByTestId('refund-unspent')).toHaveTextContent('Take back 3 XLM');
    api.state.funding = makeFunding({ required: 3, funded: 3, reserved: 3 }); // what the send, or the other window's, leaves behind
    api.state.sent = sent;
    if (reading === 'slow') api.hold(PAYOUTS);
    else api.state.payoutsDown = true;
    await userEvent.click(screen.getByTestId('standard-send'));
    expect(await screen.findByText(sent ? /^Sent 1 gift\./ : 'No new gifts were sent.')).toBeInTheDocument();
    expect(screen.queryByTestId('refund-unspent')).toBeNull();
    expect(screen.getByTestId('studio-reserved')).toHaveTextContent('3 XLM');
    expect(screen.getByTestId('studio-available')).toHaveTextContent('0 XLM');
  });
});

const stepOne = () => screen.getByText(/STEP 1 OF 3/);

describe('Send waits for step 1 (S6)', () => {
  it('an amount changed after paying: step 1 is not done and Send waits until funding was prepared again', async () => {
    const api = server([makeRecipientRow(1), makeRecipientRow(2)]);
    open();
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    expect(stepOne()).toHaveTextContent('Done');
    await press('Edit');
    await retype('Amount (XLM)', '1');
    await press('Save');
    expect(await screen.findByTestId('standard-prepare-funding')).toHaveTextContent('Prepare funding again');
    await waitFor(() => expect(screen.queryByText(/Sending waits until/)).toBeNull());
    expect(stepOne()).not.toHaveTextContent('Done');
    await userEvent.click(screen.getByTestId('standard-send'));
    expect(api.sends(), 'a send the server is certain to refuse').toEqual([]);
    expect(screen.getByTestId('standard-send')).toBeDisabled();
    expect(within(firstRow()).getByRole('button', { name: 'Edit' })).toBeEnabled();

    await userEvent.click(screen.getByTestId('standard-prepare-funding'));
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    expect(stepOne()).toHaveTextContent('Done');
  });

  it('the open confirmation says why it waits when the recipients no longer match the funding', async () => {
    const api = server([makeRecipientRow(1), wallet]);
    open();
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await userEvent.click(screen.getByTestId('standard-send'));
    api.state.rows = [{ ...makeRecipientRow(1), amount: '4' }, wallet]; // raised in another window
    await refresh();
    await waitFor(() => expect(screen.getByTestId('bound-confirm-send')).toBeDisabled());
    expect(screen.getByTestId('bound-confirm')).toHaveTextContent('The recipients no longer match the funding. Prepare funding again before sending.');
    expect(screen.getByTestId('bound-confirm-back')).toBeEnabled();
  });

  it('with wallet gifts switched off, only removing the wallet recipient is offered; then everything goes on', async () => {
    const api = server([makeRecipientRow(1), wallet]);
    api.state.boundGifts = false;
    open();
    expect(await screen.findByTestId('standard-wallet-disabled')).toBeInTheDocument();
    await userEvent.type(screen.getByTestId('standard-note'), 'Hello');
    expect(screen.getByTestId('standard-save-words')).toBeDisabled();
    expect(screen.getByTestId('standard-save-before-send')).toBeDisabled();
    await userEvent.clear(screen.getByTestId('standard-note'));
    await userEvent.click(screen.getByTestId('standard-send'));
    expect(screen.queryByTestId('bound-confirm'), 'a review of a gift that cannot be sent').toBeNull();
    expect(screen.getByTestId('standard-send')).toBeDisabled();
    expect(within(firstRow()).getByRole('button', { name: 'Edit' })).toBeEnabled();

    const row = screen.getAllByTestId('recipient-row')[1];
    await userEvent.click(within(row).getByRole('button', { name: 'Remove' }));
    await userEvent.click(within(row).getByRole('button', { name: 'Remove Lee?' }));
    await waitFor(() => expect(screen.getAllByTestId('recipient-row')).toHaveLength(1));
    expect(screen.queryByTestId('standard-wallet-disabled')).toBeNull();
    await userEvent.click(await screen.findByTestId('standard-prepare-funding'));
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await userEvent.click(screen.getByTestId('standard-send'));
    await waitFor(() => expect(api.sends()).toHaveLength(1));
  });

  it('with wallet gifts switched off, funding is not prepared for a list that holds one', async () => {
    const api = server([makeRecipientRow(1), wallet], makeFunding({ required: 3, funded: 0 }));
    api.state.boundGifts = false;
    open();
    expect(await screen.findByTestId('standard-wallet-disabled')).toBeInTheDocument();
    expect(await screen.findByTestId('standard-prepare-funding')).toBeDisabled();
    expect(api.asked(PREPARE)).toBe(0);
  });
});

describe('the demo expiry in minutes (S25)', () => {
  it('a letter typed while the confirmation is open keeps the review and says what to enter', async () => {
    vi.stubEnv('VITE_DEMO_SHORTCUT', 'true');
    const api = server([wallet]);
    open();
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await userEvent.click(screen.getByTestId('standard-send'));
    await userEvent.type(screen.getByTestId('standard-expiry-minutes'), '5');
    expect(screen.getByTestId('bound-confirm-expiry')).toHaveTextContent(/expires 5 minutes after you send it \(about .+\)/);
    await userEvent.type(screen.getByTestId('standard-expiry-minutes'), 'x');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter whole minutes between 1 and 43200.');
    expect(screen.getByTestId('bound-confirm-wallet')).toHaveTextContent(GUEST_A);
    expect(screen.getByTestId('bound-confirm-send')).toBeDisabled();
    await userEvent.clear(screen.getByTestId('standard-expiry-minutes'));
    expect(screen.getByTestId('bound-confirm-send')).toBeEnabled();
    expect(api.sends()).toEqual([]);
  });
});

describe('the Stellar address recorded with a recipient', () => {
  // The server takes a blank address for "not given" and keeps the recorded one.
  it('a recorded address that was emptied: Save says that it can only be replaced, puts it back and keeps the rest that was typed', async () => {
    const api = server([{ ...makeRecipientRow(1), wallet: GUEST_A }]);
    open();
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await press('Edit');
    const field = within(firstRow()).getByLabelText('Stellar address (optional)');
    expect(field).toHaveAccessibleDescription(/This address can be replaced, but not removed\.$/);
    await retype('Name', 'Maya');
    await userEvent.clear(field);
    await press('Save');
    expect(within(firstRow()).getByRole('alert')).toHaveTextContent(
      'A recorded address can be replaced, but not removed. It is back in its field: press Save again to go on with it.',
    );
    expect(field).toHaveValue(GUEST_A);
    expect(within(firstRow()).getByLabelText('Name')).toHaveValue('Maya');
    expect(api.edits(), 'nothing is sent before the sender has read it').toEqual([]);

    await press('Save');
    await waitFor(() => expect(screen.queryByLabelText('Email')).toBeNull());
    expect(api.edits()).toEqual([{ name: 'Maya' }]);
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
  });

  it('a recorded address is replaced by another one', async () => {
    const api = server([{ ...makeRecipientRow(1), wallet: GUEST_A }]);
    open();
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await press('Edit');
    await retype('Stellar address (optional)', HOST);
    await press('Save');
    await waitFor(() => expect(screen.queryByLabelText('Email')).toBeNull());
    expect(api.edits()).toEqual([{ wallet: HOST }]);
  });
});
