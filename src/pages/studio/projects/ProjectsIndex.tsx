import { useState, useEffect } from 'react';
import { useQuery, type Query } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowUpRight, ChevronDown, Folder, FolderOpen, MailOpen, QrCode, RefreshCw, Search, Users, Wallet } from 'lucide-react';
import { ticketEventsEnabled } from '@/api/tickets';
import { fetchProjects, type ProjectRow } from '@/api/projects.api';
import { NewProjectModal } from '@/components/projects/NewProjectModal';
import { CircleProgressBar, FeaturedIcon } from '@/components/untitled-ui/StudioControls';
import '@/components/untitled-ui/fields.css';
import '@/components/studio/dashboard.css';
import './astra-projects.css';
import { useStudioAuthBootstrap } from '@/hooks/useStudioAuthBootstrap';
import { isWalletAuthError } from '@/lib/wallet/walletAuthCodes';
import { ConnectWalletPanel } from '@/components/studio/ConnectWalletPanel';
import { demoPresetFromUrl, demoShortcutEnabled, volunteerNightPreset, type WizardPreset } from '@/lib/demoPreset';
import { useWalletStore } from '@/stores/useWalletStore';
import { ApiError } from '@/lib/api/errors';
import { shouldRetryProjectsQuery } from '@/lib/api/retryPolicy';
import { deviceTimeZone, toLocalDateTime } from '@/lib/eventTime';
import { DEFAULT_LIMIT_WAIT_MS, isRateLimited } from '@/lib/moneyFreshness';
import { summarizeProgress } from '@/components/studio/progressSummary';
import { unfinishedDraft } from '@/lib/projectDraft';
import { stroopsToXlm } from '@/lib/stellarAmount';
import { withStop } from '@/lib/formatTime';
import { CLOSED_WINDOWS } from '@/lib/projectProgress';
import type { ShownStatus } from '@/lib/shownStatus';

const statusPill = (s: ShownStatus) => {
  const label = s[0] + s.slice(1).toLowerCase();
  return (
    <span className="st-status" data-status={s.toLowerCase()} title={label}>
      {label}
    </span>
  );
};

const shownStatus = (p: ProjectRow) => p.shown ?? p.status;

const kindLabel = (k: ProjectRow['kind']) => (k === 'QR_EVENT' ? 'QR Event' : 'Standard');

/** The day the project starts, in the host's own time zone, as on its page. */
const localDate = ({ startsAt, issueAt }: ProjectRow['schedule']) =>
  startsAt ? toLocalDateTime(new Date(startsAt), deviceTimeZone()).date : issueAt;

/** A whole number or up to seven decimals, as Stellar amounts are written. */
const plain = (n: number) => Number(n.toFixed(7)).toLocaleString(undefined, { maximumFractionDigits: 7 });

const STATUSES: ShownStatus[] = ['DRAFT', 'FUNDED', 'ACTIVE', 'CLOSED', 'ENDED'];

/** When a refused list may be read again: the server's Retry-After, or the usual wait when it named none. */
const readAgainAt = (error: unknown, refusedAt: number) => (error as ApiError).retryAt ?? refusedAt + DEFAULT_LIMIT_WAIT_MS;

/** The banner over every state of the page; the action sits in it once there are projects. */
function Banner({ children }: { children?: React.ReactNode }) {
  return (
    <header className="st-banner">
      <div className="nv-banner-art" aria-hidden="true">
        <img alt="" src="/gifts/studio-banner.webp" fetchPriority="high" />
      </div>
      <div className="st-banner-body">
        <h1>Projects</h1>
        <p>Manage and track your gift projects</p>
        {children && <div className="st-row st-banner-actions">{children}</div>}
      </div>
    </header>
  );
}

/**
 * How long ago the list was read, worked out again every second: it said "0s ago" until the page had another reason to
 * render. These words render by themselves; the rows are left alone.
 */
function UpdatedAgo({ readAt }: { readAt: number }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 1_000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((Date.now() - readAt) / 1000));
  const text = seconds < 60 ? `Updated ${seconds}s ago` : seconds < 3600 ? `Updated ${Math.floor(seconds / 60)}m ago` : `Updated at ${new Date(readAt).toLocaleTimeString()}`;
  return <span className="st-note">{text}</span>;
}

