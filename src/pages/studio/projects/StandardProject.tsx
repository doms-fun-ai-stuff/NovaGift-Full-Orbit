import { useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { Funding, Payout } from '@/api/funding.api';
import type { MoneyFreshness } from '@/lib/moneyFreshness';
import type { ProjectDetail, Recipient } from '@/api/projects.api';
import { DEFAULT_EXPIRY_MINUTES, expectedRecipients, prepareStandardFunding, sendStandardGifts, type GiftDesign } from '@/api/standard.api';
import { errorText, errorCode } from '@/api/http';
import { AddRecipientsModal } from '@/components/projects/AddRecipientsModal';
import { FundingPanel } from '@/components/studio/FundingPanel';
import { FundingCounters } from '@/components/studio/FundingCounters';
import { availableWords } from '@/lib/refundStatus';
import { GiftThankYouPanel } from '@/components/studio/GiftThankYouPanel';
import { PayoutsList } from '@/components/studio/PayoutsList';
import { RecipientsTable } from '@/components/studio/RecipientsTable';
import { useProjectWork, useToldOnce, type ProjectWork, type SendOutcome } from '@/components/studio/projectWork';
import { RefundPanel } from '@/components/studio/RefundPanel';
import { RunAgainNotice } from '@/components/studio/RunAgainNotice';
import { carriedDesign, useCarried } from '@/lib/runAgain';
import { heldDesign } from '@/lib/heldDesign';
import { demoShortcutEnabled } from '@/lib/demoPreset';
import { downloadCsv, recipientsCsv } from '@/lib/csvExport';
import { formatXlm, xlmToStroops } from '@/lib/stellarAmount';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { useStillHere } from '@/hooks/useStillHere';
import { formatExpiry } from '@/lib/formatTime';
import { expectedWithBound, sendBoundGifts } from '@/api/boundGift.api';
import { BoundGiftConfirm } from '@/components/boundGift/BoundGiftConfirm';
import { BoundGiftsPanel } from '@/components/boundGift/BoundGiftsPanel';
import { boundGiftStatus, isBoundTo, newWalletCaution, recipientLabel } from '@/lib/boundGift';
import { useGiftUsernames } from '@/components/boundGift/useGiftUsernames';
import { useSentBoundGifts } from '@/components/boundGift/useSentBoundGifts';
import { useNewWalletMinimum } from '@/lib/newWalletMinimum';
import { readPresentation } from '@/lib/presentation';
import { label } from '@/components/gift/editions';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useNetworkName } from '@/hooks/useNetworkName';

interface StandardProjectProps {
  project: ProjectDetail;
  /** null until funding is prepared. */
  funding: Funding | null;
  payouts: Payout[] | undefined;
  header: ReactNode;
  /** Refetch the project, its funding and payouts after anything changes (with fresh funding when known). */
  onChanged: (funding?: Funding) => void;
  /** When the money figures were read, and whether they may be out of date. */
  freshness?: MoneyFreshness;
}

const EXPIRY_DAYS = [1, 3, 7, 14, 30];
const MINUTES_PER_DAY = 24 * 60;
const MAX_EXPIRY_MINUTES = 43200;
const WALLET_GIFTS_OFF = 'Wallet gifts are switched off. Remove the unsent wallet recipients to prepare funding, save the message or send the remaining gifts.';

function budgetStroops(budget: number): bigint {
  try {
    return xlmToStroops(String(budget));
  } catch {
    return 0n; // an unusual budget format only affects what is offered and shown for new recipients
  }
}

function totalOf(recipients: Recipient[]): bigint {
  return recipients.reduce((sum, r) => sum + xlmToStroops(r.amount), 0n);
}

/**
 * Under which name the gifts arrive, for the host to read before sending. An unsigned email and its page carry the
 * project's name, unless it holds an address (publicTitle on the server); a gift to a wallet names nobody.
 */
function arrivesAs(project: ProjectDetail, signature: string): string {
  if (signature.trim()) return `The gift arrives as “From ${signature.trim()}”.`;
  const toWallets = project.recipients.filter(isBoundTo).length;
  if (toWallets > 0 && toWallets === project.recipients.length) return 'Without a signature the gift says that its sender did not add a name.';
  const name = project.name.trim();
  const keptBack = /[^\s@]+@[^\s@]+|^Gift to a wallet$|^Gift for .*G[A-Z2-7]{3}…[A-Z2-7]{4}\)?$/s.test(name);
  return (keptBack ? 'Without a signature the gift does not say who sent it.' : `Without a signature the gift arrives as “From ${name}”, the name of this project.`) +
    (toWallets > 0 ? ' A gift to a wallet says that its sender did not add a name.' : '');
}

