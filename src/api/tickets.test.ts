import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeTicketEvent, createDoorDevice, fetchEventSummary, resolveDoorEntry, revokeDoorDevice } from './ticketHost';
import {
  cancelTicketEvent,
  createTicketEvent,
  fetchTicketEvent,
  fetchTicketEvents,
  guestAction,
  guestRowsFromCsv,
  inviteGuests,
  openGuestInvite,
  parseCsv,
  rsvpGuestTicket,
  viewGuestTicket,
  type NewTicketEvent,
} from './tickets';

// The calls, requestJson and its sentences are the real ones. Only the HTTP transport is simulated.
const transport = vi.fn<typeof fetch>();
const answers = (status: number, error: string) => transport.mockImplementation(() => Promise.resolve(Response.json({ error }, { status })));
/** Throttled: the general sentence, with the status and the body's code as they came. */
const throttled = (code: string) => ({ status: 429, code, message: expect.stringMatching(/wait.*try again/i) });

afterEach(() => {
  vi.unstubAllGlobals();
  transport.mockReset();
});

describe('invitation CSV', () => {
  const guest = { name: 'Luz', email: 'luz@example.test' };
  const row = 'Luz,luz@example.test';
  const header = 'name,email';

  it.each([
    ['header aliases', 'E-mail,Full name\nluz@example.test,Luz', 2],
    ['quoted header and cells', '"Guest","Email address"\n"Luz","luz@example.test"', 2],
    ['BOM and blank lines', '\uFEFFname,email\r\n\r\n' + row, 3],
    ['blanks before a reordered header', '\n  \nemail,name\nluz@example.test,Luz', 4],
    ['tab-only blank line before a header', '\t\r\nemail,name\r\nluz@example.test,Luz', 3],
    ['semicolon', 'name;email\nLuz;luz@example.test', 2],
    ['tab without a header', 'Luz\tluz@example.test', 1],
    ['physical lines after a quoted note', 'name,email,note\r\n' + row + ',"a\r\nb"\r\n' + row, 4],
  ] as const)('reads %s', (_label, csv, line) => {
    expect(guestRowsFromCsv(csv).at(-1)).toEqual({ ...guest, line });
  });

  it.each(['Email', 'E-mail', 'Email Address'])('keeps a first guest named %s and the following guests', (name) => {
    expect(guestRowsFromCsv('"' + name + '",first@example.test\n' + row)).toEqual([
      { line: 1, name, email: 'first@example.test' },
      { line: 2, ...guest },
    ]);
  });

  it('keeps quoted delimiters, doubled quotes, Unicode, repeats and incomplete rows for review', () => {
    expect(guestRowsFromCsv('\uFEFF' + header + '\r\n"李, ""林""; 陳",guest@example.test\r\n\r\nمريم,guest@example.test\r\nJo')).toEqual([
      { line: 2, name: '李, "林"; 陳', email: 'guest@example.test' },
      { line: 4, name: 'مريم', email: 'guest@example.test' },
      { line: 5, name: 'Jo', email: '' },
    ]);
  });

  it('chooses the separator outside quoted cells and keeps it for the file', () => {
    expect(parseCsv('"a,b";"c;d"\n"e\nf";g')).toEqual([['a,b', 'c;d'], ['e\nf', 'g']]);
  });

  it.each([row + ',', row + ', ,', header + '\n' + row + ',,'])('takes a row with nothing in its extra cells: %j', (csv) => {
    expect(guestRowsFromCsv(csv)).toEqual([expect.objectContaining(guest)]);
  });
  it.each([
    ['Morgan; Jr,morgan@example.test\nAlex,alex@example.test', 'Morgan; Jr'],
    ['Morgan\tJr,morgan@example.test\nAlex,alex@example.test', 'Morgan\tJr'],
    ['Morgan, Jr;morgan@example.test\nAlex;alex@example.test', 'Morgan, Jr'],
    ['\n;;\n"Morgan, Jr";morgan@example.test\nAlex;alex@example.test', 'Morgan, Jr'],
  ])('without a header the separator is the one before the address: %j', (csv, name) => {
    expect(guestRowsFromCsv(csv).map((r) => [r.name, r.email])).toEqual([[name, 'morgan@example.test'], ['Alex', 'alex@example.test']]);
  });

  it('leaves invisible characters in an address for the server to reject', () => {
    expect(guestRowsFromCsv('Luz,"\uFEFFluz@example.test"\nJo,"jo@example.test\t"').map((r) => r.email))
      .toEqual(['\uFEFFluz@example.test', 'jo@example.test\t']);
  });

  it.each([
    ['two address columns', 'name,email,E-mail\nLuz,old@example.test,luz@example.test', 1, 'email'],
    ['address aliases after blanks', '\uFEFF\n\n"Email address";Guest; EMAIL \nold@example.test;Luz;luz@example.test', 3, 'email'],
    ['address aliases from a spreadsheet export', 'name,email,email_address\nLuz,old@example.test,luz@example.test', 1, 'email'],
    ['repeated name', 'name,email,Name\n' + row + ',Jo', 1, 'name'],
    ['name aliases', 'Guest\tFULL NAME\tE-mail\nLuz\tJo\tluz@example.test', 1, 'name'],
    ['name aliases without spaces', 'fullName,name,email\nJo,' + row, 1, 'name'],
    ['ambiguous first guest with no address', 'Email,\n' + row, 1, 'header'],
    ['ambiguous first guest with an incomplete address', 'Email,incomplete\n' + row, 1, 'header'],
    ['extra address', header + '\n' + row + ',old@example.test', 2, 'too many columns'],
    ['extra cell without a header', row + '\nJo,jo@example.test,more', 2, 'too many columns'],
    ['extra cell after a multiline field', 'name,email,note\r' + row + ',"a\rb"\r\r' + row + ',x,y', 5, 'too many columns'],
    ['quote in an unquoted field', header + '\nLu"z",luz@example.test', 2, 'quote'],
    ['text after a quote', header + '\n"L"uz,luz@example.test', 2, 'quote'],
    ['second quoted fragment', header + '\n"Lu" "z",luz@example.test', 2, 'quote'],
    ['broken header', 'na"me",email\n' + row, 1, 'quote'],
    ['unclosed note swallowing a guest', 'name,email,note\n' + row + ',"open\nJo,jo@example.test,ok', 2, 'quote'],
  ] as const)('refuses %s, naming the line', (_label, csv, line, reason) => {
    expect(() => guestRowsFromCsv(csv)).toThrow(new RegExp('^Line ' + line + ' [^.!?\\n]*' + reason + '[^.!?\\n]*\\.', 'i'));
  });

  it('refuses broken quoting in the cell parser too', () => {
    expect(() => parseCsv('name,email\n"Jo,jo@example.test')).toThrow(/line 2 .*quote/i);
  });
});

