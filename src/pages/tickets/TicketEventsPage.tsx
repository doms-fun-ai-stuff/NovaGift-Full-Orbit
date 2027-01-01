import { isSessionEnded, eventPhase, formatEventWhen } from './ticketPresentation';
/**
 * /studio/events: the host's Ticket only events, and the form for a new one
 * (?new=1 keeps the form open across a reload).
 */
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ChevronRight, MapPin, Plus, Radio, RefreshCw } from 'lucide-react';
import { fetchTicketEvents, type TicketEvent } from '@/api/tickets';
import { fromOverview, inShell, previewUrl } from './pass/usePreviewFrame';
import { CreateTicketEventForm } from './CreateTicketEventForm';
import { HostLoadError, StudioTicketGate } from './StudioTicketGate';
import { EventPhasePill, LoadingBlock, Surface, TButton, TicketHero } from './ticketUi';
import './astra-host.css';

export function TicketBreadcrumbs({ trail }: { trail: Array<{ label: string; to?: string }> }) {
  return (
    <nav aria-label="Breadcrumb" className="mb-5 print:hidden">
      <ol className="flex flex-wrap items-center gap-1.5 text-[14px] text-slate-500 dark:text-slate-400">
        {trail.map((item, i) => (
          <li key={item.label} className="flex items-center gap-1.5">
            {inShell && item.to === '/studio/projects' ? (
              <a href={previewUrl('studio/projects')} target="_top" className="rounded-md px-1 py-1 font-medium">
                {item.label}
              </a>
            ) : item.to ? (
              <Link to={item.to} className="rounded-md px-1 py-1 font-medium hover:text-slate-900 dark:hover:text-white">
                {item.label}
              </Link>
            ) : (
              <span aria-current="page" className="px-1 text-slate-800 dark:text-slate-200">
                {item.label}
              </span>
            )}
            {i < trail.length - 1 && <ChevronRight aria-hidden="true" className="h-4 w-4" />}
          </li>
        ))}
      </ol>
    </nav>
  );
}

function EventRow({ event }: { event: TicketEvent }) {
  const fill = event.capacity > 0 ? Math.min(100, Math.round((event.registered / event.capacity) * 100)) : 0;
  const phase = eventPhase(event);
  const showLive = phase === 'live' || phase === 'upcoming';
  return (
    <li>
      <Link
        to={`/studio/events/${encodeURIComponent(event.id)}`}
        data-testid="ticket-event-row"
        aria-label={`${event.name}, ${formatEventWhen(event)}, ${event.registered} of ${event.capacity} registered`}
        className="group flex items-center gap-4 px-1 py-5 transition-colors focus-visible:rounded-2xl sm:px-3"
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 id={`ticket-event-name-${event.id}`} className="truncate font-inter text-[17px] font-semibold tracking-[-0.01em] text-slate-950 group-hover:text-[#1a2bd6] dark:text-white dark:group-hover:text-[#b8c0ff]">
              {event.name}
            </h3>
            <EventPhasePill phase={phase} />
          </div>
          <p className="mt-1 text-[14px] text-slate-600 dark:text-slate-300">{formatEventWhen(event)}</p>
          <p className="mt-0.5 flex items-center gap-1 text-[14px] text-slate-500 dark:text-slate-400">
            <MapPin aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{event.venue}</span>
          </p>
          <div className="mt-3 flex items-center gap-3">
            <div className="h-1.5 w-full max-w-[220px] overflow-hidden rounded-full bg-slate-100 dark:bg-white/10" aria-hidden="true">
              <div className="h-full rounded-full bg-[#1a2bd6] dark:bg-[#7f8cff]" style={{ width: `${fill}%` }} />
            </div>
            <span className="whitespace-nowrap text-[13px] font-medium tabular-nums text-slate-600 dark:text-slate-300">
              {event.registered} / {event.capacity} registered
            </span>
          </div>
        </div>
        <ChevronRight aria-hidden="true" className="h-5 w-5 shrink-0 text-slate-400 transition-transform group-hover:translate-x-0.5" />
      </Link>
      {showLive && (
        <div className="-mt-2 px-1 pb-4 sm:px-3">
          <Link
            to={`/studio/events/${encodeURIComponent(event.id)}/live`}
            target={inShell ? '_blank' : undefined}
            rel="noopener noreferrer"
            data-testid="ticket-event-row-live"
            aria-describedby={`ticket-event-name-${event.id}`}
            className={`inline-flex min-h-10 items-center gap-2 rounded-full px-4 text-[14px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a2bd6] ${phase === 'live' ? 'bg-[#1a2bd6] text-white hover:bg-[#1422b4]' : 'bg-[#1a2bd6]/10 text-[#1a2bd6] hover:bg-[#1a2bd6]/15 dark:bg-[#7f8cff]/15 dark:text-[#cdd3ff]'}`}
          >
            <Radio aria-hidden="true" className="h-4 w-4" />
            Event Mode
          </Link>
        </div>
      )}
    </li>
  );
}

