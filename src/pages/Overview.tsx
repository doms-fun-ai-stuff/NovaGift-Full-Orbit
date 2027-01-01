import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, ArrowRight, ArrowUpRight, ChevronRight, Folder, Gift, Inbox, Sparkles, Users } from 'lucide-react';
import { currentDesigns, families, type Family } from '@/lib/presentation';
import { withStop } from '@/lib/formatTime';
import { currentSkins, edition, familyNames, finishKey, label } from '@/components/gift/editions';
import { StaticGift } from '@/components/gift/StaticGift';
import { starter, useDesign } from '@/components/gift/useDesign';
import { SkinDeck } from '@/components/SkinStudio/SkinDeck';
import { useProjectList } from '@/hooks/useProjectList';
import { useWalletStore } from '@/stores/useWalletStore';
import './overview.css';

/** One design of each kind, the first the catalogue names (the one that needs no Aura Points). */
const featured = families.map((family) => edition(family));
const toDesign = (design: (typeof featured)[number]) => '/skins?finish=' + finishKey(design);

/** The designs a new gift can be made in, dealt as in Gift Studio, with a link to each. Nothing is chosen or saved here. */
function Designs() {
  const [kind, setKind] = useState<Family | 'featured'>('featured');
  const editor = useDesign({ ...starter, ...featured[0] });
  const designs = kind === 'featured' ? featured : currentSkins(kind).map((skin) => edition(kind, skin));
  return (
    <section className="ov-section" aria-labelledby="ov-designs">
      <div className="ov-line">
        <h2 id="ov-designs">Gift Studio</h2>
        <Link className="ov-text" to="/skins">
          Browse all {currentDesigns.length} <ArrowRight size={16} aria-hidden="true" />
        </Link>
      </div>
      <div className="ov-showcase">
        <div className="ov-kinds" role="group" aria-label="Gift type">
          {(['featured', ...families] as const).map((one) => (
            <button
              key={one}
              type="button"
              aria-pressed={kind === one}
              onClick={() => {
                if (kind === one) return;
                editor.change(one === 'featured' ? featured[0] : edition(one));
                setKind(one);
              }}
            >
              {one === 'featured' ? <Sparkles size={24} aria-hidden="true" /> : <StaticGift {...edition(one)} />}
              {one === 'featured' ? 'Featured' : familyNames[one]}
            </button>
          ))}
        </div>
        <div className="ov-hand">
          <SkinDeck editor={editor} items={designs} key={kind} />
          <Link className="ov-pill" to={toDesign(edition(editor.design.wrap as Family, editor.design.skin))} aria-label={'View ' + label(editor.design).name + ' in Gift Studio'}>
            View in Gift Studio <ArrowUpRight size={16} aria-hidden="true" />
          </Link>
        </div>
        <ul className="ov-designs" aria-label="Designs" data-count={designs.length}>
          {designs.map((design) => (
            <li key={finishKey(design)}>
              <Link to={toDesign(design)}>
                <span>
                  <StaticGift {...design} />
                </span>
                <strong>{label(design).name}</strong>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/** True until that moment, then false: a list refused for too many reads is not asked for again before it helps. */
function useBefore(moment: number) {
  const [, tick] = useState(0);
  const wait = moment - Date.now();
  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => tick((n) => n + 1), wait + 50);
    return () => clearTimeout(timer);
  }, [moment, wait]);
  return wait > 0;
}

/** How often the list is read again while the page is open and in view. */
const READ_AGAIN_MS = 30_000;

/** The host's own projects, counted from the list the Projects page reads. Without a session there is nothing to count. */
function YourProjects() {
  const { signedIn, lastRead: projects, reading, opening, readAt, problem, again, refetch } = useProjectList({ onOpen: true, every: READ_AGAIN_MS });
  const connected = useWalletStore((s) => s.connected);
  const restoring = useWalletStore((s) => s.restoring) === true;
  const wait = useBefore(again);

  let says: string | undefined;
  if (!signedIn)
    says = restoring
      ? 'Checking your wallet…'
      : connected
        ? 'Sign in on the Projects page to see your own projects here.'
        : 'Connect your wallet to see your own projects here.';
  else if (problem && !projects?.length) says = problem;
  // The rail reads this list on every page: an earlier one that is empty may have a project by now.
  else if (!projects || (opening && !projects.length)) says = 'Loading your projects…';
  else if (!projects.length) says = 'No projects yet. Start one on the Projects page.';

  // The word the Projects page shows for it (lib/shownStatus.ts), not the stored one.
  const shown = ({ shown, status }: NonNullable<typeof projects>[number]) => shown ?? status;
  const sum = (key: 'opened' | 'pending') => (projects ?? []).reduce((total, { stats }) => total + stats[key], 0);
  const status = (word: string) => word[0] + word.slice(1).toLowerCase();
  return (
    <section className="ov-feature ov-projects" aria-labelledby="ov-projects">
      <div>
        <h2 id="ov-projects">Your projects</h2>
        {says ? (
          <p role="status">{says}</p>
        ) : (
          <>
            {/* A reading that failed takes no figure away: those below say from when they are. */}
            {problem && <p role="status">{problem}</p>}
            <dl>
              {(
                [
                  ['Projects', projects!.length],
                  ['Active', projects!.filter((one) => shown(one) === 'ACTIVE').length],
                  ['Gifts opened', sum('opened')],
                  ['Pending', sum('pending')],
                ] as const
              ).map(([name, value]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{value.toLocaleString()}</dd>
                </div>
              ))}
            </dl>
            {/* Guests collect while the page is open. The clock reads the list again (READ_AGAIN_MS), and the time says when it last did. */}
            <p className="ov-read">
              {opening && 'Reading the list again. '}{withStop(`These figures are from ${new Date(readAt).toLocaleTimeString()}`)}
            </p>
            {/* The server gives the newest first. */}
            <ul aria-label="Latest projects">
              {projects!.slice(0, 3).map((one) => (
                <li key={one.id}>
                  <Link to={'/studio/projects/' + one.id}>
                    <strong>{one.name}</strong>
                    <small>
                      {status(shown(one))} · {one.stats.opened.toLocaleString()} opened, {one.stats.pending.toLocaleString()} pending
                    </small>
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="ov-actions">
          {/* A list refused once is read by itself when the wait is over: a button would only ask beside that. */}
          {problem && !wait && !(again && reading) && (
            <button type="button" className="ov-cta ov-outline" onClick={() => void refetch()}>
              Try again
            </button>
          )}
          <Link className="ov-cta" to="/studio/projects">
            Go to Projects <ArrowRight size={16} aria-hidden="true" />
          </Link>
        </div>
      </div>
    </section>
  );
}

const places = [
  { icon: Folder, name: 'Projects', to: '/studio/projects', hint: 'Recipients, budgets and QR gifts' },
  { icon: Users, name: 'Contacts', to: '/contacts', hint: 'The people you send gifts to' },
  { icon: Activity, name: 'Activity', to: '/activity', hint: 'The gifts you sent and received' },
];

export default function Overview() {
  return (
    <div className="ov-page">
      <h1>Overview</h1>
      <div className="ov-features">
        <section className="ov-feature ov-create" aria-labelledby="ov-create">
          <div>
            <h2 id="ov-create">Create a gift</h2>
            <p>Choose a design and add a personal note.</p>
            <div className="ov-actions">
              <Link className="ov-cta" to="/create">
                <Gift size={16} aria-hidden="true" /> Create
              </Link>
              <Link className="ov-cta ov-outline" to="/open">
                <Inbox size={16} aria-hidden="true" /> Open a gift
              </Link>
            </div>
          </div>
        </section>
        <YourProjects />
      </div>
      <Designs />
      <section className="ov-section" aria-labelledby="ov-studio">
        <h2 id="ov-studio">Studio</h2>
        <div className="ov-places">
          {places.map(({ icon: Icon, name, to, hint }) => (
            <Link key={name} to={to}>
              <i>
                <Icon size={20} aria-hidden="true" />
              </i>
              <span>
                <strong>{name}</strong>
                <small>{hint}</small>
              </span>
              <ChevronRight size={16} aria-hidden="true" />
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
