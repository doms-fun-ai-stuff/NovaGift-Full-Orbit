import { describe, it, expect } from 'vitest';
import sample from '../../samples/demo-recipients.csv?raw';
import { recipientsCsv, toCsv } from './csvExport';
import { parseCsv, parseRecipientsCsv } from './recipientsCsv';

const WALLET = 'GAGDBQADRAQIMTQNAKTFBFCJ7PD2F4ELRBTACGN5BRHB4EWQDKGHQ2BS';

describe('parseCsv', () => {
  it('handles quoted fields with commas, doubled quotes, line breaks and CRLF', () => {
    expect(parseCsv('name,note\r\n"Kim, Charlie","said ""hi"""\r\n"two\nlines",x\n\n')).toEqual([
      ['name', 'note'],
      ['Kim, Charlie', 'said "hi"'],
      ['two\nlines', 'x'],
    ]);
  });
});

describe('parseRecipientsCsv', () => {
  it('imports the demo sample cleanly', () => {
    const { rows, headerError } = parseRecipientsCsv(sample);
    expect(headerError).toBeNull();
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.errors.length === 0)).toBe(true);
    expect(rows[0].recipient).toMatchObject({ name: 'Alex Morgan', email: 'alex.morgan@example.test', amount: '25' });
  });

  it('accepts columns in any order and a missing wallet column', () => {
    const { rows } = parseRecipientsCsv('Amount,Email,Name\n3,ANA@Example.test ,"Ana, Q."');
    expect(rows[0]).toEqual({ line: 2, recipient: { name: 'Ana, Q.', email: 'ana@example.test', amount: '3' }, errors: [] });
  });

  it('reports each problem on its own row', () => {
    const csv = [
      'name,email,wallet,amount',
      'No Email,,,5',
      'Bad Email,not-an-email,,5',
      'Too Small,small@example.test,,0.5',
      'Too Precise,precise@example.test,,1.12345678',
      'Bad Wallet,wallet@example.test,GNOTAWALLET,5',
      'First,dup@example.test,,5',
      'Second,DUP@example.test,' + WALLET + ',5',
    ].join('\n');
    const errors = parseRecipientsCsv(csv).rows.map((r) => r.errors);
    expect(errors[0]).toEqual(['Email is missing.']);
    expect(errors[1]).toEqual(['Email is not valid.']);
    expect(errors[2]).toEqual(['Amount must be at least 1 XLM: a smaller payment cannot open a new Stellar account.']);
    expect(errors[3]).toEqual(['Amount has more than 7 decimals.']);
    expect(errors[4]).toEqual(['Wallet is not a valid Stellar address.']);
    expect(errors[5]).toEqual([]);
    expect(errors[6]).toEqual(['Duplicate email: also on line 7.']);
  });

  // The rest of such a line was dropped without a word: "2,5" was read as 2 XLM and "1,000" as 1.
  it.each(['2,5', '1,000', '1,000.50'])('an amount written with a comma is refused and not cut short: %s', (amount) => {
    const { rows } = parseRecipientsCsv(`name,email,amount\nAna,ana@example.test,${amount}\nBen,ben@example.test,3`);
    expect(rows.map((r) => r.errors)).toEqual([
      ['This line has more values than the first line has columns. Write an amount without a comma, such as 2.5 or 1000, and put a name that holds a comma in quotes.'],
      [],
    ]);
  });

  it('empty cells at the end of a line, as spreadsheets write them, and a column of the host\'s own are fine', () => {
    const { rows } = parseRecipientsCsv('name,email,amount,note\nAna,ana@example.test,2.5,"red, please",, \nBen,ben@example.test,3');
    expect(rows.map((r) => [r.recipient.amount, r.errors])).toEqual([['2.5', []], ['3', []]]);
  });

  it('flags emails already on the project', () => {
    const { rows } = parseRecipientsCsv('name,email,amount\nAlex,alex@example.test,2', ['Alex@Example.test']);
    expect(rows[0].errors).toEqual(['This email is already a recipient of this project.']);
  });

  it('explains a missing header', () => {
    expect(parseRecipientsCsv('Alex,alex@example.test,2').headerError).toMatch(/Missing: name, email, amount/);
  });
});

