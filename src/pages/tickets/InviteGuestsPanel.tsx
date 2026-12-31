/**
 * Adding guests: one at a time, from a CSV file (checked row by row before
 * anything is sent), or from Studio Contacts. "Already confirmed" skips the
 * RSVP and sends the ticket straight away, within capacity.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, FileUp, Search, UserPlus, Users } from 'lucide-react';
import {
  MAX_INVITE_ROWS,
  guestRowsFromCsv,
  inviteGuests,
  trimInviteEmail,
  type InviteResult,
  type InviteRow,
  type InviteRowResult,
  type InviteRowStatus,
  type TicketGuest,
} from '@/api/tickets';
import { fetchContacts } from '@/api/contacts.api';
import { errorText } from '@/api/http';
import { Field, Notice, Spinner, TButton, ToggleRow, inputClass } from './ticketUi';

type Mode = 'one' | 'csv' | 'contacts';

/** A row as the host sees it while checking: where it came from, and what the API said. */
type DraftRow = InviteRow & { source: string };
type ReviewResult = InviteRowResult & { duplicateOfRow?: number };
/** What the API said about exactly these rows, checked or sent with this setting. */
type Checked = { rows: DraftRow[]; confirmed: boolean; result: InviteResult };

const ROW_STATUS: Record<InviteRowStatus, { label: string; tone: string }> = {
  valid: { label: 'Ready', tone: 'text-emerald-700 dark:text-emerald-300' },
  duplicate: { label: 'Already on the list', tone: 'text-slate-600 dark:text-slate-300' },
  invalid: { label: 'Cannot be used', tone: 'text-red-700 dark:text-red-300' },
  full: { label: 'No place left', tone: 'text-amber-800 dark:text-amber-200' },
};

function summary(result: InviteRowResult[]): Record<InviteRowStatus, number> {
  const counts: Record<InviteRowStatus, number> = { valid: 0, duplicate: 0, invalid: 0, full: 0 };
  result.forEach((r) => (counts[r.status] += 1));
  return counts;
}

