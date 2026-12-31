/**
 * The two confirmations staff give before an admission is committed: that a
 * name-lookup pick is the person in front of them, and (when the organizer
 * turned it on) that photo ID matches the expected name. Nothing from the ID
 * is typed, photographed or kept.
 */
import { ShieldCheck, TriangleAlert, UserCheck, UserRound, X } from 'lucide-react';
import type { GateGuest } from '@/api/ticketGate';
import { formatInZone } from './ticketPresentation';
import { DoorButton, DoorSheet } from './DoorUi';

export function IdentitySheet({
  name,
  manual,
  onMatch,
  onMismatch,
  onCancel,
}: {
  name: string;
  manual: boolean;
  onMatch: () => void;
  onMismatch: () => void;
  onCancel: () => void;
}) {
  return (
    <DoorSheet
      title="Check photo ID"
      icon={<ShieldCheck aria-hidden="true" className="h-8 w-8 text-[#8da2ff]" />}
      onCancel={onCancel}
      testId="door-identity"
      footer={
        <>
          <DoorButton variant="primary" onClick={onMatch} data-testid="door-identity-match">
            <UserCheck aria-hidden="true" />
            Yes, the name matches
          </DoorButton>
          <DoorButton variant="danger" onClick={onMismatch} data-testid="door-identity-mismatch">
            <X aria-hidden="true" />
            Doesn’t match
          </DoorButton>
          <DoorButton variant="quiet" onClick={onCancel} data-testid="door-identity-cancel">
            Cancel
          </DoorButton>
        </>
      }
    >
      <p className="text-[15px] font-semibold uppercase tracking-[0.14em] text-slate-400">
        {manual ? 'Name picked' : 'Name on the ticket'}
      </p>
      <p className="mt-1 text-[clamp(26px,8vw,34px)] font-bold leading-tight text-white [overflow-wrap:anywhere]" data-testid="door-identity-name">
        {name}
      </p>
      <ol className="mt-4 list-decimal space-y-1.5 pl-6 marker:text-slate-400">
        <li>Ask for photo ID.</li>
        <li>Check that the name matches exactly.</li>
        <li>Hand it back. Don’t photograph, copy or note anything from it.</li>
      </ol>
      <p className="mt-4 text-[15px] text-slate-300">The guest is not admitted until you confirm.</p>
    </DoorSheet>
  );
}

export function ManualConfirmSheet({
  guest,
  timeZone,
  identityCheck,
  onConfirm,
  onCancel,
}: {
  guest: GateGuest;
  timeZone: string;
  identityCheck: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const first = guest.name.trim().split(/\s+/)[0] || guest.name;
  return (
    <DoorSheet
      title="Check in by name?"
      icon={<UserRound aria-hidden="true" className="h-8 w-8 text-[#8da2ff]" />}
      onCancel={onCancel}
      testId="door-manual-confirm"
      footer={
        <>
          <DoorButton variant="primary" onClick={onConfirm} data-testid="door-manual-yes">
            <UserCheck aria-hidden="true" />
            {identityCheck ? 'Yes, continue to ID check' : `Yes, check in ${first}`}
          </DoorButton>
          <DoorButton variant="quiet" onClick={onCancel} data-testid="door-manual-cancel">
            Cancel
          </DoorButton>
        </>
      }
    >
      <p className="text-[clamp(26px,8vw,34px)] font-bold leading-tight text-white [overflow-wrap:anywhere]">{guest.name}</p>
      {guest.checkedInAt && (
        <p className="mt-3 flex items-start gap-2 rounded-2xl bg-[#3a2a05] px-4 py-3 text-[16px] text-[#ffd98a] ring-1 ring-[#f2a900]/40">
          <TriangleAlert aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
          Already entered at {formatInZone(guest.checkedInAt, timeZone, 'h:mm a')}. Checking again will not admit them twice.
        </p>
      )}
      <p className="mt-4">Make sure this is the person in front of you. Ask them to say their full name.</p>
    </DoorSheet>
  );
}