describe('quotes that do not fit', () => {
  const QUOTE = 'This line has a quote (") that does not fit, so it was not read. Put quotes only around a whole value, and write a quote inside it twice.';
  const UNCLOSED = 'A quote (") opens in this line and is never closed, so everything after it was read as one value. Close it, or take it out.';
  const read = (value: string, header = 'name,email,amount') => parseRecipientsCsv(`${header}\nAna,ana@example.org,${value}`);

  // Each was put together from its pieces, and the first four were read as 25 XLM.
  it.each(['"2"5', '2"5', '2""5', '"2" "5"', '2"5"', '"25"0', '"25"x', '""25', '"" "25"', '2"",5'])('refuses the amount %s and shows it as it was written', (amount) => {
    const { rows, headerError } = read(amount);
    expect(headerError).toBeNull();
    expect(rows).toMatchObject([{ line: 2, errors: [QUOTE] }]);
    expect(rows[0].recipient.amount).toBe(amount.split(',')[0]);
  });

  it.each(['"25', '25,"', '25,"red, please'])('refuses a quote that is never closed: %s', (values) => {
    expect(read(values, 'name,email,amount,note').rows).toMatchObject([{ line: 2, errors: [UNCLOSED] }]);
  });

  it('says so when an open quote swallows the guests after it, and never lists them as fine', () => {
    const { rows } = parseRecipientsCsv('name,email,amount\nAna,ana@example.org,2\n"Ben,ben@example.org,3\nCy,cy@example.org,4');
    expect(rows.map((r) => [r.line, r.errors])).toEqual([[2, []], [3, [UNCLOSED]]]);
    const closedLater = parseRecipientsCsv('name,email,amount\n"Ben,ben@example.org,3\n"Cy, D.",cy@example.org,4').rows;
    expect(closedLater.map((r) => r.errors)).toEqual([[QUOTE]]);
  });

  it('refuses only its own line, also for a quote in a name or in a column of the host\'s own', () => {
    const csv = ['name,email,amount,note', 'Ana "Annie" Lee,ana@example.org,2,', 'Ben,ben@example.org,3,a 5" plate', 'Cy,cy@example.org,4,none'].join('\n');
    expect(parseRecipientsCsv(csv).rows.map((r) => r.errors)).toEqual([[QUOTE], [QUOTE], []]);
  });

  it('keeps the text of such a field as it was written, from its first character', () => {
    expect(parseCsv('a,b\r\nx"y,2\r\n"z"w,"3')).toEqual([['a', 'b'], ['x"y', '2'], ['"z"w', '"3']]);
  });

  it('refuses the whole list for such a quote in the first line', () => {
    const headerError = 'The first line has a quote (") that does not fit. Put quotes only around a whole column name.';
    for (const header of ['name,email,am"ou"nt', 'name,email,amount,"no"te', 'name,email,amount,"note']) {
      expect(read('3', header)).toEqual({ rows: [], headerError });
    }
  });

  it.each([
    ['"25"', '25'], [' "25" ', '25'], ['"25","a ""5"" and, a comma"', '25'], ['"25","two\r\nlines"\r\n', '25'], ['"25",""', '25'],
  ])('still reads values that are quoted as a whole: %s', (values, amount) => {
    expect(read(values, '"name","email","amount","note"').rows).toMatchObject([{ recipient: { amount }, errors: [] }]);
  });
});

