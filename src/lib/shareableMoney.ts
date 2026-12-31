import type { SavedSpot } from '@/api/funding.api';
import type { ProjectDetail, QrCode, Recipient } from '@/api/projects.api';

/**
 * What the windows of one browser share about a project and its saved spots: everything the page needs to follow a
 * reading, but no ticket's claim code, no guest's or recipient's email or name, and no recipient wallet. A window
 * fills those in from its own copy (it read them when it opened) and reads for itself when a ticket, recipient or
 * saved spot it has never seen appears.
 */
export type ShareableCode = Omit<QrCode, 'code' | 'assignedContact'> & { invited: boolean };
export type ShareableRecipient = Omit<Recipient, 'name' | 'email' | 'wallet'>;
export type ShareableProject = Omit<ProjectDetail, 'recipients' | 'qrEvent'> & {
  recipients: ShareableRecipient[];
  qrEvent?: Omit<NonNullable<ProjectDetail['qrEvent']>, 'codes'> & { codes: ShareableCode[] };
};
export type ShareableSpot = Omit<SavedSpot, 'email'>;

export function shareableProject(project: ProjectDetail): ShareableProject {
  const { recipients, qrEvent, ...rest } = project;
  return {
    ...rest,
    recipients: recipients.map(({ name: _name, email: _email, wallet: _wallet, ...r }) => r),
    qrEvent: qrEvent && {
      ...qrEvent,
      codes: qrEvent.codes.map(({ code: _code, assignedContact, ...c }) => ({ ...c, invited: !!assignedContact })),
    },
  };
}

/**
 * Another window's reading of the project, completed from this window's own copy; null when that copy lacks something
 * the reading has (a new ticket or recipient, or an invitation this window has not seen), so this window reads itself.
 * An invitation or an export this window already knows about is kept.
 */
export function mergeProject(shared: ShareableProject, mine: ProjectDetail | undefined): ProjectDetail | null {
  if (!mine || mine.id !== shared.id) return null;
  const myRecipients = new Map(mine.recipients.map((r) => [r.id, r]));
  const recipients: Recipient[] = [];
  for (const r of shared.recipients) {
    const own = myRecipients.get(r.id);
    if (!own) return null;
    recipients.push({ ...r, name: own.name, email: own.email, wallet: own.wallet });
  }
  let qrEvent: ProjectDetail['qrEvent'] = undefined;
  if (shared.qrEvent) {
    if (!mine.qrEvent) return null;
    const myCodes = new Map(mine.qrEvent.codes.map((c) => [c.id, c]));
    const codes: QrCode[] = [];
    for (const { invited, ...c } of shared.qrEvent.codes) {
      const own = myCodes.get(c.id);
      if (!own || (invited && !own.assignedContact)) return null;
      codes.push({ ...c, code: own.code, assignedContact: own.assignedContact ?? null, exportedAt: own.exportedAt ?? c.exportedAt });
    }
    qrEvent = { ...shared.qrEvent, codes };
  }
  return { ...shared, recipients, qrEvent };
}

export const shareableSpots = (spots: SavedSpot[]): ShareableSpot[] => spots.map(({ email: _email, ...s }) => s);

/** Another window's saved spots with this window's own emails; null when a spot this window has never seen appears. */
export function mergeSpots(shared: ShareableSpot[], mine: SavedSpot[] | undefined): SavedSpot[] | null {
  const emails = new Map((mine ?? []).map((s) => [s.id, s.email]));
  const merged: SavedSpot[] = [];
  for (const s of shared) {
    const email = emails.get(s.id);
    if (email === undefined) return null;
    merged.push({ ...s, email });
  }
  return merged;
}