function Step({ n, title, done, children }: { n: number; title: string; done?: boolean; children: ReactNode }) {
  return (
    <section className="st-panel st-card space-y-4">
      <div className="st-label">
        STEP {n} OF 3 · {title}
        {done && <span className="st-status st-tone-ok ml-2">Done</span>}
      </div>
      {children}
    </section>
  );
}

// Prepare and Send share one editor, including the request that saves a change.
function useGiftEditor({ project, funding, onChanged }: StandardProjectProps, total: bigint, sent: boolean, design: GiftDesign, wordsInNotice: boolean, walletsOff: boolean) {
  const [editingNotice, setEditingNotice] = useState(false);
  const noticeOpen = wordsInNotice && editingNotice;
  const { busy, run } = useSingleFlight();
  const [error, setError] = useState<string | null>(null);
  // What the project stores, and what the host has typed since. Only a word that was changed is sent: an omitted one
  // keeps what is stored, an empty one removes it.
  const storedNote = project.qrEvent?.note ?? '';
  const storedSender = project.qrEvent?.senderName ?? '';
  // A background refresh must not replace an unsaved edit with another tab's words. Each field is edited for itself: the one
  // left alone follows what is stored, and is never sent.
  const [edits, setEdits] = useState<{ id: string; note?: string; senderName?: string } | null>(null);
  const own = edits?.id === project.id ? edits : null;
  const words = { note: own?.note ?? storedNote, senderName: own?.senderName ?? storedSender };
  const setWords = (value: Partial<typeof words>) => setEdits({ ...own, ...value, id: project.id });
  useEffect(() => {
    if (!edits) return;
    const note = edits.note === storedNote ? undefined : edits.note;
    const senderName = edits.senderName === storedSender ? undefined : edits.senderName;
    if (edits.id !== project.id || (note === undefined && senderName === undefined)) setEdits(null);
    else if (note !== edits.note || senderName !== edits.senderName) setEdits({ id: edits.id, note, senderName });
  }, [edits, storedNote, storedSender, project.id]);
  const typed = {
    ...(words.note.trim() !== storedNote ? { note: words.note.trim() } : {}),
    ...(words.senderName.trim() !== storedSender ? { senderName: words.senderName.trim() } : {}),
  };
  const wordsShown = !sent && !wordsInNotice;
  const wordsChanged = wordsShown && Object.keys(typed).length > 0;
  // The ledger's amount no longer matches the recipients: paying it now could leave the project unsendable,
  // so Prepare again comes first and the funding panel stays hidden until the amounts agree.
  const outOfDate = !!funding && !sent && BigInt(funding.requiredAtomic) !== total;

  const prepare = () =>
    run(async () => {
      setError(null);
      try {
        await prepareStandardFunding(project.id, { ...design, ...(wordsShown ? typed : {}) });
        if (wordsShown) setWords(typed);
        await onChanged();
      } catch (err) {
        setError(errorCode(err) === 'bound_gifts_disabled' ? WALLET_GIFTS_OFF : errorText(err));
      }
    });

  const expectedDesign = {
    note: words.note.trim(), senderName: words.senderName.trim(),
    presentation: project.qrEvent?.presentation ?? design.presentation ?? readPresentation(null),
  };
  return { words, setWords, wordsChanged, wordsShown, busy, error, prepare, outOfDate, total,
    // The server refuses to prepare, save or send while the list holds a wallet gift it no longer makes.
    walletsOff,
    expectedDesign, noticeOpen, setEditingNotice, blocked: busy || wordsChanged || noticeOpen || outOfDate || walletsOff };
}

