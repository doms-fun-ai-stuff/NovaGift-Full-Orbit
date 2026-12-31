/**
 * The window of the simulated wallet (local rig only): what the dev wallet is about to sign, with Approve and
 * Decline. It draws only what devWalletPrompt.ts decoded from the transaction; it is not part of the app's
 * page and reads nothing from it. It has its own place in the document so it works on every page.
 *
 * Keyboard alone: focus moves into the window when it opens (onto its text, never onto Approve, so a key still
 * held from the press that opened it approves nothing), Tab stays inside it, Escape declines, and focus goes
 * back to where it was when the window closes. Nothing here moves or fades.
 *
 * Loaded only by devWalletPrompt.ts, on the dev server: a production build carries none of this.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { formatXlm } from '@/lib/stellarAmount';
import { withStop } from '@/lib/formatTime';
import { answerRequest, pendingRequest, subscribeToRequests, type PendingRequest, type SigningRequestView } from '@/lib/wallet/devWalletPrompt';

/** Approve cannot be pressed this soon after the window opens: a second click of a double click lands on nothing. */
export const APPROVE_HOLD_MS = 500;

const HEADINGS: Record<SigningRequestView['kind'], string> = {
  conversion: 'Approve this conversion?',
  payment: 'Approve this payment?',
  other: 'Approve this transaction?',
};

const BUTTON =
  'w-full sm:w-auto min-h-11 px-5 py-2.5 rounded-lg text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50 disabled:cursor-not-allowed';

function Row({ label, testId, children }: { label: string; testId: string; children: ReactNode }) {
  return (
    <div data-testid={testId} className="py-2">
      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">{label}</dt>
      <dd className="mt-0.5 text-sm text-slate-900 dark:text-slate-100 space-y-1">{children}</dd>
    </div>
  );
}

const Address = ({ value }: { value: string }) => <span className="block font-mono text-xs break-all">{value}</span>;

/** "27 seconds", "1 minute 59 seconds", "2 minutes"; whole seconds, so the words change at most once a second. */
function timeLeft(ms: number): string {
  const total = Math.max(1, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  const words = [minutes > 0 ? `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}` : '', seconds > 0 ? `${seconds} ${seconds === 1 ? 'second' : 'seconds'}` : ''];
  return words.filter(Boolean).join(' ');
}

/**
 * The transaction's time limit against this device's clock; re-read once a second while it is ahead, and once
 * more at the limit itself, so Approve is switched off when the time is up and not up to a second later.
 * (What the window drew is never what decides: the press reads the clock itself, in answerRequest.)
 */
function useNow(until: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    const left = until - Date.now();
    // 2^31 ms is the longest a timer can wait; a limit further ahead than that needs no timer of its own.
    const atLimit = left > 0 && left < 2 ** 31 - 1 ? setTimeout(() => setNow(Date.now()), left) : null;
    return () => {
      clearInterval(timer);
      if (atLimit !== null) clearTimeout(atLimit);
    };
  }, [until]);
  return now;
}

const EDGE = 12;
const MAX_WIDTH = 448;

/**
 * Where the part of the page a person can actually see is. A page that is wider than a phone's screen makes
 * the browser lay "fixed" boxes out against that wider page, and a box centred there is half off the screen.
 * The window is therefore placed and sized by the visible part itself, and follows it when it moves.
 */
