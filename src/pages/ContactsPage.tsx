import { checkContactOwner, contactSnapshot, readContactPage, refreshContact, type ContactSnapshot as Contact } from '@/api/names.api';
import { ContactLabel } from '@/components/contacts/ContactLabel';
import { AddByName } from '@/components/contacts/AddByName';
import { SendToContact } from '@/components/contacts/SendToContact';
import { UncheckedSession } from '@/components/contacts/UncheckedSession';
import { VerifiedMeaning } from '@/components/contacts/VerifiedMeaning';
import { useWalletRecheck } from '@/hooks/useWalletRecheck';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useNameOwner } from '@/hooks/useNameOwner';
import { expireSession, getSessionToken, sessionWithheld } from '@/lib/session';
import { differentNetwork, identityGeneration, identitySession, mayUseNames, useIdentityGeneration } from '@/lib/identitySession';
import { signInRefusal } from '@/lib/identitySignIn';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  contactSaveError,
  deleteContacts,
  importContacts,
  saveContact,
  type ImportResult,
} from '@/api/contacts.api';
import { isValidStellarAddress } from '@/lib/stellarAddress';
import { isEmail } from '@/lib/email';
import { errorText } from '@/api/http';
import { NETWORK_ERROR_MESSAGE } from '@/api/errorMessages';
import { ApiError } from '@/lib/api/errors';
import { useStudioAuthBootstrap } from '@/hooks/useStudioAuthBootstrap';
import { ConnectWalletPanel } from '@/components/studio/ConnectWalletPanel';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { Modal } from '@/components/ui/Modal';
import {
  BriefcaseBusiness, ChevronDown, CircleCheck, FileUp, Gift, Heart, LockKeyhole,
  Search, Star, UserRound, UserRoundPlus, UsersRound,
} from 'lucide-react';
import '@/components/studio/dashboard.css';
import './contacts-page.css';
import './astra-contacts.css';

const tagClass = (tag: string) =>
  'nc-tag' + (tag === 'VIP' ? ' is-vip' : tag === 'Team' ? ' is-team' : tag === 'Friends' ? ' is-friends' : '');

function ContactInitials({ name }: { name: string }) {
  const words = name.trim().split(/\s+/);
  const ends = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  const initials = ends.map(word => Array.from(word)[0]).join('').toUpperCase();
  const tone = ((initials.codePointAt(0) ?? 0) + name.length) % 5;
  return <span className="nc-initials" data-tone={tone} data-initials={initials} aria-hidden="true" />;
}

const isAuthRequired = (error: unknown) => (error as { code?: string } | null)?.code === 'AUTH_REQUIRED';

function contactError(error: unknown): string {
  // An answer that was cut short or is no JSON: what the parser says about it is nothing for a reader.
  if (error instanceof SyntaxError) return NETWORK_ERROR_MESSAGE;
  if (!(error instanceof ApiError) || error.code !== 'contact_check_limit') return errorText(error);
  const seconds = error.retryAt === undefined ? 3600 : Math.max(1, Math.ceil((error.retryAt - Date.now()) / 1000));
  const count = seconds < 60 ? seconds : Math.ceil(seconds / 60);
  const unit = seconds < 60 ? 'second' : 'minute';
  const wait = seconds === 3600 ? 'an hour' : `${count} ${unit}${count === 1 ? '' : 's'}`;
  return `You’ve reached this wallet’s hourly limit for contact checks. Try again in ${wait}.`;
}

/** Why the list is empty although the book is not. */
const noMatch = ({ q, tag }: { q: string; tag?: string }) =>
  q ? `No match for “${q}”${tag ? ` with the tag “${tag}”` : ''}` : tag ? `No contact has the tag “${tag}”` : 'No contacts to show';

/** A figure of the book; a dash until the book has been read, because 0 would be a statement about it. */
const Figure = ({ of }: { of?: number }) =>
  of === undefined ? <><span aria-hidden="true">–</span><span className="sr-only">not available</span></> : <>{of}</>;