function PrepareStep({ project, funding, sent, sending, editor, onChanged }: { project: ProjectDetail; funding: Funding | null; sent: boolean; sending: boolean; editor: ReturnType<typeof useGiftEditor>; onChanged: (funding?: Funding) => void }) {
  const { words, setWords, wordsChanged, wordsShown, busy, error, prepare, outOfDate, total, noticeOpen, walletsOff } = editor;
  const field =
    'st-input';

  return (
    <Step n={1} title="PREPARE FUNDING" done={funding?.isFullyFunded && !outOfDate}>
      {wordsShown && (
        <div className="space-y-2">
          <label htmlFor="standard-note" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
            Message (optional)
          </label>
          <textarea
            id="standard-note"
            data-testid="standard-note"
            disabled={busy || sending}
            value={words.note}
            onChange={(e) => setWords({ note: e.target.value })}
            maxLength={500}
            rows={2}
            className={field}
          />
          <label htmlFor="standard-sender-name" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
            Signed (optional)
          </label>
          <input
            id="standard-sender-name"
            data-testid="standard-sender-name"
            type="text"
            disabled={busy || sending}
            value={words.senderName}
            onChange={(e) => setWords({ senderName: e.target.value })}
            maxLength={60}
            className={field}
            aria-describedby="standard-arrives-as"
          />
          <p id="standard-arrives-as" data-testid="standard-arrives-as" className="text-xs text-slate-500 break-words">
            {arrivesAs(project, words.senderName)}
          </p>
          <p className="text-xs text-slate-500">
            Every recipient sees the same message on their gift. Email recipients also see it in their email. You can change it until the first gift is sent.
          </p>
          {funding && !outOfDate && wordsChanged && (
            <button
              type="button"
              data-testid="standard-save-words"
              onClick={prepare}
              disabled={busy || walletsOff}
              className="st-btn"
            >
              {busy ? 'Saving…' : 'Save message'}
            </button>
          )}
        </div>
      )}
      {(!funding || outOfDate) && (
        <div className="space-y-2">
          <p className="text-sm text-slate-700 dark:text-slate-300">
            {outOfDate && funding
              ? `The recipients now add up to ${formatXlm(total)}, but funding was prepared for ${formatXlm(funding.requiredAtomic)}. Prepare again before paying, so the amount due matches the gifts.`
              : 'Preparing adds up the gifts as they are now and gives you the deposit details. You can still change them until the first gift is sent. Prepare again if the total changes.'}
          </p>
          {!funding && wordsShown && <p className="text-sm">Design: {label(editor.expectedDesign.presentation).name}</p>}
          {noticeOpen && <p role="status">Save or cancel the message in Run it again before preparing funding.</p>}
          <button
            type="button"
            data-testid="standard-prepare-funding"
            onClick={prepare}
            disabled={busy || noticeOpen || walletsOff || project.recipients.length === 0}
            className="st-btn st-primary"
          >
            {busy ? 'Preparing…' : outOfDate ? 'Prepare funding again' : 'Prepare funding'}
          </button>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
      {funding && !outOfDate && (
        <div className="st-funding">
          <FundingPanel
            projectId={project.id}
            funding={funding}
            ownerWallet={project.ownerWallet}
            onRecorded={onChanged}
            heading="DEPOSIT"
            what="project"
            closed={
              project.status === 'ENDED'
                ? 'This project has ended, so it takes no more funding.'
                : sent
                  ? 'Gifts were sent, so this project takes no more funding.'
                  : null
            }
          />
        </div>
      )}
    </Step>
  );
}

/** The funding object a refusal carries (send answers funding_required with it), if any. */
function fundingFromError(error: unknown): Funding | undefined {
  const funding = (error as { details?: { funding?: unknown } } | null)?.details?.funding;
  return funding && typeof funding === 'object' && 'requiredAtomic' in funding ? (funding as Funding) : undefined;
}

/** Why the list on screen is not yet the one to send: a row is being edited, or a change or a send is not shown in it yet. */
type ListPending = 'editing' | 'reading' | null;
const NOT_SENT: SendOutcome = { result: null, error: null, refused: [] };
const RECIPIENTS_CHANGED = 'The recipients changed in another tab or window, so nothing was sent. Check the list below, then send again.';

/** Step 2: email every unsent gift, once the project is fully funded. */
function SendStep({ project, funding, onChanged, bindings, editor, work, listPending, unchanged, hasShareLink }: {
  hasShareLink: boolean;
  project: ProjectDetail;
  funding: Funding | null;
  onChanged: (funding?: Funding) => void;
  bindings: ReturnType<typeof useGiftUsernames>;
  editor: ReturnType<typeof useGiftEditor>;
  /** The send of this project: one at a time and with its outcome, also when an earlier visit started it. */
  work: ProjectWork;
  /** The list above is being changed: nothing is sent from it until the change is saved or cancelled, and read back. */
  listPending: ListPending;
  /** The recipient whose change failed while the host was elsewhere: Send names where their gift goes now. */
  unchanged?: string;
}) {
  const [days, setDays] = useState(DEFAULT_EXPIRY_MINUTES / MINUTES_PER_DAY);
  const [minutes, setMinutes] = useState('');
  const { sending: busy, run, tell } = work;
  const { result, error, refused } = useToldOnce(work.outcome) ?? NOT_SENT;
  const here = useStillHere();
  const unsent = project.recipients.filter((r) => r.status === 'draft').length;
  const asListed = project.recipients.find((r) => r.id === unchanged);
  const sentAny = project.recipients.some((r) => r.status !== 'draft');
  // A demo can use a short expiry to show what happens to an unclaimed gift.
  const demo = demoShortcutEnabled();
  const customMinutes = Number(minutes);
  const minutesValid = minutes === '' || (Number.isInteger(customMinutes) && customMinutes >= 1 && customMinutes <= MAX_EXPIRY_MINUTES);
  const expiresInMinutes = minutes ? customMinutes : days * MINUTES_PER_DAY;
  // Recipients bound to a wallet (feature 04): the sender confirms each wallet here, before any money is held, and
  // the send lists them with their wallet and network. A project without one takes the path it always took.
  const anyBound = project.recipients.some(isBoundTo);
  const boundDrafts = project.recipients.filter((r) => r.status === 'draft' && isBoundTo(r));
  const [confirming, setConfirming] = useState(false);
  const [reviewAddress, setReviewAddress] = useState(false);
  const walletOnly = (id: string) => reviewAddress && refused.includes(id);
  const shown = project.recipients.map(r => ({
    ...r, username: bindings.names.get(r.id), ...(walletOnly(r.id) ? { walletOnly: true as const } : {}),
  }));
  const network = useNetworkName();
  const newWalletMinimum = useNewWalletMinimum();

  const blocked = editor.blocked || !!listPending || !funding?.isFullyFunded || !minutesValid || bindings.loading || bindings.failed;
  const send = () =>
    run(async () => {
      tell({ result, error: null, refused });
      const failed = (error: string, refused: string[] = []) => tell({ result, error, refused });
      try {
        // The list on screen is what may be sent: the server refuses if it changed in another tab or window.
        const sent = anyBound
          ? await sendBoundGifts(project.id, expectedWithBound(shown), editor.expectedDesign, expiresInMinutes)
          : await sendStandardGifts(project.id, expectedRecipients(project.recipients), editor.expectedDesign, expiresInMinutes);
        setConfirming(false);
        // Whoever sent them, none of the gifts on screen is unsent any more: the list has to show it before the next send.
        // Their money is held for them from now on, and the answer says so: it shows at once, also when the next reading is slow or fails.
        const drafts = project.recipients.filter((r) => r.status === 'draft').map((r) => r.id);
        if (sent.sent === 0) {
          tell({ ...NOT_SENT, result: 'No new gifts were sent.' }, drafts);
          onChanged(sent.funding);
          return;
        }
        const toWallets = Math.min(boundDrafts.length, sent.sent);
        const emailed = sent.sent - toWallets;
        tell({ ...NOT_SENT, result:
          toWallets === 0
            ? `Sent ${sent.sent} gift${sent.sent === 1 ? '' : 's'}. The links expire ${formatExpiry(sent.expiresAt)}.`
            : [
                emailed > 0 ? `${emailed} gift${emailed === 1 ? '' : 's'} emailed.` : '',
                `Invitation created for ${toWallets} wallet${toWallets === 1 ? ': share its link' : 's: share each link'} from the gifts to a wallet on this page.`,
                `${sent.sent === 1 ? 'It expires' : 'They expire'} ${formatExpiry(sent.expiresAt)}.`,
              ].filter(Boolean).join(' '),
        }, drafts);
        onChanged(sent.funding);
      } catch (err) {
        setConfirming(false);
        if (errorCode(err) === 'username_changed') {
          const ids = (err as { details?: { ids?: unknown } }).details?.ids;
          const affected = boundDrafts.filter(r => Array.isArray(ids) && ids.includes(r.id) && bindings.names.has(r.id));
          if (affected.length) {
            failed(`Could not confirm ${affected.map(r => bindings.names.get(r.id)).join(', ')}. Nothing was sent. Your deposit stays in this project.`,
              [...new Set([...(reviewAddress ? refused : []), ...affected.map(r => r.id)])]);
            return;
          }
        }
        if (errorCode(err) === 'design_changed') {
          failed('The message, signature or design changed. Nothing was sent. Review the gift and send again.');
          await onChanged();
          return;
        }
        if (errorCode(err) === 'recipients_changed') {
          failed(RECIPIENTS_CHANGED);
          onChanged(); // read the list again; nothing was sent
          return;
        }
        failed(errorCode(err) === 'bound_gifts_disabled' ? WALLET_GIFTS_OFF : errorText(err));
        // A refund taken before sending makes the amount due again: the answer carries the fresh funding.
        if (errorCode(err) === 'funding_required') onChanged(fundingFromError(err));
        else if (!here.current) onChanged(); // the page was left meanwhile: the next visit reads the list again
      }
    });

  return (
    <Step n={2} title="SEND GIFTS" done={sentAny && unsent === 0}>
      {bindings.failed && (
        <div role="alert" className="text-sm text-red-700 dark:text-red-300">
          We could not read the stored usernames.{' '}
          <button type="button" className="underline" data-testid="standard-retry-usernames"
            disabled={bindings.loading} onClick={() => void bindings.retry()}>
            Read usernames again
          </button>
        </div>
      )}
      {unsent > 0 ? (
        <div className="space-y-3">
          <p className="text-sm text-slate-700 dark:text-slate-300">
            {boundDrafts.length > 0
              ? 'A recipient added by wallet gets no email: you share their link yourself after sending.'
              : `${unsent === 1 ? 'The recipient' : `Each of the ${unsent} recipients`} gets an email with a personal link to claim their gift.`}
            {boundDrafts.length > 0 && boundDrafts.length < unsent && ' The other recipients get their links by email.'}
            {(!funding?.isFullyFunded || editor.outOfDate) && ' Available once step 1 shows Funded.'}
          </p>
          <div className="flex flex-wrap items-end gap-3 text-sm">
            <label>
              Links expire after
              <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="st-input st-inline ml-2">
                {EXPIRY_DAYS.map((d) => (
                  <option key={d} value={d}>
                    {d} day{d === 1 ? '' : 's'}
                  </option>
                ))}
              </select>
            </label>
            {demo && (
              <label>
                or, for a demo, minutes
                <input
                  data-testid="standard-expiry-minutes"
                  inputMode="numeric"
                  value={minutes}
                  onChange={(e) => setMinutes(e.target.value)}
                  placeholder="e.g. 5"
                  className="st-input st-inline ml-2 w-20"
                />
              </label>
            )}
          </div>
          {!minutesValid && <p role="alert" className="text-sm text-red-700 dark:text-red-300">Enter whole minutes between 1 and {MAX_EXPIRY_MINUTES}.</p>}
          {funding && <p className="text-sm">Design: {label(editor.expectedDesign.presentation).name}</p>}
          {(editor.wordsChanged || editor.busy) && funding && (
            <div className="flex items-center gap-2 text-sm" role="status">
              Save the message and signature before sending.
              <button type="button" data-testid="standard-save-before-send" className="underline"
                onClick={editor.prepare} disabled={editor.busy || editor.walletsOff}>
                {editor.busy ? 'Saving…' : 'Save message'}
              </button>
            </div>
          )}
          {asListed && !listPending && <p className="text-sm">As the list stands, the gift for {asListed.name} is {asListed.amount} {asListed.asset} and goes to {recipientLabel(asListed)}.</p>}
          {listPending === 'editing' && <p className="text-sm" role="status">Save or cancel the change to the recipient before sending.</p>}
          {listPending === 'reading' && (
            <div className="flex items-center gap-2 text-sm" role="status">
              Sending waits until the changed list of recipients has been read again.
              <button type="button" className="underline" onClick={() => onChanged()}>Read the list again</button>
            </div>
          )}
          {confirming && boundDrafts.length > 0 ? (
            <BoundGiftConfirm
              recipients={boundDrafts.map((r) => ({
                wallet: r.wallet as string, name: r.name || null, amount: `${r.amount} ${r.asset}`,
                username: walletOnly(r.id) ? undefined : bindings.names.get(r.id),
              }))}
              networkLabel={network.label}
              expiry={!minutesValid ? 'after the time you choose above' : `${minutes ? `${customMinutes} minute${customMinutes === 1 ? '' : 's'}` : `${days} day${days === 1 ? '' : 's'}`} after you send it (about ${formatExpiry(new Date(Date.now() + expiresInMinutes * 60_000).toISOString())})`}
              caution={newWalletCaution(boundDrafts.filter((r) => r.asset === 'XLM').map((r) => r.amount), newWalletMinimum, 'send')}
              error={editor.outOfDate ? 'The recipients no longer match the funding. Prepare funding again before sending.'
                : funding?.isFullyFunded ? null : 'This project is not fully funded. Complete funding before sending.'}
              disabled={blocked}
              busy={busy}
              confirmLabel={`Confirm and send ${unsent} gift${unsent === 1 ? '' : 's'}`}
              onConfirm={send}
              onBack={() => setConfirming(false)}
              primaryClass="st-btn st-primary"
              secondaryClass="st-btn"
            />
          ) : (
            <button
              type="button"
              data-testid="standard-send"
              onClick={boundDrafts.length > 0 ? () => { setReviewAddress(false); setConfirming(true); } : send}
              disabled={busy || blocked}
              className="st-btn st-primary"
            >
              {busy ? 'Sending…' : `Send ${unsent} gift${unsent === 1 ? '' : 's'}`}
            </button>
          )}
          {!confirming && refused.length > 0 && (
            <button type="button" data-testid="standard-review-address" className="text-sm underline"
              disabled={busy || blocked}
              onClick={() => { setReviewAddress(true); setConfirming(true); }}>
              Review the same wallets without the unconfirmed usernames
            </button>
          )}
        </div>
      ) : (
        <p className="text-sm text-slate-700 dark:text-slate-300">
          {!sentAny ? 'Add recipients first.' : anyBound
              ? // True in every later state of a gift to a wallet: only one that still waits has a link to share.
                hasShareLink
                ? 'Every gift is ready: a gift to a wallet waits for you to share its link, below.'
                : 'Nothing is left to send. The record below says what became of each gift to a wallet.'
              : 'Every gift has been sent.'}
        </p>
      )}
      {result && (unsent > 0 || !anyBound || hasShareLink) && <p role="status" className="text-sm text-emerald-700 dark:text-emerald-300">{result}</p>}
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
    </Step>
  );
}

/**
 * A STANDARD project: the host lists recipients, funds their total once, sends
 * one emailed gift each, watches the claims and can take back what is unspent.
 */
export function StandardProject(props: StandardProjectProps) {
  const { project, funding, payouts, header, onChanged, freshness } = props;
  const [searchParams, setSearchParams] = useSearchParams();
  // The New Project wizard's "Add now" lands here with ?addRecipients=1. Once the dialog was closed the address no
  // longer asks for it, so that Back or a reload does not open it again.
  const [adding, setAdding] = useState(searchParams.get('addRecipients') === '1');
  const here = useStillHere();
  const doneAdding = () => {
    setAdding(false);
    if (here.current && searchParams.has('addRecipients')) setSearchParams((left) => { left.delete('addRecipients'); return left; }, { replace: true });
  };
  const recipients = project.recipients;
  const total = totalOf(recipients);
  // The list stays editable until the first gift is sent; a funded ledger is re-synced by Prepare funding again.
  const locked = recipients.some((r) => r.status !== 'draft');
  // What the recipients still to be added are shown against.
  const remaining = budgetStroops(project.budget) - total;
  // A draft made by Run it again offers the amount of one earlier gift, and its look and message until funding is prepared.
  const again = useCarried(project);
  const work = useProjectWork(project.id);
  const [editing, setEditing] = useState(false);
  const listPending: ListPending = editing ? 'editing' : work.waits(recipients) ? 'reading' : null;
  useEffect(() => work.settle(recipients));
  const refusal = useToldOnce(work.refusal);
  const settings = useAppSettings();
  const blockedByWallet = settings.loaded && !settings.boundGifts && recipients.some(r => r.status === 'draft' && isBoundTo(r));
  // The design chosen in the New Project wizard, until funding stores it with the project.
  const chosen = again.carried || project.qrEvent ? undefined : heldDesign(project.id);
  const editor = useGiftEditor(props, total, locked, chosen ? { presentation: chosen } : carriedDesign(again.carried), !!again.carried, blockedByWallet);
  // The record of the gifts to a wallet, read once for the list and the record alike: one status in both.
  const bindings = useGiftUsernames(project);
  const { record: boundRecord } = useSentBoundGifts(project);
  const hasShareLink = !!boundRecord.data?.some(gift => gift.status === 'ISSUED' && gift.link);
  const boundStatus = Object.fromEntries((boundRecord.data ?? []).flatMap((gift) => (gift.recipientId ? [[gift.recipientId, boundGiftStatus(gift)]] : [])));

  return (
    <div className="st-dashboard nv-project" data-kind={project.kind}>
      {header}
      {again.carried && <RunAgainNotice onEditing={editor.setEditingNotice} carried={again.carried} kind={project.kind} assetCode={project.assetCode} onDiscard={again.forget} onSaveWords={again.saveWords} />}

      <section className="space-y-3">
        <div className="st-between">
          <h2>
            Recipients ({recipients.length}) · Gift total <span data-testid="standard-total-due">{formatXlm(total)}</span>
          </h2>
          <div className="flex gap-2">
            {recipients.length > 0 && (
              <button
                type="button"
                onClick={() => downloadCsv(`${project.name.replace(/\s+/g, '-')}-recipients.csv`, recipientsCsv(recipients))}
                className="st-btn"
              >
                Export CSV
              </button>
            )}
            {!locked && (
              <button
                type="button"
                data-testid="add-recipients"
                onClick={() => setAdding(true)}
                className="st-btn"
              >
                Add recipients
              </button>
            )}
          </div>
        </div>
        {blockedByWallet && <p data-testid="standard-wallet-disabled" aria-live="polite">{WALLET_GIFTS_OFF}</p>}
        {locked && (
          <p className="text-sm text-slate-600 dark:text-slate-400">
            The list is locked because gifts were sent, so every amount stays matched to its deposit.
          </p>
        )}
        {recipients.length ? (
          <RecipientsTable projectId={project.id} recipients={recipients} locked={locked} onChanged={onChanged} refusal={refusal?.text} onEditing={setEditing} boundStatus={boundStatus} />
        ) : (
          <p className="st-panel st-empty">
            No recipients yet. Add the people who should receive a gift.
          </p>
        )}
      </section>

      <div className="st-money">
        <div id="funding" className="space-y-4 scroll-mt-24">
          <PrepareStep project={project} funding={funding} sent={locked} sending={work.sending} editor={editor} onChanged={onChanged} />
          <SendStep hasShareLink={hasShareLink} work={work} listPending={listPending} unchanged={refusal?.id} editor={editor} bindings={bindings} project={project} funding={funding} onChanged={onChanged} />
          {/* The record of gifts to a wallet that were sent (feature 04); nothing for a project without one. */}
          <BoundGiftsPanel payouts={payouts} usernames={bindings.names} project={project} funding={funding} onChanged={() => onChanged()} />
        </div>
        <div className="space-y-4">
          <Step n={3} title="WATCH CLAIMS">
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Statuses in the recipients list update as gifts are claimed; payouts appear below with their transactions.
            </p>
          </Step>
          <GiftThankYouPanel project={project} />
          <FundingCounters
            funding={funding}
            freshness={freshness}
            available={availableWords(
              { kind: project.kind, status: project.status, funding, payouts },
              { allSent: recipients.length > 0 && recipients.every((r) => r.status !== 'draft') },
            )}
            network={settings.network}
          />
          <RefundPanel
            projectId={project.id}
            kind={project.kind}
            status={project.status}
            funding={funding}
            ownerWallet={project.ownerWallet}
            payouts={payouts}
            network={settings.network}
            onRefunded={onChanged}
          />
        </div>
      </div>

      <div id="payouts" className="scroll-mt-24">
        <PayoutsList payouts={payouts} network={settings.network} onRetried={onChanged} freshness={freshness} />
      </div>

      <AddRecipientsModal
        open={adding}
        projectId={project.id}
        existingEmails={recipients.flatMap((r) => (r.email ? [r.email] : []))}
        suggestedAmount={again.carried?.suggestedAmount ?? ''}
        budgetLeft={remaining}
        ownerWallet={project.ownerWallet}
        onClose={doneAdding}
        onAdded={() => {
          doneAdding();
          onChanged();
        }}
      />
    </div>
  );
}
