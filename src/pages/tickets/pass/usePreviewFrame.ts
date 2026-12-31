import { useEffect, useState, type RefObject } from 'react';

// The two local previews run independently. Never put a pass, user, QR,
// invitation or session in a URL or a cross-window message.
export const previewOrigin = 'http://127.0.0.1:5207';
const localReview =
  import.meta.env.DEV &&
  import.meta.env.VITE_DEV_WALLET === 'true' &&
  location.origin === 'http://127.0.0.1:32788';
const source = new URLSearchParams(location.search).get('from');
export const inShell =
  localReview &&
  source === 'shell' &&
  window.parent !== window &&
  document.referrer.startsWith(previewOrigin + '/');
export const canReview = localReview;
export const fromOverview = localReview && source === 'overview';
export function previewUrl(path: 'passes' | 'overview' | 'studio/events' | 'studio/projects') {
  const url = new URL('/preview/' + path, previewOrigin);
  if (new URLSearchParams(location.search).get('sidebar') === 'classic')
    url.searchParams.set('sidebar', 'classic');
  return url.href;
}

export function usePreviewFrame(root: RefObject<HTMLDivElement | null>) {
  const [ink, setInk] = useState(false);
  useEffect(() => {
    if (!inShell || !root.current) return;
    const panel = root.current;
    const resize = new ResizeObserver(() => {
      const height = Math.ceil(panel.getBoundingClientRect().height);
      window.parent.postMessage({ kind: 'novagift:ticket-size', height }, previewOrigin);
    });
    const appearance = (event: MessageEvent) => {
      if (event.origin !== previewOrigin || event.source !== window.parent) return;
      if (event.data?.kind === 'novagift:appearance' && typeof event.data.ink === 'boolean')
        setInk(event.data.ink);
    };
    window.addEventListener('message', appearance);
    resize.observe(panel);
    return () => {
      resize.disconnect();
      window.removeEventListener('message', appearance);
    };
  }, [root]);
  return { inShell, ink };
}