describe('a throttled ticket call reads as throttling, whatever code its body carries', () => {
  it.each<[string, () => Promise<unknown>, RegExp]>([
    ['a guest opens an invitation', () => openGuestInvite('invite'), /no longer active/],
    ['a guest reads the ticket', () => viewGuestTicket('session'), /no longer active/],
    ['a guest answers the invitation', () => rsvpGuestTicket('session', true), /no longer active/],
    ['the host lists the events', () => fetchTicketEvents(), /could not be found/],
    ['the host makes an event', () => createTicketEvent({ name: 'Evening' } as NewTicketEvent), /could not be found/],
    ['the host opens an event', () => fetchTicketEvent('event'), /could not be found/],
    ['the host invites guests', () => inviteGuests('event', { rows: [], confirmed: false, preview: true }), /could not be found/],
    ['the host sends a guest the link again', () => guestAction('event', 'guest', 'resend'), /could not be found/],
    ['the host cancels an event', () => cancelTicketEvent('event', 'Rain'), /could not be found/],
    ['the host reads the live summary', () => fetchEventSummary('event'), /could not be found/],
    ['the host adds a door phone', () => createDoorDevice('event', { operator: 'Ada', gate: 'East' }), /could not be found/],
    ['the host revokes a door phone', () => revokeDoorDevice('event', 'device'), /could not be found/],
    ['the host decides an entry', () => resolveDoorEntry('event', { guestId: 'guest', decision: 'HOLD', reason: 'Check' }), /could not be found/],
    ['the host closes the event', () => closeTicketEvent('event'), /could not be found/],
  ])('%s', async (_who, call, own) => {
    vi.stubGlobal('fetch', transport);
    answers(429, 'not_found');
    await expect(call()).rejects.toMatchObject(throttled('not_found'));
    // With its own status the same code keeps the sentence these calls have for it.
    answers(404, 'not_found');
    await expect(call()).rejects.toMatchObject({ status: 404, code: 'not_found', message: expect.stringMatching(own) });
  });
});
