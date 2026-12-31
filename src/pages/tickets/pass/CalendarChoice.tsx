import { CalendarDays, Download } from 'lucide-react';
import type { GuestView } from '@/api/tickets';
import { calendarData, googleCalendarUrl, toIcs } from '../../../../server/src/shared/calendar';
import { download, type PassDetails } from './passModel';
import { canShowTicket, passPhase } from './passPhase';

type Props = { event: PassDetails; guest: GuestView; now: () => number };

export function CalendarChoice({ event, guest, now }: Props) {
  const data = calendarData(event);
  if (!data) {
    return <p role="status">Calendar sharing is unavailable for these event details.</p>;
  }
  const google = googleCalendarUrl(data);
  const allowed = (time: number) => canShowTicket(passPhase(event, guest, time));
  return (
    <div className="grid min-w-0 gap-3">
      {google ? (
        <>
          <p>Google gets the event’s name, time and place if you open the link.</p>
          <a
            className="pw-btn"
            data-testid="calendar-google"
            href={google}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              if (!allowed(now())) e.preventDefault();
            }}
          >
            <CalendarDays /> Google Calendar
          </a>
        </>
      ) : (
        <p>Too long for Google Calendar. Download the .ics file.</p>
      )}
      <button
        className="pw-btn"
        data-testid="calendar-ics"
        onClick={() => {
          const at = now();
          if (!allowed(at)) return;
          download(
            new Blob([toIcs(data, at)], { type: 'text/calendar;charset=utf-8' }),
            'NovaGift.ics'
          );
        }}
      >
        <Download /> Apple or Outlook (.ics)
      </button>
      <p>Your calendar won’t update if the host cancels the event.</p>
    </div>
  );
}