function applyCheck(row: Contact, result?: Contact): Contact {
  if (!result || result.id !== row.id || result.wallet !== row.wallet) return row;
  const { label, name, ageSeconds, checkedAt } = result;
  return { ...row, label, name, ageSeconds, checkedAt };
}

type BookDraft = { q: string; tag?: string; page: number; sel: Set<string>; csvText: string };
type Recheck = ReturnType<typeof useWalletRecheck<BookDraft>>;

export default function ContactsPage() {
  // Contacts are private to the signed-in wallet, so they load only with a Studio session.
  const auth = useStudioAuthBootstrap();
  const generation = useIdentityGeneration();
  const recheck = useWalletRecheck<BookDraft>(generation);
  return (
    <>
      {recheck.message && <p role="alert" className="nc-notice">{recheck.message}</p>}
      <ContactsView key={generation} auth={auth} generation={generation} recheck={recheck} />
    </>
  );
}

function ContactsView({ auth, generation, recheck }: {
  auth: ReturnType<typeof useStudioAuthBootstrap>; generation: string; recheck: Recheck;
}) {
  const { bootstrapping, hasSession, authError, retry } = auth;
  const [sessionLost, setSessionLost] = useState(false);
  const wrongNetwork = differentNetwork();
  if (!hasSession || bootstrapping || sessionLost || wrongNetwork || sessionWithheld()) {
    const refusal = signInRefusal(authError);
    return (
      <div className="st-signin astra-contacts">
        <LockKeyhole aria-hidden="true" />
        <h1>Connect your wallet to see your contacts</h1>
        {wrongNetwork && <p role="alert" className="nn-problem">The network changed. Sign in again on Testnet.</p>}
        {refusal && <p role="alert" className="nn-problem">{refusal}</p>}
        {bootstrapping ? (
          <p className="nn-text">Authorizing wallet… Approve the sign-in in your wallet.</p>
        ) : (
          <ConnectWalletPanel
            authError={authError}
            retry={() => {
              if (wrongNetwork || sessionLost) expireSession(getSessionToken());
              setSessionLost(false);
              retry();
            }}
          />
        )}
      </div>
    );
  }

  const Book = identitySession() ? SessionBook : ContactBook;
  return <Book generation={generation} recheck={recheck} onExpired={() => setSessionLost(true)} />;
}

type BookProps = { generation: string; recheck: Recheck; onExpired: () => void };

function SessionBook(props: BookProps) {
  const { verifiedNames } = useAppSettings();
  return <ContactBook {...props} offerNames={verifiedNames} />;
}

