import { useState, useEffect } from 'react';
import { Link, useParams, useLocation } from 'react-router-dom';
import { clearSessionToken } from '@/lib/session';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { withHeldConversion } from '@/api/conversion.api';
import { fetchProject, type ProjectDetail, type QrEventType } from '@/api/projects.api';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useStudioAuthBootstrap } from '@/hooks/useStudioAuthBootstrap';
import { isWalletAuthError } from '@/lib/wallet/walletAuthCodes';
import { ConnectWalletPanel } from '@/components/studio/ConnectWalletPanel';
import { errorText } from '@/api/http';
import { fetchFunding, fetchPayouts, fetchSavedSpots, handoutTickets, type Funding, type HandedOutTicket } from '@/api/funding.api';
import { FundingPanel } from '@/components/studio/FundingPanel';
import { FundingCounters } from '@/components/studio/FundingCounters';
import { availableWords } from '@/lib/refundStatus';
import { ActivateEventButton } from '@/components/studio/ActivateEventButton';
import { EndEventButton } from '@/components/studio/EndEventButton';
import { RefundPanel } from '@/components/studio/RefundPanel';
import { SavedSpotsTable } from '@/components/studio/SavedSpotsTable';
import { StandardProject } from './StandardProject';
import { downloadCsv, ticketsCsv } from '@/lib/csvExport';
import { InviteForm } from '@/components/studio/InviteForm';
import { MoreTicketsDialog } from '@/components/studio/MoreTicketsDialog';
import { giftsFree, noGiftWords } from '@/lib/giftsFree';
import { withStop } from '@/lib/formatTime';
import { PayoutsList } from '@/components/studio/PayoutsList';
import { useAuraRefreshOnPayout } from '@/components/studio/useAuraRefreshOnPayout';
import { useBalanceSignal } from '@/components/studio/useBalanceSignal';
import { TicketListUnavailable, ticketUrl } from '@/lib/qrTicket';
import { useTicketLock } from '@/lib/ticketLock';
import ProgressGraph from '@/components/studio/ProgressGraph';
import { giftsPaidFor, STANDARD_TIMELINE_STEPS, standardTimelineIndex } from './timeline';
import { EventPoster } from '@/components/qr/EventPoster';
import { QrPackTable } from '@/components/qr/QrPackTable';
import { PageHeader } from '@/components/PageHeader';
import { NewProjectModal } from '@/components/projects/NewProjectModal';
import { UnfinishedDraftPanel } from '@/components/studio/UnfinishedDraftPanel';
import { budgetText, forgetUnfinishedDraft, unfinishedDraft, type ProjectDraft } from '@/lib/projectDraft';
import { formatLocalInstant, pastEndTime, pastLastClaim, windowSummary } from '@/lib/eventWindow';
import { projectDeleted } from '@/lib/projectLists';
import { forgetProject, missingOrForbidden } from '@/lib/projectGone';
import { shownStatus } from '@/lib/shownStatus';
import { isRateLimited, nextAttemptAt, steadyNow, wallTime } from '@/lib/moneyFreshness';
import { useMoneyFeed } from './useMoneyFeed';
import { UpdatedAgo } from '@/components/studio/MoneyFreshness';
import { RunAgainButton } from '@/components/studio/RunAgainButton';
import { RunAgainNotice } from '@/components/studio/RunAgainNotice';
import { useCarried, wizardSuggestion } from '@/lib/runAgain';
import '@/components/untitled-ui/fields.css';
import '@/components/studio/dashboard.css';
import './astra-projects.css';

