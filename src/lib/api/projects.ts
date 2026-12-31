import { FLAGS } from '@/config/flags';
import { expireSession, getSessionToken, sessionWithheld } from '../session';

/**
 * Auth error type for typed error handling
 */
export interface AuthError extends Error {
  code: 'AUTH_REQUIRED';
}

/**
 * Helper to build typed auth errors
 */
export function buildAuthError(message: string): AuthError {
  const err = new Error(message) as AuthError;
  err.code = 'AUTH_REQUIRED';
  return err;
}

export type ProjectNavItem = {
  id: string;
  name: string;
  lastModified?: string;
};

// Shared search item interface for sidebar and other search contexts
export interface ProjectSearchItem {
  name: string;
  href: string;
  type: 'project' | 'envelope';
}

// Backend project interface
interface BackendProject {
  id?: string;
  slug?: string;
  name?: string;
  lastModified?: string;
  updatedAt?: string;
  createdAt?: string;
}

/**
 * Transform backend projects to search items for sidebar/search UIs
 */
export function transformProjectsToSearchItems(projects: BackendProject[]): ProjectSearchItem[] {
  return projects.map((p) => ({
    name: p.name ?? 'Untitled',
    href: `/studio/projects/${p.id ?? p.slug ?? String(p.name).toLowerCase().replace(/\s+/g, '-')}`,
    type: 'project' as const,
  }));
}

/**
 * Authenticated fetch helper that attaches auth headers.
 * Only 401 means the session is missing or expired: it throws a typed auth error
 * (non-blocking, no confirm or popup). A 403 is a refusal the caller explains
 * (someone else's project, a locked skin), and a 404 a missing record; both are
 * returned as responses. Re-auth is handled by UI components via useStudioAuthBootstrap.
 */
export async function authenticatedFetch(
  url: string,
  options: RequestInit = {}
): Promise<Response> {
  const sent = getSessionToken();
  // A session is stored, but not for the wallet connected in this tab (or its account is not confirmed yet):
  // the request is refused here. It is neither sent with that session nor sent without one.
  if (!sent && sessionWithheld()) {
    throw buildAuthError('Sign in with the connected wallet to continue.');
  }
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> || {}),
  };

  if (sent) {
    headers.Authorization = `Bearer ${sent}`;
  }

  const res = await fetch(url, { ...options, headers });

  if (res.status === 401) {
    // Only the session this request was sent with ends: an answer that arrives after another wallet signed
    // in must not sign that wallet out.
    expireSession(sent);
    throw buildAuthError('Session expired. Please re-authorize your wallet.');
  }

  return res;
}

export async function getProjectsForNav(
  take: number = FLAGS.projectsNavTake
): Promise<ProjectNavItem[]> {
  try {
    // Use authenticated fetch for Studio/QR management
    const res = await authenticatedFetch(`/api/qr/projects?take=${take}&sort=recent`);

    // Handle 404 silently - return empty array
    if (res.status === 404) {
      return [];
    }

    // Only throw for server errors or unexpected statuses
    if (!res.ok) throw new Error('bad status');
    const json = await res.json();
    const items = (json.items ?? json.projects ?? json ?? []).map((p: BackendProject) => ({
      id: p.id ?? p.slug ?? String(p.name).toLowerCase().replace(/\s+/g, '-'),
      name: p.name ?? 'Untitled',
      lastModified: p.lastModified ?? p.updatedAt ?? p.createdAt,
    }));

    // Sort by most recent if we have timestamps
    const sorted = items.sort((a: ProjectNavItem, b: ProjectNavItem) => {
      if (!a.lastModified || !b.lastModified) return 0;
      return new Date(b.lastModified).getTime() - new Date(a.lastModified).getTime();
    });

    return sorted.slice(0, take);
  } catch (error) {
    console.warn('[projects] failed to load nav', error);
    return [];
  }
}
