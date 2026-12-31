/**
 * Limited name lookup for when a ticket cannot be scanned (camera blocked, lost
 * phone). At least two letters, ten results at most, names only. Staff pick a
 * person and confirm in the next step; nothing is admitted from this list.
 */
import { useEffect, useState } from 'react';
import { ArrowLeft, Search, UserRound } from 'lucide-react';
import { doorStore, isAccessEnded, LOOKUP_MIN_CHARS, lookupGuests, type GateGuest } from '@/api/ticketGate';
import { errorText } from '@/api/http';
import { formatInZone } from './ticketPresentation';
import { DoorButton, DoorSpinner } from './DoorUi';

type LookupState =
  | { k: 'short' }
  | { k: 'loading' }
  | { k: 'done'; query: string; guests: GateGuest[] }
  | { k: 'error'; query: string; message: string };

export function DoorLookup({
  enabled,
  timeZone,
  cameraNote,
  onPick,
  onBack,
  onAccessEnded,
}: {
  enabled: boolean;
  timeZone: string;
  /** Why the camera is not used, when it is blocked. */
  cameraNote: string | null;
  onPick: (guest: GateGuest) => void;
  onBack: (() => void) | null;
  onAccessEnded: () => void;
}) {
  const [q, setQ] = useState('');
  const [answer, setAnswer] = useState<LookupState>({ k: 'short' });
  const query = q.trim();
  // An answer is about the name it was asked for. Another name can be typed before its own
  // answer is there, and until then nobody can be picked.
  const search: LookupState = 'query' in answer && answer.query !== query ? { k: 'loading' } : answer;

  useEffect(() => {
    if (query.length < LOOKUP_MIN_CHARS || !enabled) {
      setAnswer({ k: 'short' });
      return;
    }
    const session = doorStore.get('session');
    if (!session) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setAnswer({ k: 'loading' });
      lookupGuests(session, query, controller.signal)
        .then((guests) => {
          if (!controller.signal.aborted) setAnswer({ k: 'done', query, guests });
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          if (isAccessEnded(error)) onAccessEnded();
          else setAnswer({ k: 'error', query, message: errorText(error) });
        });
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, enabled, onAccessEnded]);

  return (
    <div className="fixed inset-0 z-20 flex flex-col bg-[#070b18] text-white" data-testid="door-lookup">
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col overflow-y-auto px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))]">
        <div className="flex items-center gap-3">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white/10 ring-1 ring-white/20 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#8da2ff]"
              aria-label="Back to camera"
              data-testid="door-lookup-back"
            >
              <ArrowLeft aria-hidden="true" className="h-6 w-6" />
            </button>
          )}
          <h1 className="text-[24px] font-bold leading-tight">Find a guest</h1>
        </div>
        {cameraNote && (
          <p className="mt-3 rounded-2xl bg-[#3a2a05] px-4 py-3 text-[15px] leading-snug text-[#ffd98a] ring-1 ring-[#f2a900]/40" data-testid="door-camera-note">
            {cameraNote}
          </p>
        )}
        <label htmlFor="door-lookup-q" className="mt-4 block text-[15px] font-medium text-slate-300">
          Guest’s name (at least {LOOKUP_MIN_CHARS} letters)
        </label>
        <div className="relative mt-2">
          <Search aria-hidden="true" className="pointer-events-none absolute left-4 top-1/2 h-6 w-6 -translate-y-1/2 text-slate-400" />
          <input
            id="door-lookup-q"
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            disabled={!enabled}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="h-14 w-full rounded-2xl bg-white/10 pl-13 pr-4 text-[18px] text-white placeholder:text-slate-500 ring-1 ring-white/20 focus:outline-none focus:ring-4 focus:ring-[#8da2ff] disabled:opacity-50"
            placeholder="e.g. Sam Lee"
            data-testid="door-lookup-input"
          />
        </div>
        {!enabled && <p className="mt-3 text-[15px] text-[#ffb3b3]">Lookup is paused until this phone is connected and entry is open.</p>}

        <div className="mt-4 min-h-44 flex-1 overflow-y-auto" aria-live="polite" aria-busy={search.k === 'loading'}>
          {search.k === 'loading' && (
            <p className="flex items-center gap-3 py-4 text-[17px] text-slate-300">
              <DoorSpinner />
              Searching…
            </p>
          )}
          {search.k === 'error' && <p className="py-4 text-[17px] text-[#ffb3b3]">{search.message}</p>}
          {search.k === 'done' && search.guests.length === 0 && (
            <p className="py-4 text-[17px] text-slate-300">No confirmed guest matches “{query}”. Check the spelling or ask the lead.</p>
          )}
          {search.k === 'done' && search.guests.length > 0 && (
            <ul className="grid gap-2" data-testid="door-lookup-results">
              {search.guests.map((g) => (
                <li key={g.guestId}>
                  <button
                    type="button"
                    disabled={!enabled}
                    onClick={() => onPick(g)}
                    className="flex min-h-16 w-full items-center gap-3 rounded-2xl bg-white/[0.07] px-4 py-3 text-left ring-1 ring-white/15 hover:bg-white/[0.12] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#8da2ff] disabled:opacity-50"
                  >
                    <UserRound aria-hidden="true" className="h-6 w-6 shrink-0 text-slate-400" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[19px] font-semibold leading-tight [overflow-wrap:anywhere]">{g.name}</span>
                      {g.checkedInAt && (
                        <span className="mt-1 block text-[15px] font-medium text-[#ffcf5c]">
                          Already entered {formatInZone(g.checkedInAt, timeZone, 'h:mm a')}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {onBack && (
          <DoorButton variant="quiet" className="mt-3" onClick={onBack}>
            Back to camera
          </DoorButton>
        )}
      </div>
    </div>
  );
}
