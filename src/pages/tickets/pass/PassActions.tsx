import { useState } from 'react';
import { CalendarDays, Check, MapPin, QrCode, ShieldCheck, Ticket } from 'lucide-react';
import type { GuestView } from '@/api/tickets';
import { formatInZone } from '../ticketPresentation';
import { TButton, TicketDialog } from '../ticketUi';
import { CalendarChoice } from './CalendarChoice';
import { EventTimes } from './EventTimes';
import { infoTitles, type InfoSheet, type PassDetails } from './passModel';
import { canShowTicket, passPhase, type PassPhase } from './passPhase';
import './actions.css';

type Info = {
  event: PassDetails;
  guest?: GuestView;
  phase: PassPhase;
  now: () => number;
};

function Directions({ venue, secondary }: { venue: string; secondary?: boolean }) {
  return (
    <a
      className="pw-btn"
      data-testid={secondary ? 'details-directions' : 'pass-directions'}
      href={'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(venue)}
      target="_blank"
      rel="noopener noreferrer"
    >
      <MapPin /> Get directions
    </a>
  );
}

export function PassInfo({
  event,
  guest,
  phase,
  now,
  sheet,
  show,
}: Info & {
  sheet: InfoSheet;
  show: (sheet: InfoSheet) => void;
}) {
  if (sheet === 'calendar') {
    return guest && canShowTicket(phase) ? (
      <CalendarChoice event={event} guest={guest} now={now} />
    ) : null;
  }
  const attendance = guest?.checkedInAt && (
    <p>
      Admitted at {formatInZone(guest.checkedInAt, event.timeZone)}
      {guest.gate ? ' · ' + guest.gate : ''}.
    </p>
  );
  if (sheet === 'entry') {
    return phase === 'entered' ? (
      <div>
        {attendance}
        <p>This ticket has been used.</p>
      </div>
    ) : null;
  }
  if (sheet === 'reentry') {
    return phase === 'entered' ? (
      <p>
        Your ticket lets you in once. The code is gone. NovaGift doesn’t record when you leave and
        can’t admit you a second time. Before you leave, ask the door staff if you can come back.
        They decide whether to let you back in. Give them your name: they can see when you checked in.
      </p>
    ) : null;
  }
  return (
    <>
      <h3>{event.name}</h3>
      <p>{[guest?.name, event.accessLabel || 'General admission'].filter(Boolean).join(' · ')}</p>
      <p>
        <CalendarDays />
        <EventTimes event={event} />
      </p>
      <p>
        <MapPin />
        {[event.venue, event.entrance].filter(Boolean).join(' · ')}
      </p>
      {attendance}
      {event.identityCheck && (
        <p>
          <ShieldCheck /> Bring photo ID matching the name on this ticket.
        </p>
      )}
      <div className="pw-actions">
        <Directions venue={event.venue} secondary={phase === 'event-day'} />
        {canShowTicket(phase) && (
          <button
            className="pw-btn"
            data-testid={phase === 'confirmed' ? 'details-calendar' : 'pass-calendar'}
            onClick={() => {
              if (canShowTicket(passPhase(event, guest, now()))) show('calendar');
            }}
          >
            <CalendarDays /> Add to calendar
          </button>
        )}
      </div>
    </>
  );
}

type Actions = Info & {
  showTicket?: () => void;
  showingQr?: boolean;
  keepsake?: () => void;
  // The wallet already owns a modal for device settings, keepsakes and NFTs.
  onSheet?: (sheet: InfoSheet) => void;
};

export function PassActions({ showTicket, showingQr, keepsake, onSheet, ...info }: Actions) {
  const { phase, event, guest, now } = info;
  const [dialog, setDialog] = useState<{ sheet: InfoSheet; code?: string | null }>();
  const sheet = dialog && dialog.code === guest?.code ? dialog.sheet : null;
  const show = onSheet ?? ((sheet: InfoSheet) => setDialog({ sheet, code: guest?.code }));
  const close = () => setDialog(undefined);
  const eligible = () => canShowTicket(passPhase(event, guest, now()));
  const entryInfo = (sheet: 'entry' | 'reentry') => {
    if (passPhase(event, guest, now()) === 'entered') show(sheet);
  };
  return (
    <div className="pass-actions print:hidden">
      <div className="pw-actions">
        {canShowTicket(phase) && (
          <>
            {showingQr ? (
              <button className="pw-btn pw-primary" onClick={showTicket}>
                <Ticket /> Ticket face
              </button>
            ) : (
              <button
                className="pw-btn pw-primary"
                data-testid="pass-show"
                onClick={() => {
                  if (eligible()) showTicket?.();
                }}
              >
                <QrCode /> Show ticket
              </button>
            )}
            {phase === 'confirmed' ? (
              <button
                className="pw-btn"
                data-testid="pass-calendar"
                onClick={() => {
                  if (eligible()) show('calendar');
                }}
              >
                <CalendarDays /> Add to calendar
              </button>
            ) : (
              <Directions venue={event.venue} />
            )}
          </>
        )}
        {phase === 'entered' && (
          <>
            <button
              className="pw-btn pw-primary"
              data-testid="pass-entry"
              onClick={() => entryInfo('entry')}
            >
              <Check /> Entry status
            </button>
            <button
              className="pw-btn"
              data-testid="pass-reentry"
              onClick={() => entryInfo('reentry')}
            >
              Re-entry instructions
            </button>
          </>
        )}
        {guest?.checkedInAt && keepsake && (
          <button
            className={phase === 'entered' ? 'pw-btn' : 'pw-btn pw-primary'}
            data-testid="pass-keepsake"
            onClick={keepsake}
          >
            <Ticket /> View keepsake
          </button>
        )}
        <button className="pw-btn" data-testid="pass-details" onClick={() => show('details')}>
          More details
        </button>
      </div>
      {sheet && (
        <TicketDialog
          open
          title={infoTitles[sheet]}
          onClose={close}
          footer={<TButton onClick={close}>Close</TButton>}
        >
          <div className="pass-info">
            <PassInfo {...info} sheet={sheet} show={show} />
          </div>
        </TicketDialog>
      )}
    </div>
  );
}
