import { useState } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { ArrowDownLeft, ArrowUpRight } from 'lucide-react';
import '@/components/untitled-ui/fields.css';
import '@/components/studio/dashboard.css';
import { RECEIVED_NEWEST, type ReceivedGift } from '@/api/activity.api';
import { errorText } from '@/api/http';
import type { ProjectRow } from '@/api/projects.api';
import { StaticGift } from '@/components/gift/StaticGift';
import { Modal } from '@/components/ui/Modal';
import { useActivity, useReceivedGifts, type ActivityItem } from '@/hooks/useActivity';
import { useNetworkName } from '@/hooks/useNetworkName';
import { useProjectList } from '@/hooks/useProjectList';
import { useStudioAuthBootstrap } from '@/hooks/useStudioAuthBootstrap';
import { formatDateTime } from '@/lib/formatTime';
import { readPresentation, type Presentation } from '@/lib/presentation';
import { storedSessionWallet } from '@/lib/session';
import { stroopsToXlm } from '@/lib/stellarAmount';

const FILTERS = [
  { id: 'all', label: 'All', Icon: null, empty: 'A gift is listed here once you have sent it, or once its payment to this wallet is confirmed.' },
  { id: 'sent', label: 'Sent', Icon: ArrowUpRight, empty: 'This wallet has not sent a gift yet.' },
  { id: 'received', label: 'Received', Icon: ArrowDownLeft, empty: 'No gift has been paid to this wallet yet. A gift you collect is listed here once its payment is confirmed.' },
] as const;
const MARKS: Record<string, string> = { sent: '↗', received: '↙', created: '✉' };
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** One line of the list, whatever it was read from. */
interface Row {
  key: string;
  type: ActivityItem['type'];
  /** The list it belongs to besides All. */
  side: 'sent' | 'received' | null;
  date: string;
  amount: string;
  unit: string;
  amountNote?: string;
  who: string;
  about?: string | null;
  tone: string;
  status: string;
  /** Where a sent gift is looked after. */
  project?: string;
  details?: Details;
}

interface Details {
  title: string;
  presentation: Presentation;
  opened: boolean;
  facts: Array<[string, string]>;
  receipt?: { explorerUrl: string | null };
}

/**
 * The gifts this wallet sent: its own Studio projects that were sent, from the list the Projects page reads. Paid means
 * confirmed on the ledger, as there. An event stands for its gifts (not for its tickets, which can be more), once it
 * has tickets for them. A place that nobody took and nobody can take any more was sent to nobody: it is left out of the
 * amount, and an event with nothing else is left out itself. A gift to a person was sent, also when it expired.
 */
function sentRow(p: ProjectRow): Row | null {
  const { opened, pending, expired } = p.stats;
  const gifts = opened + pending + expired;
  const sent = p.kind === 'QR_EVENT' ? opened + pending : gifts;
  if (p.status === 'DRAFT' || !sent) return null;
  const [tone, status] =
    opened === gifts ? ['completed', gifts > 1 ? 'All collected' : 'Collected']
    : expired === gifts ? ['expired', 'Expired']
    : opened || gifts > 1 ? ['pending', `${opened} of ${gifts} collected`]
    : ['pending', 'Not collected yet'];
  return {
    key: p.id, type: 'sent', side: 'sent', date: p.schedule.startsAt ?? '', unit: p.assetCode,
    amount: p.giftAtomic ? stroopsToXlm(BigInt(p.giftAtomic) * BigInt(sent)) : String(p.budget),
    ...(sent > 1 ? { amountNote: `for ${sent} gifts` } : {}), who: withoutAddress(p.name), tone, status, project: p.id,
  };
}

function receivedRow(gift: ReceivedGift): Row {
  const who = gift.senderName ?? gift.title ?? 'No name given';
  const amount = stroopsToXlm(gift.amountAtomic);
  return {
    key: gift.txHash, type: 'received', side: 'received', date: gift.confirmedAt, amount, unit: gift.assetCode,
    who, about: gift.senderName && gift.title, tone: 'completed', status: 'Received',
    details: {
      title: 'Gift received', presentation: gift.presentation, opened: true, receipt: gift,
      facts: [
        ['Amount', `${amount} ${gift.assetCode}`],
        ['From', who],
        ...(gift.senderName && gift.title ? [['Title', gift.title] as [string, string]] : []),
        ['Paid', formatDateTime(gift.confirmedAt)],
        ['Transaction hash', gift.txHash],
      ],
    },
  };
}

