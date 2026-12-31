import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { addRecipients } from '@/api/recipients.api';
import { fetchContacts, type Contact, type ContactsPage } from '@/api/contacts.api';
import { errorText } from '@/api/http';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { useAppSettings } from '@/hooks/useAppSettings';
import { WalletRecipientMode } from '@/components/boundGift/WalletRecipientMode';
import { belowNewWalletMinimum, useNewWalletMinimum } from '@/lib/newWalletMinimum';
import { formatXlm, stroopsToXlm } from '@/lib/stellarAmount';
import { giftStroops, MIN_GIFT_STROOPS } from '@/lib/giftForm';
import {
  flagDuplicates,
  normalizeRecipient,
  parseRecipientsCsv,
  recipientErrors,
  type ParsedRecipientRow,
  type RecipientDraft,
} from '@/lib/recipientsCsv';
import './new-project.css';

type AddMode = 'csv' | 'manual' | 'contacts' | 'wallet';

interface AddRecipientsModalProps {
  open: boolean;
  projectId: string;
  /** Emails already on the project, so duplicates show before the server refuses them. */
  existingEmails: string[];
  /** The amount of one gift, where the project suggests one ('' otherwise): what each contact starts with. */
  suggestedAmount: string;
  /** What of the project's budget is not planned yet (stroops): the contacts' sum is shown against it, and a gift to one wallet starts with it. */
  budgetLeft?: bigint;
  /** The project owner's wallet: a gift to a wallet cannot name it. */
  ownerWallet?: string | null;
  onClose: () => void;
  onAdded: (count: number) => void;
}

const MODES: { id: AddMode; label: string; hint: string }[] = [
  { id: 'csv', label: 'CSV', hint: 'Paste or choose a file' },
  { id: 'manual', label: 'By hand', hint: 'One recipient at a time' },
  { id: 'contacts', label: 'From contacts', hint: 'Pick people you saved' },
];
// Offered only while the server says a gift to a wallet can be made (feature 04).
const WALLET_MODE: (typeof MODES)[number] = { id: 'wallet', label: 'To a wallet', hint: 'Only that wallet can collect' };

const field =
  'w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-slate-900 dark:text-slate-100';

/** A recipient's Stellar address is saved with the recipient and never checked when the gift is collected. */
export const WALLET_NOT_ENFORCED = 'Anyone who opens the emailed link can collect the gift to a wallet they choose.';
const walletNote = 'text-xs text-slate-500 dark:text-slate-400';

