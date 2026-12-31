import { isSessionEnded } from './ticketPresentation';
/**
 * The Studio sign-in states, worded for Ticket only pages. Renders its children
 * only once the host has a Studio session; reuses the Projects sign-in step.
 */
import type { ReactNode } from 'react';
import { useStudioAuthBootstrap } from '@/hooks/useStudioAuthBootstrap';
import { ConnectWalletPanel } from '@/components/studio/ConnectWalletPanel';
import { clearSessionToken } from '@/lib/session';
import { LoadingBlock, Notice, Surface, TButton } from './ticketUi';

export function StudioTicketGate({ children }: { children: ReactNode }) {
  const { bootstrapping, hasSession, authError, retry } = useStudioAuthBootstrap();

  if (bootstrapping) {
    return (
      <Surface data-testid="ticket-auth-bootstrapping">
        <LoadingBlock label="Signing in to Studio… Approve the sign-in in your wallet. It is not a payment." />
      </Surface>
    );
  }
  if (authError && authError.code === 'BACKEND_UNREACHABLE') {
    return (
      <Notice
        tone="warning"
        title="Studio cannot reach its server"
        testId="ticket-backend-unreachable"
        action={<TButton onClick={retry}>Try again</TButton>}
      >
        Check that the API is running, then try again.
      </Notice>
    );
  }
  if (!hasSession) {
    return (
      <Surface data-testid="ticket-auth-required" aria-labelledby="ticket-auth-title">
        <h2 id="ticket-auth-title" className="text-[28px] leading-tight tracking-tight text-slate-950 dark:text-white">
          Sign in to Studio
        </h2>
        <p className="mt-2 max-w-prose text-[15px] leading-relaxed text-slate-600 dark:text-slate-300">
          Use your Studio account to manage invitations and attendance.
        </p>
        {authError && (
          <div className="mt-4">
            <Notice tone="error">{authError.message}</Notice>
          </div>
        )}
        <div className="mt-5">
          <ConnectWalletPanel authError={authError} retry={retry} />
        </div>
      </Surface>
    );
  }
  return <>{children}</>;
}

/** A failed host load, with the right way forward for an ended session, a missing feature or a retry. */
export function HostLoadError({ error, what, onRetry, testId }: {
  error: unknown;
  what: string;
  onRetry: () => void;
  testId?: string;
}) {
  if (isSessionEnded(error)) {
    return (
      <Notice
        tone="warning"
        title="Your Studio session ended"
        testId={testId}
        action={
          <TButton
            onClick={() => {
              clearSessionToken();
              window.location.reload();
            }}
          >
            Sign in again
          </TButton>
        }
      >
        Sign in again to see {what}. Nothing was changed.
      </Notice>
    );
  }
  const e = error as { status?: number; isNetworkError?: boolean; message?: string } | null;
  const detail =
    e?.status === 404 && what === 'your ticket events'
      ? 'Ticket only events are not switched on for this server.'
      : e?.message || 'Something went wrong. Please try again.';
  return (
    <Notice
      tone="error"
      title={`Couldn't load ${what}`}
      testId={testId}
      action={
        <TButton variant="secondary" onClick={onRetry}>
          Try again
        </TButton>
      }
    >
      {detail}
    </Notice>
  );
}
