/**
 * The door scanner's state: pairing, the per-tab gate session, revalidation,
 * and one admission attempt at a time. Every attempt id is saved in this tab
 * before its request; an attempt without a reply is only ever recovered
 * (POST /gate/recover), never re-sent, and blocks scanning until it is settled
 * or handed to the lead.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  clearPending,
  doorStore,
  gateStatus,
  isAccessEnded,
  isUncertain,
  loadPending,
  newAttemptId,
  pairGate,
  recoverAttempt,
  savePending,
  scanTicket,
  type GateDecision,
  type GateGuest,
  type GateInfo,
  type PendingAttempt,
  type ScanTarget,
} from '@/api/ticketGate';
import { errorText } from '@/api/http';
import { ApiError } from '@/lib/api/errors';
import { looksLikeEntryCode, NOT_A_TICKET, viewForDecision, type DoorView } from './doorOutcome';

export type DoorPhase =
  | { k: 'pairing' }
  | { k: 'pairFailed'; message: string; canRetry: boolean }
  | { k: 'noAccess' }
  | { k: 'loading' }
  | { k: 'ended'; message: string }
  | { k: 'ready' };

type Method = PendingAttempt['method'];

export type DoorActivity =
  | { k: 'idle' }
  | { k: 'checking'; method: Method }
  | { k: 'confirmManual'; guest: GateGuest }
  | { k: 'identity'; name: string; challenge: string; attemptId: string; target: ScanTarget; method: Method }
  | { k: 'result'; view: DoorView; at: number; id: number }
  | { k: 'unresolved'; attemptId: string; savedAt: number; method: Method; recovering: boolean; ended: boolean };

const IDLE: DoorActivity = { k: 'idle' };
/** Keep a result readable after the guest lowers their QR for an ID check.
 * A different QR always supersedes this grace period. */
