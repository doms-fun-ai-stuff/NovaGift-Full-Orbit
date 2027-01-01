import { useEffect, useRef } from 'react';
import { Outlet, useLocation, useNavigationType } from 'react-router-dom';
import { usePageTitle } from '@/hooks/usePageTitle';
import { Header } from './Header';
import { ticketEventsEnabled } from '@/api/tickets';
import { useWallet } from '@/hooks/useWallet';
import { inShell, usePreviewFrame } from '@/pages/tickets/pass/usePreviewFrame';

// The step in the browser's history that was dealt with last. Outside the component, because a wallet change mounts it
// afresh on the same step, and that is no reason to move the page.
let handled: string | undefined;

/**
 * A page opened by a link starts at its top; the browser would keep the place of the page before. Back, forward and a
 * reload are left to the browser, which returns to where the person was. A link to a place inside a page (#funding)
 * is left to that page, and a filter in the address of the same page moves nothing.
 */
function useStartAtTop() {
  const { key, pathname, hash } = useLocation();
  const opened = useNavigationType();
  const page = useRef<string | undefined>(undefined);
  useEffect(() => {
    const stays = handled === key || page.current === pathname;
    handled = key;
    page.current = pathname;
    if (!stays && opened !== 'POP' && !hash) window.scrollTo(0, 0);
  }, [key, pathname, hash, opened]);
}

// Show only the host tools in the local walkthrough. The simulator keeps
// ownership of its Studio session, event routes and guest data.
function HostPreview() {
  // Restore the simulator session exactly as its standalone Header does.
  useWallet();
  const root = useRef<HTMLDivElement>(null);
  const { ink } = usePreviewFrame(root);
  useEffect(() => {
    const html = document.documentElement;
    const initial = html.className;
    html.className = ink ? 'dark' : 'light';
    return () => { html.className = initial; };
  }, [ink]);
  return (
    <div ref={root} className="min-h-[490px] bg-white dark:bg-slate-950">
      <Outlet />
    </div>
  );
}

// The app's own layout, whole: a component of its own, so that all its hooks run on each of its renders.
const StudioLayout = () => {
  useStartAtTop();
  usePageTitle(useLocation().pathname);
  return (
    <div className="nova-shell">
      {/* First of all, so that it stands before the entries it skips. */}
      <a className="nova-skip" href="#main">
        Skip to content
      </a>
      <div className="nova-content">
        <Header />
        <main id="main">
          <Outlet />
        </main>
      </div>
    </div>
  );
};

// The host preview is part of ticket events: without that switch the layout is always the app's own. With it, only
// /studio/events and what lies under it is shown in the preview, not a path that merely begins with those letters.
export const AppLayout = () => ticketEventsEnabled() && inShell && /^\/studio\/events(\/|$)/.test(location.pathname) ? (
  <HostPreview />
) : (
  <StudioLayout />
);
