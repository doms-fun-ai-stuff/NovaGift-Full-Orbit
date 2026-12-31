import { useLayoutEffect, useRef, useState } from 'react';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { loginWithWallet } from '@/lib/auth';
import { identityGeneration, identitySession } from '@/lib/identitySession';
import { identityClaims, signInRefusal } from '@/lib/identitySignIn';
import { walletScopeNow } from '@/lib/walletScope';
import { getSessionToken, setSessionToken } from '@/lib/session';
import './names.css';

export function UncheckedSession({ onLate, onRenewed }: { onLate: () => void; onRenewed: () => void }) {
  // Use the latest edits, including any made while the approval was open.
  const renewed = useRef(onRenewed);
  useLayoutEffect(() => { renewed.current = onRenewed; }, [onRenewed]);
  const { busy, run } = useSingleFlight();
  const [error, setError] = useState('');
  if (identitySession()?.accountStatus !== 'not checked') return null;

  const check = () => run(async () => {
    const session = identitySession();
    if (!session) return;
    const scope = walletScopeNow();
    const generation = identityGeneration();
    setError('');
    try {
      const { token } = await loginWithWallet();
      if (generation !== identityGeneration()) {
        if (scope === walletScopeNow() && !getSessionToken()) onLate();
        return;
      }
      const claims = identityClaims(token);
      if (claims?.wallet !== session.wallet || claims.network !== session.network || !setSessionToken(token)) {
        setError('The wallet or network changed. Please sign in again.');
        return;
      }
      renewed.current();
    } catch (err) {
      setError(signInRefusal(err) ?? 'The wallet check didn’t finish. You can try again.');
    }
  });

  return (
    <div className="nn-check">
      <p role="status">You’re signed in, but your wallet was not checked on the ledger.
        You can’t reserve a name or look one up until your wallet is checked. You can use Contacts and collect existing gifts.</p>
      <p className="nn-text">Approve a new sign-in request in your wallet to check again. You’ll stay signed in.</p>
      <button className="st-btn" disabled={busy} onClick={check}>
        {busy ? 'Checking wallet…' : 'Check wallet again'}
      </button>
      {error && <p role="alert" className="nn-problem">{error}</p>}
    </div>
  );
}