function ContactBook({ generation, recheck, onExpired, offerNames = false }: BookProps & { offerNames?: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const names = useNameOwner(offerNames);
  const [lookupRetryAt, setLookupRetryAt] = useState(0);
  const [addingByName, setAddingByName] = useState(false);
  const [draft] = useState(recheck.initialDraft);
  const [q, setQ] = useState(draft?.q ?? '');
  const [tag, setTag] = useState(draft?.tag);
  const [page, setPage] = useState(draft?.page ?? 1);
  const [items, setItems] = useState<Contact[]>([]);
  // A temporary owner error need not hide checks returned by the address book.
  // An owner 404, on the other hand, disables all name controls for this session.
  const showLabels = !!names.owner || (names.failed && items.some(row => row.label));
  // What the last answer was an answer to, and the figures of the whole book; nothing before the first answer.
  const [answer, setAnswer] = useState<{ q: string; tag?: string; total: number; vip: number; team: number }>();
  const [sel, setSel] = useState<Set<string>>(draft?.sel ?? new Set());
  const [showForm, setShowForm] = useState<null | Contact>(null);
  const [csvText, setCsvText] = useState(draft?.csvText ?? '');
  // Saving, importing and deleting run one at a time: a double click must not add a contact twice.
  const { busy: writing, run: runWrite } = useSingleFlight();
  // While a contact is being saved its form stays open: the answer closes that form, or is shown in it, and no other.
  const [savingForm, setSavingForm] = useState(false);
  // A refused save is shown inside the dialog, naming the field, not behind it.
  const [formError, setFormError] = useState<{ field?: string; message: string } | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);

  /**
   * Runs a contacts call; an expired session brings back the Connect wallet prompt. The refused session itself
   * was ended where the 401 arrived (authenticatedFetch), and only that one: an answer that comes back after
   * another wallet signed in must not sign that wallet out.
   */
  const current = () => generation === identityGeneration();
  const guarded = async (task: () => Promise<void>, signal?: AbortSignal) => {
    if (!current()) return;
    setError(null);
    try {
      await task();
    } catch (err) {
      if (!current() || signal?.aborted) return;
      if (isAuthRequired(err)) {
        onExpired();
      } else {
        setError(contactError(err));
      }
    }
  };

  // A row check and a list read can finish in either order. Keep only the
  // checks that finished while this particular list request was outstanding.
  const reading = useRef<{ request: AbortController; checks: Map<string, Contact> } | null>(null);
  const checking = useRef<AbortController | null>(null);
  const load = () => {
    reading.current?.request.abort();
    const request = new AbortController();
    const checks = new Map<string, Contact>();
    reading.current = { request, checks };
    return guarded(async () => {
      const res = await readContactPage({ q, tag, page }, request.signal);
      if (request.signal.aborted) return;
      setItems(res.items.map(row => applyCheck(contactSnapshot(row), checks.get(row.id))));
      const tagged = (name: string) => res.items.filter((row) => row.tags?.includes(name)).length;
      setAnswer({ q: q.trim(), tag, ...(res.book ?? { total: res.total, vip: tagged('VIP'), team: tagged('Team') }) });
    }, request.signal).finally(() => {
      if (reading.current?.request === request) reading.current = null;
    });
  };
  useEffect(() => () => checking.current?.abort(), []);
  useEffect(() => {
    load();
    return () => reading.current?.request.abort();
  }, [q, tag, page]); // eslint-disable-line react-hooks/exhaustive-deps -- other inputs are fixed for this keyed book

  const allSelected = useMemo(
    () => items.length > 0 && items.every((i) => sel.has(i.id)),
    [sel, items]
  );
  const toggleRow = (id: string) => {
    setSel((s) => {
      const n = new Set(s);
      if (n.has(id)) {
        n.delete(id);
      } else {
        n.add(id);
      }
      return n;
    });
  };
  const toggleAll = () => {
    setSel((s) => {
      const n = new Set(s);
      if (allSelected) {
        items.forEach((i) => n.delete(i.id));
      } else {
        items.forEach((i) => n.add(i.id));
      }
      return n;
    });
  };

  const openForm = (contact: Contact | null) => {
    setFormError(null);
    setShowForm(contact);
  };

  // A saved row belongs at the top of the unfiltered first page.
  const showSaved = (saved: Contact, added: boolean) => {
    const contact = contactSnapshot(saved);
    if (!current()) return;
    reading.current?.request.abort();
    setAddingByName(false);
    setShowForm(null);
    // Apply the saved address before resetting filters. The next page may fail to load.
    setItems(rows => [contact, ...rows.filter(row => row.id !== contact.id)].slice(0, 20));
    if (added) setAnswer(book => book && { ...book, total: book.total + 1 });
    setQ('');
    setTag(undefined);
    setPage(1);
  };

  const expireReading = (contact: Contact) => {
    // Retire this particular snapshot, even if the device clock is set back.
    const expired: Contact = { ...contact, label: 'not checked', name: undefined, ageSeconds: null, checkedAt: undefined };
    setItems(rows => rows.map(row => row === contact ? expired : row));
    setShowForm(form => form === contact ? expired : form);
  };

  const checkAgain = (contact: Contact) => runWrite(() => guarded(async () => {
    if (!contact.wallet) return;
    checking.current = new AbortController();
    const { signal } = checking.current;
    const replace = (result: Contact) => {
      if (signal.aborted || !current()) return;
      reading.current?.checks.set(contact.id, result);
      setItems(rows => rows.map(row => applyCheck(row, result)));
    };
    try {
      const checked = contactSnapshot(await refreshContact(contact, signal));
      replace(checked);
      if (!signal.aborted && checked.label === 'not checked') setError('We couldn’t check this contact. Try again in a moment.');
    } catch (err) {
      const limited = err instanceof ApiError && err.code === 'contact_check_limit';
      replace({ ...contact, label: 'not checked', name: undefined, ageSeconds: null,
        checkedAt: limited ? contact.checkedAt : undefined });
      if (!signal.aborted) throw err;
    } finally {
      checking.current = null;
    }
  }));

  // For "Send a gift": the list read once more at the press looks the username this contact was saved with up again, and
  // the gift form opens only for the contact that is on the page. One changed elsewhere is shown first, as it is now.
  const readAgain = (contact: Contact) => (then: (now: Contact) => void) => {
    const { signal } = (checking.current = new AbortController());
    const find = async (query: Parameters<typeof readContactPage>[0]) =>
      (await readContactPage(query, signal)).items.find(row => row.id === contact.id);
    runWrite(() => guarded(async () => {
      // The newest stand first, so it can have moved to another page of the list without being changed.
      const now = (await find({ q, tag, page })) ?? (await find({ q: contact.displayName }));
      if (!now) {
        await load();
        throw new Error('This contact was removed or changed, so no gift was started. The list shows your contacts as they are now.');
      }
      if ((now.email || null) !== (contact.email || null) || (now.wallet || null) !== (contact.wallet || null)) {
        setItems(rows => rows.map(row => (row.id === now.id ? contactSnapshot(now) : row)));
        throw new Error('This contact has changed since the list was read. It is shown here as it is now: check it, then press Send a gift again.');
      }
      then(now);
    }, signal));
  };

  const save = (payload: Partial<Contact> & { displayName: string }) =>
    runWrite(async () => {
      if (!current()) return;
      setFormError(null);
      setSavingForm(true);
      try {
        const saved: Contact = await saveContact({
          id: payload.id,
          displayName: payload.displayName,
          email: payload.email || undefined,
          wallet: payload.wallet?.trim() || (showForm?.wallet ? '' : undefined),
          tags: payload.tags ?? [],
        });
        if (!current()) return;
        checkContactOwner(saved);
        if (saved.label || showForm?.label) return showSaved(saved, !payload.id);
      } catch (err) {
        if (!current()) return;
        if (isAuthRequired(err)) {
          onExpired();
        } else {
          setFormError(contactSaveError(err, contactError(err)));
        }
        return;
      } finally {
        setSavingForm(false);
      }
      setShowForm(null);
      setPage(1);
      setQ('');
      await load();
    });

  const delSelected = () =>
    runWrite(() => guarded(async () => {
      if (sel.size === 0) return;
      await deleteContacts([...sel]);
      if (!current()) return;
      setSel(new Set());
      setConfirmingDelete(false);
      await load();
    }));

  const importCsv = () =>
    runWrite(() => guarded(async () => {
      if (!csvText.trim()) return;
      setImportResult(null);
      const result = await importContacts(csvText);
      if (!current()) return;
      setImportResult(result);
      setCsvText('');
      await load();
    }));

  return (
    <div className="nv-contacts astra-contacts">
     {/* The frame measures itself (container queries); the dialogs, which cover the window, stay outside it. */}
     <div className="st-dashboard nv-directory">
      {/* Header */}
      <header className="st-banner">
        <div className="nv-banner-art" aria-hidden="true">
          <img alt="" src="/gifts/contacts-banner.webp" fetchPriority="high" />
        </div>
        <div className="st-banner-body">
          <h1>Contacts</h1>
          <p>Manage your network and send gifts to anyone</p>
        </div>
      </header>
      {(names.owner || names.failed) && (
        <UncheckedSession onLate={recheck.late} onRenewed={() => recheck.renewed({ q, tag, page, sel, csvText })} />
      )}
      {names.failed && <p role="alert" className="nc-notice">We couldn’t check name lookup. <button className="nn-link" onClick={names.retry}>Try again</button></p>}
      {error && (
        <p role="alert" data-testid="contacts-error" className="nc-notice is-error">
          {error}
        </p>
      )}

      {/* Stats Cards */}
      <div className="st-metrics st-overview nc-metrics">
        <div className="st-metric">
          <div className="nc-metric">
            <div className="nc-emoji">
              <span>👥</span>
            </div>
            <UsersRound aria-hidden="true" />
            <div>
              <p className="nc-metric-name">Total Contacts</p>
              <p className="st-value"><Figure of={answer?.total} /></p>
            </div>
          </div>
        </div>
        <div className="st-metric">
          <div className="nc-metric">
            <div className="nc-emoji">
              <span>⭐</span>
            </div>
            <Star aria-hidden="true" />
            <div>
              <p className="nc-metric-name">VIP Contacts</p>
              <p className="st-value"><Figure of={answer?.vip} /></p>
            </div>
          </div>
        </div>
        <div className="st-metric">
          <div className="nc-metric">
            <div className="nc-emoji">
              <span>💼</span>
            </div>
            <BriefcaseBusiness aria-hidden="true" />
            <div>
              <p className="nc-metric-name">Team Members</p>
              <p className="st-value"><Figure of={answer?.team} /></p>
            </div>
          </div>
        </div>
        <div className="st-metric">
          <div className="nc-metric">
            <div className="nc-emoji">
              <span>🎯</span>
            </div>
            <CircleCheck aria-hidden="true" />
            <div>
              <p className="nc-metric-name">Selected</p>
              <p className="st-value">{sel.size}</p>
            </div>
          </div>
        </div>
      </div>

      {/* Action Bar */}
      <div className="st-panel nc-tools">
        <div className="nc-bar">
          <div className="nc-filters">
            <div className="st-search">
            <Search aria-hidden="true" />
            <input
              aria-label="Search contacts"
              value={q}
              onChange={(e) => {
                setPage(1);
                setQ(e.target.value);
              }}
              placeholder="Search name, email, or wallet..."
            />
            </div>
            <div className="st-row">
              {['VIP', 'Team', 'Friends'].map((t) => (
                <button
                  key={t}
                  aria-pressed={tag === t}
                  onClick={() => setTag(tag === t ? undefined : t)}
                  className={tag === t ? 'st-btn st-primary' : 'st-btn'}
                >
                  {t === 'VIP' ? <Star aria-hidden="true" /> : t === 'Team' ? <BriefcaseBusiness aria-hidden="true" /> : <Heart aria-hidden="true" />}
                  {t}
                </button>
              ))}
              {tag && (
                <button
                  onClick={() => setTag(undefined)}
                  className="nn-link"
                >
                  Clear filter
                </button>
              )}
            </div>
          </div>
          <div className="st-row">
            {names.owner && mayUseNames(identitySession()?.accountStatus) && (
              <button className="st-btn" data-testid="contact-add-by-name"
                disabled={writing} onClick={() => setAddingByName(true)}>Add by name</button>
            )}
            <button
              onClick={() => openForm({ id: '', displayName: '' })}
              className="st-btn st-primary"
            >
              <span className="nc-emoji">✨</span>
              <UserRoundPlus aria-hidden="true" />
              Add Contact
            </button>
            <button
              data-testid="contacts-delete"
              onClick={() => setConfirmingDelete(true)}
              disabled={sel.size === 0 || writing}
              className="st-btn nc-delete"
            >
              <span className="nc-emoji">🗑️</span>
              Delete ({sel.size})
            </button>
          </div>
          {confirmingDelete && sel.size > 0 && (
            <div
              role="alertdialog"
              aria-label="Delete contacts?"
              data-testid="contacts-delete-confirm"
              className="nc-notice is-error"
            >
              <p>
                Delete {sel.size === 1 ? '1 contact' : `${sel.size} contacts`}? This cannot be undone.
              </p>
              <div className="st-row">
                <button
                  type="button"
                  data-testid="contacts-delete-yes"
                  onClick={delSelected}
                  disabled={writing}
                  className="st-btn nc-delete-yes"
                >
                  {writing ? 'Deleting…' : 'Delete'}
                </button>
                <button type="button" onClick={() => setConfirmingDelete(false)} disabled={writing} className="st-btn">
                  Keep them
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Contacts Table */}
      {showLabels && <div className="nc-meaning"><VerifiedMeaning /></div>}
      <div className="st-panel st-list">
        <table className="st-table nc-table">
          <thead>
            <tr>
              <th>
                <input
                  type="checkbox"
                  aria-label="Select all shown"
                  checked={allSelected}
                  disabled={items.length === 0}
                  onChange={toggleAll}
                />
              </th>
              <th>Contact</th>
              <th>Wallet</th>
              <th>Tags</th>
              <th>Updated</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {items.map((c) => (
              <tr key={c.id}>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`Select ${c.displayName}`}
                    checked={sel.has(c.id)}
                    onChange={() => toggleRow(c.id)}
                  />
                </td>
                <td>
                  <div className="nc-person">
                    <ContactInitials name={c.displayName} />
                    <div>
                      <div className="nc-name">{c.displayName}</div>
                      {showLabels && c.label && (
                        <ContactLabel contact={c} busy={writing} onCheck={() => checkAgain(c)} onExpire={() => expireReading(c)} />
                      )}
                      {c.email && <div className="nc-email">{c.email}</div>}
                    </div>
                  </div>
                </td>
                <td>
                  <div className="nc-wallet font-mono">
                    {c.wallet || '-'}
                  </div>
                </td>
                <td>
                  <div className="nc-tags">
                    {(c.tags ?? []).map((t) => (
                      <span
                        key={t}
                        className={tagClass(t)}
                      >
                        {t}
                      </span>
                    ))}
                  </div>
                </td>
                <td className="nc-date">
                  {c.updatedAt ? new Date(c.updatedAt).toLocaleDateString() : '-'}
                </td>
                <td>
                  <div className="nc-actions">
                    <div className="nc-send">
                      <Gift aria-hidden="true" />
                      <SendToContact contact={c} disabled={writing} readAgain={readAgain(c)} />
                    </div>
                    <button
                      onClick={() => openForm(c)}
                      className="nn-link"
                    >
                      Edit
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {items.length === 0 && answer && (
              <tr>
                <td colSpan={6} className="nc-empty" aria-live="polite">
                  {answer.total > 0 ? (
                    <div>
                      <h3>{noMatch(answer)}</h3>
                      <p>You have {answer.total === 1 ? '1 contact' : `${answer.total} contacts`}.</p>
                      <button
                        onClick={() => {
                          setQ('');
                          setTag(undefined);
                          setPage(1);
                        }}
                        className="st-btn"
                      >
                        Show all contacts
                      </button>
                    </div>
                  ) : (
                  <div>
                    <div className="nc-emoji">
                      <span>📱</span>
                    </div>
                    <div>
                      <h3>No contacts yet</h3>
                      <p>
                        Start building your network by adding your first contact
                      </p>
                      <button
                        onClick={() => openForm({ id: '', displayName: '' })}
                        className="st-btn st-primary"
                      >
                        <span className="nc-emoji">✨</span>
                        Add Your First Contact
                      </button>
                    </div>
                  </div>
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* CSV Import Section */}
      <div className="st-panel nc-csv">
        <details open={!!draft?.csvText}>
          <summary>
            <FileUp aria-hidden="true" />
            <span className="nc-emoji">📥</span> Import Contacts from CSV
            <ChevronDown aria-hidden="true" />
          </summary>
          <div className="nc-csv-body">
            <div className="nc-format">
              <p>
                <strong>CSV Format:</strong>{' '}
                <code>
                  name,email,wallet,tags
                </code>
              </p>
              <p className="nn-text">
                Put | or ; between several tags, for example VIP|Team. Each contact needs an email or a wallet.
              </p>
            </div>
            <textarea
              aria-label="Contacts to import, as CSV"
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              rows={6}
              className="nn-input nc-csv-text font-mono"
              placeholder={`name,email,wallet,tags
Alice Johnson,alice@example.com,GABCDEFG...,VIP|Team
Bob Smith,,GXYZ123...,Friends
Charlie Brown,charlie@company.com,,Team`}
            />
            <div className="nc-csv-go">
              <button
                onClick={importCsv}
                disabled={!csvText.trim() || writing}
                className="st-btn st-primary"
              >
                <span className="nc-emoji">📤</span>
                Import Contacts
              </button>
            </div>
            {importResult && (
              <div data-testid="contacts-import-result" role="status" className="nc-result">
                <p>
                  Imported {importResult.created} of {importResult.total} row{importResult.total === 1 ? '' : 's'}
                  {importResult.duplicates > 0 && `, ${importResult.duplicates} already in your contacts`}
                  {importResult.invalid > 0 && `, ${importResult.invalid} not imported`}.
                </p>
                {importResult.rows.some((r) => r.status !== 'created') && (
                  <ul>
                    {importResult.rows
                      .filter((r) => r.status !== 'created')
                      .map((r) => (
                        <li key={r.row} data-testid="contacts-import-row" data-status={r.status}>
                          Row {r.row}
                          {r.name ? ` (${r.name})` : ''}:{' '}
                          {r.status === 'duplicate' ? 'already in your contacts' : r.reason ?? 'not imported'}
                        </li>
                      ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </details>
      </div>
     </div>

      {addingByName && names.owner && (
        <AddByName retryAt={lookupRetryAt} onRetryAt={setLookupRetryAt}
          onClose={() => setAddingByName(false)} onSaved={contact => showSaved(contact, true)} />
      )}
      {showForm !== null && (
        <ContactForm initial={showLabels ? showForm : { ...showForm, label: undefined }} onClose={() => setShowForm(null)} onSave={save} saving={writing} busy={savingForm} serverError={formError} />
      )}
    </div>
  );
}

function ContactForm({
  initial,
  onSave,
  onClose,
  saving,
  busy,
  serverError,
}: {
  initial: Contact;
  onSave: (p: Partial<Contact> & { displayName: string }) => void;
  onClose: () => void;
  /** True while the save is in flight: the button stays disabled so one click adds one contact. */
  saving: boolean;
  /** True while this form's own save is in flight: Escape, Close and Cancel wait for the answer. */
  busy: boolean;
  /** The server's refusal of the last save, naming the field when it can. */
  serverError: { field?: string; message: string } | null;
}) {
  const [displayName, setDisplayName] = useState(initial.displayName || '');
  const [email, setEmail] = useState(initial.email || '');
  const [wallet, setWallet] = useState(initial.wallet || '');
  const [tags, setTags] = useState<string[]>(initial.tags || []);
  // Checked here first, the way the server checks them, so the field is named before anything is sent.
  const [checked, setChecked] = useState(false);
  const emailText = email.trim();
  const walletText = wallet.trim();
  const fieldErrors: Record<string, string | undefined> = {
    email: emailText && !isEmail(emailText) ? 'Email address: enter a valid address, such as name@example.com.' : undefined,
    wallet: walletText && !isValidStellarAddress(walletText) ? 'Stellar wallet address: enter a public key that starts with G and is 56 characters long.' : undefined,
  };
  const needsAddress = !emailText && !walletText;
  const shownErrors = checked ? fieldErrors : {};
  const fieldError = (field: string) => shownErrors[field] ?? (serverError?.field === field ? serverError.message : undefined);
  const submit = () => {
    setChecked(true);
    if (fieldErrors.email || fieldErrors.wallet || needsAddress) return;
    onSave({ id: initial.id, displayName, email, wallet, tags });
  };

  const id = useId();
  const predefinedTags = ['VIP', 'Team', 'Friends', 'Business', 'Family', 'Client'];

  const toggleTag = (tag: string) => {
    if (tags.includes(tag)) {
      setTags(tags.filter((t) => t !== tag));
    } else {
      setTags([...tags, tag]);
    }
  };

  return (
    <Modal
      title={initial.id ? 'Edit Contact' : 'Add New Contact'}
      description={initial.id ? 'Update contact information' : 'Add someone to your network'}
      icon={UserRound}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className="np-cancel">
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!displayName.trim() || saving}
            className="st-btn st-primary"
          >
            <span className="nc-emoji">{initial.id ? '💾' : '✨'}</span>
            {initial.id ? 'Save Changes' : 'Add Contact'}
          </button>
        </>
      }
    >
      <div className="nc-fields">
        <div>
          <label htmlFor={id + 'name'} className="nn-field">Full Name *</label>
          <input
            id={id + 'name'}
            className="nn-input"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Enter full name"
            data-autofocus
          />
        </div>

        <div>
          <label htmlFor={id + 'email'} className="nn-field">
            Email Address
          </label>
          <input
            id={id + 'email'}
            type="email"
            className="nn-input"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="email@example.com (optional)"
            aria-invalid={fieldError('email') ? true : undefined}
            aria-describedby={fieldError('email') ? id + 'email-problem' : undefined}
          />
          {fieldError('email') && (
            <p id={id + 'email-problem'} data-testid="contact-field-error" data-field="email" role="alert" className="nn-problem">
              {fieldError('email')}
            </p>
          )}
        </div>

        <div>
          <label htmlFor={id + 'wallet'} className="nn-field">
            Stellar Wallet Address
          </label>
          <input
            id={id + 'wallet'}
            className="nn-input font-mono"
            value={wallet}
            onChange={(e) => setWallet(e.target.value.toUpperCase())}
            placeholder="GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"
            aria-invalid={fieldError('wallet') ? true : undefined}
            aria-describedby={id + 'wallet-hint'}
          />
          {initial.label === 'verified' && walletText !== initial.wallet && (
            <p role="alert" data-testid="contact-verification-warning" className="nc-warning">
              Saving this address change will remove the verified mark.
            </p>
          )}
          {fieldError('wallet') ? (
            <p id={id + 'wallet-hint'} data-testid="contact-field-error" data-field="wallet" role="alert" className="nn-problem">
              {fieldError('wallet')}
            </p>
          ) : (
            <p id={id + 'wallet-hint'} className="nn-text">Public key starting with G (optional)</p>
          )}
        </div>

        <div>
          <span id={id + 'tags'} className="nn-field">Tags</span>
          <div className="nc-tags" role="group" aria-labelledby={id + 'tags'}>
            {predefinedTags.map((tag) => (
              <button
                key={tag}
                aria-pressed={tags.includes(tag)}
                onClick={() => toggleTag(tag)}
                className={tags.includes(tag) ? 'st-btn nc-pick is-on' : 'st-btn nc-pick'}
              >
                <span>
                  {tags.includes(tag) && <span aria-hidden="true">✓ </span>}
                  {tag}
                </span>
              </button>
            ))}
          </div>
          {tags.length > 0 && (
            <div className="nc-chosen">
              <p className="nn-text">Selected tags:</p>
              <div className="nc-tags">
                {tags.map((t, i) => (
                  <span
                    key={i}
                    className={tagClass(t)}
                  >
                    {t}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {((checked && needsAddress) || (serverError && !serverError.field) || (serverError?.field && !['email', 'wallet'].includes(serverError.field))) && (
        <p data-testid="contact-form-error" role="alert" className="nc-notice is-error">
          {checked && needsAddress
            ? 'Add an email address or a Stellar wallet address, so the contact can receive gifts.'
            : serverError?.message}
        </p>
      )}
    </Modal>
  );
}
