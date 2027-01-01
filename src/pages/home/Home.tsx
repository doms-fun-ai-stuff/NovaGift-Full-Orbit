import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Activity, ArrowRight, BriefcaseBusiness, ChevronRight, Gift, MailOpen, Ticket, UsersRound } from 'lucide-react';
import { readContactPage, type BookContact } from '@/api/names.api';
import { ticketEventsEnabled } from '@/api/tickets';
import { edition, finishKey, label } from '@/components/gift/editions';
import { StaticGift } from '@/components/gift/StaticGift';
import { useAppSettings } from '@/hooks/useAppSettings';
import type { GiftContact } from '@/hooks/useGiftContact';
import { differentNetwork, useIdentityGeneration } from '@/lib/identitySession';
import { useLocalProfile } from '@/lib/localProfile';
import { getSessionToken } from '@/lib/session';
import { useWalletStore } from '@/stores/useWalletStore';
import './home.css';

/** Designs of the current collection, each opened in Gift Studio, which says whether it is unlocked. */
const featured = [
  { design: edition('present', 'coral'), tint: '#f1dbd6' },
  { design: edition('heirloom', 'signature'), tint: '#f2e5d0' },
  { design: edition('wax', 'signature'), tint: '#e2e5f3' },
  { design: edition('present', 'silver'), tint: '#e1dcdc' },
];

/** For a list in which nobody has an address that a gift can go to on this server. Only the latest contacts are read, so it speaks of no others. */
const NO_ADDRESS = (
  <>
    None of your latest contacts has an email address. Open <Link to="/contacts">Contacts</Link> to choose someone else or add one.
  </>
);

/** How long an answer is waited for before the page says that there is none. */
const WAIT_MS = 10_000;

/** One reading of the latest contacts, which ends with the page or when the time is over. */
async function readLatest(page: AbortSignal) {
  const reading = new AbortController();
  const stop = () => reading.abort();
  const timer = setTimeout(stop, WAIT_MS);
  page.addEventListener('abort', stop);
  try {
    return await readContactPage({ q: '' }, reading.signal);
  } finally {
    clearTimeout(timer);
    page.removeEventListener('abort', stop);
  }
}

const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => [...part][0])
    .join('')
    .toUpperCase();

/** A design's name with its last words set apart, as in the headings. */
function DesignName({ name }: { name: string }) {
  const [first, ...rest] = name.split(' ');
  return (
    <b>
      {first} {rest.length > 0 && <em>{rest.join(' ')}</em>}
    </b>
  );
}