function useVisibleArea(): { left: number; top: number; width: number; height: number } {
  const read = () => {
    const visible = typeof window !== 'undefined' ? window.visualViewport : null;
    return visible
      ? { left: visible.offsetLeft, top: visible.offsetTop, width: visible.width, height: visible.height }
      : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  };
  const [area, setArea] = useState(read);
  useEffect(() => {
    const update = () => setArea(read());
    const visible = window.visualViewport;
    visible?.addEventListener('resize', update);
    visible?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      visible?.removeEventListener('resize', update);
      visible?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);
  return area;
}

function RequestWindow({ request }: { request: PendingRequest }) {
  const area = useVisibleArea();
  const width = Math.max(0, Math.min(MAX_WIDTH, area.width - 2 * EDGE));
  // Near the top on a phone; a little lower where there is room.
  const top = area.top + (area.width >= 640 ? Math.max(EDGE, Math.min(72, area.height * 0.08)) : EDGE);
  const place = { left: area.left + (area.width - width) / 2, top, width, maxHeight: Math.max(0, area.top + area.height - top - EDGE) };
  const { view } = request;
  const now = useNow(view.validUntilMs);
  // Past the limit as last drawn, or Approve was pressed at or after it (the press reads the clock itself).
  const expired = (view.validUntilMs !== null && now >= view.validUntilMs) || request.late === true;
  const [held, setHeld] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setHeld(false), APPROVE_HOLD_MS);
    return () => clearTimeout(timer);
  }, []);
  const text = useRef<HTMLDivElement | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const answer = (approved: boolean) => answerRequest(request.id, approved);

  return (
    <Dialog.Root open onOpenChange={(open) => !open && answer(false)}>
      <Dialog.Portal>
        <Dialog.Overlay data-testid="dev-wallet-overlay" className="fixed inset-0 z-[1000] bg-slate-950/70" />
        <Dialog.Content
          data-testid="dev-wallet-prompt"
          data-kind={view.kind}
          aria-modal="true"
          aria-describedby="dev-wallet-what"
          // Clicking beside the window is not an answer: only Approve, Decline or Escape is.
          onPointerDownOutside={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            opener.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
            text.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            returnFocus(opener.current);
          }}
          style={place}
          className="fixed z-[1001] flex flex-col rounded-2xl border-2 border-indigo-600 bg-white text-left shadow-2xl dark:bg-slate-900"
        >
          <div className="rounded-t-[0.9rem] bg-indigo-600 px-4 py-2.5 text-white">
            <p data-testid="dev-wallet-banner" className="text-sm font-semibold">
              Simulated wallet · local rig
            </p>
            <p className="text-xs text-indigo-100">This stands in for a wallet app. It is not a real wallet and holds no real money.</p>
          </div>
          <div ref={text} tabIndex={-1} data-testid="dev-wallet-text" className="min-h-0 flex-1 overflow-y-auto px-4 py-3 focus:outline-none">
            <Dialog.Title data-testid="dev-wallet-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              {HEADINGS[view.kind]}
            </Dialog.Title>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              Everything below is read from the transaction the page asked this wallet to sign, not from the page.
            </p>
            <dl className="mt-2 divide-y divide-slate-200 dark:divide-slate-700">
              <Row label="What will happen" testId="dev-wallet-what">
                <p id="dev-wallet-what" data-testid="dev-wallet-summary" className="text-base font-semibold">
                  {view.summary}
                </p>
                {view.notes.map((note) => (
                  <p key={note}>{note}</p>
                ))}
                {view.destination && (
                  <div data-testid="dev-wallet-destination">
                    <p>To this account, in full:</p>
                    <Address value={view.destination} />
                    <p className="text-xs text-slate-600 dark:text-slate-400">A wallet cannot know whose account this is. Check it against the destination the page shows.</p>
                  </div>
                )}
                {view.kind === 'other' && (
                  <ol data-testid="dev-wallet-operations" className="list-decimal pl-5">
                    {view.operations.map((operation, index) => (
                      <li key={`${index}:${operation}`}>{operation}</li>
                    ))}
                  </ol>
                )}
              </Row>
              <Row label="Memo" testId="dev-wallet-memo">
                {view.memo === null ? (
                  <p>No memo.</p>
                ) : (
                  <p>
                    <span className="font-mono break-all">{view.memo}</span> ({view.memoType})
                  </p>
                )}
              </Row>
              <Row label="Network fee" testId="dev-wallet-fee">
                <p>At most {formatXlm(view.feeAtomic)}, paid by the signing account on top of the amount above.</p>
              </Row>
              <Row label="Time limit" testId="dev-wallet-time">
                {view.validUntilMs === null ? (
                  <p>None.</p>
                ) : expired ? (
                  <p>It had to reach the network by {withStop(new Date(view.validUntilMs).toLocaleTimeString())} By this device&apos;s clock that time has passed.</p>
                ) : (
                  <p>
                    It must reach the network by {new Date(view.validUntilMs).toLocaleTimeString()}, in {timeLeft(view.validUntilMs - now)}. After that it cannot happen.
                  </p>
                )}
              </Row>
              <Row label="Signing account" testId="dev-wallet-account">
                <Address value={view.signingAccount} />
                {view.signingAccount === view.walletAccount && <p className="text-xs text-slate-600 dark:text-slate-400">This wallet&apos;s account.</p>}
              </Row>
              <Row label="Network" testId="dev-wallet-network">
                <p>{view.network.name}</p>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  {view.network.simulated ? 'A simulated ledger on this computer, not a public network. ' : ''}Passphrase: {view.network.passphrase}
                </p>
              </Row>
            </dl>
            {view.warnings.length > 0 && (
              <ul data-testid="dev-wallet-warnings" role="alert" className="mt-2 space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-100">
                {view.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            )}
            {expired && (
              <p data-testid="dev-wallet-expired" role="status" className="mt-2 rounded-lg border border-slate-300 bg-slate-100 p-3 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
                By this device&apos;s clock the time limit has passed, so Approve is switched off. Decline closes this request without signing.
              </p>
            )}
          </div>
          {/* One order everywhere: Decline, then Approve, on screen as in the Tab order (top to bottom on a phone,
              left to right on a wide screen). Never reversed by CSS, so what is seen first is reached first. */}
          <div data-testid="dev-wallet-actions" className="flex flex-col gap-2 border-t border-slate-200 px-4 py-3 sm:flex-row sm:justify-end dark:border-slate-700">
            <button
              type="button"
              data-testid="dev-wallet-decline"
              onClick={() => answer(false)}
              className={`${BUTTON} border border-slate-400 text-slate-900 hover:bg-slate-100 dark:border-slate-500 dark:text-slate-100 dark:hover:bg-slate-800`}
            >
              Decline
            </button>
            <button
              type="button"
              data-testid="dev-wallet-approve"
              onClick={() => !held && !expired && answer(true)}
              // During the short hold the button stays where Tab expects it (a keyboard user is not sent round to
              // Decline) but answers nothing; past the time limit it is switched off for good.
              aria-disabled={held || expired}
              disabled={expired}
              className={`${BUTTON} bg-indigo-600 text-white hover:bg-indigo-500 aria-disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-indigo-600`}
            >
              Approve
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const FOCUS_RETURN_MS = 2_000;
/**
 * Gives the focus back to where it was. The control that opened a request is often switched off while the page
 * waits for the wallet; it is tried again for a moment, and left alone as soon as the focus is anywhere else.
 */
function returnFocus(opener: HTMLElement | null) {
  if (!opener) return;
  const started = Date.now();
  const attempt = () => {
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (!lost || !opener.isConnected) return;
    opener.focus();
    if (document.activeElement !== opener && Date.now() - started < FOCUS_RETURN_MS) setTimeout(attempt, 50);
  };
  attempt();
}

/** The wallet's window: the oldest unanswered request, or nothing. A new request gets a new window (and a new hold on Approve). */
export function DevWalletPrompt() {
  const request = useSyncExternalStore(subscribeToRequests, pendingRequest, pendingRequest);
  return request ? <RequestWindow key={request.id} request={request} /> : null;
}
