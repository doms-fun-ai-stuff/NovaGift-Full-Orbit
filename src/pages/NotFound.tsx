import { Link, useLocation } from 'react-router-dom';
import '@/components/untitled-ui/fields.css';

/** Why a known path is missing in this build, when there is a reason worth saying. */
function reasonFor(pathname: string): string | null {
  if (/^\/(?:claim|c|open|fund)(?:\/|$)/.test(pathname) && pathname !== '/open') {
    return 'This link belongs to the old gift envelopes, which have been retired. Gift links now look like /claim-pass/… : open the newest email from the sender, or paste the link on the Open page.';
  }
  if (pathname === '/swap' || pathname.startsWith('/swap/')) return 'Swapping tokens is not switched on in this build.';
  if (pathname === '/debug' || pathname.startsWith('/debug/')) {
    return import.meta.env.DEV
      ? 'Debug tools are off. Start the dev server with VITE_ENABLE_DEBUG=true to use them.'
      : 'Debug tools are not part of this build.';
  }
  return null;
}

/** Any URL the app does not know: a clear page with a way home, never a blank screen. */
export default function NotFound() {
  const { pathname } = useLocation();
  const reason = reasonFor(pathname);
  return (
    <div
      data-testid="not-found"
      className="mx-auto mt-[clamp(8px,6vh,72px)] max-w-lg space-y-4 rounded-[23px] border border-[var(--nv-line)] bg-[var(--nv-panel)] p-[clamp(22px,5vw,40px)] text-center font-inter text-[var(--nv-text)] shadow-[0_1px_3px_#10182808]"
    >
      <h1 className="font-inter text-[clamp(26px,4vw,34px)] font-bold leading-tight tracking-[-0.045em]">Page not found</h1>
      <p className="text-[var(--nv-muted)] [overflow-wrap:anywhere]">
        {reason ?? 'There is nothing at this address. The link may be wrong or out of date.'}
      </p>
      <div className="flex flex-wrap justify-center gap-3 pt-2">
        <Link to="/create" className="st-btn st-primary">
          Create a gift
        </Link>
        <Link to="/studio/projects" className="st-btn">
          Studio projects
        </Link>
      </div>
    </div>
  );
}
