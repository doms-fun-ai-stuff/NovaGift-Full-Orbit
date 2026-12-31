import { isValidStellarAddress } from './stellarAddress';
import { isEmail } from './email';

/** One recipient as a host enters it: an emailed gift of `amount` XLM. */
export type RecipientDraft = { name: string; email: string; amount: string; wallet?: string; contactId?: string };

export type ParsedRecipientRow = { line: number; recipient: RecipientDraft; errors: string[] };

const DECIMAL = /^\d+(\.\d+)?$/;
const REQUIRED_COLUMNS = ['name', 'email', 'amount'] as const;

/** `quoted`: a quote opened it. `broken`: its quotes do not fit, and then `value` is the text as it was written. */
type CsvField = { value: string; quoted: boolean; broken?: 'quote' | 'unclosed' };

/**
 * Splits CSV text into rows of fields (RFC 4180): fields may be quoted, quotes
 * inside quoted fields are doubled, and quoted fields may hold commas or line breaks.
 * Only spaces may stand around the quotes: a field with any other quote is marked, never put together from its pieces.
 */
function parseCsvFields(text: string): CsvField[][] {
  const rows: CsvField[][] = [];
  let row: CsvField[] = [];
  let field: CsvField = { value: '', quoted: false };
  let start = 0;
  let inQuotes = false;
  const endField = (end: number) => {
    row.push(field.broken ? { ...field, value: text.slice(start, end) } : field);
    field = { value: '', quoted: false };
    start = end + 1;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field.value += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field.value += ch;
      }
    } else if (ch === ',' || ch === '\n' || ch === '\r') {
      endField(i);
      if (ch !== ',') {
        if (ch === '\r' && text[i + 1] === '\n') start = ++i + 1;
        rows.push(row);
        row = [];
      }
    } else if (ch === '"' && !field.quoted && field.value.trim() === '') {
      inQuotes = true;
      field.quoted = true;
    } else {
      if (ch === '"' || (field.quoted && ch.trim() !== '')) field.broken = 'quote';
      field.value += ch;
    }
  }
  if (inQuotes) field.broken = 'unclosed';
  if (start < text.length || row.length) {
    endField(text.length);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.value.trim() !== ''));
}

export function parseCsv(text: string): string[][] {
  return parseCsvFields(text).map((row) => row.map((field) => field.value));
}

/** What is wrong with one recipient, in plain words (empty when it is fine). */
export function recipientErrors(r: RecipientDraft): string[] {
  const errors: string[] = [];
  if (!r.name) errors.push('Name is missing.');
  if (!r.email) errors.push('Email is missing.');
  else if (!isEmail(r.email)) errors.push('Email is not valid.');
  if (!DECIMAL.test(r.amount)) {
    errors.push('Amount must be a number of XLM, such as 25 or 2.5.');
  } else if ((r.amount.split('.')[1] ?? '').length > 7) {
    errors.push('Amount has more than 7 decimals.');
  } else if (Number(r.amount) < 1) {
    // Safe as a float: only compared with 1, and at most 7 decimals.
    errors.push('Amount must be at least 1 XLM: a smaller payment cannot open a new Stellar account.');
  }
  if (r.wallet && !isValidStellarAddress(r.wallet)) errors.push('Wallet is not a valid Stellar address.');
  return errors;
}

/** Trims and lower-cases what the server compares, so previews match its checks. */
export function normalizeRecipient(r: RecipientDraft): RecipientDraft {
  const wallet = r.wallet?.trim().toUpperCase();
  return { name: r.name.trim(), email: r.email.trim().toLowerCase(), amount: r.amount.trim(), ...(wallet ? { wallet } : {}) };
}

/**
 * Adds duplicate-email errors: within the list (naming the first line that used
 * the email) and against emails already on the project.
 */
export function flagDuplicates(rows: ParsedRecipientRow[], existingEmails: string[] = []): ParsedRecipientRow[] {
  const existing = new Set(existingEmails.map((e) => e.trim().toLowerCase()));
  const firstLine = new Map<string, number>();
  return rows.map((row) => {
    const email = row.recipient.email;
    if (!email) return row;
    const errors = [...row.errors];
    if (existing.has(email)) errors.push('This email is already a recipient of this project.');
    const seen = firstLine.get(email);
    if (seen !== undefined) errors.push(`Duplicate email: also on line ${seen}.`);
    else firstLine.set(email, row.line);
    return { ...row, errors };
  });
}

