import { useEffect } from 'react';
import { ticketEventsEnabled } from '@/api/tickets';

const APP = 'NovaGift';
const TITLES: Array<[address: RegExp, title: string]> = [
  [/^\/create$/, 'Create a gift'],
  [/^\/(welcome)?$/, 'Welcome'], [/^\/home$/, 'Home'],
  [/^\/overview$/, 'Overview'],
  [/^\/verify$/, 'Testnet records'],
  [/^\/open$/, 'Open a gift'],
  [/^\/contacts$/, 'Contacts'],
  [/^\/activity$/, 'Activity'],
  [/^\/(studio\/)?projects$/, 'Projects'],
  [/^\/(studio\/)?projects\/[^/]+$/, 'Project'],
  [/^\/skins$/, 'Gift Studio'],
  [/^\/blends$/, 'Blend Collection'],
  [/^\/swap$/, 'Swap'],
  [/^\/guide$/, 'Guide'],
  [/^\/settings$/, 'Settings'],
  [/^\/debug/, 'Debug tools'],
];
/** These pages exist only where the ticket events are switched on; elsewhere the address leads to "Page not found". */
const EVENT_TITLES: typeof TITLES = [
  [/^\/studio\/events$/, 'Ticket events'],
  [/^\/studio\/events\/[^/]+$/, 'Ticket event'],
];

/**
 * The page's name in the browser's tab. A project is not named: the tab and the history are read by others too. The
 * guest's pages are outside this frame and stay "NovaGift", so a tab says nothing about a gift that waits.
 */
export function usePageTitle(pathname: string) {
  useEffect(() => {
    const address = pathname.replace(/(.)\/+$/, '$1');
    const titles = ticketEventsEnabled() ? [...TITLES, ...EVENT_TITLES] : TITLES;
    document.title = `${titles.find(([one]) => one.test(address))?.[1] ?? 'Page not found'} · ${APP}`;
  }, [pathname]);
  useEffect(() => () => void (document.title = APP), []);
}