function EventsList({ onNew }: { onNew: () => void }) {
  const { data, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: ['tickets', 'events'],
    queryFn: fetchTicketEvents,
    retry: (count, err) => !isSessionEnded(err) && ((err as { status?: number })?.status ?? 500) >= 500 && count < 2,
  });

  if (isLoading) return <LoadingBlock label="Loading your ticket events…" />;
  if (isError) return <HostLoadError error={error} what="your ticket events" onRetry={() => refetch()} testId="ticket-events-error" />;

  const events = [...(data?.events ?? [])].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  if (!events.length) {
    return (
      <Surface data-testid="ticket-events-empty" className="text-center">
        <h2 className="text-[28px] leading-tight tracking-tight text-slate-950 dark:text-white">No ticket events yet</h2>
        <p className="mx-auto mt-2 max-w-sm text-[15px] leading-relaxed text-slate-600 dark:text-slate-300">
          Create an event, invite guests by email, and each confirmed guest gets a private QR ticket.
        </p>
        <TButton className="mt-6" onClick={onNew} data-testid="ticket-events-empty-new">
          <Plus aria-hidden="true" className="h-4 w-4" />
          Create your first event
        </TButton>
      </Surface>
    );
  }

  return (
    <Surface aria-labelledby="ticket-events-heading" className="p-0! sm:p-0!">
      <div className="flex items-center justify-between gap-3 px-5 pt-5 sm:px-7 sm:pt-6">
        <h2 id="ticket-events-heading" className="text-[24px] leading-tight tracking-tight text-slate-950 dark:text-white">
          Your events <span className="font-inter text-[15px] font-medium text-slate-500 dark:text-slate-400">· {events.length}</span>
        </h2>
        <TButton variant="quiet" onClick={() => refetch()} busy={isFetching} aria-label="Refresh events" className="px-3!">
          {!isFetching && <RefreshCw aria-hidden="true" className="h-4 w-4" />}
          <span className="hidden sm:inline">Refresh</span>
        </TButton>
      </div>
      <ul className="mt-2 divide-y divide-slate-100 px-4 pb-2 sm:px-4 dark:divide-white/5" data-testid="ticket-events-list">
        {events.map((ev) => (
          <EventRow key={ev.id} event={ev} />
        ))}
      </ul>
    </Surface>
  );
}

export default function TicketEventsPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const creating = params.get('new') === '1';
  const openForm = () => setParams({ new: '1' });
  const closeForm = () => setParams({}, { replace: true });

  return (
    <div className="astra-events mx-auto w-full max-w-3xl px-4 pb-16 pt-5 sm:px-6 sm:pt-8" data-testid="ticket-events-page">
      {fromOverview && <a href={previewUrl('studio/events')} className="mb-4 inline-flex text-sm font-medium underline"><span aria-hidden="true" className="mr-1">←</span>Back to NovaGift</a>}
      <TicketBreadcrumbs trail={[{ label: 'Studio', to: '/studio/projects' }, { label: 'Projects', to: '/studio/projects' }, { label: 'Ticket events' }]} />
      <TicketHero
        eyebrow="Ticket only"
        title="Ticket events"
        actions={
          !creating && (
            <TButton onClick={openForm} data-testid="ticket-event-new">
              <Plus aria-hidden="true" className="h-4 w-4" />
              New event
            </TButton>
          )
        }
      >
        Invite guests and check them in with personal QR tickets.
      </TicketHero>

      <div className="mt-6 space-y-6">
        <StudioTicketGate>
          {creating && (
            <Surface>
              <CreateTicketEventForm
                onCancel={closeForm}
                onCreated={(event) => navigate(`/studio/events/${encodeURIComponent(event.id)}`, { replace: true, state: { created: true } })}
              />
            </Surface>
          )}
          {!creating && <EventsList onNew={openForm} />}
        </StudioTicketGate>
      </div>
    </div>
  );
}
