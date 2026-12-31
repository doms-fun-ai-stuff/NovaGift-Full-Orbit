import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Recipient } from '@/api/projects.api';
import { sessionWallet } from '@/lib/sessionWallet';
import { xlmToStroops } from '@/lib/stellarAmount';

/**
 * What the host started on a STANDARD project and its list does not show yet: a change of a recipient, or a send. A
 * project page lasts one visit (ProjectDetails), so this is kept outside it, by wallet and project: on the next visit
 * Send still waits for it, and what became of it is told there. In this tab's memory only: a reload reads everything.
 */
export type Row = { name: string; email: string; amount: string; wallet: string };
/** What the row read before, what it reads after (null: the recipient was removed), and whether the server took it. */
type Change = { before: Row; after: Row | null; saved: boolean };
export type SendOutcome = { result: string | null; error: string | null; refused: string[] };
/** Told on the visit that first shows it, not again on later ones. */
type Told<T> = T & { visit?: object };

interface Work {
  /** By recipient id. */
  changes: Record<string, Change>;
  /** A change that failed after its page was left: of whom, and in what words. */
  refusal: Told<{ id: string; text: string }> | null;
  sending: boolean;
  /** The gifts of a send the server answered, until the list shows them as sent. */
  sent: string[];
  outcome: Told<SendOutcome> | null;
}

const NOTHING: Work = { changes: {}, refusal: null, sending: false, sent: [], outcome: null };
const works = new Map<string, Work>();
const watchers = new Set<() => void>();
const watch = (notify: () => void) => {
  watchers.add(notify);
  return () => watchers.delete(notify);
};
function set(key: string, patch: Partial<Work>): void {
  works.set(key, { ...(works.get(key) ?? NOTHING), ...patch });
  watchers.forEach((notify) => notify());
}

/** For tests only: the memory of a tab that was just opened. */
export const resetProjectWork = () => works.clear();

export const rowOf = (r: Recipient): Row => ({ name: r.name, email: r.email ?? '', amount: r.amount, wallet: r.wallet ?? '' });
const valuesOf = ({ name, email, amount, wallet }: Row) => [name.trim(), email.trim().toLowerCase(), String(xlmToStroops(amount)), wallet.trim()];

/** The row does not show the change yet: it is still being saved, or a changed field still reads as before. */
function notShown(row: Recipient, { before, after, saved }: Change): boolean {
  if (!saved || !after) return true;
  const [was, now, shown] = [before, after, rowOf(row)].map(valuesOf);
  // An address for the records that was emptied is not sent (recipients.api.ts): there is nothing to wait for.
  return now.some((value, i) => value !== '' && value !== was[i] && shown[i] === was[i]);
}

export function useProjectWork(projectId: string) {
  const key = `${sessionWallet() ?? ''}:${projectId}`;
  const work = useSyncExternalStore(watch, () => works.get(key) ?? NOTHING);
  const now = () => works.get(key) ?? NOTHING;
  const keep = (id: string, change: Change | null) => {
    const changes = { ...now().changes };
    if (change) changes[id] = change;
    else delete changes[id];
    set(key, { changes });
  };
  /** The changes and the sent gifts these recipients do not show yet. A list with a sent gift can no longer be changed. */
  const behind = (recipients: Recipient[]) => {
    const locked = recipients.some((r) => r.status !== 'draft');
    return {
      changes: locked ? [] : recipients.filter((r) => work.changes[r.id] && notShown(r, work.changes[r.id])).map((r) => r.id),
      sent: recipients.filter((r) => r.status === 'draft' && work.sent.includes(r.id)).map((r) => r.id),
    };
  };
  return {
    ...work,
    /** Whether the server has still to answer a change of this recipient. */
    saving: (id: string) => work.changes[id]?.saved === false,
    /** Makes one change of a recipient, remembered from the request until the list shows it. A failure is the caller's to tell. */
    async change(id: string, before: Row, after: Row | null, request: () => Promise<unknown>): Promise<void> {
      const earlier = now().changes[id];
      set(key, { refusal: null });
      keep(id, { before, after, saved: false });
      try {
        await request();
        keep(id, { before, after, saved: true });
      } catch (error) {
        keep(id, earlier?.saved ? earlier : null); // one the server took before still waits for the list
        throw error;
      }
    },
    /** The row as the server last accepted it here, also while the list on screen still shows it as it was before. */
    accepted(row: Recipient): Row {
      const change = work.changes[row.id];
      return change?.after && change.saved && notShown(row, change) ? change.after : rowOf(row);
    },
    refuse: (id: string, text: string) => set(key, { refusal: { id, text } }),
    /** One send at a time for the project, whichever visit started it. */
    async run(send: () => Promise<void>): Promise<void> {
      if (now().sending) return;
      set(key, { sending: true });
      try {
        await send();
      } catch (err) {
        // The send tells its own failures; anything else is a bug, so it is logged, not lost (as in useSingleFlight).
        console.error('[projectWork] send failed:', err instanceof Error ? err.message : err);
      } finally {
        set(key, { sending: false });
      }
    },
    tell: (outcome: SendOutcome, sent?: string[]) => set(key, { outcome, ...(sent ? { sent } : {}) }),
    /** The list on screen is not the one to send from yet. */
    waits: (recipients: Recipient[]) => Object.values(behind(recipients)).some((ids) => ids.length > 0),
    /** Forgets what the list shows by now. */
    settle(recipients: Recipient[]) {
      const left = behind(recipients);
      const changes = Object.fromEntries(Object.entries(now().changes).filter(([id, c]) => !c.saved || left.changes.includes(id)));
      if (left.sent.length < now().sent.length || Object.keys(changes).length < Object.keys(now().changes).length) set(key, { changes, sent: left.sent });
    },
  };
}
export type ProjectWork = ReturnType<typeof useProjectWork>;

/** The notice, on the visit that first shows it; null on later ones. */
export function useToldOnce<T extends { visit?: object }>(notice: T | null): T | null {
  const [visit] = useState(() => ({}));
  useEffect(() => {
    if (notice && !notice.visit) notice.visit = visit;
  }, [notice, visit]);
  return notice && (!notice.visit || notice.visit === visit) ? notice : null;
}
