import { useEffect, useRef, useState } from 'react';
import { focusManager, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { fetchFunding, fetchPayouts, fetchSavedSpots, type Funding, type Payout, type SavedSpot } from '@/api/funding.api';
import { fetchProject, type ProjectDetail } from '@/api/projects.api';
import { moneyPace, totalsMatchRows, type MoneyPace } from '@/components/studio/liveMoney';
import { isRateLimited, nextAttemptAt, steadyNow, type MoneyFailure, type MoneyFreshness } from '@/lib/moneyFreshness';
import { xlmToStroops } from '@/lib/stellarAmount';
import { missingOrForbidden, projectRefused } from '@/lib/projectGone';
import { sessionWallet } from '@/lib/sessionWallet';
import { openSharedReader, type SharedReader } from '@/lib/sharedReader';
import { mergeProject, mergeSpots, shareableProject, shareableSpots, type ShareableProject, type ShareableSpot } from '@/lib/shareableMoney';

/**
 * How often a live event's money is read while its page is visible. Each reading is two requests (see readCore),
 * so one window costs about 12 organizer reads a minute, busy or quiet.
 */
export const LIVE_POLL_MS = 10_000;
/** How often a page reads while it shows nothing moving but something that can still change elsewhere (moneyPace). */
export const SLOW_POLL_MS = 30_000;
/** Figures older than this while live are marked as possibly out of date: two missed readings and a margin. */
export const STALE_AFTER_MS = 2 * LIVE_POLL_MS + 5_000;
const pollMs = (pace: MoneyPace) => (pace === 'slow' ? SLOW_POLL_MS : LIVE_POLL_MS);
const staleAfterMs = (pace: MoneyPace) => 2 * pollMs(pace) + 5_000;

/** Every total of the funding view: a deposit, a claim, a saved spot, a payout or a refund moves at least one. */
const totalsKey = (f: Funding | null | undefined) =>
  f ? [f.fundedAtomic, f.paidAtomic, f.reservedAtomic, f.availableAtomic, f.excessAtomic, f.refundedAtomic, f.shortfallAtomic].join(':') : '';
/** A payout added, or one that moved on (queued, signed, confirmed, failed): a redemption or a refund shows here first. */
const payoutsKey = (list: Payout[] | undefined) => (list ?? []).map((p) => `${p.id}:${p.status}:${p.txHash ?? ''}`).join(',');
/** The saved-spot counts change whenever the list of saved spots does (a spot saved, claimed, released or expired). */
const spotsKey = (p: ProjectDetail | undefined) => JSON.stringify(p?.claimPassStats ?? null);

/** One reading of the counters and the payouts list (with the project when it was read). A part left out was not read. */
type CoreReading = { funding?: Funding | null; payouts?: Payout[]; project?: ProjectDetail; changed: boolean };

/** initial: the project was just read; poll: the timer; full: a host action or Refresh; spots: only the saved spots. */
type Mode = 'initial' | 'poll' | 'full' | 'spots';

type Inputs = { projectId: string; project: ProjectDetail | undefined; hasLedger: boolean; hasEvent: boolean };
/**
 * asOf: when this part itself was read; checked: when this feed last saw that it cannot have changed since. Times are
 * on the steady clock (moneyFreshness.ts), which never runs backwards.
 */
type Part = { asOf: number | null; failure: MoneyFailure | null; checked?: number | null; reconciling?: boolean; catchingUp?: boolean };
type State = { core: Part; spots: Part };
const EMPTY: State = { core: { asOf: null, failure: null }, spots: { asOf: null, failure: null, checked: null } };

/**
 * Readings are ordered by a counter, never by a clock: each reading (or write from elsewhere on the page) takes the
 * next number, and a window that hears a higher number from another window moves its counter past it, so a later
 * reading always wins wherever it was taken. Ties between windows go by window id.
 */
type Stamp = { n: number; w: string };
const later = (a: Stamp, b: Stamp | null | undefined) => !b || a.n > b.n || (a.n === b.n && a.w > b.w);
const isStamp = (s: unknown): s is Stamp => typeof (s as Stamp)?.n === 'number' && typeof (s as Stamp)?.w === 'string';

/** A part's state as another window can use it: ages instead of times, since each window has its own clock. */
type SharedPart = {
  stamp: Stamp;
  reconciling?: boolean;
  age: number | null;
  checkedAge: number | null;
  failure: { age: number; retryIn: number; rateLimited: boolean } | null;
};

/**
 * What one window of this browser sends the others after each reading or failed attempt, each part with the number
 * of the reading it came from: the funding, the payouts list, and the project and saved spots without ticket codes,
 * emails, names or recipient wallets (see shareableMoney.ts). Never the session token.
 */
type Shared = {
  core: SharedPart | null;
  spots: SharedPart | null;
  /** The reader's own last observations, so a window that takes over decides from them (never from the cache). */
  seen: { totals: string | null; payouts: string | null; spots: string | null };
  parts: Array<{ part: PartName; value: unknown; stamp: Stamp }>;
};
const PARTS = ['funding', 'payouts', 'saved-spots', 'project'] as const;
type PartName = (typeof PARTS)[number];
/** A window that has heard nothing this long after opening reads for itself. */
const FOLLOWER_WAIT_MS = 3_000;

/**
 * The money figures of one Studio project page. The funding counters and the payouts list (and the project,
 * whose tickets change when the money does) are read together and shown together, or not at all; the saved
 * spots follow them. A refused or failed read keeps the last good figures, records when they were read and when
 * the next attempt is due, and is never retried at once: a 429 waits for its Retry-After.
 */
function createMoneyFeed(queryClient: QueryClient, inputs: () => Inputs, onChange: (state: State) => void) {
  let state: State = EMPTY;
  let reader: SharedReader<Shared> | null = null;
  let followerWait: ReturnType<typeof setTimeout> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | null = null;
  let fullAfter = false;
  let coreFailures = 0;
  let spotsFailures = 0;
  let spotsDirty = true;
  /** What this feed itself last read (never what other code put in the cache): the totals and the payouts list. */
  let seenTotals: string | null = null;
  let seenPayouts: string | null = null;
  /** The saved-spot counts of a project read no later than the saved spots now shown (so never newer than the list). */
  let seenSpots: string | null = null;
  let dueWhileHidden = false;
  let stopped = false;
  /** Not the reader, but the reader has gone quiet: this window reads for itself until the reader is heard again. */
  let orphaned = false;
  /** Reads this window owes itself but put off while hidden (hidden windows never read): done when it is shown. */
  const owed = { spots: false, project: false };
  let watchdog: ReturnType<typeof setInterval> | undefined;
  /** The reading counter (see Stamp), the reading each shown part came from, and the readings behind the two states. */
  const me = Math.random().toString(36).slice(2);
  let counter = 0;
  const next = (): Stamp => ({ n: ++counter, w: me });
  const hear = (s: Stamp) => {
    if (s.n > counter) counter = s.n;
  };
  /** Ties between windows go by window id, except that this window's own writes and readings keep the place. */
  const wins = (a: Stamp, b: Stamp | null | undefined) => later(a, b) && !(b && a.n === b.n && b.w === me);
  const shown: Partial<Record<PartName, Stamp>> = {};
  let coreStamp: Stamp | null = null;
  let spotsStamp: Stamp | null = null;
  let writing = false;
  // Anything else on the page that writes one of these parts (Refresh's fresh funding, a project read on focus, an
  // invite) is newer than every reading started before it.
  const outside = queryClient.getQueryCache().subscribe((event) => {
    if (writing || stopped || event.type !== 'updated' || event.action.type !== 'success') return;
    const [part, id] = event.query.queryKey as [string, string];
    if (id === inputs().projectId && (PARTS as readonly string[]).includes(part)) {
      // Two steps ahead, so a reading another window started at the same moment cannot tie with this write.
      counter += 1;
      shown[part as PartName] = next();
    }
  });

  const set = (next: Partial<State>) => {
    state = { ...state, ...next };
    onChange(state);
  };
  const toShared = (part: Part, stamp: Stamp | null): SharedPart | null => {
    if (!stamp) return null;
    const now = steadyNow();
    return {
      stamp,
      reconciling: part.reconciling,
      age: part.asOf === null ? null : now - part.asOf,
      checkedAge: part.checked == null ? null : now - part.checked,
      failure: part.failure && { age: now - part.failure.at, retryIn: part.failure.retryAt - now, rateLimited: part.failure.rateLimited },
    };
  };
  const fromShared = (part: SharedPart): Part => {
    const now = steadyNow();
    return {
      reconciling: part.reconciling,
      asOf: part.age === null ? null : now - part.age,
      checked: part.checkedAge === null ? null : now - part.checkedAge,
      failure: part.failure && { at: now - part.failure.age, retryAt: now + part.failure.retryIn, rateLimited: part.failure.rateLimited },
    };
  };
  /** Sends this window's latest reading (or failed attempt) to the other windows of this browser. */
  const share = () => {
    if (!reader?.shared || stopped) return;
    const id = inputs().projectId;
    const parts: Shared['parts'] = [];
    for (const part of PARTS) {
      const value = queryClient.getQueryData([part, id]);
      const stamp = shown[part];
      if (value === undefined || !stamp) continue;
      const shareable = part === 'project' ? shareableProject(value as ProjectDetail) : part === 'saved-spots' ? shareableSpots(value as SavedSpot[]) : value;
      parts.push({ part, value: shareable, stamp });
    }
    reader.publish({
      core: toShared(state.core, coreStamp),
      spots: toShared(state.spots, spotsStamp),
      parts,
      seen: { totals: seenTotals, payouts: seenPayouts, spots: seenSpots },
    });
  };
  /** A reading from another window of this browser (same wallet, same project): later readings replace earlier ones. */
  const receive = (shared: Shared) => {
    if (stopped || sessionWallet() !== walletOf()) return;
    const id = inputs().projectId;
    let spotsApplied = true;
    for (const { part, value, stamp } of shared.parts ?? []) {
      if (!(PARTS as readonly string[]).includes(part) || !isStamp(stamp)) continue;
      hear(stamp);
      if (!wins(stamp, shown[part])) continue;
      if (part === 'project') {
        // Completed from this window's own copy, or read here when it has something this window has not seen.
        const merged = mergeProject(value as ShareableProject, queryClient.getQueryData<ProjectDetail>(['project', id]));
        if (merged) put(part, merged, stamp);
        else if (!focusManager.isFocused()) owed.project = true;
        else void queryClient.invalidateQueries({ queryKey: ['project', id], exact: true });
      } else if (part === 'saved-spots') {
        const merged = mergeSpots(value as ShareableSpot[], queryClient.getQueryData<SavedSpot[]>(['saved-spots', id]));
        if (merged) put(part, merged, stamp);
        else spotsApplied = false;
      } else {
        put(part, value, stamp);
      }
    }
    // A saved spot this window has never seen: read the list here (retrying as its note says if that fails) rather
    // than show another window's time on it.
    if (!spotsApplied) {
      spotsDirty = true;
      const waiting = state.spots.failure && state.spots.failure.retryAt > steadyNow();
      // A hidden window never reads: it reads the list when it is shown, and says meanwhile that it is catching up.
      if (!focusManager.isFocused()) owed.spots = true;
      else if (!waiting) void (inFlight ? inFlight.then(() => run('spots')) : run('spots'));
    }
    const update: Partial<State> = {};
    let readerHeard = false;
    if (shared.core && isStamp(shared.core.stamp) && wins(shared.core.stamp, coreStamp)) {
      hear(shared.core.stamp);
      const theirs = fromShared(shared.core);
      // Another window's failed attempt says nothing about figures this window read later itself (a reader that is
      // offline while this window is not): keep this window's own, newer state.
      const ownNewer = (state.core.asOf ?? -Infinity) > (theirs.asOf ?? -Infinity) + 1_000;
      if (!(theirs.failure && ownNewer)) {
        coreStamp = shared.core.stamp;
        // The figures shown are the later of the two readings (parts only ever move forward), so is their time.
        const latest = Math.max(theirs.asOf ?? -Infinity, state.core.asOf ?? -Infinity);
        update.core = { ...theirs, asOf: Number.isFinite(latest) ? latest : null };
        seenTotals = shared.seen?.totals ?? null;
        seenPayouts = shared.seen?.payouts ?? null;
        readerHeard = !theirs.failure;
      }
    }
    if (readerHeard && !reader?.leading) {
      // The reader is heard again: it reads, and retries, for this window.
      orphaned = false;
      schedule(null);
    }
    if (spotsApplied && shared.spots && isStamp(shared.spots.stamp) && wins(shared.spots.stamp, spotsStamp)) {
      hear(shared.spots.stamp);
      spotsStamp = shared.spots.stamp;
      update.spots = fromShared(shared.spots);
      spotsDirty = !!shared.spots.failure;
      seenSpots = shared.seen?.spots ?? null;
    }
    if (update.core || update.spots) set(update);
  };
  let walletOf = () => null as string | null;
  const failureOf = (error: unknown, count: number): MoneyFailure => {
    const at = steadyNow();
    return { at, rateLimited: isRateLimited(error), retryAt: nextAttemptAt(error, count, at) };
  };
  const cachedFunding = () => queryClient.getQueryData<Funding>(['funding', inputs().projectId]) ?? inputs().project?.funding ?? null;
  const pace = () => moneyPace(inputs().project?.status, cachedFunding(), queryClient.getQueryData<Payout[]>(['payouts', inputs().projectId]));
  /** The page shows something that can still change: it keeps reading (every 10 s or every 30 s). */
  const live = () => pace() !== 'final';
  /** The counters and payouts list are due for a reading (a timer set for the saved spots alone reads only those). */
  const coreDue = () =>
    !!state.core.failure || state.core.asOf === null || (live() && steadyNow() - state.core.asOf >= pollMs(pace()) - 100);

  /** Shows a part from reading `stamp`, unless what is shown came from a later reading or a later write. */
  const put = (part: PartName, value: unknown, stamp: Stamp) => {
    if (!wins(stamp, shown[part])) return;
    writing = true;
    try {
      queryClient.setQueryData([part, inputs().projectId], value);
    } finally {
      writing = false;
    }
    shown[part] = stamp;
  };

  // A send can commit between the two funding reads, or between the project's recipient
  // and balance queries. A Standard project with only drafts cannot have any holds.
  const splitHolds = (reading: CoreReading) => {
    const project = reading.project ?? inputs().project;
    const funding = reading.funding;
    if (!funding || project?.kind !== 'STANDARD') return false;
    if (project.funding && project.funding.reservedAtomic !== funding.reservedAtomic) return true;
    const held = BigInt(funding.reservedAtomic);
    if (held > 0n && project.recipients.every(r => r.status === 'draft')) return true;
    // Expiry can also fall between the two queries. Pending payouts may increase the
    // reserved total, but it must at least cover every gift still awaiting collection.
    const waiting = project.recipients.reduce((sum, r) => r.status === 'issued' ? sum + xlmToStroops(r.amount) : sum, 0n);
    return held < waiting;
  };
  const agrees = (reading: CoreReading) => !splitHolds(reading) && (!reading.funding || totalsMatchRows(reading.funding, reading.payouts));

  /** Whether a reading shows anything this feed has not seen before. */
  const moved = (f: Funding | null | undefined, payouts: Payout[]) => totalsKey(f) !== seenTotals || payoutsKey(payouts) !== seenPayouts;

  /**
   * Reads the counters and the payouts list, and the project; throws if any part fails. Every reading includes the
   * payouts list, so the list is never shown with the time of a reading that did not include it, and a payout that
   * fails in any flow (a ticket, a redeemed saved spot, a claimed gift, a refund) appears with Try again. A timer
   * reading asks for the project (which carries the same funding figures, the event's status, its tickets and its
   * saved-spot counts) and the payouts list, together: an event ended or a refund asked from another device shows
   * at the next reading. Opening the page and host actions also read the funding from its own route.
   */
  const readCore = async (mode: Mode): Promise<CoreReading> => {
    const { projectId: id, hasLedger } = inputs();
    // That the project is gone is no failed reading: the page is told at once. Only these two routes can tell; the
    // payouts route answers "forbidden" for a project that was deleted as well.
    const told = <T,>(reading: Promise<T>) =>
      reading.catch((error) => {
        if (!stopped && missingOrForbidden(error)) projectRefused(queryClient, id, error);
        throw error;
      });
    const readProject = () => told(fetchProject(id));
    const funding = () => (hasLedger ? told(fetchFunding(id)) : Promise.resolve(undefined));
    if (mode === 'full') {
      const [f, payouts, project] = await Promise.all([funding(), fetchPayouts(id), readProject()]);
      return { funding: f, payouts, project, changed: true };
    }
    if (mode === 'initial') {
      const [f, payouts] = await Promise.all([funding(), fetchPayouts(id)]);
      return { funding: f, payouts, changed: true };
    }
    const [project, payouts] = await Promise.all([readProject(), fetchPayouts(id)]);
    const f = hasLedger ? project.funding : undefined;
    return { funding: f, payouts, project, changed: moved(f, payouts) };
  };

  /** Reads the saved spots; `counts` are the saved-spot counts of a project read before this (or null when unknown). */
  const readSpots = async (counts: string | null) => {
    const stamp = next();
    const started = steadyNow();
    try {
      put('saved-spots', await fetchSavedSpots(inputs().projectId), stamp);
      spotsFailures = 0;
      spotsDirty = false;
      seenSpots = counts;
      spotsStamp = stamp;
      set({ spots: { asOf: started, failure: null, checked: started } });
    } catch (error) {
      spotsFailures += 1;
      spotsDirty = true;
      spotsStamp = stamp;
      set({ spots: { ...state.spots, failure: failureOf(error, spotsFailures) } });
    }
  };

  /** When to read again: the next live reading, a failed spots read's retry, and never before a 429's Retry-After. */
  const nextAt = (): number | null => {
    const spotsFailure = inputs().hasEvent && spotsDirty ? state.spots.failure : null;
    const current = pace();
    // The next reading of the counters is due a full interval after the last one, however often the saved spots
    // were retried in between.
    const now = steadyNow();
    let at = current === 'final' ? null : Math.max(now, (state.core.failure ? now : (state.core.asOf ?? now)) + pollMs(current));
    if (spotsFailure) at = at === null ? spotsFailure.retryAt : spotsFailure.rateLimited ? Math.max(at, spotsFailure.retryAt) : Math.min(at, spotsFailure.retryAt);
    return at;
  };

  /** `own`: a retry this window promised (its own failed read, or the reader gone quiet), even though it is not the reader. */
  const schedule = (at: number | null, own = false) => {
    clearTimeout(timer);
    timer = undefined;
    if (at === null || stopped) return;
    timer = setTimeout(() => {
      timer = undefined;
      // Hidden tabs never read; the reading is due again as soon as the tab is visible.
      if (!focusManager.isFocused() || (!reader?.leading && !own)) dueWhileHidden = true;
      else void run(coreDue() ? 'poll' : 'spots');
    }, Math.max(0, at - steadyNow()));
  };

  const run = (mode: Mode): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (inFlight) {
      if (mode === 'full') fullAfter = true;
      return inFlight;
    }
    schedule(null);
    dueWhileHidden = false;
    inFlight = (async () => {
      // Yield first, so inFlight holds this promise before the body runs: a run with nothing to read finishes without
      // awaiting anything, and would otherwise clear inFlight before this assignment and leave it set for good.
      await null;
      let due: number | null = null;
      let failedHere = false;
      try {
        let counts = seenSpots;
        if (mode !== 'spots') {
          const stamp = next();
          const started = steadyNow();
          // Opening the page: the project the page has just read, before the saved spots are read below.
          const opened = mode === 'initial' ? spotsKey(inputs().project) : null;
          let reading = await readCore(mode);
          if (stopped) return;
          // The funding figures and the payouts list are two requests: a payment confirmed between them makes Paid and
          // the confirmed rows disagree, a refund asked for between them makes Refunds requested and the refunds in the
          // list. Read both again before showing them; if they still disagree (or disagreed at the last reading too),
          // show them with a note that they are being reconciled.
          let reconciling = false;
          if (!agrees(reading)) {
            if (!state.core.reconciling) {
              // Read the project with its own funding and payouts once, as in a normal live reading.
              // Repeating only the initial funding read could never update a draft recipient.
              reading = await readCore(splitHolds(reading) ? 'poll' : mode);
              if (stopped) return;
            }
            reconciling = !agrees(reading);
          }
          counts = reading.project !== undefined ? spotsKey(reading.project) : (opened ?? seenSpots);
          // Decided from what this feed itself read: the saved spots are read again after opening, a host action, a
          // failed read of them, or when the saved-spot counts of a project this feed read differ from those it saw.
          if (mode !== 'poll' || counts !== seenSpots) spotsDirty = true;
          if (reading.funding !== undefined) put('funding', reading.funding, stamp);
          if (reading.payouts !== undefined) put('payouts', reading.payouts, stamp);
          seenTotals = totalsKey(reading.funding);
          seenPayouts = payoutsKey(reading.payouts);
          if (reading.project !== undefined) put('project', reading.project, stamp);
          coreFailures = 0;
          coreStamp = stamp;
          set({ core: { asOf: started, failure: null, ...(reconciling ? { reconciling: true } : {}) } });
          // Every saved-spot change moves a total or the payouts list (saving or releasing one moves reserved and
          // available, expiry moves them at the expiry time, redeeming adds a payout), and then the project's
          // saved-spot counts are compared above. So when nothing called for a new read, the list shown is still
          // the list as of its own reading: say when that was checked, never re-date the list itself.
          if (!spotsDirty && state.spots.asOf !== null && !state.spots.failure) {
            spotsStamp = stamp;
            set({ spots: { ...state.spots, checked: started } });
          }
        }
        if (inputs().hasEvent && spotsDirty) await readSpots(counts);
        if (stopped) return;
        failedHere = inputs().hasEvent && spotsDirty && !!state.spots.failure;
        due = nextAt();
      } catch (error) {
        if (stopped) return;
        coreFailures += 1;
        const failure = failureOf(error, coreFailures);
        coreStamp = next();
        set({ core: { ...state.core, failure } });
        due = failure.retryAt;
        failedHere = true;
      } finally {
        inFlight = null;
      }
      // A window that is not the reader shares what it read, never its own failed attempt: the reader's figures may
      // well be current, and only this window's copy is behind.
      if (reader?.leading || !failedHere) share();
      if (fullAfter) {
        fullAfter = false;
        return run('full');
      }
      // Only the window that reads for this browser keeps reading by itself; host actions run anywhere. A window that
      // is not the reader still keeps the promise of its own note: it retries its own failed read when it said it
      // would, and reads for itself while the reader is quiet.
      if (reader?.leading) schedule(due);
      else if (failedHere || orphaned) schedule(due, true);
      else schedule(null);
    })();
    return inFlight;
  };

  /**
   * This window now reads for the browser (it opened first, became visible, or the reading window closed): read
   * at once if nothing was read yet or a reading is due, but never before a refused read's wait.
   */
  const resume = () => {
    if (stopped || inFlight) return;
    if (state.core.asOf === null && !state.core.failure) {
      void run('initial');
      return;
    }
    const waitUntil = Math.max(state.core.failure?.retryAt ?? 0, state.spots.failure?.rateLimited ? state.spots.failure.retryAt : 0);
    const now = steadyNow();
    const overdue = dueWhileHidden || state.core.failure || (live() && state.core.asOf !== null && now - state.core.asOf >= pollMs(pace()));
    if (waitUntil > now) schedule(waitUntil);
    else if (overdue) void run('poll');
    else {
      const at = nextAt();
      schedule(at === null ? null : Math.min(at, (state.core.asOf ?? now) + pollMs(pace())));
    }
  };

  return {
    start: (wallet: string | null) => {
      walletOf = () => wallet;
      const scope = { wallet: wallet ?? '', projectId: inputs().projectId };
      // Without a wallet to scope by, this window reads for itself.
      reader = openSharedReader<Shared>(scope, {
        onMessage: receive,
        onLeadChange: (leading) => (leading ? resume() : schedule(null)),
        onPeerJoined: share,
      }, wallet ? undefined : { locks: null, channel: null });
      reader.setCandidate(focusManager.isFocused());
      // A window that does not read for the browser waits for the reader's next result, then reads for itself.
      if (!reader.leading) {
        followerWait = setTimeout(() => {
          if (!stopped && state.core.asOf === null && !state.core.failure && focusManager.isFocused()) void run('initial');
        }, FOLLOWER_WAIT_MS);
      }
      // If the reader goes quiet (nothing heard well after its last reading, or after the retry time it gave), this
      // window reads for itself, so "NovaGift is reading them again" stays true.
      watchdog = setInterval(() => {
        if (stopped || inFlight || reader?.leading || orphaned || !focusManager.isFocused() || !live()) return;
        if (state.core.asOf === null && !state.core.failure) return;
        // Heard: the reader's last good reading, or the wait a refusal asked of every window (the limit is shared). A
        // reader that only reports failures (it is offline) is not heard: this window reads for itself.
        const lastHeard = Math.max(state.core.asOf ?? 0, state.core.failure?.rateLimited ? state.core.failure.retryAt : 0);
        if (steadyNow() - lastHeard <= staleAfterMs(pace())) return;
        orphaned = true;
        void run('poll');
      }, LIVE_POLL_MS / 2);
    },
    refresh: () => run('full'),
    visible: (focused: boolean) => {
      reader?.setCandidate(focused);
      if (!focused || stopped) return;
      // Shown again: read what was put off while hidden, and say so until it has been read.
      if (owed.project) {
        owed.project = false;
        void queryClient.invalidateQueries({ queryKey: ['project', inputs().projectId], exact: true });
      }
      if (owed.spots) {
        owed.spots = false;
        set({ spots: { ...state.spots, catchingUp: true } });
        void (inFlight ? inFlight.then(() => run('spots')) : run('spots'));
      }
    },
    stop: () => {
      stopped = true;
      clearTimeout(followerWait);
      clearInterval(watchdog);
      schedule(null);
      outside();
      reader?.close();
    },
  };
}