const EMPTY_FRAME_GRACE_MS = 700;
/** ...and never longer than this. */
const MAX_ADMIT_MS = 2000;
/** Other results hide their name after this long without a tap. */
const RESULT_TIMEOUT_MS = 60_000;
/** A code unseen for this long has left the frame. */
const FRAME_GONE_MS = 450;
const STATUS_EVERY_MS = 5_000;
const RETRY_EVERY_MS = 3_000;
const STALE_AFTER_MS = 12_000;
const MAX_LIVE_REPLY_MS = 3_000;
const RETURN_PATH = /^\/studio\/events\/([^/?#]+)\/live$/;

const CHANGED_TICKET: DoorView = {
  tone: 'hold',
  title: 'HOLD · ticket changed',
  action: 'Do not admit. Scan the current ticket separately.',
};
const CHANGED_AFTER_ENTRY: DoorView = {
  tone: 'hold',
  title: 'Entry already recorded',
  action: 'The previous ticket has an entry. Ask the lead to verify it. Scan the current ticket separately.',
};
const ENDED_MESSAGE = 'Door access for this phone has ended. Ask the organizer for a new setup code.';
const EXPIRED_MESSAGE = 'This shift’s door access has expired. Ask the organizer for a new setup code.';
const SETUP_USED_MESSAGE =
  'This setup link has already been used, has expired or was revoked. Ask the organizer for a new one.';

// ---------------------------------------------------------------------------
// Share in-flight requests and wait for a staff tap after retryable errors.
// An explicitly reopened link must never replay an old gate or a rejection.
// ---------------------------------------------------------------------------

type PairOutcome = { ok: true; info: GateInfo } | { ok: false; error: unknown };
const pairings = new Map<string, Promise<PairOutcome>>();

// A rate limit does not invalidate the link. Only a staff tap may retry pairing.
function canRetryPair(error: unknown): boolean {
  return isUncertain(error) || (error instanceof ApiError && error.status === 429);
}

function pairOnce(setup: string): Promise<PairOutcome> {
  let pending = pairings.get(setup);
  if (!pending) {
    pending = pairGate(setup).then(
      ({ session, info }): PairOutcome => {
        pairings.delete(setup);
        // A newer link opened meanwhile wins; this grant is then left for the organizer to revoke.
        if (doorStore.get('setup') === setup) {
          doorStore.set('session', session);
          doorStore.remove('setup');
        }
        return { ok: true, info };
      },
      (error: unknown): PairOutcome => {
        if (canRetryPair(error)) return { ok: false, error };
        pairings.delete(setup);
        if (doorStore.get('setup') === setup) {
          // A rejected replacement must not silently restore the old gate on
          // reload. Retain any unresolved attempt separately for the lead.
          doorStore.remove('session');
          doorStore.remove('setup');
        }
        return { ok: false, error };
      },
    );
    pairings.set(setup, pending);
  }
  return pending;
}

/** Moves a /door#<setup> fragment into this tab's storage and out of the address bar and history. */
export function absorbDoorLink(): void {
  const { hash, pathname, search } = window.location;
  const setup = hash.replace(/^#/, '').trim();
  if (!setup) return;
  doorStore.set('setup', setup);
  window.history.replaceState(window.history.state, '', pathname + search);
}

function initialPhase(): DoorPhase {
  absorbDoorLink();
  if (doorStore.get('setup')) return { k: 'pairing' };
  if (doorStore.get('session')) return { k: 'loading' };
  return { k: 'noAccess' };
}

function unresolvedFrom(p: PendingAttempt, recovering: boolean, ended = false): DoorActivity {
  return { k: 'unresolved', attemptId: p.attemptId, savedAt: p.savedAt, method: p.method, recovering, ended };
}

function initialActivity(): DoorActivity {
  const pending = loadPending();
  return pending ? unresolvedFrom(pending, true) : IDLE;
}

const isVisible = () => document.visibilityState !== 'hidden';

/** Closes an open attempt that will not be confirmed, so a late confirmation cannot succeed. */
function abandonAttempt(attemptId: string): void {
  const pending = loadPending();
  if (pending?.attemptId === attemptId) void recoverAttempt(pending.session, attemptId).catch(() => undefined);
  clearPending(attemptId);
}

export function useDoorController() {
  const [phase, setPhase] = useState<DoorPhase>(initialPhase);
  const [gate, setGate] = useState<GateInfo | null>(null);
  const [activity, setActivityState] = useState<DoorActivity>(initialActivity);
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  const [reachable, setReachable] = useState(true);
  const [paused, setPaused] = useState(() => doorStore.get('paused') === 'yes');
  const [lastOk, setLastOk] = useState<number | null>(null);
  const [visible, setVisible] = useState(isVisible);
  const [now, setNow] = useState(() => Date.now());
  const [returnPath, setReturnPath] = useState<string | null>(null);

  // Every interruption ends the right to present a pending result as a live admission.
  const generation = useRef(0);
  const statusRequest = useRef(0);
  const actRef = useRef(activity);
  const gateRef = useRef<GateInfo | null>(null);
  const offsetRef = useRef(0);
  const lockRef = useRef<{ code: string; seen: number } | null>(null);
  // A different QR permanently ends a pending scan's right to show green,
  // even when the first QR comes back before its network reply.
  const pendingCode = useRef<string | null>(null);
  const recoveringRef = useRef(false);
  const seqRef = useRef(0);
  const canScanRef = useRef(false);

  const setActivity = useCallback((next: DoorActivity) => {
    if (next.k !== 'checking') pendingCode.current = null;
    actRef.current = next;
    setActivityState(next);
  }, []);

  const showResult = useCallback(
    (view: DoorView) => {
      seqRef.current += 1;
      setActivity({ k: 'result', view, at: Date.now(), id: seqRef.current });
    },
    [setActivity],
  );

  const pause = useCallback(() => {
    generation.current++;
    statusRequest.current++;
    canScanRef.current = false;
    const current = actRef.current;
    if (current.k === 'identity') abandonAttempt(current.attemptId);
    if (current.k === 'result' || current.k === 'confirmManual' || current.k === 'identity') setActivity(IDLE);
    if (current.k === 'checking') {
      const pending = loadPending();
      if (pending) setActivity(unresolvedFrom(pending, false));
    }
  }, [setActivity]);

  const pauseForOutage = useCallback(() => {
    pause();
    setReachable(false);
    doorStore.set('paused', 'yes');
    setPaused(true);
  }, [pause]);

  const endAccess = useCallback(
    (message: string) => {
      const pending = loadPending();
      pause();
      if (pending) {
        clearPending(pending.attemptId);
        message += ' Do not admit. Ask the lead to check reference ' +
          pending.attemptId.replace(/-/g, '').slice(0, 8).toUpperCase() + '.';
      }
      doorStore.remove('session');
      gateRef.current = null;
      setGate(null);
      lockRef.current = null;
      setActivity(IDLE);
      setPhase({ k: 'ended', message });
    },
    [pause, setActivity],
  );

  const applyInfo = useCallback((info: GateInfo) => {
    offsetRef.current = (Date.parse(info.serverTime) || Date.now()) - Date.now();
    if (!info.open && gateRef.current?.open) pause();
    gateRef.current = info;
    setGate(info);
    setLastOk(Date.now());
    setReachable(true);
    setPhase({ k: 'ready' });
    // The organizer's shortcut back to Event Mode, only for the event this phone was paired to.
    const back = doorStore.get('return');
    const match = back ? RETURN_PATH.exec(back) : null;
    if (back && match && decodeURIComponent(match[1]) === info.eventId) {
      setReturnPath(back);
    } else {
      if (back) doorStore.remove('return');
      setReturnPath(null);
    }
  }, [pause]);

  const refresh = useCallback(async () => {
    // Focus and reconnect must not reopen a previous gate over a newer setup.
    if (phase.k === 'pairing' || phase.k === 'pairFailed') return;
    const session = doorStore.get('session');
    if (!session || !isVisible() || !navigator.onLine) return;
    const request = ++statusRequest.current;
    try {
      const info = await gateStatus(session);
      if (request === statusRequest.current && doorStore.get('session') === session) {
        applyInfo(info);
        return info.open;
      }
    } catch (error) {
      if (doorStore.get('session') !== session) return;
      if (isAccessEnded(error)) endAccess(ENDED_MESSAGE);
      else if (request === statusRequest.current) pauseForOutage();
    }
  }, [phase.k, applyInfo, endAccess, pauseForOutage]);

  // Connectivity alone never reopens the lane. Staff clear the frame and
  // explicitly resume after the lead has reconciled the server totals.
  const resume = useCallback(async () => {
    if (actRef.current.k !== 'idle' || loadPending()) return;
    const epoch = generation.current;
    if (await refresh() && epoch === generation.current && isVisible() && navigator.onLine) {
      doorStore.remove('paused');
      setPaused(false);
    }
  }, [refresh]);

  /** Settles a saved attempt whose reply never arrived. Safe to call at any time. */
  const recover = useCallback(async () => {
    const pending = loadPending();
    const current = actRef.current;
    if (!pending || recoveringRef.current || current.k === 'checking' || !isVisible() ||
        !navigator.onLine || !gateRef.current) return;
    if (pending.session !== doorStore.get('session')) {
      setActivity(unresolvedFrom(pending, false, true));
      return;
    }
    const epoch = generation.current;
    // An identity prompt on screen is waiting for staff, not lost.
    if (current.k === 'identity' && current.attemptId === pending.attemptId) return;
    recoveringRef.current = true;
    setActivity(unresolvedFrom(pending, true));
    try {
      const decision = await recoverAttempt(pending.session, pending.attemptId);
      if (doorStore.get('session') !== pending.session || loadPending()?.attemptId !== pending.attemptId) return;
      if (epoch !== generation.current || !isVisible() || !navigator.onLine || !decision) throw new Error('reply unavailable');
      clearPending(pending.attemptId);
      const tz = gateRef.current?.timeZone ?? 'UTC';
      // Never green: a recovered admission shows as already recorded.
      showResult(viewForDecision(decision.outcome === 'CONFIRM_IDENTITY' ? { outcome: 'NO_ENTRY' } : decision, tz, false));
    } catch (error) {
      if (doorStore.get('session') !== pending.session || loadPending()?.attemptId !== pending.attemptId) return;
      if (isAccessEnded(error)) endAccess(ENDED_MESSAGE);
      else setActivity(unresolvedFrom(pending, false));
    } finally {
      recoveringRef.current = false;
    }
  }, [endAccess, setActivity, showResult]);

  const submit = useCallback(
    async (target: ScanTarget, method: Method, attemptId: string, challenge?: string) => {
      const session = doorStore.get('session');
      if (!session) {
        endAccess(ENDED_MESSAGE);
        return;
      }
      if (!canScanRef.current || !isVisible() || !navigator.onLine) return;
      const started = performance.now();
      const epoch = generation.current;
      const pending: PendingAttempt = { attemptId, session, method, savedAt: Date.now() };
      savePending(pending);
      pendingCode.current = 'code' in target ? target.code : null;
      setActivity({ k: 'checking', method });
      let decision: GateDecision | null;
      try {
        decision = await scanTicket(session, attemptId, target, challenge);
      } catch (error) {
        if (epoch !== generation.current || doorStore.get('session') !== session) return;
        if (isAccessEnded(error)) {
          clearPending(attemptId);
          endAccess(ENDED_MESSAGE);
        } else if (isUncertain(error)) {
          setActivity(unresolvedFrom(pending, false));
          void recover();
        } else {
          clearPending(attemptId);
          showResult({ tone: 'stop', title: 'Not checked', action: `${errorText(error)} Nothing was recorded.` });
        }
        return;
      }
      if (epoch !== generation.current || doorStore.get('session') !== session ||
          loadPending()?.attemptId !== attemptId) return;
      if (!decision || !gateRef.current?.open || !isVisible() || !navigator.onLine ||
          performance.now() - started > MAX_LIVE_REPLY_MS ||
          Date.now() + offsetRef.current >= Date.parse(gateRef.current.expiresAt)) {
        setActivity(unresolvedFrom(pending, false));
        void recover();
        return;
      }
      if ('code' in target && pendingCode.current !== target.code) {
        // One attempt at a time. Settle the existing request without
        // presenting its name, pulse or approval over another guest.
        if (decision.outcome === 'CONFIRM_IDENTITY') abandonAttempt(attemptId);
        else clearPending(attemptId);
        const recorded = ['ADMITTED', 'RECORDED', 'DUPLICATE'].includes(decision.outcome);
        showResult(recorded ? CHANGED_AFTER_ENTRY : CHANGED_TICKET);
        return;
      }
      if (decision.outcome === 'CONFIRM_IDENTITY') {
        if (decision.challenge && decision.name && isVisible()) {
          // The attempt stays saved: the confirmation reuses its id.
          setActivity({ k: 'identity', name: decision.name, challenge: decision.challenge, attemptId, target, method });
        } else {
          abandonAttempt(attemptId);
          showResult({ tone: 'hold', title: 'Not admitted', action: 'No entry was recorded. Scan the ticket again.' });
        }
        return;
      }
      clearPending(attemptId);
      const view = viewForDecision(decision, gateRef.current?.timeZone ?? 'UTC', isVisible());
      showResult(view);
      if (view.tone === 'admit' && typeof navigator.vibrate === 'function') navigator.vibrate(80);
    },
    [endAccess, recover, setActivity, showResult],
  );

  // ---- camera frames -------------------------------------------------------

  const trackChanges = useCallback(() => {
    const current = actRef.current;
    return current.k === 'checking' || current.k === 'identity' ||
      (current.k === 'result' && current.view.tone === 'admit');
  }, []);

  const onCode = useCallback(
    (code: string | null) => {
      const at = Date.now();
      const lock = lockRef.current;
      if (code && lock?.code === code) {
        lock.seen = at;
        return;
      }
      const current = actRef.current;
      const approving = current.k === 'result' && current.view.tone === 'admit';
      if (!code) {
        if (lock && at - lock.seen > FRAME_GONE_MS) lockRef.current = null;
        if (approving && !lockRef.current && at - current.at >= EMPTY_FRAME_GRACE_MS) setActivity(IDLE);
        return;
      }
      if (current.k === 'checking') {
        if (code !== pendingCode.current) pendingCode.current = null;
        return;
      }
      if (current.k === 'identity' && 'code' in current.target && current.target.code !== code) {
        abandonAttempt(current.attemptId);
        flushSync(() => showResult(CHANGED_TICKET));
        return;
      }
      if (current.k !== 'idle' && !approving) return;
      const startScan = () => {
        if (!canScanRef.current || !isVisible() || !navigator.onLine) {
          setActivity(IDLE);
          return;
        }
        lockRef.current = { code, seen: at };
        if (!looksLikeEntryCode(code)) {
          showResult(NOT_A_TICKET);
          return;
        }
        void submit({ code }, 'QR', newAttemptId());
      };
      // Retire the previous approval in this frame, before React can defer
      // the checking state to a later paint. Never delay the new request.
      if (approving) flushSync(startScan);
      else startScan();
    },
    [setActivity, showResult, submit],
  );

  // ---- staff actions -------------------------------------------------------

  const startManual = useCallback(
    (guest: GateGuest) => {
      if (canScanRef.current && actRef.current.k === 'idle') setActivity({ k: 'confirmManual', guest });
    },
    [setActivity],
  );

  const confirmManual = useCallback(() => {
    const current = actRef.current;
    if (current.k !== 'confirmManual' || !canScanRef.current) return;
    void submit({ guestId: current.guest.guestId }, 'MANUAL', newAttemptId());
  }, [submit]);

  const confirmIdentity = useCallback(() => {
    const current = actRef.current;
    if (current.k !== 'identity' || !canScanRef.current) return;
    void submit(current.target, current.method, current.attemptId, current.challenge);
  }, [submit]);

  const declineIdentity = useCallback(
    (mismatch: boolean) => {
      const current = actRef.current;
      if (current.k !== 'identity' || !canScanRef.current) return;
      abandonAttempt(current.attemptId);
      showResult(
        mismatch
          ? { tone: 'hold', title: 'HOLD · name doesn’t match', action: 'Do not admit. No entry was recorded. Send the guest to the lead.' }
          : { tone: 'hold', title: 'Not admitted', action: 'Identity was not confirmed. No entry was recorded.' },
      );
    },
    [showResult],
  );

  const next = useCallback(() => {
    const k = actRef.current.k;
    if (k === 'result' || k === 'confirmManual') setActivity(IDLE);
  }, [setActivity]);

  /** Staff gave the unresolved attempt's reference to the lead; scanning may continue. */
  const handedToLead = useCallback(() => {
    const current = actRef.current;
    if (current.k !== 'unresolved' || current.recovering) return;
    clearPending(current.attemptId);
    setActivity(IDLE);
  }, [setActivity]);

  const retryPair = useCallback(() => {
    const setup = doorStore.get('setup');
    if (setup) pairings.delete(setup);
    setPhase(setup ? { k: 'pairing' } : doorStore.get('session') ? { k: 'loading' } : { k: 'noAccess' });
  }, []);

  const hideSensitive = useCallback(() => {
    pause();
    setReachable(false);
  }, [pause]);

  useEffect(() => () => {
    // Never vibrate or reveal a late response after navigation.
    generation.current++;
    statusRequest.current++;
  }, []);

  // ---- effects -------------------------------------------------------------

  // Pair once with the setup token from the link.
  useEffect(() => {
    if (phase.k !== 'pairing') return;
    const setup = doorStore.get('setup');
    if (!setup) {
      setPhase(doorStore.get('session') ? { k: 'loading' } : { k: 'noAccess' });
      return;
    }
    let live = true;
    void pairOnce(setup).then((result) => {
      if (!live) return;
      if (result.ok) applyInfo(result.info);
      else if (canRetryPair(result.error)) setPhase({ k: 'pairFailed', message: errorText(result.error), canRetry: true });
      else setPhase({ k: 'pairFailed', message: SETUP_USED_MESSAGE, canRetry: false });
    });
    return () => {
      live = false;
    };
  }, [phase.k, applyInfo]);

  // A stored session (reload) is checked before scanning starts.
  useEffect(() => {
    if (phase.k === 'loading') void refresh();
  }, [phase.k, refresh]);

  // A lost decision remains blocked. Without a usable gate there is no
  // recovery call in flight, so let staff pass its reference to the lead.
  useEffect(() => {
    if (phase.k !== 'pairFailed' && phase.k !== 'noAccess') return;
    const pending = loadPending();
    if (pending && actRef.current.k === 'unresolved') {
      setActivity(unresolvedFrom(pending, false, true));
    }
  }, [phase.k, setActivity]);

  // Check the saved grant before disclosing a recovered entry.
  useEffect(() => {
    if (phase.k === 'ready' && reachable && online && visible) void recover();
  }, [phase.k, reachable, online, visible, recover]);

  // Foreground, focus and connectivity changes revalidate access and settle lost attempts.
  useEffect(() => {
    const onVisibility = () => {
      const shown = isVisible();
      setVisible(shown);
      if (shown) {
        void refresh();
      } else {
        hideSensitive();
      }
    };
    const onFocus = () => void refresh();
    const onOnline = () => {
      setOnline(true);
      void refresh();
    };
    const onOffline = () => { pauseForOutage(); setOnline(false); };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', hideSensitive);
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', hideSensitive);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [hideSensitive, pauseForOutage, refresh]);

  // Periodic revalidation while shown: slower when healthy, faster while reconnecting.
  const active = phase.k === 'ready' || phase.k === 'loading';
  useEffect(() => {
    if (!visible || !active) return;
    const id = setInterval(() => void refresh(), reachable && online ? STATUS_EVERY_MS : RETRY_EVERY_MS);
    return () => clearInterval(id);
  }, [visible, active, reachable, online, refresh]);

  // Keep trying to settle an unresolved attempt while it is on screen.
  const waiting = activity.k === 'unresolved' && !activity.recovering && !activity.ended;
  useEffect(() => {
    if (!waiting || !visible || !online || !reachable) return;
    const id = setInterval(() => void recover(), RETRY_EVERY_MS);
    return () => clearInterval(id);
  }, [waiting, visible, online, reachable, recover]);

  // A clock for staleness and the shift's end (server time, not this phone's).
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    if (gate && now + offsetRef.current >= Date.parse(gate.expiresAt)) endAccess(EXPIRED_MESSAGE);
  }, [gate, now, endAccess]);

  // A green result: at most two seconds. Anything else hides its name after a minute.
  const resultId = activity.k === 'result' ? activity.id : 0;
  const resultTone = activity.k === 'result' ? activity.view.tone : null;
  useEffect(() => {
    if (!resultId) return;
    const id = setTimeout(
      () => {
        const current = actRef.current;
        if (current.k === 'result' && current.id === resultId) setActivity(IDLE);
      },
      resultTone === 'admit' ? MAX_ADMIT_MS : RESULT_TIMEOUT_MS,
    );
    return () => clearTimeout(id);
  }, [resultId, resultTone, setActivity]);

  const stale = lastOk !== null && now - lastOk > STALE_AFTER_MS;
  useEffect(() => {
    if (stale && visible) pauseForOutage();
  }, [stale, visible, pauseForOutage]);
  const canScan = !paused && !stale && phase.k === 'ready' && !!gate?.open && online && reachable && visible;
  useEffect(() => {
    canScanRef.current = canScan;
  }, [canScan]);

  return {
    phase,
    gate,
    activity,
    online,
    paused,
    resume,
    reachable,
    stale,
    visible,
    canScan,
    returnPath,
    onCode,
    trackChanges,
    startManual,
    confirmManual,
    confirmIdentity,
    declineIdentity,
    next,
    handedToLead,
    retryPair,
    refresh,
    recover,
  };
}
