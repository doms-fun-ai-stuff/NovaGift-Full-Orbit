import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ProjectDetail } from '@/api/projects.api';
import { fetchThankYous } from '@/api/thanks.api';
import { ThankYouDetailDialog } from '@/components/thanks/ThankYouDetailDialog';
import { useKnownThankYou } from '@/components/thanks/thankYouIndex';
import { useWalletSession } from '@/hooks/useNotifications';
import { formatDateTime } from '@/lib/formatTime';
import { useWalletStore } from '@/stores/useWalletStore';

/** The sender's own words for the gift. The project's answer already carries them (see fetchProject). */
const ownWords = (project: ProjectDetail) => ({ note: project.qrEvent?.note || null, senderName: project.qrEvent?.senderName || null });

/** What the wallet's list of thank-yous says when none is known for this gift: how many there are, and how many unopened. */
type Others = { owner: string; listed: number; more: boolean; unopened: number } | { owner: string; failed: true };

/**
 * On the gift's own page in Studio: the note the sender wrote to the recipient, and whether a thank-you came back.
 *
 * A thank-you names its gift only in the private answer to opening it, so this page knows of one once the sender
 * has opened it in this tab (from the bell, or the list on Activity); it then offers the same private dialog. It
 * never opens one by itself to find out: opening marks it read. When none is known it says what can be said
 * truthfully: none at all if the wallet has received none, otherwise that the unopened ones may include it.
 *
 * Only a gift to one recipient can be thanked for, and only once it has been collected and paid.
 */
export function GiftThankYouPanel({ project }: { project: ProjectDetail }) {
  const wallet = useWalletStore((s) => (s.connected && s.publicKey) || null);
  const { owner, current } = useWalletSession(wallet);
  const { note, senderName } = ownWords(project);
  const only = project.kind === 'STANDARD' && project.recipients.length === 1 ? project.recipients[0] : null;
  const sent = !!only && only.status !== 'draft';
  const paid = only?.status === 'opened' && only.gift?.payout?.status === 'confirmed';
  const known = useKnownThankYou(owner, project.id);
  const [openId, setOpenId] = useState<string | null>(null);
  const [others, setOthers] = useState<Others | null>(null);
  const ask = paid && !!owner && !known;

  // One read of the wallet's own list, and only when a thank-you is possible and none is known here.
  useEffect(() => {
    if (!ask || !owner) return;
    let stale = false;
    fetchThankYous(0)
      .then((page) => {
        if (stale || current() !== owner) return; // signed out or switched while this was on its way
        setOthers({ owner, listed: page.items.length, more: page.hasMore, unopened: page.items.filter((item) => !item.read).length });
      })
      .catch((error: unknown) => {
        // A 401 ended the session where it arrived (the authenticated request layer): this panel then has no owner.
        void error;
        if (stale || current() !== owner) return;
        setOthers({ owner, failed: true });
      });
    return () => {
      stale = true;
    };
  }, [ask, owner, current]);

  // The note, the recipient's email and the signature are private to the wallet that sent the gift: without its
  // session nothing of them is drawn, also when the session ends while the page is open (review A5).
  if (!owner) return null;
  // A signature that went out without a note is shown too, once gifts were sent; before that the fields of Prepare
  // funding show it.
  const signedOnly = !note && !!senderName && project.recipients.some((r) => r.status !== 'draft');
  if (!note && !sent && !signedOnly) return null;
  // Decided at render: what was read is shown only to the session it was read for.
  const mine = others && others.owner === owner ? others : null;

  let state: React.ReactNode = null;
  if (sent && only) {
    if (!paid) {
      state = (
        <p data-testid="gift-thank-you-state" data-state="not-yet" className="text-sm text-slate-600 dark:text-slate-400">
          {only.status === 'issued'
            ? 'No thank-you yet: the gift has not been collected.'
            : only.status === 'opened'
              ? 'A thank-you can arrive once the payment to the recipient is confirmed.'
              : 'The gift was not collected, so no thank-you can arrive.'}
        </p>
      );
    } else if (known) {
      state = (
        <div data-testid="gift-thank-you-state" data-state="arrived" className="space-y-2">
          <p className="text-sm font-medium text-emerald-800 dark:text-emerald-300">
            A thank-you for this gift arrived on <time dateTime={known.createdAt}>{formatDateTime(known.createdAt)}</time>.
          </p>
          <button
            type="button"
            data-testid="gift-thank-you-open"
            onClick={() => setOpenId(known.notificationId)}
            className="st-btn st-primary min-h-11"
          >
            Open thank-you
          </button>
        </div>
      );
    } else if (!owner) {
      state = null; // signed out: the page above this says so
    } else if (!mine) {
      state = <p data-testid="gift-thank-you-state" data-state="checking" role="status" className="text-sm text-slate-600 dark:text-slate-400">Checking for a thank-you…</p>;
    } else if ('failed' in mine) {
      state = <p data-testid="gift-thank-you-state" data-state="unknown" className="text-sm text-slate-600 dark:text-slate-400">Could not check for a thank-you right now.</p>;
    } else if (mine.listed === 0 && !mine.more) {
      state = <p data-testid="gift-thank-you-state" data-state="none" className="text-sm text-slate-600 dark:text-slate-400">No thank-you has arrived for this gift yet.</p>;
    } else {
      state = (
        <div data-testid="gift-thank-you-state" data-state="maybe" className="space-y-2 text-sm text-slate-700 dark:text-slate-300">
          <p>
            {mine.unopened > 0
              ? `You have ${mine.unopened === 1 ? 'a thank-you' : `${mine.unopened}${mine.more ? ' or more' : ''} thank-yous`} you have not opened yet. It may be for this gift: a thank-you shows which gift it answers when you open it.`
              : 'A thank-you shows which gift it answers when you open it. Open your thank-yous to see whether one is for this gift.'}
          </p>
          <Link to="/activity#thank-yous" data-testid="gift-thank-you-all" className="st-btn min-h-11">
            See your thank-yous
          </Link>
        </div>
      );
    }
  }

  return (
    <section data-testid="gift-thank-you" className="st-panel st-card space-y-3">
      <div className="st-label">YOUR NOTE AND THEIR THANK-YOU</div>
      {note && (
        <div className="space-y-1">
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Your note{only?.email ? <> to <span className="[overflow-wrap:anywhere]">{only.email}</span></> : project.recipients.length > 1 ? ' to the recipients' : ''}
            {senderName ? <>, signed <span className="[overflow-wrap:anywhere]">{senderName}</span></> : ''}
          </p>
          <p data-testid="gift-own-note" dir="auto" className="st-note-box whitespace-pre-wrap break-words text-sm">{note}</p>
        </div>
      )}
      {signedOnly && (
        <p data-testid="gift-own-signature" className="text-sm text-slate-600 dark:text-slate-400">
          Signed <span className="[overflow-wrap:anywhere]">{senderName}</span>, with no note.
        </p>
      )}
      {state}
      <ThankYouDetailDialog notificationId={openId} wallet={wallet} onClose={() => setOpenId(null)} />
    </section>
  );
}