export interface MoneyFeed {
  /** The counters and the payouts list. */
  freshness: MoneyFreshness;
  /** The saved spots. */
  spotsFreshness: MoneyFreshness;
  /** Reads every money figure (and the project) now: after a host action, or Refresh. */
  refresh: () => Promise<void>;
}

/** The feeds of the project pages on screen. An answer can arrive for an earlier visit: the page shown now reads for it. */
const onScreen = new WeakMap<QueryClient, Map<string, ReturnType<typeof createMoneyFeed>>>();

/** The money figures of a Studio project page, read and shown as one reading (see createMoneyFeed). */
export function useMoneyFeed(inputs: Inputs): MoneyFeed {
  const queryClient = useQueryClient();
  const latest = useRef(inputs);
  latest.current = inputs;
  const [state, setState] = useState<State>(EMPTY);
  const ready = !!inputs.project;
  const { projectId, project } = inputs;

  useEffect(() => {
    if (!ready) return;
    setState(EMPTY);
    const current = createMoneyFeed(queryClient, () => latest.current, setState);
    const feeds = onScreen.get(queryClient) ?? new Map();
    onScreen.set(queryClient, feeds.set(projectId, current));
    current.start(sessionWallet());
    const unsubscribe = focusManager.subscribe((focused) => current.visible(focused));
    return () => {
      unsubscribe();
      current.stop();
      if (feeds.get(projectId) === current) feeds.delete(projectId);
    };
  }, [queryClient, projectId, ready]);

  const pace = moneyPace(
    project?.status,
    queryClient.getQueryData<Funding>(['funding', projectId]) ?? project?.funding,
    queryClient.getQueryData<Payout[]>(['payouts', projectId]),
  );
  // A page that keeps reading (live or slow) marks figures older than two missed readings; final figures never age.
  const timing = { live: pace !== 'final', final: pace === 'final', staleAfterMs: staleAfterMs(pace) };
  return {
    freshness: { ...state.core, ...timing },
    // The saved spots can only be watched while the counters are read: a failed reading of those leaves them unwatched.
    spotsFreshness: { ...state.spots, failure: state.spots.failure ?? state.core.failure, ...timing },
    // With no page of the project on screen, its next visit reads the project first instead of reusing what was read before.
    refresh: () => onScreen.get(queryClient)?.get(projectId)?.refresh() ?? queryClient.invalidateQueries({ queryKey: ['project', projectId], exact: true }),
  };
}
