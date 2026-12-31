import { useEffect, useState } from 'react';
import { staleness, staleText, steadyNow, wallTime, type MoneyFreshness as Freshness } from '@/lib/moneyFreshness';

/** A steady-clock moment, shown as the device clock reads it now. */
const clock = (steadyMs: number) => new Date(wallTime(steadyMs)).toLocaleTimeString();

/**
 * When the money figures beside it were read, and, whenever they may be out of date (a refused or failed read,
 * or no reading for longer than expected), a plain note saying so. Re-checks every second while the figures are
 * live, so a reading that stops arriving is marked without waiting for another request.
 */
export function MoneyFreshness({ freshness }: { freshness?: Freshness }) {
  const ticking = !!freshness && (freshness.live || freshness.failure !== null);
  const [now, setNow] = useState(() => steadyNow());
  useEffect(() => {
    if (!ticking) return;
    setNow(steadyNow());
    const timer = setInterval(() => setNow(steadyNow()), 1_000);
    return () => clearInterval(timer);
  }, [ticking]);
  if (!freshness || (freshness.asOf === null && !freshness.failure)) return null;
  const stale = staleness(freshness, Math.max(now, steadyNow()));
  return (
    <div className="space-y-1">
      {freshness.asOf !== null && (
        <p data-testid="money-as-of" data-at={Math.round(wallTime(freshness.asOf))} data-final={freshness.final ? 'true' : undefined} className="text-xs text-slate-500 dark:text-slate-400">
          {freshness.final ? (
            <>Final figures as of {clock(freshness.asOf)}: this event has ended, and nothing is left to pay out or take back.</>
          ) : (
            <>
              Figures as of {clock(freshness.asOf)}
              {freshness.checked && freshness.checked - freshness.asOf >= 1_000 ? `; checked for changes at ${clock(freshness.checked)}` : ''}
            </>
          )}
        </p>
      )}
      {stale && (
        <p
          data-testid="money-stale"
          data-reason={stale.reason}
          role="status"
          className="st-note-box st-caution text-xs"
        >
          {staleText(stale, freshness.asOf)}
        </p>
      )}
    </div>
  );
}

/**
 * The page header's "Updated … ago": the age of the same reading as "Figures as of", counted on the steady clock and
 * re-worked every second, so it never stays at "0s ago" after the reading has stopped. While the page reads by itself it
 * says so: the box beside it ("Keep checking the event's details") starts unticked, and the page looked as if it had to
 * be refreshed by hand.
 */
export function UpdatedAgo({ freshness }: { freshness?: Freshness }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 1_000);
    return () => clearInterval(timer);
  }, []);
  if (!freshness || freshness.asOf === null) return null;
  const seconds = Math.max(0, Math.floor((steadyNow() - freshness.asOf) / 1000));
  const text = seconds < 60 ? `Updated ${seconds}s ago` : seconds < 3600 ? `Updated ${Math.floor(seconds / 60)}m ago` : `Updated at ${clock(freshness.asOf)}`;
  return (
    <>
      <span data-testid="money-updated-ago">{text}</span>
      {freshness.live && !freshness.failure && <span data-testid="money-updates-itself"> · updates by itself</span>}
    </>
  );
}
