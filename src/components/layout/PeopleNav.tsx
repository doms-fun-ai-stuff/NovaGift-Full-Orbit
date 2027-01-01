import { Link, matchPath, useLocation } from 'react-router-dom';
import { ticketEventsEnabled } from '@/api/tickets';

/** `pages`: the other addresses of App.tsx that belong to the tab; `events`: those that exist only with ticket events. */
const TABS: { to: string; label: string; pages?: string[]; events?: string[] }[] = [
  { to: '/home', label: 'Home' },
  { to: '/skins', label: 'Gift Studio' },
  { to: '/contacts', label: 'Contacts' },
  { to: '/passes', label: 'Clover Passes' },
  { to: '/activity', label: 'Activity' },
  {
    to: '/studio/projects',
    label: 'Studio',
    pages: ['/studio/projects/:id', '/projects', '/projects/:id'],
    events: ['/studio/events', '/studio/events/:id'],
  },
];

/** The tabs in the header's second row. Every other page is in the drawer (Sidebar.tsx). */
export function PeopleNav() {
  const { pathname } = useLocation();
  // Whole addresses, not their beginnings: under /studio/nonsense stands "Page not found", and that is no tab's page.
  const open = ({ to, pages = [], events = [] }: (typeof TABS)[number]) =>
    [to, ...pages, ...(ticketEventsEnabled() ? events : [])].some((page) => matchPath(page, pathname));
  return (
    <nav className="pf-nav" aria-label="Personal">
      {TABS.filter(({ to }) => to !== '/passes' || ticketEventsEnabled()).map((tab) => (
        <Link key={tab.to} to={tab.to} aria-current={open(tab) ? 'page' : undefined}>
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