/** The checked rows, each with its outcome and reason. */
function RowReview({ rows, result, caption }: { rows: DraftRow[]; result: ReviewResult[]; caption: string }) {
  const byRow = new Map(result.map((r) => [r.row, r]));
  const counts = summary(result);
  return (
    <div className="space-y-3" data-testid="invite-review">
      <p className="text-[14px] text-slate-700 dark:text-slate-300" data-testid="invite-review-summary">
        <strong className="font-semibold text-slate-950 dark:text-white">{counts.valid} ready</strong>
        {counts.duplicate > 0 && <> · {counts.duplicate} already on the list</>}
        {counts.invalid > 0 && <> · {counts.invalid} cannot be used</>}
        {counts.full > 0 && <> · {counts.full} over capacity</>}
      </p>
      <div className="max-h-[360px] overflow-y-auto rounded-2xl ring-1 ring-inset ring-slate-200 dark:ring-white/10">
        <table className="w-full text-left text-[14px] max-sm:table-fixed max-sm:wrap-anywhere">
          <caption className="sr-only">{caption}</caption>
          <thead className="sticky top-0 bg-slate-50 text-[12px] uppercase tracking-wide text-slate-500 dark:bg-[#141b3a] dark:text-slate-400">
            <tr>
              <th scope="col" className="px-1.5 py-2.5 font-semibold max-sm:w-16 sm:px-3">Row</th>
              <th scope="col" className="px-1.5 py-2.5 font-semibold sm:px-3">Guest</th>
              <th scope="col" className="px-1.5 py-2.5 font-semibold sm:px-3">Result</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-white/5">
            {rows.map((row, i) => {
              const r = byRow.get(i + 1);
              const st = r ? ROW_STATUS[r.status] : null;
              const earlier = r?.duplicateOfRow;
              const first = earlier && rows[earlier - 1];
              const reason = first ? `Same email address as ${first.source.toLowerCase() || `row ${earlier}`}.` : r?.reason;
              return (
                <tr key={i} data-testid="invite-review-row" data-status={r?.status ?? 'unknown'}>
                  <td className="px-1.5 py-3 align-top tabular-nums text-slate-500 sm:whitespace-nowrap sm:px-3 dark:text-slate-400">{row.source || i + 1}</td>
                  <td className="px-1.5 py-3 align-top sm:px-3">
                    <div className="font-medium text-slate-900 sm:max-w-[28ch] sm:truncate dark:text-white">{row.name || '—'}</div>
                    <div className="text-slate-500 sm:max-w-[28ch] sm:truncate dark:text-slate-400">{row.email || '—'}</div>
                  </td>
                  <td className="px-1.5 py-3 align-top sm:px-3">
                    <span className={`font-semibold ${st?.tone ?? 'text-slate-500'}`}>{st?.label ?? 'Not checked'}</span>
                    {reason && <div className="text-[13px] text-slate-500 dark:text-slate-400">{reason}</div>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * Check, then send: the shared second half of the CSV and Contacts flows.
 * Preview has no side effects; sending commits only rows that are still valid.
 */
function useBatch(eventId: string, rows: DraftRow[], confirmed: boolean, onChanged: () => void) {
  const [checked, setChecked] = useState<Checked | null>(null);
  const [done, setDone] = useState<Checked | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'check' | 'send' | null>(null);
  const checkId = useRef(0);
  // The list and the switch can be changed while a check is under way. Its answer is about the rows it
  // was asked for, and a check for invitations says nothing about confirmed places (capacity).
  const preview = checked?.rows === rows && checked.confirmed === confirmed ? checked : null;

  const forgetCheck = useCallback(() => {
    checkId.current++;
    setChecked(null);
    setBusy((current) => current === 'check' ? null : current);
  }, []);
  // Switching back is another edit, even if the rows are unchanged.
  useEffect(forgetCheck, [confirmed, eventId, forgetCheck]);

  const reset = () => {
    forgetCheck();
    setDone(null);
    setError(null);
  };

  async function check() {
    const id = ++checkId.current;
    setError(null);
    setDone(null);
    setChecked(null); // an earlier check of these rows counts no longer, also when the switch goes back to it
    if (!rows.length) {
      setError('There are no guests to check.');
      return;
    }
    if (rows.length > MAX_INVITE_ROWS) {
      setError(`That is ${rows.length} guests. Send at most ${MAX_INVITE_ROWS} at a time; split the list and check each part.`);
      return;
    }
    setBusy('check');
    try {
      const result = await inviteGuests(eventId, { rows: rows.map(({ name, email }) => ({ name, email })), confirmed, preview: true });
      if (id === checkId.current) setChecked({ rows, confirmed, result });
    } catch (err) {
      if (id === checkId.current) setError(errorText(err));
    } finally {
      if (id === checkId.current) setBusy(null);
    }
  }

  /** Sends the rows that the check called ready, and never others. Answers with those that were added. */
  async function send(): Promise<DraftRow[]> {
    if (!preview) return [];
    const ready = preview.result.rows.filter((r) => r.status === 'valid').map((r) => r.row);
    setError(null);
    setBusy('send');
    try {
      const res = await inviteGuests(eventId, {
        rows: ready.map((row) => ({ name: preview.rows[row - 1].name, email: preview.rows[row - 1].email })),
        confirmed: preview.confirmed,
        preview: false,
      });
      // The answer counts the rows that were sent; the receipt has each one's result at its place in the whole list.
      const answers = new Map(res.rows.map((r) => [ready[r.row - 1], r]));
      const result = preview.result.rows.map((r) => ({ ...(answers.get(r.row) ?? r), row: r.row }));
      setChecked(null);
      setDone({ rows, confirmed, result: { created: res.created, rows: result } });
      onChanged();
      return res.rows.filter((r) => r.status === 'valid').map((r) => rows[ready[r.row - 1] - 1]);
    } catch (err) {
      setError(errorText(err));
      // The list may have changed (a partial commit, another tab): show the current roster, and
      // have the rows checked again before another try.
      setChecked(null);
      onChanged();
      return [];
    } finally {
      setBusy(null);
    }
  }

  return { preview, done, error, busy, check, send, reset };
}

function BatchFooter({ batch, confirmed, caption }: {
  batch: ReturnType<typeof useBatch>;
  confirmed: boolean;
  caption: string;
}) {
  const ready = batch.preview ? summary(batch.preview.result.rows).valid : 0;
  return (
    <div className="space-y-4">
      {batch.error && <Notice tone="error" testId="invite-error">{batch.error}</Notice>}
      {batch.preview && <RowReview rows={batch.preview.rows} result={batch.preview.result.rows} caption={caption} />}
      {batch.done && (
        <>
          <Notice tone={batch.done.result.created > 0 ? 'success' : 'warning'} testId="invite-done">
            {batch.done.result.created > 0
              ? `${batch.done.result.created} ${batch.done.result.created === 1 ? 'guest' : 'guests'} added${batch.done.confirmed ? ' as confirmed' : ' and invited'}. Each guest's email status is in the list below.`
              : 'No guests were added. Each row says why.'}
          </Notice>
          <RowReview rows={batch.done.rows} result={batch.done.result.rows} caption={`${caption}: what was sent`} />
        </>
      )}
      {batch.preview && (
        <div className="flex flex-col gap-3 sm:flex-row sm:justify-end">
          <TButton variant="secondary" onClick={batch.reset} disabled={!!batch.busy}>
            Edit list
          </TButton>
          <TButton
            onClick={batch.send}
            disabled={ready === 0 || !!batch.busy}
            busy={batch.busy === 'send'}
            data-testid="invite-send"
          >
            {ready === 0
              ? 'Nothing to send'
              : confirmed
                ? `Add ${ready} confirmed and email tickets`
                : `Send ${ready} ${ready === 1 ? 'invitation' : 'invitations'}`}
          </TButton>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function OneGuest({ eventId, confirmed, onChanged, disabled }: { eventId: string; confirmed: boolean; onChanged: () => void; disabled: boolean }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error' | 'warning'; text: string } | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setMessage(null);
    if (!name.trim() || !email.trim()) {
      setMessage({ tone: 'error', text: 'Enter the guest’s name and email address.' });
      return;
    }
    setBusy(true);
    try {
      const res = await inviteGuests(eventId, { rows: [{ name: name.trim(), email: trimInviteEmail(email) }], confirmed, preview: false });
      const row = res.rows[0];
      if (res.created > 0) {
        setMessage({
          tone: 'success',
          text: confirmed ? `${name.trim()} is confirmed. Their ticket email status is in the list below.` : `${name.trim()} was invited. Their email status is in the list below.`,
        });
        setName('');
        setEmail('');
        nameRef.current?.focus();
      } else {
        const why = row ? `${ROW_STATUS[row.status].label}${row.reason ? `: ${row.reason}` : '.'}` : 'The guest was not added.';
        setMessage({ tone: row?.status === 'duplicate' ? 'warning' : 'error', text: why });
      }
      onChanged();
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4" aria-label="Invite one guest" data-testid="invite-one-form">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Guest name" htmlFor="invite-name">
          <input id="invite-name" ref={nameRef} className={inputClass} value={name} autoComplete="off" maxLength={120} disabled={disabled} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Email address" htmlFor="invite-email">
          <input
            id="invite-email"
            type="email"
            inputMode="email"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            className={inputClass}
            value={email}
            disabled={disabled}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
      </div>
      {message && <Notice tone={message.tone} testId="invite-one-result">{message.text}</Notice>}
      <div className="flex justify-end">
        <TButton type="submit" busy={busy} disabled={disabled} data-testid="invite-one-submit" className="w-full sm:w-auto">
          <UserPlus aria-hidden="true" className="h-4 w-4" />
          {confirmed ? 'Add confirmed guest' : 'Send invitation'}
        </TButton>
      </div>
    </form>
  );
}

type CsvDraft = { text: string; fileName?: string; reading?: boolean; error?: string };

function CsvGuests({ eventId, confirmed, onChanged, disabled }: { eventId: string; confirmed: boolean; onChanged: () => void; disabled: boolean }) {
  const [draft, setDraft] = useState<CsvDraft>({ text: '' });
  const { text, fileName, reading } = draft;
  const fileInput = useRef<HTMLInputElement>(null);

  const { rows, parseError } = useMemo(() => {
    try {
      const rows = guestRowsFromCsv(text).map((r) => ({ name: r.name, email: r.email, source: `Line ${r.line}` }));
      return { rows, parseError: null };
    } catch (err) {
      return { rows: [], parseError: errorText(err) };
    }
  }, [text]);
  const error = draft.error ?? parseError;
  const batch = useBatch(eventId, rows, confirmed, onChanged);

  async function readFile(file: File | undefined) {
    if (!file) return;
    batch.reset();
    if (file.size > 1_000_000) {
      setDraft({ text: '', error: 'That file is larger than 1 MB. Choose a smaller CSV file.' });
      return;
    }
    // Each choice replaces the list immediately. Only this exact draft can accept the read.
    const pending = { text: '', fileName: file.name, reading: true };
    setDraft(pending);
    let result: CsvDraft;
    try {
      result = { text: await file.text(), fileName: file.name };
    } catch {
      result = { text: '', error: 'That file could not be read. Save it as CSV and try again.' };
    }
    setDraft((current) => current === pending ? result : current);
  }

  return (
    <div className="space-y-4" data-testid="invite-csv">
      <p className="text-[14px] leading-relaxed text-slate-600 dark:text-slate-400">
        Columns <code className="rounded bg-slate-100 px-1 py-0.5 text-[13px] dark:bg-white/10">name,email</code>, with or without a header row. Up to {MAX_INVITE_ROWS} guests at a time. Nothing is sent until you check the rows and confirm.
      </p>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <input
          ref={fileInput}
          id="invite-csv-file"
          type="file"
          accept=".csv,text/csv,text/plain"
          className="sr-only"
          disabled={disabled}
          data-testid="invite-csv-file"
          onChange={(e) => {
            void readFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <TButton variant="secondary" disabled={disabled} onClick={() => fileInput.current?.click()} aria-describedby="invite-csv-file-name">
          <FileUp aria-hidden="true" className="h-4 w-4" />
          Choose CSV file
        </TButton>
        <span id="invite-csv-file-name" aria-live="polite" className="truncate text-[14px] text-slate-500 dark:text-slate-400">
          {reading ? `Reading ${fileName}…` : fileName ? `${fileName} · ${rows.length} ${rows.length === 1 ? 'row' : 'rows'}` : 'or paste the list below'}
        </span>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <Field label="Guest list" htmlFor="invite-csv-text" hint={`${rows.length} ${rows.length === 1 ? 'guest' : 'guests'} found`}>
        <textarea
          id="invite-csv-text"
          rows={5}
          className={`${inputClass} font-mono text-[14px]!`}
          placeholder={'name,email\nAda Lovelace,ada@example.com'}
          value={text}
          spellCheck={false}
          disabled={disabled}
          aria-describedby="invite-csv-text-hint"
          onChange={(e) => {
            setDraft({ text: e.target.value });
            batch.reset();
          }}
        />
      </Field>
      {!batch.preview && (
        <div className="flex justify-end">
          <TButton
            onClick={batch.check}
            busy={batch.busy === 'check'}
            disabled={disabled || !!batch.busy || rows.length === 0}
            data-testid="invite-csv-check"
            className="w-full sm:w-auto"
          >
            Check {rows.length || ''} {rows.length === 1 ? 'row' : 'rows'}
          </TButton>
        </div>
      )}
      <BatchFooter batch={batch} confirmed={confirmed} caption="Guest list check, row by row" />
    </div>
  );
}

function ContactsGuests({ eventId, confirmed, onChanged, disabled, roster }: {
  eventId: string;
  confirmed: boolean;
  onChanged: () => void;
  disabled: boolean;
  roster: TicketGuest[];
}) {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Map<string, DraftRow>>(new Map());
  const listId = useId();

  const onList = useMemo(() => new Set(roster.filter((g) => g.status !== 'CANCELLED').map((g) => g.email.trim().toLowerCase())), [roster]);

  const contacts = useQuery({
    queryKey: ['tickets', 'contacts', query],
    queryFn: () => fetchContacts({ q: query, pageSize: 100 }),
    retry: false,
  });

  const rows = useMemo(() => Array.from(picked.values()), [picked]);
  const batch = useBatch(eventId, rows, confirmed, onChanged);

  const toggle = (id: string, row: DraftRow) => {
    batch.reset();
    setPicked((prev) => {
      const next = new Map(prev);
      if (next.has(id)) next.delete(id);
      else next.set(id, row);
      return next;
    });
  };

  const items = contacts.data?.items ?? [];
  const withEmail = items.filter((c) => c.email);

  return (
    <div className="space-y-4" data-testid="invite-contacts">
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(q.trim());
        }}
        className="flex gap-2"
      >
        <label htmlFor="invite-contacts-q" className="sr-only">
          Search contacts
        </label>
        <div className="relative flex-1">
          <Search aria-hidden="true" className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            id="invite-contacts-q"
            type="search"
            className={`${inputClass} pl-10!`}
            placeholder="Search by name, email or tag"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <TButton type="submit" variant="secondary">
          Search
        </TButton>
      </form>

      {contacts.isLoading && (
        <p role="status" className="flex items-center gap-2 text-[14px] text-slate-500">
          <Spinner /> Loading contacts…
        </p>
      )}
      {contacts.isError && (
        <Notice tone="error" action={<TButton variant="secondary" onClick={() => contacts.refetch()}>Try again</TButton>}>
          {errorText(contacts.error)}
        </Notice>
      )}
      {contacts.isSuccess && withEmail.length === 0 && (
        <Notice tone="info">
          {query ? 'No contacts with an email address match that search.' : 'No contacts with an email address yet. Add them in Contacts, or invite guests one at a time.'}
        </Notice>
      )}
      {withEmail.length > 0 && (
        <fieldset>
          <legend className="sr-only">Contacts to invite</legend>
          <ul id={listId} className="max-h-[320px] divide-y divide-slate-100 overflow-y-auto rounded-2xl ring-1 ring-inset ring-slate-200 dark:divide-white/5 dark:ring-white/10">
            {withEmail.map((c) => {
              const email = trimInviteEmail(c.email ?? '');
              const already = onList.has(email.toLowerCase());
              const checked = picked.has(c.id);
              return (
                <li key={c.id}>
                  <label className={`flex min-h-14 items-center gap-3 px-4 py-3 ${already && !checked ? 'opacity-60' : 'cursor-pointer hover:bg-slate-50 dark:hover:bg-white/5'}`}>
                    <input
                      type="checkbox"
                      className="h-5 w-5 shrink-0 rounded border-slate-300 accent-[#1a2bd6]"
                      checked={checked}
                      disabled={disabled || (already && !checked)}
                      data-testid="invite-contact-option"
                      onChange={() => toggle(c.id, { name: c.displayName, email, source: '' })}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-medium text-slate-900 dark:text-white">{c.displayName}</span>
                      <span className="block truncate text-[13px] text-slate-500 dark:text-slate-400">{email}</span>
                    </span>
                    {already && <span className="text-[12px] font-semibold text-slate-500">On the list</span>}
                    {checked && <Check aria-hidden="true" className="h-4 w-4 text-[#1a2bd6]" />}
                  </label>
                </li>
              );
            })}
          </ul>
          {(contacts.data?.total ?? 0) > items.length && (
            <p className="mt-2 text-[13px] text-slate-500 dark:text-slate-400">
              Showing the first {items.length} of {contacts.data?.total}. Search to narrow the list.
            </p>
          )}
        </fieldset>
      )}

      {!batch.preview && (
        <div className="flex justify-end">
          <TButton
            onClick={batch.check}
            busy={batch.busy === 'check'}
            disabled={disabled || !!batch.busy || rows.length === 0}
            data-testid="invite-contacts-check"
            className="w-full sm:w-auto"
          >
            <Users aria-hidden="true" className="h-4 w-4" />
            Check {rows.length} selected
          </TButton>
        </div>
      )}
      <BatchFooter
        batch={{
          ...batch,
          send: async () => {
            const added = await batch.send();
            // Whoever was not added stays selected, and so does a contact picked while the others were sent.
            const emails = new Set(added.map((row) => row.email.toLowerCase()));
            setPicked((prev) => new Map(Array.from(prev).filter(([, row]) => !emails.has(row.email.toLowerCase()))));
            return added;
          },
        }}
        confirmed={confirmed}
        caption="Selected contacts, checked one by one"
      />
    </div>
  );
}

// ---------------------------------------------------------------------------

const TABS: Array<{ id: Mode; label: string }> = [
  { id: 'one', label: 'One guest' },
  { id: 'csv', label: 'CSV file' },
  { id: 'contacts', label: 'Contacts' },
];

export function InviteGuestsPanel({ eventId, open, onChanged, roster, identityCheck }: {
  eventId: string;
  open: boolean;
  onChanged: () => void;
  roster: TicketGuest[];
  identityCheck: boolean;
}) {
  const [mode, setMode] = useState<Mode>('one');
  const [confirmed, setConfirmed] = useState(false);
  const tabRefs = useRef<Record<Mode, HTMLButtonElement | null>>({ one: null, csv: null, contacts: null });
  const base = useId();

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const i = TABS.findIndex((t) => t.id === mode);
    let next = i;
    if (e.key === 'ArrowRight') next = (i + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = TABS.length - 1;
    else return;
    e.preventDefault();
    setMode(TABS[next].id);
    tabRefs.current[TABS[next].id]?.focus();
  };

  return (
    <div className="space-y-5" data-testid="invite-panel">
      {!open && <Notice tone="warning">This event is no longer open, so no guests can be added.</Notice>}
      <div role="tablist" aria-label="How to add guests" className="grid grid-cols-3 gap-1 rounded-full bg-slate-100 p-1 dark:bg-white/5">
        {TABS.map((t) => {
          const selected = t.id === mode;
          return (
            <button
              key={t.id}
              ref={(el) => {
                tabRefs.current[t.id] = el;
              }}
              type="button"
              role="tab"
              id={`${base}-tab-${t.id}`}
              aria-selected={selected}
              aria-controls={`${base}-panel-${t.id}`}
              tabIndex={selected ? 0 : -1}
              data-testid={`invite-tab-${t.id}`}
              onKeyDown={onTabKey}
              onClick={() => setMode(t.id)}
              className={`min-h-11 rounded-full px-2 text-[14px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a2bd6] ${selected ? 'bg-white text-slate-950 shadow-sm dark:bg-[#1a2245] dark:text-white' : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'}`}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      <ToggleRow
        id={`${base}-confirmed`}
        testId="invite-preconfirmed"
        checked={confirmed}
        onChange={setConfirmed}
        disabled={!open}
        title="Already confirmed"
        detail={
          confirmed
            ? `Guests skip the reply step and are emailed their ticket now. Each one takes a place.${identityCheck ? ' Guests must bring photo ID.' : ''}`
            : `Guests can accept or decline by email. A place is taken only when they accept.${identityCheck ? ' Invitations tell guests to bring photo ID.' : ''}`
        }
      />

      <div role="tabpanel" id={`${base}-panel-${mode}`} aria-labelledby={`${base}-tab-${mode}`}>
        {mode === 'one' && <OneGuest eventId={eventId} confirmed={confirmed} onChanged={onChanged} disabled={!open} />}
        {mode === 'csv' && <CsvGuests eventId={eventId} confirmed={confirmed} onChanged={onChanged} disabled={!open} />}
        {mode === 'contacts' && <ContactsGuests eventId={eventId} confirmed={confirmed} onChanged={onChanged} disabled={!open} roster={roster} />}
      </div>
    </div>
  );
}