export default function ProjectsIndex() {
  const nav = useNavigate();
  const [searchParams] = useSearchParams();
  const demoEnabled = demoShortcutEnabled();
  // The wizard, if open; the demo URL (?demo=volunteer-night) opens it prefilled once signed in.
  const [wizard, setWizard] = useState<{ preset: WizardPreset | null } | null>(() => {
    const preset = demoEnabled ? demoPresetFromUrl(searchParams) : null;
    return preset ? { preset } : null;
  });
  const openWizard = (preset: WizardPreset | null = null) => setWizard({ preset });
  // Guests collect while this page is open, so its list is read again once a minute until the box is unticked.
  const [autoRefresh, setAutoRefresh] = useState(true);
  // What is typed or chosen above the list narrows the rows already loaded; nothing is asked of the server.
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<ShownStatus | ''>('');

  const walletConnected = useWalletStore((s) => s.connected);
  const { bootstrapping, hasSession, authError, retry: retryAuth } = useStudioAuthBootstrap();

  // A list refused for too many reads (429) is not read by the clock, nor on coming back to this tab: see below.
  const readsItself = ({ state }: Pick<Query, 'state'>) => autoRefresh && !isRateLimited(state.error);
  const { data, dataUpdatedAt, isLoading, isError, error, errorUpdatedAt, refetch, isFetching, isFetchedAfterMount } = useQuery({
    queryKey: ['studio', 'projects', 'list', 'page'],
    queryFn: fetchProjects,
    enabled: hasSession && !bootstrapping,
    // The sidebar reads this list on every page, so an earlier reading is nearly always at hand. Opening Projects reads
    // it again, however new that one is; what a refused list does is below.
    refetchOnMount: 'always',
    // The clock stands still while the tab is hidden; the list is read when the person looks at it again.
    refetchInterval: (query) => (readsItself(query) ? 60000 : false),
    refetchOnWindowFocus: readsItself,
    retry: (failureCount, err) => !isRateLimited(err) && shouldRetryProjectsQuery(err, failureCount),
  });

  // A refused list is read again by itself once, at the time the server named. Refused again, it waits for a press;
  // a press or a list that did load (another dataUpdatedAt) gives it its one reading back. Never beside a reading that
  // is still on its way, and never signed out.
  const [selfReadAfter, setSelfReadAfter] = useState(-1);
  const refusedUntil = isRateLimited(error) ? readAgainAt(error, errorUpdatedAt) : null;
  const loadsItself = selfReadAfter !== dataUpdatedAt;
  const mayRead = hasSession && !bootstrapping && !isFetching;
  useEffect(() => {
    if (refusedUntil === null || !loadsItself || !mayRead) return;
    const timer = setTimeout(() => {
      setSelfReadAfter(dataUpdatedAt);
      void refetch({ cancelRefetch: false });
    }, Math.max(1_000, refusedUntil - Date.now()));
    return () => clearTimeout(timer);
  }, [refusedUntil, loadsItself, mayRead, dataUpdatedAt, refetch]);

  /** The first reading since the page was opened is on its way: what is shown meanwhile is from an earlier one. */
  const opening = isFetching && !isFetchedAfterMount;
  const lastUpdated = new Date(dataUpdatedAt);

  const handleManualRefresh = async () => {
    setSelfReadAfter(-1);
    await refetch();
  };

  const projects = data ?? [];
  // A reading that failed for a reason that may pass (no connection, too many reads) says nothing against the rows of the
  // one before it. They stay, with what is typed and chosen over them, and the reason stands over the list.
  const rowsStay = isError && projects.length > 0 && shouldRetryProjectsQuery(error, 0);

  /** Why the list could not be read, and what the person can do. */
  const readFailure = () => {
    const apiErr = error instanceof ApiError ? error : null;
    const status = apiErr?.status;
    if (status === 401 || status === 403) return { heading: 'Session expired', detail: 'Please reconnect your wallet to continue.' };
    if (status === 404) return { heading: 'Projects not available', detail: 'The projects endpoint could not be found. Please try again later.' };
    const heading = "Couldn't load projects";
    if (refusedUntil !== null) {
      const time = new Date(refusedUntil).toLocaleTimeString();
      return {
        heading,
        detail:
          'Too many requests came from your internet address in a short time. ' +
          (loadsItself ? withStop(`The list loads again by itself at ${time}`) : `Press Retry at ${time} or later.`),
      };
    }
    return {
      heading,
      detail: apiErr?.isNetworkError
        ? 'Unable to reach the server. Check your connection and try again.'
        : 'A temporary issue occurred. Please try again shortly.',
    };
  };

  // ---------- Render body based on state ----------
  let body: React.ReactNode;

  if (bootstrapping) {
    body = (
      <div className="st-panel st-empty" data-testid="auth-bootstrapping">
        <p>Authorizing wallet...</p>
        <p className="text-sm mt-1">Approve the sign-in in your wallet. It is not a payment.</p>
      </div>
    );
  } else if (authError && walletConnected && authError.code === 'BACKEND_UNREACHABLE') {
    body = (
      <div
        className="st-signin"
        data-testid="backend-unreachable"
      >
        <h3>
          Studio cannot reach its server right now
        </h3>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Your wallet is connected. Try again in a moment.
        </p>
        <button onClick={retryAuth} data-testid="retry-auth" className="st-btn st-primary justify-self-center">
          Retry
        </button>
      </div>
    );
  } else if (authError && (authError.code === 'WALLET_SESSION_STALE' || authError.code === 'AUTH_REQUIRED' || authError.code === 'VERIFY_FAILED')) {
    const isStale = authError.code === 'WALLET_SESSION_STALE';
    body = (
      <div
        className="st-signin"
        data-testid="auth-reauthorize"
      >
        <h3>
          {isStale ? 'Wallet session expired' : 'Session expired'}
        </h3>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          {isStale
            ? 'Your wallet session has gone stale. Please reconnect your wallet and try again.'
            : 'Please re-authorize your wallet to continue.'}
        </p>
        <button onClick={retryAuth} data-testid="reauthorize-btn" className="st-btn st-primary justify-self-center">
          Re-authorize
        </button>
      </div>
    );
  } else if (authError && !isWalletAuthError(authError)) {
    body = (
      <div
        className="mx-auto max-w-md p-6 rounded-2xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 text-center"
        data-testid="auth-error"
      >
        <h3 className="text-lg font-semibold text-red-800 dark:text-red-200 mb-2">
          Wallet authorization failed
        </h3>
        <p className="text-sm text-red-700 dark:text-red-300 mb-4">{authError.message}</p>
        <button onClick={retryAuth} className="st-btn st-primary">
          Retry
        </button>
      </div>
    );
  } else if (!hasSession) {
    body = (
      <div
        className="st-signin"
        data-testid="auth-required"
      >
        <h3>
          Wallet authentication required
        </h3>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Connect your wallet to access Studio projects.
        </p>
        <ConnectWalletPanel authError={authError} retry={retryAuth} />
      </div>
    );
  } else if (isLoading || (opening && !isError && !projects.length)) {
    body = <div className="st-panel st-empty">Loading projects...</div>;
  } else if (isError && !rowsStay) {
    const { heading, detail } = readFailure();
    body = (
      <div
        className="mx-auto max-w-md p-6 rounded-2xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 text-center"
        data-testid="projects-error"
      >
        <h3 className="text-lg font-semibold text-red-800 dark:text-red-200 mb-2">
          {heading}
        </h3>
        <p className="text-sm text-red-700 dark:text-red-300 mb-4" data-testid="projects-error-detail">
          {detail}
        </p>
        <button onClick={handleManualRefresh} className="st-btn st-primary" data-testid="projects-retry-btn">
          Retry
        </button>
      </div>
    );
  } else if (!projects.length) {
    body = (
      <div className="st-panel st-empty" data-testid="projects-empty">
        <p className="text-lg font-semibold text-[var(--nv-text)]">No projects yet</p>
        <p className="mt-1 mb-4">
          A project sends gifts to several people, or gives them out at an event. For one gift to one person, use{' '}
          <Link to="/create" className="underline">Create</Link>.
        </p>
        <button
          onClick={() => openWizard()}
          data-testid="wizard-open"
          className="st-btn st-primary"
        >
          <span>Create your first project</span>
        </button>
      </div>
    );
  } else {
    // Success with data
    const totals = projects.reduce(
      (acc, p) => {
        acc.opened += p.stats.opened;
        acc.pending += p.stats.pending;
        acc.expired += p.stats.expired;
        return acc;
      },
      { opened: 0, pending: 0, expired: 0 }
    );

    const overview = summarizeProgress(totals);
    // Figures over the list, each added up from the rows that were loaded.
    const funded = new Map<string, bigint>();
    let listed = 0;
    for (const p of projects) {
      listed += p.recipientsCount;
      funded.set(p.assetCode, (funded.get(p.assetCode) ?? 0n) + BigInt(p.fundedAtomic ?? 0));
    }
    const hasCodes = projects.some((p) => p.kind === 'QR_EVENT');
    const wanted = search.trim().toLowerCase();
    const rows = projects.filter((p) => (!statusFilter || shownStatus(p) === statusFilter) && p.name.toLowerCase().includes(wanted));

    const failure = rowsStay ? readFailure() : null;

    body = (
      <>
        {failure && (
          <div className="st-note-box st-caution st-between mb-4 text-sm" data-testid="projects-error">
            <p role="status">
              <strong>{failure.heading}.</strong> <span data-testid="projects-error-detail">{failure.detail}</span> The figures and rows below are from{' '}
              {withStop(lastUpdated.toLocaleTimeString())}
            </p>
            <button onClick={handleManualRefresh} className="st-btn" data-testid="projects-retry-btn">
              Retry
            </button>
          </div>
        )}
        <section className="st-metrics st-overview" aria-label="Project overview">
          <div className="st-metric">
            <div className="st-row">
              <FeaturedIcon icon={FolderOpen} />
              Total projects
            </div>
            <div className="st-value">{projects.length}</div>
            <span className="st-note">{projects.filter((p) => shownStatus(p) === 'ACTIVE').length} active</span>
          </div>
          <div className="st-metric">
            <div className="st-row">
              <FeaturedIcon icon={Wallet} />
              Total funded
            </div>
            <div className="st-value">
              {[...funded].map(([asset, sum]) => (
                <div key={asset}>
                  {plain(Number(stroopsToXlm(sum)))} <span className="st-unit">{asset}</span>
                </div>
              ))}
            </div>
            <span className="st-note">Deposits, less what you asked back</span>
          </div>
          <div className="st-metric">
            <div className="st-row">
              <FeaturedIcon icon={Users} />
              {hasCodes ? 'Recipients & codes' : 'Recipients'}
            </div>
            <div className="st-value">{listed}</div>
            <span className="st-note">{totals.pending} pending</span>
          </div>
          <div className="st-metric">
            <div className="st-row">
              <FeaturedIcon icon={MailOpen} />
              Gifts opened
            </div>
            <div className="st-value">{totals.opened}</div>
            <span className="st-note">{totals.expired} expired</span>
            <CircleProgressBar label="Open rate" value={overview.opened.pct} />
          </div>
        </section>

        <div className="st-row st-gift-status" role="group" aria-label="Gift Status Overview">
          <span className="st-note">
            {opening ? withStop(`Reading the list again. These figures are from ${lastUpdated.toLocaleTimeString()}`) : 'Gift status across all projects'}
          </span>
          <ul>
            {/* Counts across all projects, with each one's share of the total (they were counts shown as %). */}
            {(['opened', 'pending', 'expired'] as const).map((key) => (
              <li key={key} data-testid={`overview-${key}`} className="st-status" data-status={key}>
                <span>{key === 'opened' ? 'Opened' : key === 'pending' ? 'Pending' : 'Expired'}</span>
                <span>
                  {overview[key].pct}% ({overview[key].count})
                </span>
              </li>
            ))}
          </ul>
        </div>

        <section className="st-panel st-list" aria-label="Project list">
          <div className="st-between st-tools">
            <h2>
              All <em>projects</em> <span>{rows.length}</span>
            </h2>
            <div className="st-row st-filter">
              <label className="st-search">
                <Search size={16} aria-hidden="true" />
                <input
                  type="search"
                  aria-label="Filter projects by name"
                  placeholder="Filter by name"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
              <div className="u-field u-compact">
                <div className="u-control">
                  <select
                    aria-label="Filter projects by status"
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value as ShownStatus | '')}
                  >
                    <option value="">All statuses</option>
                    {STATUSES.map((status) => (
                      <option key={status} value={status}>
                        {status[0] + status.slice(1).toLowerCase()}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="u-chevron" size={16} aria-hidden="true" />
                </div>
              </div>
            </div>
          </div>
          <table className="st-table st-projects">
            <thead>
              <tr>
                <th>Project</th>
                <th>Recipients</th>
                <th>Budget</th>
                <th>Schedule</th>
                <th>Status</th>
                <th aria-hidden="true" />
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const KindIcon = p.kind === 'QR_EVENT' ? QrCode : Folder;
                const budget = p.assetCode === 'USDC' ? `$${p.budget.toLocaleString()}` : `${plain(p.budget)} ${p.assetCode}`;
                return (
                  <tr
                    key={p.id}
                    // The row opens its project like a link: Tab reaches it and Enter opens it (Space still scrolls the page).
                    // The app's focus ring is drawn inside the row: outside it, the list's panel cuts it off.
                    tabIndex={0}
                    aria-label={`Open project ${p.name}`}
                    style={{ outlineOffset: -3 }}
                    onClick={() => nav(`/studio/projects/${p.id}`)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') nav(`/studio/projects/${p.id}`);
                    }}
                  >
                    <td>
                      <div className="st-project-link">
                        <span className="st-project-icon" data-kind={p.kind} aria-hidden="true">
                          <KindIcon size={19} />
                        </span>
                        <div>
                          <strong title={p.name}>{p.name}</strong>
                          <small>{kindLabel(p.kind)}</small>
                          {p.allCollected && (
                            <small data-testid="project-all-collected" className="st-all-collected">
                              All gifts collected
                            </small>
                          )}
                          {p.kind === 'QR_EVENT' && shownStatus(p) === 'FUNDED' && (
                            <small data-testid="project-needs-activating">
                              {CLOSED_WINDOWS.has(p.windowState ?? '') ? 'Never activated, and past its end time' : 'Activate it to open claims'}
                            </small>
                          )}
                          {p.status === 'DRAFT' && unfinishedDraft(p.id) && (
                            <small data-testid="project-unfinished" className="st-form-error">
                              Setup not finished
                            </small>
                          )}
                        </div>
                      </div>
                    </td>
                    <td data-label="Recipients">
                      {p.kind === 'QR_EVENT'
                        ? `${p.recipientsCount} codes`
                        : `${p.recipientsCount} ${p.recipientsCount === 1 ? 'recipient' : 'recipients'}`}
                    </td>
                    <td data-label="Budget" title={budget}>
                      {budget}
                    </td>
                    <td data-label="Schedule">{localDate(p.schedule)}</td>
                    <td data-label="Status">{statusPill(shownStatus(p))}</td>
                    <td className="st-arrow" aria-hidden="true">
                      <ArrowUpRight size={18} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!rows.length && <p className="st-empty">No projects match these filters.</p>}
        </section>

        <div className="st-row st-refresh">
          <UpdatedAgo readAt={dataUpdatedAt} />
          <label>
            <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />
            Auto-refresh (60s)
          </label>
          <button onClick={handleManualRefresh} disabled={isFetching} className="st-btn">
            <RefreshCw size={15} className={isFetching ? 'animate-spin' : ''} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>
      </>
    );
  }

  // Render: the banner over every state (its action only once there are projects) + body + modal mounted while open
  const listShown = !(bootstrapping || !!authError || !hasSession || isLoading || (isError && !rowsStay) || !projects.length);

  return (
    <div className="st-dashboard st-projects-page">
      <Banner>
        {listShown && (
          <button onClick={() => openWizard()} data-testid="wizard-open" className="st-btn st-primary">
            <span>+ New Project</span>
          </button>
        )}
      </Banner>
      {demoEnabled && hasSession && !bootstrapping && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-purple-200 dark:border-purple-800 bg-purple-50 dark:bg-purple-900/20 p-4">
          <p className="text-sm text-purple-900 dark:text-purple-100">
            Demo: two gifts of 3 XLM, starting now and ending in 5 minutes. You review it, then fund and activate it.
          </p>
          <button
            type="button"
            data-testid="demo-shortcut"
            onClick={() => openWizard(volunteerNightPreset())}
            className="st-btn st-primary"
          >
            Start the Volunteer Night demo
          </button>
        </div>
      )}
      {ticketEventsEnabled() && hasSession && !bootstrapping && (
        <Link
          to="/studio/events"
          data-testid="ticket-events-entry"
          className="astra-event-link group mb-6 flex items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white px-5 py-4 transition-colors hover:border-[#1a2bd6]/40 dark:border-slate-700 dark:bg-slate-900/60 dark:hover:border-[#7f8cff]/40"
        >
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100">Event Mode</span>
            <span className="block text-sm text-slate-600 dark:text-slate-400">
              Manage invitations, tickets and live check-in.
            </span>
          </span>
          <span className="inline-flex min-h-11 shrink-0 items-center rounded-full bg-[#1a2bd6] px-4 text-sm font-semibold text-white group-hover:bg-[#1422b4]">
            Open
          </span>
        </Link>
      )}
      {body}
      {/* Mounted only while open, so its defaults (such as "now") are fresh each time. */}
      {wizard && hasSession && <NewProjectModal isOpen preset={wizard.preset} onClose={() => setWizard(null)} />}
    </div>
  );
}
