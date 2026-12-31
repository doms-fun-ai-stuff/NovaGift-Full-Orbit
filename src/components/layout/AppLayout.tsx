import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Outlet, useLocation, useNavigationType } from 'react-router-dom';
import { useMotionPreference } from '@/components/gift/useMotionPreference';
import { usePreferences } from '@/contexts/PreferencesContext.helpers';
import { usePageTitle } from '@/hooks/usePageTitle';
import { Sidebar } from './Sidebar';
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

// Beside the wide rail a window under this width leaves the header no room for the wallet's address, and the tables none
// for their columns. There the rail starts folded.
const smallWindow = '(max-width: 1279.98px)';
/** The width up to which the header has the drawer instead (rail.css). */
const phone = '(max-width: 990px)';
const useWindowIs = (query: string) =>
  useSyncExternalStore(
    (changed) => {
      const media = window.matchMedia?.(query);
      media?.addEventListener('change', changed);
      return () => media?.removeEventListener('change', changed);
    },
    () => window.matchMedia?.(query).matches ?? false
  );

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
  const { preferences, update } = usePreferences();
  const small = useWindowIs(smallWindow);
  const hidden = useWindowIs(phone);
  const narrow = preferences.narrowRail ?? small;
  const motion = useMotionPreference('recipient').enabled;
  // The rail moves when it is pressed, not when a page opens with it as it was left.
  const [pressed, setPressed] = useState(false);
  const setNarrow = (narrowRail: boolean) => {
    setPressed(true);
    update({ narrowRail });
  };
  const name = narrow ? 'Expand sidebar' : 'Collapse sidebar';
  const Arrow = narrow ? ChevronRight : ChevronLeft;
  return (
    <div className="nova-shell" data-rail={narrow ? 'narrow' : 'wide'} data-moves={pressed && motion}>
      {/* First of all, so that it stands before the entries it skips. */}
      <a className="nova-skip" href="#main">
        Skip to content
      </a>
      <div className="nova-rail">
        <Sidebar compact={narrow} hidden={hidden} onExpand={() => setNarrow(false)} />
        <button
          type="button"
          className="ng-collapse"
          aria-label={name}
          title={name}
          aria-expanded={!narrow}
          onClick={() => setNarrow(!narrow)}
        >
          <svg className="ng-tab" viewBox="0 0 26 88" preserveAspectRatio="none" aria-hidden="true">
            <path d="M0 0 C0 21 24 20 24 44 S0 67 0 88" />
          </svg>
          <Arrow size={15} aria-hidden="true" />
        </button>
      </div>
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
