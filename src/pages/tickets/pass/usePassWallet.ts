import { useCallback, useEffect, useRef, useState } from 'react';
import { guestStore } from '@/api/tickets';
import { ApiError } from '@/lib/api/errors';
import { useServerClock } from './useServerClock';
import { retryDeadline } from './guestRefresh';
import { passPhase } from './passPhase';
import { walletRequest, type Collection } from './passModel';

const empty: Collection = { serverTime: '', terminal: null, passes: [], active: null, holder: null };
type Action = 'remember' | 'forget' | 'list';

export function usePassWallet() {
  const [collection, setCollection] = useState<Collection>(empty);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(!navigator.onLine);
  const [message, setMessage] = useState('');
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [stamp, setStamp] = useState('');
  const previous = useRef<Collection | undefined>(undefined);
  const selectedRef = useRef('');
  const blocked = useRef(false);
  const channel = useRef<BroadcastChannel | null>(null);
  const request = useRef<AbortController | undefined>(undefined);
  const actionRef = useRef<Action>('list');
  const timer = useRef<number | undefined>(undefined);
  const retry = useRef(0);
  const wakeRef = useRef<() => void>(undefined);
  const boundary = useCallback(() => wakeRef.current?.(), []);
  const index = collection.passes.findIndex(p => p.edition === selected);
  const pass = collection.passes[index];
  const { now, sample } = useServerClock(pass?.event, boundary);
  const read = useCallback(async function refresh(action: Action = 'list', wait = false) {
    if (blocked.current || actionRef.current !== 'list') return;
    window.clearTimeout(timer.current);
    const backoff = retry.current - performance.now();
    // Only reading waits. The server does not count a press on Remember or Forget, and a press must never be dropped in silence.
    if (backoff > 0 && action === 'list') {
      timer.current = window.setTimeout(() => void refresh(), backoff);
      return;
    }
    request.current?.abort();
    const ctrl = new AbortController();
    request.current = ctrl;
    actionRef.current = action;
    if (action !== 'list') setBusy(true);
    const started = performance.now();
    const requested = selectedRef.current || undefined;
    let next: (() => void) | undefined;
    let delay = 30_000;
    const timeout = window.setTimeout(() => ctrl.abort(), wait ? 35_000 : 12_000);
    try {
      let data = await walletRequest(ctrl.signal, action, wait ? requested : undefined, requested);
      if (action === 'remember' && ctrl === request.current)
        data = await walletRequest(ctrl.signal, 'list', undefined, requested);
      if (ctrl !== request.current) return;
      sample(data.serverTime);
      if (action === 'forget') {
        blocked.current = true;
        channel.current?.postMessage('forget');
        guestStore.remove('session');
        guestStore.remove('invite');
        guestStore.remove('event');
      }
      // Only default on first load. If a ticket disappears wait for an explicit
      // choice, even if another remembered pass would be usable.
      const chosen = selectedRef.current || data.active || data.terminal?.edition || data.passes[0]?.edition || '';
      const target = data.passes.find(p => p.edition === chosen);
      const old = previous.current?.passes.find(p => p.edition === chosen);
      if (old?.guest.code && target?.guest.checkedInAt && target.event.status === 'OPEN')
        setStamp(chosen);
      if (!target) setStamp('');
      selectedRef.current = chosen;
      setSelected(chosen);
      previous.current = data;
      setCollection(data);
      setPending(false);
      if (action === 'forget') setMessage('Passes removed from this browser.');
      else if (action === 'remember')
        setMessage(
          data.passes.some((p) => p.edition === data.active && p.remembered)
            ? 'Pass saved on this device.'
            : 'Device storage is blocked. Keep this tab open.'
        );
      else if (chosen && !target && data.terminal?.edition !== chosen) {
        setMessage('The previous ticket is no longer available.');
      }
      if (!target && requested && requested !== chosen) {
        // The selection changed during a long wait. Ask about that edition once.
        delay = 0;
        next = () => void refresh();
      } else if (data.passes.some(p => p.guest.code)) {
        const live = data.passes.some(p => p.guest.code && Date.parse(p.event.startsAt) <= Date.parse(data.serverTime));
        delay = live && !wait ? 0 : Math.max(0, 30_000 - (performance.now() - started));
        next = () => void refresh('list', true);
      } else if (data.passes.some(p => p.guest.checkedInAt && p.event.status === 'OPEN')) {
        delay = Math.max(0, 60_000 - (performance.now() - started));
        next = () => void refresh();
      }
    } catch (err) {
      if (request.current !== ctrl) return;
      const status = err instanceof ApiError ? err.status : 0;
      if (status === 401 || status === 403 || status === 404) {
        blocked.current = true;
        guestStore.remove('session');
        previous.current = undefined;
        setCollection(empty);
        setPending(false);
        setMessage('Your private link has expired or was replaced. Open your latest invitation.');
      } else if (status === 409) {
        setMessage(
          'This device remembers another guest. Use a private window to keep your passes separate.'
        );
        delay = 0;
        next = () => void refresh();
      } else {
        setPending(true);
        if (action !== 'list')
          setMessage('Could not confirm that change. Check your connection and try again.');
        retry.current = retryDeadline(err);
        delay = status === 429 ? retry.current - performance.now() : 10_000;
        next = () => void refresh();
      }
    } finally {
      window.clearTimeout(timeout);
      if (request.current === ctrl) {
        setBusy(false);
        setLoading(false);
        actionRef.current = 'list';
        if (next && !document.hidden && navigator.onLine)
          timer.current = window.setTimeout(next, delay);
      }
    }
  }, [sample]);

  useEffect(() => {
    const cancel = () => {
      window.clearTimeout(timer.current);
      request.current?.abort();
      request.current = undefined;
    };
    const wake = () => {
      if (!navigator.onLine) setPending(true);
      if (document.hidden || !navigator.onLine) {
        if (actionRef.current === 'list') cancel();
      } else void read();
    };
    // Coming back to the tab reports both visibility and focus. That is one return and one read.
    let returned = -Infinity;
    const comeBack = () => {
      if (document.hidden || !navigator.onLine) returned = -Infinity;
      else if (performance.now() - returned < 500) return;
      else returned = performance.now();
      wake();
    };
    if (typeof BroadcastChannel !== 'undefined') {
      const events = new BroadcastChannel('ng.pass.device');
      channel.current = events;
      events.onmessage = (e) => {
        if (e.data !== 'forget') return;
        blocked.current = true;
        cancel();
        guestStore.remove('session');
        guestStore.remove('invite');
        guestStore.remove('event');
        setCollection(empty);
        setLoading(false);
        setPending(false);
        setMessage('Passes removed from this browser.');
      };
    }
    wakeRef.current = wake;
    void read();
    window.addEventListener('focus', comeBack);
    document.addEventListener('visibilitychange', comeBack);
    window.addEventListener('online', wake);
    window.addEventListener('offline', wake);
    const restore = (e: PageTransitionEvent) => {
      if (e.persisted) wake();
    };
    window.addEventListener('pageshow', restore);
    return () => {
      cancel();
      channel.current?.close();
      wakeRef.current = undefined;
      window.removeEventListener('focus', comeBack);
      document.removeEventListener('visibilitychange', comeBack);
      window.removeEventListener('online', wake);
      window.removeEventListener('offline', wake);
      window.removeEventListener('pageshow', restore);
    };
  }, [read]);

  function select(index: number) {
    const pass = collection.passes[index];
    if (!pass || pass.edition === selectedRef.current || busy) return;
    setStamp('');
    setMessage('');
    selectedRef.current = pass.edition;
    setSelected(pass.edition);
    // The server observes this collection in one bounded long poll.
    // Changing the appearance or paging never consumes another guest request.
  }

  return {
    ...collection,
    index,
    pass,
    phase: passPhase(pass?.event, pass?.guest, now()),
    now,
    terminal: collection.terminal?.edition === selected ? collection.terminal : null,
    select,
    read,
    stamp,
    loading,
    busy,
    pending,
    message,
    setMessage,
  };
}