/** Paste or upload a CSV and see every row checked before anything is saved. */
function CsvMode({ existingEmails, onRows }: { existingEmails: string[]; onRows: (rows: ParsedRecipientRow[]) => void }) {
  const [text, setText] = useState('');
  const [file, setFile] = useState<'reading' | 'unreadable' | null>(null);
  const latest = useRef(0); // the last file chosen or change typed: what was asked for before it no longer counts
  const parsed = parseRecipientsCsv(text, existingEmails);

  // The project's own list can change behind the open dialog: what is added is checked against the same one as what is shown.
  useEffect(() => onRows(parsed.headerError ? [] : parsed.rows), [text, existingEmails.join('\n')]); // eslint-disable-line react-hooks/exhaustive-deps -- parsed derives from these two

  const show = (next: string, state: typeof file = null) => {
    setText(next);
    setFile(state);
  };
  // The list is empty until the file is read, so nothing of an earlier one can be added in its place.
  const readFile = async (chosen: File | undefined) => {
    if (!chosen) return;
    const mine = ++latest.current;
    show('', 'reading');
    const read = await chosen.text().catch(() => null);
    if (mine === latest.current) show(read ?? '', read === null ? 'unreadable' : null);
  };

  return (
    <div className="space-y-3">
      <label className="block text-sm text-slate-700 dark:text-slate-300">
        Columns: name, email, amount, and optionally wallet. The first line names the columns.
        <textarea
          data-testid="csv-input"
          aria-describedby="csv-wallet-note"
          value={text}
          onChange={(e) => {
            latest.current++;
            show(e.target.value);
          }}
          rows={5}
          spellCheck={false}
          placeholder={'name,email,amount\nAlex Morgan,alex@example.com,25'}
          className={`${field} mt-1 font-mono`}
        />
      </label>
      <p id="csv-wallet-note" className={walletNote}>{`The wallet column is for your records only. ${WALLET_NOT_ENFORCED}`}</p>
      <label className="inline-block cursor-pointer text-sm text-blue-600 dark:text-blue-400 underline">
        Choose a CSV file
        <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => {
          void readFile(e.target.files?.[0]);
          e.target.value = ''; // a browser says nothing when the same file is chosen again, corrected meanwhile
        }} />
      </label>
      {file === 'reading' && <p role="status" className="text-sm text-slate-600 dark:text-slate-400">Reading the file…</p>}
      {file === 'unreadable' && <p role="alert" className="text-sm text-red-700 dark:text-red-300">The file could not be read. Choose another one, or paste its text.</p>}
      {parsed.headerError && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{parsed.headerError}</p>}
      {parsed.rows.length > 0 && (
        <div className="max-h-56 overflow-auto rounded-lg border border-slate-200 dark:border-slate-700">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800 sticky top-0 text-left text-slate-600 dark:text-slate-300">
              <tr>
                <th className="px-3 py-2">Line</th>
                <th className="px-3 py-2">Name</th>
                <th className="px-3 py-2">Email</th>
                <th className="px-3 py-2 text-right">Amount</th>
                <th className="px-3 py-2">Check</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {parsed.rows.map((row) => (
                <tr key={row.line} data-testid="csv-preview-row" data-valid={row.errors.length === 0}>
                  <td className="px-3 py-2 text-slate-500">{row.line}</td>
                  <td className="px-3 py-2">{row.recipient.name}</td>
                  <td className="px-3 py-2 break-all">{row.recipient.email}</td>
                  <td className="px-3 py-2 text-right">{row.recipient.amount} XLM</td>
                  <td className="px-3 py-2">
                    {row.errors.length ? (
                      <span data-testid="csv-row-error" className="text-red-700 dark:text-red-300">
                        {row.errors.join(' ')}
                      </span>
                    ) : (
                      <span className="text-emerald-700 dark:text-emerald-300">OK</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const EMPTY_DRAFT: RecipientDraft = { name: '', email: '', amount: '', wallet: '' };

/** One recipient at a time; each is checked before it joins the list. */
function ManualMode({ existingEmails, rows, onRows }: { existingEmails: string[]; rows: ParsedRecipientRow[]; onRows: (rows: ParsedRecipientRow[]) => void }) {
  const [draft, setDraft] = useState<RecipientDraft>(EMPTY_DRAFT);
  const [errors, setErrors] = useState<string[]>([]);
  const set = (key: keyof RecipientDraft) => (e: React.ChangeEvent<HTMLInputElement>) => setDraft({ ...draft, [key]: e.target.value });

  const add = () => {
    const recipient = normalizeRecipient(draft);
    const [checked] = flagDuplicates([...rows, { line: rows.length + 1, recipient, errors: recipientErrors(recipient) }], existingEmails).slice(-1);
    if (checked.errors.length) return setErrors(checked.errors);
    onRows([...rows, checked]);
    setDraft(EMPTY_DRAFT);
    setErrors([]);
  };

  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <input data-testid="manual-name" aria-label="Name" placeholder="Name" value={draft.name} onChange={set('name')} className={field} />
        <input data-testid="manual-email" aria-label="Email" type="email" placeholder="Email" value={draft.email} onChange={set('email')} className={field} />
        <input data-testid="manual-amount" aria-label="Amount (XLM)" inputMode="decimal" placeholder="Amount (XLM, at least 1)" value={draft.amount} onChange={set('amount')} className={field} />
        <input data-testid="manual-wallet" aria-label="Stellar address (optional)" aria-describedby="manual-wallet-note" placeholder="Stellar address (optional)" value={draft.wallet} onChange={set('wallet')} className={`${field} font-mono`} />
        <p id="manual-wallet-note" className={`${walletNote} sm:col-start-2`}>{`For your records only. ${WALLET_NOT_ENFORCED}`}</p>
      </div>
      <button type="button" data-testid="manual-add" onClick={add} className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-600 text-sm hover:bg-slate-50 dark:hover:bg-slate-800">
        Add to list
      </button>
      {errors.length > 0 && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{errors.join(' ')}</p>}
      {rows.length > 0 && (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-700 text-sm">
          {rows.map((row, i) => (
            <li key={row.recipient.email} className="flex items-center justify-between gap-2 px-3 py-2">
              <span>
                {row.recipient.name} · {row.recipient.email} · {row.recipient.amount} XLM
              </span>
              <button type="button" onClick={() => onRows(rows.filter((_, j) => j !== i))} className="text-xs underline">
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What the chosen contacts cost together, against what is left of the project's budget. */
function budgetWords(count: number, each: bigint | null, left: bigint | undefined): string | null {
  if (left === undefined) return null;
  const sum = each === null ? 0n : each * BigInt(count);
  const said = sum > 0n ? `${count} × ${formatXlm(each)} = ${formatXlm(sum)}` : '';
  if (left > 0n && sum > left) return `${said}, ${formatXlm(sum - left)} more than what is left of the budget (${formatXlm(left)}).`;
  if (left <= 0n) return `${said && said + '. '}The whole budget is planned already.`;
  return said ? `${said}, of the ${formatXlm(left)} left of the budget.` : `Left of the budget: ${formatXlm(left)}.`;
}

/** Pick saved contacts page by page; each gets the same amount. Wallet gifts are reviewed one at a time. */
function ContactsMode({ suggestedAmount, budgetLeft, existingEmails, onRows, onWallet }: { budgetLeft?: bigint; onWallet?: (contact: Contact, amount: string) => void; suggestedAmount: string; existingEmails: string[]; onRows: (rows: ParsedRecipientRow[]) => void }) {
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState('');
  const [data, setData] = useState<ContactsPage | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Map<string, Contact>>(new Map());
  const [amount, setAmount] = useState(suggestedAmount);

  useEffect(() => {
    let current = true;
    setLoadError(null);
    fetchContacts({ page, q: query })
      .then((result) => current && setData(result))
      .catch((err) => current && setLoadError(errorText(err)));
    return () => {
      current = false;
    };
  }, [page, query]);

  useEffect(() => {
    const rows = [...selected.values()].map((c, i) => {
      const recipient = normalizeRecipient({ name: c.displayName, email: c.email ?? '', amount, wallet: c.wallet ?? undefined });
      return { line: i + 1, recipient: { ...recipient, contactId: c.id }, errors: recipientErrors(recipient) };
    });
    onRows(flagDuplicates(rows, existingEmails));
  }, [selected, amount]); // eslint-disable-line react-hooks/exhaustive-deps -- onRows and existingEmails are stable for the modal's life

  const toggle = (c: Contact) =>
    setSelected((s) => {
      const next = new Map(s);
      if (next.has(c.id)) next.delete(c.id);
      else next.set(c.id, c);
      return next;
    });
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const budget = budgetWords(selected.size, giftStroops(amount.trim()), budgetLeft);

  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-2 items-end">
        <input aria-label="Search contacts" placeholder="Search contacts" value={query} onChange={(e) => { setQuery(e.target.value); setPage(1); }} className={field} />
        <label className="block text-sm text-slate-700 dark:text-slate-300">
          XLM for each person
          <input data-testid="contacts-amount" aria-describedby={budget ? 'contacts-sum' : undefined} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className={`${field} mt-1`} />
        </label>
      </div>
      {/* Two lines are kept for it on a phone, so that the list does not move under the finger that picks from it. */}
      {budget && (
        <p id="contacts-sum" data-testid="contacts-sum" aria-live="polite" className="min-h-10 sm:min-h-5 text-sm text-slate-600 dark:text-slate-400">
          {budget}
        </p>
      )}
      {loadError && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{loadError}</p>}
      <ul className="max-h-56 overflow-auto divide-y divide-slate-100 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-700 text-sm">
        {data?.items.map((c) => (
          <li key={c.id} className="px-3 py-2">
            <label className={`flex items-center gap-3 ${c.email ? 'cursor-pointer' : 'opacity-60'}`}>
              <input type="checkbox" data-testid="contact-option" checked={selected.has(c.id)} disabled={!c.email} onChange={() => toggle(c)} />
              <span>
                {c.displayName}
                <span className="text-slate-500"> · {c.email || (onWallet && c.wallet ? 'No email. You can send to this wallet.' : 'No email. Add an email address to send a gift.')}</span>
              </span>
            </label>
            {onWallet && c.wallet && (
              <button type="button" data-testid="contact-use-wallet" className="text-sm underline"
                onClick={() => onWallet(c, amount)}>
                To a wallet
              </button>
            )}
          </li>
        ))}
        {data && data.items.length === 0 && <li className="px-3 py-2 text-slate-500">No contacts found.</li>}
      </ul>
      <div className="flex items-center justify-between text-sm text-slate-600 dark:text-slate-400">
        <span>
          {selected.size} selected · page {page} of {pages}
        </span>
        <span className="flex gap-2">
          <button type="button" disabled={page <= 1} onClick={() => setPage((n) => n - 1)} className="underline disabled:opacity-40">Previous</button>
          <button type="button" disabled={page >= pages} onClick={() => setPage((n) => n + 1)} className="underline disabled:opacity-40">Next</button>
        </span>
      </div>
    </div>
  );
}

/**
 * Adds recipients to a STANDARD project by CSV, by hand or from contacts. Every
 * row is checked the way the server checks it (email, at least 1 XLM with at
 * most 7 decimals, a valid wallet, no duplicate email) before it is sent.
 */
export function AddRecipientsModal({ open, projectId, existingEmails, suggestedAmount, budgetLeft, ownerWallet, onClose, onAdded }: AddRecipientsModalProps) {
  const { boundGifts } = useAppSettings();
  const [savedWallet, setSavedWallet] = useState<{ name: string; wallet: string; amount: string }>();
  const [chosen, setMode] = useState<AddMode>('csv');
  // The wallet way exists only while it is offered.
  const mode: AddMode = chosen === 'wallet' && !boundGifts ? 'csv' : chosen;
  const [rows, setRows] = useState<ParsedRecipientRow[]>([]);
  const [decimalConfirmed, setDecimalConfirmed] = useState(false);
  const flight = useSingleFlight();
  const { busy: saving, run } = flight;
  const [error, setError] = useState<string | null>(null);

  const switchMode = (next: AddMode) => {
    setSavedWallet(undefined);
    setMode(next);
    setRows([]);
    setError(null);
  };
  // Added: the next time the dialog opens it is empty, on the same way of adding. Someone taken off the project since, or
  // whose address was corrected, must not come back with the next batch. Closed without adding, the typed list stays.
  const added = (count: number) => {
    switchMode(mode);
    onAdded(count);
  };
  // A dot before three digits can also be a thousands separator. Keep the exact decimal
  // and require a choice for this preview only, even when the replacement file has the same name.
  const decimalRows = mode === 'csv'
    ? rows.filter((r) => !r.errors.length && /^0*[1-9]\d{0,2}\.\d{3}$/.test(r.recipient.amount))
    : [];
  const valid = rows.length > 0 && rows.every((r) => r.errors.length === 0) && (!decimalRows.length || decimalConfirmed);
  // Contacts are picked before their amount is typed: until then nothing about them is wrong.
  const badRows = rows.filter((r) => r.errors.length > 0 && !(mode === 'contacts' && !r.recipient.amount));
  // Allowed, but a brand-new Stellar wallet cannot be opened with less than the API's minimum.
  const newWalletMin = useNewWalletMinimum();
  const underMinimum = rows.filter((r) => belowNewWalletMinimum(r.recipient.amount, newWalletMin)).length;

  const submit = () =>
    run(async () => {
      setError(null);
      try {
        const { created } = await addRecipients(projectId, rows.map((r) => r.recipient));
        added(created);
      } catch (err) {
        setError(errorText(err));
      }
    });

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && !saving && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="np-overlay fixed inset-0 z-50 overflow-y-auto bg-black/40 dark:bg-black/60 flex items-center justify-center p-4">
          <Dialog.Content className="np-modal np-recipients w-full max-w-3xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-neutral-900 shadow-xl">
            <div className="np-recipients-head p-6 border-b border-slate-100 dark:border-slate-800">
              <Dialog.Title className="text-xl font-semibold text-slate-900 dark:text-slate-100">Add recipients</Dialog.Title>
              <Dialog.Description className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                {boundGifts
                  ? 'Email recipients get a personal link. For a wallet gift, you share the link yourself.'
                  : 'Each recipient gets an email with a personal link to claim their gift.'}
              </Dialog.Description>
            </div>
            <div className="np-recipients-body p-6">
              {/* Nothing new is taken while people are being added: the answer empties the dialog. It stands inside the
                  element that scrolls, for a fieldset itself did not: on a phone its list ran under the footer. */}
              <fieldset disabled={saving} className="min-w-0 space-y-5">
              <div className="flex gap-2" role="tablist" aria-label="How to add recipients">
                {(boundGifts ? [...MODES, WALLET_MODE] : MODES).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    role="tab"
                    aria-selected={mode === m.id}
                    data-testid={`recipients-mode-${m.id}`}
                    onClick={() => m.id !== mode && switchMode(m.id)}
                    className={`flex-1 px-4 py-3 rounded-lg border text-left transition-all ${
                      mode === m.id
                        ? 'border-blue-500 bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                        : 'border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div className="np-tab-name font-medium">{m.label}</div>
                    <div className="np-tab-hint text-xs text-slate-500 dark:text-slate-400">{m.hint}</div>
                  </button>
                ))}
              </div>
              {mode === 'csv' && <CsvMode existingEmails={existingEmails} onRows={(next) => {
                setDecimalConfirmed(false);
                setRows(next);
              }} />}
              {decimalRows.length > 0 && (
                <div data-testid="csv-decimal-review" className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950 text-amber-900 dark:text-amber-100 text-sm space-y-2">
                  <p className="font-medium" role="status">Check how these amounts will be read</p>
                  <ul id="csv-decimal-rows" className="max-h-32 overflow-auto" tabIndex={0}>
                    {decimalRows.map(({ line, recipient: { amount } }) => (
                      <li key={line}>
                        Row {line} · {amount} means {amount.replace(/^0+|\.?0+$/g, '')} XLM. For {amount.replace(/^0+|\./g, '')} XLM, remove the dot.
                      </li>
                    ))}
                  </ul>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" aria-describedby="csv-decimal-rows" checked={decimalConfirmed} onChange={(e) => setDecimalConfirmed(e.target.checked)} />
                    I meant a decimal point in each amount above.
                  </label>
                </div>
              )}
              {mode === 'manual' && <ManualMode existingEmails={existingEmails} rows={rows} onRows={setRows} />}
              {mode === 'contacts' && <ContactsMode suggestedAmount={suggestedAmount} budgetLeft={budgetLeft} existingEmails={existingEmails} onRows={setRows}
                onWallet={boundGifts ? (contact, amount) => {
                  if (!contact.wallet) return;
                  switchMode('wallet');
                  setSavedWallet({ name: contact.displayName, wallet: contact.wallet, amount });
                } : undefined}
              />}
              {mode === 'wallet' && <WalletRecipientMode projectId={projectId} ownerWallet={ownerWallet} savedWallet={savedWallet}
                suggestedAmount={savedWallet?.amount || suggestedAmount || (budgetLeft === undefined ? '' : stroopsToXlm(budgetLeft > MIN_GIFT_STROOPS ? budgetLeft : MIN_GIFT_STROOPS))} flight={flight} onAdded={() => added(1)} />}
              {underMinimum > 0 && newWalletMin && (
                <p data-testid="recipients-new-wallet-warning" className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-100 text-sm">
                  {underMinimum === 1 ? '1 recipient gets' : `${underMinimum} recipients get`} less than {stroopsToXlm(newWalletMin)} XLM.
                  Anyone whose Stellar wallet is brand new will not be able to collect a gift that small; recipients with an
                  existing wallet can.
                </p>
              )}
              {badRows.length > 0 && (
                <div data-testid="recipients-summary" className="p-3 rounded-lg bg-red-50 dark:bg-red-950 border border-red-200 dark:border-red-800 text-red-800 dark:text-red-200 text-sm space-y-1">
                  <p className="font-medium">
                    {rows.length - badRows.length} of {rows.length} {rows.length === 1 ? 'row is' : 'rows are'} ready. Fix{' '}
                    {badRows.length === 1 ? 'the row below' : `the ${badRows.length} rows below`}, or remove {badRows.length === 1 ? 'it' : 'them'}, to add
                    the rest.
                  </p>
                  <ul className="list-disc pl-5">
                    {badRows.slice(0, 3).map((r) => (
                      <li key={r.line}>
                        Row {r.line}: {r.errors[0]}
                      </li>
                    ))}
                    {badRows.length > 3 && <li>and {badRows.length - 3} more</li>}
                  </ul>
                </div>
              )}
              {error && (
                <p role="alert" className="p-3 rounded-lg bg-red-50 dark:bg-red-950 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-sm">
                  {error}
                </p>
              )}
              </fieldset>
            </div>
            <div className="np-footer p-6 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-3">
              <Dialog.Close asChild>
                <button type="button" disabled={saving} className="np-cancel px-6 py-2 rounded-lg border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50">
                  Cancel
                </button>
              </Dialog.Close>
              {/* The wallet way adds its one recipient with its own button, after the review. */}
              {mode !== 'wallet' && (
                <button
                  type="button"
                  data-testid="recipients-submit"
                  onClick={submit}
                  disabled={!valid || saving}
                  className="st-btn st-primary px-6 py-2 rounded-lg bg-gradient-to-r from-blue-500 to-indigo-500 text-white font-medium disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {saving ? 'Adding…' : `Add ${rows.length || ''} recipient${rows.length === 1 ? '' : 's'}`}
                </button>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
