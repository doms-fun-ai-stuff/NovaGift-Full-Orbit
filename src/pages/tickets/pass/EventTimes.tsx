import { formatEventWhen } from '../ticketPresentation';
import type { PassDetails } from './passModel';

export function EventTimes({ event }: { event: PassDetails }) {
  const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <span className="block min-w-0">
      <span className="block">{formatEventWhen(event)} · {event.timeZone}</span>
      {device && device !== event.timeZone && (
        <span className="mt-1 block text-sm">
          Your time · {formatEventWhen({ ...event, timeZone: device })} · {device}
        </span>
      )}
    </span>
  );
}