/** The current time, ticking every `everyMs` (or frozen when null), so a page notices an end time passing. */
function useNow(everyMs: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (everyMs === null) return;
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

/** How the guests of an event get their gift, in the words of the New Project wizard. */
const EVENT_TYPE: Record<QrEventType, string> = { POOL: 'First come, first served', CHECKIN: 'Check-in', ASSIGNED: 'Assigned tickets' };

/** Where the project is, step by step. The step after the last one done is the next one. */
function Timeline({ label, steps, idx }: { label: string; steps: readonly string[]; idx: number }) {
  return (
    <section className="st-panel st-card st-timeline">
      <div className="st-label">{label}</div>
      <ol>
        {steps.map((s, i) => (
          <li key={s} data-done={i <= idx ? 'true' : undefined} aria-current={i === idx ? 'step' : undefined}>
            <i>{i <= idx ? '✓' : i + 1}</i>
            <span>{s}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * A project whose QR event was never set up because the wizard failed after
 * saving it. A QR_EVENT project without its event is always one; a bare
 * STANDARD draft only when this browser's wizard left it behind.
 */
function unfinishedDraftOf(p: ProjectDetail): ProjectDraft | null {
  if (p.status !== 'DRAFT' || p.qrEvent || p.funding) return null;
  const isDraft = p.kind === 'QR_EVENT' || (unfinishedDraft(p.id) !== null && p.recipients.length === 0);
  return isDraft ? { id: p.id, name: p.name, budget: budgetText(p.budget) } : null;
}

const isSessionExpired = (error: unknown) => (error as { code?: string } | null)?.code === 'AUTH_REQUIRED';
/** A refused read (HTTP 429) waits for the server's Retry-After before it is asked again, never at once. */
const waitAfterRefusal = (error: unknown) => Math.max(1_000, nextAttemptAt(error, 1) - steadyNow());

/**
 * One page for each project. The route stays when the host goes straight from one project to another (the sidebar, Back,
 * Run it again): without the key, what was open, typed or shown for the first would be on the second one's page.
 */
export default function ProjectDetails() {
  const { id = '' } = useParams();
  return <ProjectPage key={id} id={id} />;
}

function ProjectPage({ id }: { id: string }) {
  // An extra: the money feed below reads the project, its figures and its payouts by itself, without this box.
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshes, setRefreshes] = useState(0);
  // An unfinished draft: the wizard reopened on it, or the host chose to keep it as a Standard project.
  const [resuming, setResuming] = useState(false);
  const [keptAsStandard, setKeptAsStandard] = useState(false);

  // A deep link (e.g. from a bookmark) must sign the host in before anything loads.
  const { bootstrapping, hasSession, authError, retry: retryAuth } = useStudioAuthBootstrap();
  const { data, isLoading, isError, error, refetch, isFetching, failureReason } = useQuery({
    queryKey: ['project', id],
    queryFn: () => fetchProject(id),
    enabled: hasSession && !bootstrapping,
    refetchInterval: autoRefresh ? 30000 : false, // 30 seconds when auto-refresh is enabled
    // Another tab (or the event's end time) may have changed it: look again when this tab regains focus.
    refetchOnWindowFocus: true,
    retry: (failures, err) => (isRateLimited(err) ? failures < 3 : !missingOrForbidden(err) && !isSessionExpired(err) && failures < 2),
    retryDelay: (failures, err) => (isRateLimited(err) ? waitAfterRefusal(err) : Math.min(1000 * 2 ** failures, 30_000)),
  });

  // The ledger this copy runs on, by the server's own word; null until it has said, and then the page names none. Read once
  // the project is here, as the panels below read it.
  const { network } = useAppSettings(!!data);

  const isQrEvent = data?.kind === 'QR_EVENT';
  // A QR event's ledger is its event (an unfinished draft has none); a STANDARD project's exists once funding is prepared.
  const hasEvent = isQrEvent && !!data?.qrEvent;
  const hasLedger = hasEvent || !!data?.funding;
  const queryClient = useQueryClient();
  // The server's word that the project is gone (or not this wallet's) counts also when an earlier reading is at hand:
  // a payment made by what that one says would find no project. A reading that only failed keeps the page.
  const gone = isError ? missingOrForbidden(error) : null;
  useEffect(() => {
    if (gone) forgetProject(queryClient, id);
  }, [gone, id, queryClient]);
  // The money figures (funding, payouts, saved spots) are read together by the money feed and shown as one
  // reading; these queries only show what it last read. Hidden tabs never read.
  const feed = useMoneyFeed({ projectId: id, project: data, hasLedger, hasEvent });
  const fundingQuery = useQuery({ queryKey: ['funding', id], queryFn: () => fetchFunding(id), enabled: false });
  const payoutsQuery = useQuery({ queryKey: ['payouts', id], queryFn: () => fetchPayouts(id), enabled: false });
  const funding = fundingQuery.data ?? data?.funding ?? null;
  // An active event's window (open, closed for new claims) changes with the clock, not with any request.
  const now = useNow(data && data.status !== 'ENDED' ? 30_000 : null);
  // A confirmed gift earns the host Aura Points: refresh the header's count without waiting for its poll.
  useAuraRefreshOnPayout(payoutsQuery.data);
  // A conversion, a deposit or a refund that was confirmed changes what the owner's wallet holds: whoever shows that reads it again.
  const conversionSpent = useBalanceSignal(data?.ownerWallet, funding, payoutsQuery.data);
  // Who saved a spot (QR events): read with the money, since a saved spot moves money into "reserved".
  const savedSpotsQuery = useQuery({ queryKey: ['saved-spots', id], queryFn: () => fetchSavedSpots(id), enabled: false });

  // After creating an event the wizard lands here with #funding: show the funding step first.
  const { hash } = useLocation();
  const loaded = !!data;
  useEffect(() => {
    if (loaded && hash === '#funding') document.getElementById('funding')?.scrollIntoView?.({ block: 'start' });
  }, [loaded, hash]);

  // After a recorded deposit the answer's funding is shown at once: a failed refetch must never
  // leave a stale "amount due" (and an enabled Fund button) on screen. Then every figure is read again.
  // What was last read about a USDC conversion stays beside it: those answers say nothing about one.
  const refreshMoney = (fresh?: Funding) => {
    if (fresh) queryClient.setQueryData<Funding>(['funding', id], (held) => withHeldConversion(fresh, held ?? data?.funding));
    return feed.refresh();
  };

  // A manual refresh also restarts live updates if the fresh numbers show activity.
  const handleManualRefresh = async () => {
    setRefreshing(true);
    setRefreshes((n) => n + 1);
    try {
      await feed.refresh();
    } finally {
      setRefreshing(false);
    }
  };

  // "Generate More" opens a dialog; what it made is said above the tickets.
  const [addingTickets, setAddingTickets] = useState(false);
  const [ticketsAdded, setTicketsAdded] = useState(0);
  const [refundHintTarget, setRefundHintTarget] = useState<HTMLSpanElement | null>(null);

  // Exports and the invite form share one busy state: a ticket is never emailed while a file of it is being made.
  const ticketLock = useTicketLock();
  // A draft made by Run it again: what it starts from, stored with it on the server and used until its event is set up.
  const again = useCarried(data);

  // Every file asks the server first: it records the tickets as exported and answers with exactly those that
  // may go in the file. If it cannot answer, nothing is exported.
  const handOut = async (codeIds?: string[]): Promise<HandedOutTicket[]> => {
    const eventId = data?.qrEvent?.id;
    if (!eventId) throw new TicketListUnavailable();
    let handed: HandedOutTicket[];
    try {
      handed = await handoutTickets(eventId, codeIds);
    } catch {
      throw new TicketListUnavailable();
    }
    const at = new Map(handed.map((t) => [t.id, t.exportedAt]));
    queryClient.setQueryData<ProjectDetail>(['project', id], (old) =>
      old?.qrEvent
        ? { ...old, qrEvent: { ...old.qrEvent, codes: old.qrEvent.codes.map((c) => (at.has(c.id) ? { ...c, exportedAt: c.exportedAt ?? at.get(c.id) } : c)) } }
        : old,
    );
    return handed;
  };

  const handleExportCsv = async () => {
    if (!data?.qrEvent?.codes) return;
    const handed = await handOut();
    // Rows show every ticket as it is now; a code and URL only for the tickets just handed out.
    const fresh = await refetch();
    const codes = fresh.data?.qrEvent?.codes ?? data.qrEvent.codes;
    const csv = ticketsCsv(codes, payoutsQuery.data ?? [], ticketUrl, new Set(handed.map((t) => t.id)));
    downloadCsv(`${data.name.replace(/\s+/g, '-')}-tickets-${new Date().toISOString().slice(0, 10)}.csv`, csv);
  };

  // An emailed ticket leaves the shareable set at once, before the page's next read of the tickets.
  const markInvited = ({ codeId, email }: { codeId: string; email: string }) => {
    queryClient.setQueryData<ProjectDetail>(['project', id], (old) =>
      old?.qrEvent
        ? { ...old, qrEvent: { ...old.qrEvent, codes: old.qrEvent.codes.map((c) => (c.id === codeId ? { ...c, assignedContact: email } : c)) } }
        : old,
    );
    refetch();
  };

  if (bootstrapping) {
    return <div className="st-dashboard nv-project st-empty">Authorizing wallet… Approve the sign-in in your wallet. It is not a payment.</div>;
  }
  // Signed out, or the wallet declined or could not sign in: one clear way back in.
  if (!hasSession && (!authError || isWalletAuthError(authError))) {
    // What the project is, is known only when the sign-in ended while the page was open.
    const what = data?.kind === 'QR_EVENT' ? 'event' : data ? 'gift project' : 'project';
    return (
      <div className="st-dashboard nv-project">
        <div className="st-signin">
          <h3>Connect your wallet to manage this {what}</h3>
          <ConnectWalletPanel authError={authError} retry={retryAuth} />
        </div>
      </div>
    );
  }
  // A failed background refresh keeps showing the last good data.
  const loadFailed = isError && !data;
  if (gone) {
    return (
      <div className="st-dashboard nv-project">
        <div
          data-testid={gone === 'not_found' ? 'project-not-found' : 'project-forbidden'}
          className="st-panel st-card st-narrow space-y-3 text-center"
        >
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            {gone === 'not_found' ? 'Project not found' : 'You do not have access to this project'}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {gone === 'not_found'
              ? 'This project does not exist. The link may be wrong or out of date.'
              : 'It belongs to another wallet. Connect the wallet that created it to manage it.'}
          </p>
          <Link to="/studio/projects" className="st-btn st-primary inline-block">
            Back to Projects
          </Link>
        </div>
      </div>
    );
  }
  if (authError || loadFailed) {
    // Only a 401 means the session expired: sign in again rather than repeat the same request.
    const expired = !authError && isSessionExpired(error);
    return (
      <div className="st-dashboard nv-project">
        <div className="st-panel st-card st-narrow space-y-3 text-center">
          <p className="text-slate-700 dark:text-slate-300">{authError?.message ?? errorText(error)}</p>
          <button
            onClick={() => {
              if (expired) clearSessionToken();
              if (authError || expired) retryAuth();
              else refetch();
            }}
            className="st-btn st-primary"
          >
            {expired ? 'Sign in again' : 'Retry'}
          </button>
        </div>
      </div>
    );
  }
  if (isLoading || !data) {
    // A refused first read waits for the server's Retry-After (see retryDelay) instead of ending on an error.
    const waiting = isRateLimited(failureReason) ? new Date(wallTime(nextAttemptAt(failureReason, 1))).toLocaleTimeString() : null;
    return (
      <div className="st-dashboard nv-project st-empty" role="status">
        {waiting ? `NovaGift was asked to wait before loading this project (too many requests); it will try again at ${withStop(waiting)}` : 'Loading…'}
      </div>
    );
  }
  const p = data;

  const breadcrumbs = [
    { label: 'Studio', href: '/studio' },
    { label: 'Projects', href: '/studio/projects' },
    { label: p.name },
  ];

  const draft = keptAsStandard ? null : unfinishedDraftOf(p);
  if (draft) {
    return (
      <>
        <div className="st-dashboard nv-project" data-kind={p.kind}>
          <PageHeader
            title={p.name}
            description={`${p.kind === 'QR_EVENT' ? 'New draft' : 'Unfinished draft'} • ${p.assetCode} • budget ${draft.budget} ${p.assetCode}`}
            breadcrumbs={breadcrumbs}
            showBackButton={true}
            backTo="/studio/projects"
            backLabel="Back to Projects"
          />
          {again.carried && <RunAgainNotice carried={again.carried} kind={p.kind} assetCode={p.assetCode} onDiscard={again.forget} />}
          <UnfinishedDraftPanel
            projectId={p.id}
            kind={p.kind}
            startedFromEarlier={p.kind === 'QR_EVENT'}
            onFinish={() => setResuming(true)}
            onUseAsStandard={() => {
              forgetUnfinishedDraft(p.id);
              setKeptAsStandard(true);
            }}
            onFunded={() => {
              // Deleting found and recorded a deposit: reload the project, which now shows what was paid.
              forgetUnfinishedDraft(p.id);
              refreshMoney();
            }}
            onDeleted={() => projectDeleted(queryClient, p.id)}
          />
        </div>
        {/* Beside the page's frame, not in it: the wizard lies over the whole window. */}
        {resuming && <NewProjectModal isOpen resume={draft} suggested={wizardSuggestion(again.carried)} onClose={() => setResuming(false)} />}
      </>
    );
  }

  // Handle QR Event projects differently
  if (p.kind === 'QR_EVENT') {
    const steps = ['Draft', 'Funded', 'Active', 'Ended'];
    const idx = steps.findIndex((s) => s.toLowerCase() === p.status.toLowerCase());
    // One reading of the window for the header, the window card and the tickets: the host's End
    // and the end time both count, not the dates alone.
    const window = windowSummary(p.status, p.qrEvent, now, undefined, p.windowStatus);
    const headerState = p.status === 'ACTIVE' || p.status === 'ENDED' ? window.label.toUpperCase() : p.status;
    const claimsClosed = window.state === 'closed' || window.state === 'ended';
    const ended = p.status === 'ENDED';
    // By the times alone: a funded event that was never activated takes no claim after its end either.
    const over = pastLastClaim(p.qrEvent, now, p.windowStatus);
    const noNewGuests = ended || pastEndTime(p.qrEvent, now, p.windowStatus);
    const graceEnd = p.qrEvent && new Date(Date.parse(p.qrEvent.endAt) + (p.qrEvent.graceMinutes ?? 0) * 60_000).toISOString();
    const free = p.qrEvent ? giftsFree(p.status, p.qrEvent, funding) : null;
    const held = (p.claimPassStats?.issued ?? 0) > 0;

    return (
      <div className="st-dashboard nv-project" data-kind={p.kind}>
        <PageHeader
          title={p.name}
          description={`QR Event Project • ${p.assetCode} • ${headerState}`}
          status={p.status}
          breadcrumbs={breadcrumbs}
          showBackButton={true}
          backTo="/studio/projects"
          backLabel="Back to Projects"
          tools={
            <>
              <span className="st-updated">
                <UpdatedAgo freshness={feed.freshness} />
              </span>
              <label>
                <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />
                Keep checking the event&apos;s details (30s)
              </label>
              <button type="button" onClick={handleManualRefresh} disabled={refreshing || isFetching} className="st-btn">
                <RefreshCw size={15} aria-hidden="true" className={refreshing || isFetching ? 'animate-spin' : undefined} />
                Refresh
              </button>
            </>
          }
        >
          <a href="#payouts" className="st-btn">
            Payouts
          </a>
          <RunAgainButton projectId={p.id} className="st-btn" />
        </PageHeader>
        <Timeline label="Event Timeline" steps={steps} idx={idx} />
        <div className="st-facts" data-open={p.status === 'DRAFT' || p.status === 'FUNDED' ? 'false' : undefined}>
          <div className="st-panel st-card">
            <div className="st-label">BUDGET</div>
            <div data-testid="event-budget" className="st-figure mt-2">
              {p.budget.toLocaleString(undefined, { maximumFractionDigits: 7 })} {p.assetCode}
            </div>
            {p.qrEvent && (
              <div className="text-xs text-slate-500 mt-2">
                {p.qrEvent.poolSize.toLocaleString()} {p.qrEvent.poolSize === 1 ? 'gift' : 'gifts'} of {p.qrEvent.amount} {p.assetCode}
              </div>
            )}
          </div>

          <div className="st-panel st-card">
            <div className="st-label">EVENT SCHEDULE</div>
            <div className="mt-2 leading-6">
              <div>
                Starts: <span className="font-medium">{p.qrEvent ? formatLocalInstant(p.qrEvent.startAt) : p.schedule.issueAt}</span>
              </div>
              {p.qrEvent && (
                <>
                  <div>
                    Ends: <span className="font-medium">{formatLocalInstant(p.qrEvent.endAt)}</span>
                  </div>
                  <div className="text-xs text-slate-500 mt-2">Event Type: {EVENT_TYPE[p.qrEvent.eventType]}</div>
                </>
              )}
            </div>
          </div>

          <ProgressGraph stats={p.stats} totalRecipients={p.qrEvent?.poolSize || 0} notOpen={p.status === 'DRAFT' || p.status === 'FUNDED'} />
        </div>

        <div className="st-money">
          <div id="funding" className="space-y-4 scroll-mt-24">
            <div className="st-funding">
              <FundingPanel
                projectId={id}
                funding={funding}
                ownerWallet={p.ownerWallet}
                onRecorded={refreshMoney}
                // Once its times are over no claim can follow a payment; one already made is still looked for and recorded.
                closed={
                  ended ? 'This event has ended, so it takes no more funding.'
                  : over ? "The event's end time has passed, so paying is no longer offered here."
                  : null
                }
                // Option C: only a Studio QR event's own page may offer USDC on Stellar beside XLM.
                usdcOption
                onFundingRead={(fresh) => queryClient.setQueryData(['funding', id], fresh)}
                onConversionSpent={conversionSpent}
                refreshes={refreshes}
              />
            </div>
            <ActivateEventButton
              projectId={id}
              status={p.status}
              funding={funding}
              onActivated={refreshMoney}
              window={{ state: window.state, startAt: p.qrEvent?.startAt, endAt: p.qrEvent?.endAt, graceEnd: graceEnd ?? undefined }}
              over={over}
            />
            {p.status !== 'ENDED' && (
              <div className="st-panel st-card">
                <EndEventButton projectId={id} onEnded={refreshMoney} windowState={window.state === 'grace' ? 'open' : window.state} />
              </div>
            )}
          </div>
          <div className="space-y-4">
            <FundingCounters
              funding={funding}
              freshness={feed.freshness}
              available={availableWords(
                { kind: p.kind, status: p.status, funding, payouts: payoutsQuery.data },
                { pastEnd: claimsClosed || over },
              )}
              network={network}
            />
            <RefundPanel
              projectId={id}
              kind={p.kind}
              status={p.status}
              funding={funding}
              ownerWallet={p.ownerWallet}
              payouts={payoutsQuery.data}
              network={network}
              onRefunded={refreshMoney}
              hintTarget={refundHintTarget}
            />
          </div>
        </div>

        {/* Phase 1: Window Status and ClaimPass Stats */}
        <div className="st-split">
          {/* Window Status */}
          <div className="st-panel st-card">
            <div className="st-between mb-3">
              <div className="st-label">EVENT WINDOW</div>
              <span data-testid="event-window-badge" data-state={window.state} className="st-status">
                {window.label}
              </span>
            </div>
            <p data-testid="event-window-message" className="text-sm text-slate-600 dark:text-slate-400 mb-3">
              {window.message}
            </p>
            <div className="st-details">
              <div>
                <div className="text-slate-500">Grace Period</div>
                <div className="font-medium text-slate-900 dark:text-slate-100">
                  {p.qrEvent?.graceMinutes ?? 0} minutes
                </div>
              </div>
              <div>
                <div className="text-slate-500">Redemption Until</div>
                <div className="font-medium text-slate-900 dark:text-slate-100">
                  {p.qrEvent?.redemptionEndsAt
                    ? new Date(p.qrEvent.redemptionEndsAt).toLocaleDateString()
                    : 'N/A'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Saved spots can be collected</div>
                <div className="font-medium text-slate-900 dark:text-slate-100">
                  {p.qrEvent?.redemptionMode === 'DURING_EVENT_AND_AFTER'
                    ? 'During the event and after'
                    : 'After the event only'}
                </div>
              </div>
            </div>
          </div>

          {/* ClaimPass Stats (Save My Spot) */}
          <div className="st-panel st-card">
            <div className="st-label mb-3">SAVE MY SPOT (CLAIM PASSES)</div>
            {p.claimPassStats ? (
              <div className="st-counts">
                <div className="st-tile text-center">
                  <div className="st-figure">
                    {p.claimPassStats.total}
                  </div>
                  <div className="text-xs text-slate-500">Total</div>
                </div>
                <div className="st-tile text-center st-tone-info">
                  <div className="st-figure">
                    {p.claimPassStats.issued}
                  </div>
                  <div className="text-xs text-slate-500">Issued</div>
                </div>
                <div className="st-tile text-center st-tone-ok">
                  <div className="st-figure">
                    {p.claimPassStats.redeemed}
                  </div>
                  <div className="text-xs text-slate-500">Redeemed</div>
                </div>
                <div className="st-tile text-center st-tone-wait">
                  <div className="st-figure">
                    {p.claimPassStats.expired}
                  </div>
                  {/* A spot the organizer released is stored, and so counted, as one that ended: the table below calls it "Released". */}
                  <div className="text-xs text-slate-500">Expired or released</div>
                </div>
              </div>
            ) : (
              <div className="text-sm text-slate-500">No ClaimPass data available</div>
            )}
            {p.claimPassStats && p.claimPassStats.reservedAmount > 0 && (
              <div className="mt-3 text-sm text-slate-600 dark:text-slate-400">
                Reserved: {p.claimPassStats.reservedAmount} {p.assetCode} (pending redemption)
              </div>
            )}
          </div>
        </div>

        {/* QR Event specific content */}
        <div className="st-qr">
          <div>
            {p.qrEvent && (
              <div className="space-y-6">
                {ticketsAdded > 0 && (
                  <p role="status" data-testid="tickets-added" className="text-sm text-emerald-700 dark:text-emerald-300">
                    {ticketsAdded === 1 ? '1 new ticket was' : `${ticketsAdded.toLocaleString()} new tickets were`} added at the end of the list.
                  </p>
                )}
                <QrPackTable
                  codes={p.qrEvent.codes}
                  eventName={p.name}
                  payouts={payoutsQuery.data ?? []}
                  onGenerateMore={noNewGuests ? undefined : () => setAddingTickets(true)}
                  onExportCsv={handleExportCsv}
                  handOut={handOut}
                  lock={ticketLock}
                  claimsClosed={claimsClosed}
                />
                {noNewGuests ? (
                  <p data-testid="invites-closed" className="text-sm text-slate-600 dark:text-slate-400">
                    {ended ? 'This event has ended' : "The event's end time has passed"}, so no more tickets can be generated or emailed.
                    <span ref={setRefundHintTarget} className="block empty:hidden" aria-live="polite" />
                  </p>
                ) : (
                  <InviteForm eventId={p.qrEvent.id} codes={p.qrEvent.codes} onSent={markInvited} lock={ticketLock} onStale={async () => !(await refetch()).isError} noGift={free === 0 ? noGiftWords(held) : undefined} />
                )}
                <SavedSpotsTable
                  spots={savedSpotsQuery.data}
                  failed={!savedSpotsQuery.data && feed.spotsFreshness.failure !== null}
                  freshness={feed.spotsFreshness}
                  projectId={id}
                  // A release gives the held amount back: reload the funding figures and this list (and the rest).
                  onReleased={() => refreshMoney()}
                />
              </div>
            )}
          </div>
          <div>
            {p.qrEvent && (
              <EventPoster
                event={{ name: p.name, assetCode: p.assetCode, startAt: p.qrEvent.startAt, endAt: p.qrEvent.endAt, amount: p.qrEvent.amount }}
                closed={claimsClosed || over}
              />
            )}
          </div>
        </div>

        <div id="payouts" className="scroll-mt-24">
          <PayoutsList
            payouts={payoutsQuery.data}
            network={network}
            onRetried={refreshMoney}
            freshness={feed.freshness}
            none={
              !(claimsClosed || over) || held ? undefined
              : BigInt(funding?.fundedAtomic ?? '0') > 0n ? 'No payouts. If you request a refund, it will appear here.'
              : 'No payouts.'
            }
          />
        </div>

        {addingTickets && !noNewGuests && p.qrEvent && (
          <MoreTicketsDialog
            eventId={p.qrEvent.id}
            free={free}
            poolSize={p.qrEvent.poolSize}
            waiting={p.qrEvent.codes.filter((c) => c.status === 'ACTIVE').length}
            held={held}
            onAdded={(count) => {
              setTicketsAdded(count);
              setAddingTickets(false);
              void refetch();
            }}
            onClose={() => setAddingTickets(false)}
          />
        )}
      </div>
    );
  }

  // Standard project flow: recipients, then prepare, fund, send, watch and refund.
  const steps = STANDARD_TIMELINE_STEPS;
  const paidFor = giftsPaidFor(funding, p.recipients);
  const shown = shownStatus({ kind: p.kind, status: p.status, paidFor, stats: p.stats });
  const idx = standardTimelineIndex(shown, paidFor);
  const header = (
    <>
      <PageHeader
        title={p.name}
        description={`Standard Project • ${p.assetCode} • ${shown}`}
        status={shown}
        badge={
          p.allCollected && (
            <span data-testid="project-all-collected" className="st-status" data-status="opened">
              All gifts collected
            </span>
          )
        }
        breadcrumbs={breadcrumbs}
        showBackButton={true}
        backTo="/studio/projects"
        backLabel="Back to Projects"
        tools={
          <>
            <span className="st-updated">
              <UpdatedAgo freshness={feed.freshness} />
            </span>
            <button type="button" onClick={handleManualRefresh} disabled={refreshing || isFetching} className="st-btn">
              <RefreshCw size={15} aria-hidden="true" className={refreshing || isFetching ? 'animate-spin' : undefined} />
              Refresh
            </button>
          </>
        }
      >
        <a href="#payouts" className="st-btn">
          Payouts
        </a>
        {hasLedger && <RunAgainButton projectId={p.id} className="st-btn" />}
      </PageHeader>
      <Timeline label="Project Timeline" steps={steps} idx={idx} />
    </>
  );

  return <StandardProject project={p} funding={funding} payouts={payoutsQuery.data} header={header} onChanged={refreshMoney} freshness={feed.freshness} />;
}
