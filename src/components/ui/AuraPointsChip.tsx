import { headerSignInError } from '@/lib/identitySignIn';
import { useState } from 'react';
import { useAura } from '@/hooks/useAura';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useToast } from '@/hooks/useToast.helpers';
import { skinName } from '@/store/skins';
import { AURA_DELAY_NOTE, earnSentence, giftCount, giftsLabel, nextUnlockLabel } from '@/utils/rewards';
import clover from './header/aura-clover.png';
import './header/aura.css';

/**
 * The AP segment of the header pill: the host's Aura Points as the server
 * reports them, or an invitation to connect (or sign in) instead of a number.
 * Signed in, it opens the Aura panel (`onToggle`; `open` while it is shown).
 */
export default function AuraPointsChip({ onConnect, open = false, onToggle }: { onConnect: () => void; open?: boolean; onToggle?: () => void }) {
  const aura = useAura();
  const { addToast } = useToast();
  const [signingIn, setSigningIn] = useState(false);
  const signal = (
    <>
      <img className="nh-clover" src={clover} alt="" />
      <span className="nova-signal">
        <span aria-hidden="true">AP</span>
        <span className="sr-only">Aura Points</span>
      </span>
      <span className="nh-rewards-word">Rewards</span>
    </>
  );

  if (aura.status === 'signed-out') {
    // With a wallet but no session for it, signing in is the missing step.
    const signIn = async () => {
      setSigningIn(true);
      try {
        await aura.signIn();
      } catch (error) {
        addToast(headerSignInError(error), 'warning');
      } finally {
        setSigningIn(false);
      }
    };
    return (
      <button
        type="button"
        className="nova-aura"
        data-testid="aura-connect"
        disabled={signingIn}
        aria-label={aura.wallet ? 'Rewards. Sign in to see your Aura Points' : 'Rewards. Connect a wallet to see your Aura Points'}
        onClick={aura.wallet ? signIn : onConnect}
      >
        {signal}
        <span data-step={signingIn || aura.wallet ? 'sign-in' : 'connect'}>{signingIn ? 'Signing in…' : aura.wallet ? 'Sign in' : 'Connect'}</span>
      </button>
    );
  }

  const data = aura.aura;
  return (
    <button type="button" className="nova-aura" title="Aura Points from gifts delivered on Stellar" aria-busy={aura.status === 'loading'} data-long={!!data && (data.auraPoints > 99 || data.giftsDelivered > 99)} aria-expanded={open} onClick={onToggle}>
      {signal}
      {data ? (
        <>
          <span data-testid="aura-points">{data.auraPoints}</span>
          <span className="nova-total">
            <i aria-hidden="true">•</i> {giftCount(data.giftsDelivered)}
          </span>
        </>
      ) : (
        <span title={aura.error ?? undefined}>{aura.status === 'loading' ? '…' : '—'}</span>
      )}
    </button>
  );
}

/** The Aura line of the pill's panel: points, gifts delivered, next unlock and how points are earned. */
export function AuraDetail() {
  const aura = useAura();
  const { pointsPerGift } = useAppSettings();
  const data = aura.aura;
  return (
    <div className="space-y-1 text-sm text-[var(--nv-muted)]">
      <p data-testid="aura-detail">
        {data ? (
          <>
            Aura Points {data.auraPoints} · {giftsLabel(data.giftsDelivered)} ·{' '}
            <span data-testid="aura-next-unlock">{nextUnlockLabel(data.nextUnlock, skinName)}</span>
          </>
        ) : aura.status === 'loading' ? (
          'Checking your Aura Points…'
        ) : aura.status === 'error' ? (
          'Aura Points are unavailable right now.'
        ) : (
          'Connect your wallet to see your Aura Points.'
        )}
      </p>
      <p>
        {earnSentence(data?.pointsPerGift ?? pointsPerGift ?? undefined)}
        {data && ' ' + AURA_DELAY_NOTE}
      </p>
    </div>
  );
}