const TOO_MANY_VALUES =
  'This line has more values than the first line has columns. Write an amount without a comma, such as 2.5 or 1000, and put a name that holds a comma in quotes.';

const BROKEN = {
  quote: 'This line has a quote (") that does not fit, so it was not read. Put quotes only around a whole value, and write a quote inside it twice.',
  unclosed: 'A quote (") opens in this line and is never closed, so everything after it was read as one value. Close it, or take it out.',
};
const brokenOf = (fields: CsvField[]) => fields.find((field) => field.broken)?.broken;

/** Whether what is seen of the value begins with a digit, in any script. Signs that nobody sees, blanks and loose accents are taken off first. */
const beginsWithDigit = (value: string) => /^\p{N}/u.test(value.normalize('NFKC').replace(/[\p{C}\p{M}\p{Default_Ignorable_Code_Point}\s\u{2800}]/gu, ''));

/** 2.5 has its decimals already, so a comma behind it ends the amount. Three digits can be thousands: 1.000,50. */
const hasItsDecimals = (amount: string) => /^\d+\.(?!\d{3}$)\d+$/.test(amount);

export type ParsedRecipients = { rows: ParsedRecipientRow[]; headerError: string | null };

/**
 * Reads recipients from CSV text whose first line names the columns: name,
 * email, amount, and optionally wallet, in any order.
 */
export function parseRecipientsCsv(text: string, existingEmails: string[] = []): ParsedRecipients {
  const [header, ...body] = parseCsvFields(text);
  if (!header) return { rows: [], headerError: null };
  if (brokenOf(header)) return { rows: [], headerError: 'The first line has a quote (") that does not fit. Put quotes only around a whole column name.' };
  const columns = header.map((h) => h.value.trim().toLowerCase());
  const missing = REQUIRED_COLUMNS.filter((c) => !columns.includes(c));
  if (missing.length) {
    return { rows: [], headerError: `The first line must name the columns name, email and amount (wallet is optional). Missing: ${missing.join(', ')}.` };
  }
  const twice = [...REQUIRED_COLUMNS, 'wallet'].filter((c) => columns.indexOf(c) !== columns.lastIndexOf(c));
  if (twice.length) {
    return { rows: [], headerError: `The first line names a column more than once: ${twice.join(', ')}. Keep one of each, so that it is clear which one counts.` };
  }
  const amountIndex = columns.indexOf('amount');
  const cell = (fields: CsvField[], column: string) => fields[columns.indexOf(column)]?.value ?? '';
  const rows = body.map((fields, i) => {
    const amount = fields[amountIndex];
    const recipient = normalizeRecipient({
      name: cell(fields, 'name'),
      email: cell(fields, 'email'),
      amount: amount?.value ?? '',
      wallet: columns.includes('wallet') ? cell(fields, 'wallet') : undefined,
    });
    // Where one value ends is not known in such a line, so nothing else is said of it.
    const broken = brokenOf(fields);
    if (broken) return { line: i + 2, recipient, errors: [BROKEN[broken]] };
    const errors: string[] = [];
    // Values beyond the last column are never dropped in silence: "2,5" would be read as 2.
    if (fields.slice(columns.length).some((field) => field.value.trim() !== '')) errors.push(TOO_MANY_VALUES);
    // Inside the header, a comma in an amount can silently fill the next column: "2,5 lumens" would be read as 2.
    // What follows is not judged further, for no list of exceptions was ever complete. Quotes on either side settle it,
    // and so do decimals: a phone number behind 2.5 is a phone number.
    const next = amountIndex + 1 < columns.length ? fields[amountIndex + 1] : undefined;
    const nextValue = next?.value.trim() ?? '';
    if (next && !amount.quoted && !next.quoted && !hasItsDecimals(amount.value.trim()) && beginsWithDigit(nextValue)) {
      errors.push(`The amount field reads “${recipient.amount}”. The next value, “${nextValue}”, begins with a digit. If they belong together, write one amount without a comma, such as 2.5 or 1000. Otherwise, move the whole amount column, including its heading, to the end, or put quotes around the separate value.`);
    }
    errors.push(...recipientErrors(recipient));
    // Line numbers count the header, as a spreadsheet shows them.
    return { line: i + 2, recipient, errors };
  });
  return { rows: flagDuplicates(rows, existingEmails), headerError: null };
}