describe('a column that is there twice', () => {
  it.each([
    ['name,email,amount,note,Amount', 'Ana,ana@example.org,2,ok,25', 'amount'],
    ['name,email,email,amount', 'Ana,ana@example.org,ben@example.org,3', 'email'],
    ['name, NAME ,email,amount', 'Ana,Ben,ana@example.org,3', 'name'],
    ['name,email,amount,wallet,"Wallet"', `Ana,ana@example.org,3,,${WALLET}`, 'wallet'],
    ['name,email,amount,Email,amount', 'Ana,ana@example.org,3,ana@example.org,3', 'email, amount'],
  ])('refuses the whole list with %s', (header, line, twice) => {
    expect(parseRecipientsCsv(`${header}\n${line}`)).toEqual({ rows: [], headerError: `The first line names a column more than once: ${twice}. Keep one of each, so that it is clear which one counts.` });
  });

  it('does not mind columns of the host\'s own, which are never read', () => {
    expect(parseRecipientsCsv('name,email,amount,note,note,,\nAna,ana@example.org,2.5,a,b,,')).toMatchObject({ headerError: null, rows: [{ recipient: { amount: '2.5' }, errors: [] }] });
  });
});

describe('the field immediately after amount', () => {
  const notes = 'name,email,amount,note';
  const ana = 'Ana,ana@example.org,';
  const warning = (amount: string, next: string) =>
    `The amount field reads “${amount}”. The next value, “${next}”, begins with a digit. If they belong together, write one amount without a comma, such as 2.5 or 1000. Otherwise, move the whole amount column, including its heading, to the end, or put quotes around the separate value.`;

  it.each([
    [notes, ana + '2.5,hello', '2.5'],
    [notes, ana + '2.5,', '2.5'],
    [notes, ana + '25,"5 years a member"', '25'],
    [notes, ana + '25,table 5', '25'],
    [notes, ana + '25,+1 416 555 0123', '25'],
    [notes, ana + '25,"5"', '25'],
    [notes, ana + '"25",5', '25'],
    ['name,email,amount,wallet', ana + '2.5,GBR3TAIBRBIBGXAPQJ4SBC7DER43KR7UI55T25FAAPS2XQYTCSXJFNNP', '2.5'],
    ['name,email,table,amount', ana + '12,25', '25'],
    ['name,email,amount', ana + '1.000', '1.000'],
    [notes, ana + '25,"4165550123"', '25'],
    // An amount with its decimals ends there: these are ordinary columns of an ordinary list.
    ...['4165550123', '416-555-0123', '2026-12-30', '12/30/2026', '12', '07B', '5 years a member', '5'].map((next) => [notes, ana + '2.5,' + next, '2.5']),
    [notes, ana + '1.0000001,12', '1.0000001'],
    [notes + ',table', ana + '25,,12', '25'],
  ])('with %s reads %s as %s XLM', (header, line, amount) => {
    const { rows, headerError } = parseRecipientsCsv(`${header}\n${line}`);
    expect(headerError).toBeNull();
    expect(rows).toMatchObject([{ recipient: { amount }, errors: [] }]);
  });

  it.each([
    [notes, ana + '2,5', '2', '5'],
    [notes, ana + '2,5,', '2', '5'],
    [notes, ana + '2, 5', '2', '5'],
    [notes, ana + '1,000', '1', '000'],
    [notes, ana + '1,000.50', '1', '000.50'],
    [notes + ',table', ana + '1,000,000', '1', '000'],
    [notes, ana + '1.000,50', '1.000', '50'],
    [notes, ana + '2,5 XLM', '2', '5 XLM'],
    ['name,email,amount,', ana + '2,5', '2', '5'],
    ['email,amount,name', 'ana@example.org,2,5', '2', '5'],
    ['name,email,amount,table', ana + '25,12', '25', '12'],
    [' Name , EMAIL , AmOuNt , Note ', ana + ' 2 , 5 xLm ', '2', '5 xLm'],
    [notes, ana + '1.000,4165550123', '1.000', '4165550123'],
    [notes, ana + "3,1'234 567", '3', "1'234 567"],
    [notes, ana + '3,1234567.8xlm', '3', '1234567.8xlm'],
    // Every one of these can be the end of an amount, or something else that only the host can tell from one.
    ...['50000000', '50000000 XLM', '5 lumens', '50 (XLM)', '5E+00', '4165550123', '416 555 0123', '2026-12-30', '5 years a member',
      '5\u{200b}', '\u{200b}\u{2060}5', '5\u{200f}', '\u{ff15}', '\u{665}', '\u{bd}', '5\u{202f}00’000', '\u{2800}5', '\u{338}5', // unseen signs, a full-width and an Arabic 5, one half
    ].map((next) => [notes, ana + '2,' + next, '2', next]),
  ])('with %s flags %s without rewriting the amount', (header, line, amount, next) => {
    const { rows, headerError } = parseRecipientsCsv(`${header}\n${line}`);
    expect(headerError).toBeNull();
    expect(rows).toMatchObject([{ recipient: { amount }, errors: [warning(amount, next)] }]);
  });

  it.each([
    ['email,amount,name', 'ana@example.org,2,5,Ana', '2', /more values/],
    ['amount,name,email', '2,5,Ana,ana@example.org', '2', /more values/],
    ['name,email,amount,wallet', ana + '2,5', '2', /Wallet is not a valid Stellar address/],
    [notes, ana + 'bad,5', 'bad', /Amount must be a number/],
  ] as const)('with %s keeps the other errors on %s', (header, line, amount, other) => {
    const { rows } = parseRecipientsCsv(`${header}\n${line}`);
    expect(rows[0].errors).toContain(warning(amount, '5'));
    expect(rows[0].errors).toContainEqual(expect.stringMatching(other));
  });

  it.each(['2,5', '2,5,'])('still refuses overflow after a final amount column for %s', (values) => {
    const { rows } = parseRecipientsCsv(`name,email,table,amount\n${ana}12,${values}`);
    expect(rows[0].errors).toEqual([expect.stringMatching(/more values/)]);
  });

  it('still rejects a comma inside a quoted amount as an invalid decimal', () => {
    const { rows } = parseRecipientsCsv(`${notes}\n${ana}"2,5",`);
    expect(rows[0].errors).toEqual(['Amount must be a number of XLM, such as 25 or 2.5.']);
  });

  it('still refuses a semicolon header', () => {
    expect(parseRecipientsCsv('name;email;amount\nAna;ana@example.org;2,5').headerError).toMatch(/Missing/);
  });

  it('keeps the warning and duplicate together after a quoted multiline name', () => {
    const csv = [notes, ana + '3,hello', '"Ana,\n""A""",ANA@example.org,2,5'].join('\n');
    expect(parseRecipientsCsv(csv).rows[1]).toEqual({
      line: 3,
      recipient: { name: 'Ana,\n"A"', email: 'ana@example.org', amount: '2' },
      errors: [warning('2', '5'), 'Duplicate email: also on line 2.'],
    });
  });

  it('flags only the ambiguous row in a Windows CSV', () => {
    const csv = [notes, ana + '2,"5"', 'Ben,ben@example.org,2,5', 'Cy,cy@example.org,2.5,hello', ''].join('\r\n');
    expect(parseRecipientsCsv(csv).rows.map((r) => r.errors)).toEqual([[], [warning('2', '5')], []]);
  });

  it('reads numeric notes written by the CSV exporter with import headers', () => {
    const csv = toCsv([notes.split(','), ['Ana', 'ana@example.org', '25', '5']]);
    expect(parseRecipientsCsv(csv)).toMatchObject({
      headerError: null,
      rows: [{ recipient: { amount: '25' }, errors: [] }],
    });
  });

  it('reads the recipient report as CSV but its Amount (XLM) header is not an import header', () => {
    const report = recipientsCsv([{
      id: 'r1', name: 'Ana', email: 'ana@example.org', amount: '2.5', asset: 'XLM', channel: 'email', status: 'draft', gift: null,
    }]);
    expect(parseCsv(report)[1].slice(0, 3)).toEqual(['Ana', 'ana@example.org', '2.5']);
    expect(parseRecipientsCsv(report).headerError).toMatch(/Missing: amount\./);
  });
});
