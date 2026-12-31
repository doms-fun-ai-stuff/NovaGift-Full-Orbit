import { readDraft } from '@/components/gift/useDesign';
import type { Presentation } from '@/lib/presentation';

/**
 * The design chosen for a new Standard project. The server stores a design with the project's funding, so until
 * Prepare funding this browser remembers it; from then on the project itself says what its gifts look like.
 */
const KEY = 'novagift:project-designs';
const MOST = 50;

function readAll(): [string, unknown][] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(stored) ? stored.filter((entry): entry is [string, unknown] => Array.isArray(entry) && typeof entry[0] === 'string') : [];
  } catch {
    return [];
  }
}

export function holdDesign(projectId: string, design: Presentation): void {
  try {
    const others = readAll().filter(([id]) => id !== projectId);
    localStorage.setItem(KEY, JSON.stringify([...others, [projectId, design]].slice(-MOST)));
  } catch {
    // Storage blocked or full: the project page then shows the design it will use, the standard one.
  }
}

/** In the edition a new gift is issued in today, or undefined when none was chosen here. */
export function heldDesign(projectId: string): Presentation | undefined {
  return readDraft(readAll().find(([id]) => id === projectId)?.[1]);
}
