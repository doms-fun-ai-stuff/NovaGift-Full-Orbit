/**
 * A project the New Project wizard created but could not finish: creating its
 * QR event failed after the project itself was saved. The API has no way to
 * delete or rename a project, so the wizard reuses this draft on retry and,
 * when the host gives up, leaves exactly this one draft for them to finish.
 */
export type ProjectDraft = { id: string; name: string; budget: string };

const KEY = 'novagift:unfinished-drafts';

function readAll(): Record<string, { name?: unknown; budget?: unknown }> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return value && typeof value === 'object' ? (value as Record<string, { name?: unknown; budget?: unknown }>) : {};
  } catch {
    return {};
  }
}

function writeAll(all: Record<string, unknown>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Storage blocked or full: the draft is still listed in Projects, only the reminder is lost.
  }
}

/** Remembers, in this browser, that the draft still needs its event set up. */
export function rememberUnfinishedDraft(draft: ProjectDraft): void {
  writeAll({ ...readAll(), [draft.id]: { name: draft.name, budget: draft.budget } });
}

export function unfinishedDraft(id: string): ProjectDraft | null {
  const saved = readAll()[id];
  return saved && typeof saved.name === 'string' && typeof saved.budget === 'string'
    ? { id, name: saved.name, budget: saved.budget }
    : null;
}

export function forgetUnfinishedDraft(id: string): void {
  const all = readAll();
  if (!(id in all)) return;
  delete all[id];
  writeAll(all);
}

/** A budget as the wizard's field expects it: plain decimal XLM with at most 7 decimals. */
export function budgetText(budget: number | string): string {
  const n = typeof budget === 'number' ? budget : Number(budget);
  return Number.isFinite(n) ? n.toFixed(7).replace(/\.?0+$/, '') : String(budget);
}