/** A gift by email is titled with its recipient's address. This list shows no address; the gift's own page does. */
const withoutAddress = (title: string) => title.replace(/[^\s<>(),;:"']+@[^\s<>(),;:"']+/g, 'an email address');

/** The older envelope records (GET /api/activity). */
function envelopeRow(item: ActivityItem): Row {
  return {
    key: item.id, type: item.type, side: item.type === 'received' ? 'received' : item.type === 'sent' || item.type === 'created' ? 'sent' : null,
    date: item.date, amount: item.amount, unit: item.currency,
    ...(item.fundingAsset && item.fundingAmount ? { amountNote: `via ${item.fundingAmount} ${item.fundingAsset}` } : {}),
    who: item.type === 'received' ? item.from : item.to, tone: item.status, status: capital(item.status),
    details: {
      title: 'Gift details', presentation: readPresentation(item), opened: item.status === 'completed',
      facts: [['Amount', `${item.amount} ${item.currency}`], ['Type', capital(item.type)], ['Status', capital(item.status)], ['Date', new Date(item.date).toLocaleString()], ['ID', item.id]],
    },
  };
}

export function ActivityView() {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>(FILTERS[0]);
  const [open, setOpen] = useState<Details | null>(null);
  // Same SEP-10 wallet session as Studio Projects (signs in once the wallet is connected).
  const { hasSession: isAuthenticated, bootstrapping } = useStudioAuthBootstrap();
  const envelopes = useActivity();
  const list = useProjectList({ onOpen: true });
  const received = useReceivedGifts();

  // What could not be read is said, and is never shown as an empty list.
  const failed = [
    ...(list.problem ? [{ side: 'sent', what: 'The gifts you sent could not be read.', why: list.problem, again: list.refetch }] : []),
    ...(received.error && !received.isFetching
      ? [{ side: 'received', what: 'The gifts you received could not be read.', why: errorText(received.error), again: received.refetch }]
      : []),
    ...(envelopes.isError ? [{ side: 'all', what: 'Older gifts could not be read.', why: errorText(envelopes.error), again: envelopes.refetch }] : []),
  ];
  const rows = [
    ...(list.projects ?? []).filter((p) => p.ownerWallet === storedSessionWallet()).flatMap((p) => sentRow(p) ?? []),
    ...(received.data ?? []).map(receivedRow),
    ...(envelopes.data?.items ?? []).map(envelopeRow),
  ]
    .filter(({ side }) => filter.id === 'all' || side === filter.id)
    .sort((a, b) => b.date.localeCompare(a.date));
  // An old list says nothing about now: while it is read again the page may show what it holds, but not that it is empty.
  const loading =
    envelopes.isLoading || (!list.projects && !list.problem) || (!received.data && !received.error) ||
    (!rows.length && (list.reading || received.isFetching));
  const missing = failed.some(({ side }) => filter.id === 'all' || side === 'all' || side === filter.id);

  return (
    <div className="nv-activity">
      <div className="st-dashboard nv-directory">
        <header className="st-banner">
          <div className="nv-banner-art" aria-hidden="true">
            <img alt="" src="/gifts/activity-banner.webp" fetchPriority="high" />
          </div>
          <div className="st-banner-body">
            <h1>Activity</h1>
            <p>The gifts this wallet has sent and received</p>

            <div className="st-row st-banner-actions" role="group" aria-label="Activity filters">
              {FILTERS.map((one) => (
                <button
                  key={one.id}
                  type="button"
                  aria-pressed={filter.id === one.id}
                  onClick={() => setFilter(one)}
                  className={clsx('st-btn', filter.id === one.id && 'st-primary')}
                >
                  {one.Icon && <one.Icon size={17} aria-hidden="true" />}
                  {one.label}
                </button>
              ))}
            </div>
          </div>
        </header>

        {!isAuthenticated && (
          <div className="st-panel st-empty">
            <p>{bootstrapping ? 'Signing in with your wallet…' : 'Please connect your wallet to view your activity'}</p>
          </div>
        )}

        {isAuthenticated && loading && (
          <div className="st-panel st-empty">
            <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-[var(--nv-action)]"></div>
            <p className="mt-4">Loading activity...</p>
          </div>
        )}

        {isAuthenticated && !loading && (
          <>
            {failed.map(({ what, why, again }) => (
              <div key={what} role="alert" className="st-panel st-empty">
                <p className="st-form-error mb-2 font-semibold">{what}</p>
                <p className="text-sm">{why}</p>
                <button type="button" onClick={() => void again()} className="st-btn mt-4">
                  Try again
                </button>
              </div>
            ))}

            {!rows.length && !missing && (
              <div className="st-panel st-empty">
                <p className="font-semibold text-[var(--nv-text)]">No activity found</p>
                <p className="text-sm mt-2">{filter.empty}</p>
                <Link to="/create" className="st-btn st-primary mt-4">
                  Create a gift
                </Link>
              </div>
            )}

            {rows.length > 0 && (
              <div className="st-panel st-list">
                <table className="st-table nv-activity-table">
                  <thead>
                    <tr>
                      <th>Type</th>
                      <th>Amount</th>
                      <th>From/To</th>
                      <th>Status</th>
                      <th>Date</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.key}>
                        <td>
                          <strong className="st-row">
                            <span aria-hidden="true">{MARKS[row.type] ?? '•'}</span>
                            <span>{capital(row.type)}</span>
                          </strong>
                        </td>
                        <td>
                          <div>
                            <strong>{row.amount}</strong> {row.unit}
                          </div>
                          {row.amountNote && <small>{row.amountNote}</small>}
                        </td>
                        {/* A sent gift is shown by its title, which says who it is for. */}
                        <td data-label={row.type === 'received' ? 'From' : row.project ? undefined : 'To'}>
                          {row.who}
                          {row.about && <small>{row.about}</small>}
                        </td>
                        <td>
                          <span className="st-status" data-status={row.tone}>
                            {row.status}
                          </span>
                        </td>
                        <td>{row.date && new Date(row.date).toLocaleDateString(undefined, { dateStyle: 'medium' })}</td>
                        <td>
                          {row.project ? (
                            <Link to={`/studio/projects/${row.project}`} aria-label={`Open ${row.who}`} className="st-inline-action">
                              Open
                            </Link>
                          ) : (
                            <button
                              type="button"
                              aria-label={row.type === 'received' ? `View the gift from ${row.who}` : `View the gift for ${row.who}`}
                              onClick={() => setOpen(row.details!)}
                              className="st-inline-action"
                            >
                              View
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {filter.id !== 'sent' && received.data?.length === RECEIVED_NEWEST && (
              <p className="st-note">Of the gifts you received, the {RECEIVED_NEWEST} newest are listed.</p>
            )}
          </>
        )}
      </div>

      {open && <DetailsDialog {...open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function DetailsDialog({ title, presentation, opened, facts, receipt, onClose }: Details & { onClose: () => void }) {
  const network = useNetworkName();
  return (
    <Modal title={title} onClose={onClose} wide>
      <div className="grid gap-6 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] sm:items-center">
        <div className="mx-auto max-w-[260px] sm:max-w-none" aria-hidden="true">
          <StaticGift assetVersion={presentation.assetVersion} wrap={presentation.wrap} skin={presentation.skin} inside={presentation.inside} opened={opened} />
        </div>
        <dl className="grid gap-3">
          {facts.map(([name, value]) => (
            <div key={name}>
              <dt className="text-xs text-[var(--nv-muted)]">{name}</dt>
              <dd className={clsx('break-words', (name === 'Transaction hash' || name === 'ID') && 'font-mono text-sm break-all')}>{value}</dd>
            </div>
          ))}
          {receipt?.explorerUrl ? (
            <a href={receipt.explorerUrl} target="_blank" rel="noreferrer" className="st-inline-action underline">
              View on Stellar Expert
            </a>
          ) : (
            receipt && network.kind === 'simulated' && <p className="text-xs text-[var(--nv-muted)]">Recorded on the local simulation, so there is no public explorer page for it.</p>
          )}
        </dl>
      </div>
    </Modal>
  );
}