/** The contacts of the signed-in wallet that changed last. A press opens the gift form with one filled in, nothing more. */
function People() {
  const [contacts, setContacts] = useState<BookContact[]>();
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [attempt, setAttempt] = useState(0);
  const page = useRef<AbortController | undefined>(undefined);
  const { boundGifts } = useAppSettings();
  const navigate = useNavigate();

  useEffect(() => {
    const controller = new AbortController();
    page.current = controller;
    readLatest(controller.signal)
      .then(({ items }) => {
        if (!controller.signal.aborted) setContacts(items);
      })
      .catch(() => {
        if (!controller.signal.aborted) setIssue('Your contacts could not be read.');
      });
    return () => controller.abort();
  }, [attempt]);

  /** The contact as it is now: its address may have been changed since the list was read. */
  async function choose(shown: BookContact) {
    const signal = page.current?.signal;
    if (!signal || signal.aborted || busy) return;
    setBusy(true);
    setIssue('');
    try {
      // The same list again, and the same contact in it. A search by name would take some characters for a pattern.
      const { items } = await readLatest(signal);
      const now = items.find(({ id }) => id === shown.id);
      if (!now || now.email !== shown.email || now.wallet !== shown.wallet || now.displayName !== shown.displayName) {
        setIssue('This contact may have changed. Check it in Contacts before you send a gift.');
        return;
      }
      const { displayName: name, email, wallet, nameMoved } = now;
      const contact: GiftContact = { name, email, ...(boundGifts && (nameMoved ? { nameMoved } : { wallet })) };
      navigate('/create', { state: { contact } });
    } catch {
      if (!signal.aborted) setIssue('This contact could not be checked. Open Contacts to try again.');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  // As on Contacts: only those that a gift can go to on this server.
  const people = (contacts ?? []).filter(({ email, wallet }) => email || (boundGifts && wallet)).slice(0, 3);
  // Two people with the same name are told apart by their address.
  const twice = (one: BookContact) => people.some((other) => other !== one && other.displayName.trim() === one.displayName.trim());
  return (
    <>
      <div className="pf-people">
        {people.map((one) => (
          <button
            key={one.id}
            type="button"
            disabled={busy}
            aria-label={`Send a gift to ${one.displayName}${twice(one) ? `, ${one.email || one.wallet}` : ''}`}
            onClick={() => void choose(one)}
          >
            <span aria-hidden="true">{initials(one.displayName)}</span>
            <small>{one.displayName}</small>
            {twice(one) && <small>{one.email || `${one.wallet!.slice(0, 4)}…${one.wallet!.slice(-4)}`}</small>}
          </button>
        ))}
        <Link to="/contacts">
          <span aria-hidden="true">
            <UsersRound size={23} />
          </span>
          <small>All contacts</small>
        </Link>
      </div>
      <p role="status">
        {issue || (!contacts ? 'Reading your contacts…' : people.length ? '' : contacts.length ? NO_ADDRESS : 'No contacts yet. Add the people you send gifts to in Contacts.')}
        {issue && !contacts && (
          <button
            type="button"
            className="pf-again"
            onClick={() => {
              setIssue('');
              setAttempt(attempt + 1);
            }}
          >
            Try again
          </button>
        )}
      </p>
    </>
  );
}

export default function Home() {
  // As in the header: an address that the wallet itself has not confirmed yet is nobody's.
  const owner = useWalletStore((s) => (s.connected && !s.accountUnconfirmed ? s.publicKey : ''));
  const { profile } = useLocalProfile(owner);
  // Another wallet, another session or none: the people are read afresh.
  const generation = useIdentityGeneration();
  const signedIn = !!owner && !!getSessionToken() && !differentNetwork();
  return (
    <div className="pf-home">
      <section className="pf-invite" aria-labelledby="pf-title">
        <span className="pf-label">{owner && profile.name ? `Welcome back, ${profile.name}` : 'Personal gifting'}</span>
        <h1 id="pf-title">
          Who’s it <em>for?</em>
        </h1>
        {signedIn ? (
          <People key={generation} />
        ) : (
          <p>
            Start with <Link to="/contacts">someone you know</Link> or choose a design below.
          </p>
        )}
        <div className="pf-actions">
          <Link className="pf-btn solid" to="/create">
            Create a gift <ArrowRight size={18} aria-hidden="true" />
          </Link>
          <Link className="pf-btn" to="/open">
            <MailOpen size={18} aria-hidden="true" /> Open a gift
          </Link>
        </div>
      </section>
      <section aria-labelledby="pf-featured">
        <div className="pf-line">
          <h2 id="pf-featured">
            Featured <em>designs</em>
          </h2>
          <Link to="/skins">
            All designs <ArrowRight size={16} aria-hidden="true" />
          </Link>
        </div>
        <div className="pf-picks">
          {featured.map(({ design, tint }) => (
            <Link key={finishKey(design)} to={`/skins?finish=${finishKey(design)}`}>
              <div style={{ backgroundColor: tint }} aria-hidden="true">
                <StaticGift {...design} />
              </div>
              <strong>
                <DesignName name={label(design).name} />
                <ChevronRight size={16} aria-hidden="true" />
              </strong>
            </Link>
          ))}
        </div>
      </section>
      <nav className="pf-more" aria-label="More to explore">
        <Link to="/studio/projects">
          <BriefcaseBusiness aria-hidden="true" /> Studio projects
        </Link>
        {ticketEventsEnabled() && (
          <Link to="/passes">
            <Ticket aria-hidden="true" /> Clover Passes
          </Link>
        )}
        <Link to="/skins">
          <Gift aria-hidden="true" /> Gift Studio
        </Link>
        <Link to="/activity">
          <Activity aria-hidden="true" /> Activity
        </Link>
      </nav>
    </div>
  );
}
