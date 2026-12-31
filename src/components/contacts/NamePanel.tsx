import { useId, useState } from 'react';
import { errorCode, errorText } from '@/api/http';
import { reserveName, setNameVisibility, validName, type NameOwner } from '@/api/names.api';
import { useRetrySeconds } from '@/components/guest/useTicketStatus';
import { ApiError } from '@/lib/api/errors';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useNameOwner } from '@/hooks/useNameOwner';
import { useNetworkName } from '@/hooks/useNetworkName';
import { useWalletRecheck } from '@/hooks/useWalletRecheck';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { loginWithWallet } from '@/lib/auth';
import { identityGeneration, identitySession, mayUseNames, useIdentityGeneration } from '@/lib/identitySession';
import { setSessionToken } from '@/lib/session';
import { useSessionWallet } from '@/lib/walletScope';
import { useWalletStore } from '@/stores/useWalletStore';
import { UncheckedSession } from './UncheckedSession';
import { VerifiedMeaning } from './VerifiedMeaning';
import './names.css';

const otherSigners = 'This wallet’s own key is not its only signer, or cannot authorize every operation alone, so ';

function refusal(error: unknown) {
  switch (errorCode(error)) {
    case 'sole_signer_required': return otherSigners + 'it cannot have a username.';
    case 'name_unavailable': return 'That name is taken or this wallet already has a name. Check your name or choose another.';
    case 'reservation_limit': return error instanceof ApiError && error.retryAt
      ? 'Too many reservation attempts for this wallet. Please wait before trying again.'
      : 'Too many reservation attempts for this wallet. Try again in an hour.';
    case 'reserved_name': return 'That name matches a reserved word. Choose another name.';
    case 'active_session_required': return 'You need an active wallet to reserve a name. Sign in again after activation.';
    case 'not_checked': return 'We couldn’t check your wallet or name. Please try again.';
    case 'no_name': return 'This wallet has no name yet. Check your name again.';
    default: return errorText(error);
  }
}

export function NamePanel() {
  const connected = useWalletStore(s => s.connected && !s.restoring);
  const wallet = useSessionWallet();
  const generation = useIdentityGeneration();
  const recheck = useWalletRecheck(generation);
  const { verifiedNames, boundGifts } = useAppSettings(connected);
  if (!connected || !verifiedNames) return null;
  return <WalletName key={generation} signedIn={!!wallet} boundGifts={boundGifts} recheck={recheck} />;
}

function WalletName({ signedIn, boundGifts, recheck }: {
  signedIn: boolean; boundGifts: boolean; recheck: ReturnType<typeof useWalletRecheck<undefined>>;
}) {
  const rules = useId();
  const session = identitySession();
  const { owner, setOwner, failed, retry } = useNameOwner(!!session);
  const network = useNetworkName();
  const [name, setName] = useState('');
  const [retryAt, setRetryAt] = useState(0);
  const wait = useRetrySeconds(retryAt);
  const [confirmed, setConfirmed] = useState(false);
  const [reservationUnknown, setReservationUnknown] = useState(false);
  const [visibilityUnconfirmed, setVisibilityUnconfirmed] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { busy, run } = useSingleFlight();

  const signIn = () => run(async () => {
    const generation = identityGeneration();
    setError(null);
    try {
      const result = await loginWithWallet();
      if (generation === identityGeneration()) setSessionToken(result.token);
    } catch (err) {
      setError(err);
    }
  });

  const update = (request: () => Promise<NameOwner>) => run(async () => {
    setError(null);
    try {
      setVisibilityUnconfirmed(false);
      setOwner(await request());
    } catch (err) {
      if (owner?.profile) {
        // The write may have succeeded before the server read back the profile.
        setVisibilityUnconfirmed(true);
        setOwner(null);
        retry();
      } else {
        if (err instanceof ApiError && err.retryAt) setRetryAt(err.retryAt);
        if (!(err instanceof ApiError) || err.isNetworkError || (err.status && err.status >= 500 && err.code !== 'not_checked')) {
          setReservationUnknown(true);
        } else {
          setError(err);
        }
      }
    }
  });

  if (session && !owner && !failed) return null;
  const { profile } = owner ?? {};
  const unchecked = session?.accountStatus === 'not checked';
  const unsupported = session?.accountStatus === 'unsupported signers';
  const cannotShow = !!profile && !profile.discoverable && !mayUseNames(session?.accountStatus);
  const needsSignIn = !unchecked && !unsupported && (!session || (!profile && session.accountStatus !== 'active') ||
    errorCode(error) === 'active_session_required');
  return (
    <section data-testid="name-panel" className="nn-panel">
      {recheck.message && <p role="alert">{recheck.message}</p>}
      <UncheckedSession onLate={recheck.late} onRenewed={() => recheck.renewed(undefined)} />
      {!session && signedIn && <p>Sign in again on Testnet to continue.</p>}
      {failed && (
        <p role="alert">
          {visibilityUnconfirmed ? 'We don’t know whether lookup is on. Check again to confirm your privacy setting.' : 'We couldn’t check your name.'}
          {' '}<button className="nn-link" onClick={retry}>Try again</button>
        </p>
      )}
      {owner && (
        <>
          <h2 className="nn-title">Your username</h2>
          <p data-testid="name-purpose">
            {boundGifts
              ? 'So people can send you gifts by name, without asking for your wallet address.'
              : 'So people can find you by name and keep you in their contacts.'}
          </p>
          {visibilityUnconfirmed && (
            <p role="alert">We couldn’t confirm the change. We checked your current setting again. If needed, try again.</p>
          )}
          <div className="nn-who">
            {profile && <p data-testid="your-name" className="nn-name break-all">{profile.name}</p>}
            <p data-testid="name-network">{network.label}</p>
            <p className="nn-signed">Your wallet shows this network as: {owner.network}</p>
            <p className="nn-address font-mono break-all">{owner.wallet}</p>
          </div>
          {!unchecked && <VerifiedMeaning />}
          {session?.accountStatus === 'pending activation' && (
            <p role="status">This wallet is pending activation.
              {profile ? ' Your name stays reserved.' : ' Activate it and sign in again before reserving a name.'}</p>
          )}
          {unsupported && (
            <p role="status" data-testid="name-none">
              {otherSigners}{profile ? 'your name stays reserved but no longer counts as verified.' : 'it cannot have a username.'}
            </p>
          )}
          {profile ? (
            <div className="nn-setting">
              <p>You cannot change or give up this name in this version.</p>
              <label className="nn-lookup">
                <input
                  type="checkbox" role="switch" data-testid="name-lookup-switch" className="nn-switch"
                  checked={profile.discoverable} hidden={busy}
                  disabled={busy || cannotShow} aria-describedby={cannotShow ? rules : undefined}
                  onChange={() => update(() => setNameVisibility(!profile.discoverable))}
                />
                {busy ? 'Updating full name lookup…' : `Full name lookup ${profile.discoverable ? 'on' : 'off'}`}
              </label>
              {cannotShow && (
                <p id={rules}>{unsupported ? 'This wallet cannot turn lookup on.' : 'You can turn lookup on once your wallet has been checked.'}</p>
              )}
              <p className="nn-text">When lookup is on, signed-in users who type the exact name (in any combination of capitals and lowercase) can see your name, wallet address and network.</p>
            </div>
          ) : session?.accountStatus === 'active' ? (
            <form className="nn-form" onSubmit={event => {
              event.preventDefault();
              if (!reservationUnknown && !wait && confirmed && validName(name)) update(() => reserveName(name));
            }}>
              <label className="nn-field">
                Username
                <input className="nn-input" data-testid="name-input" value={name} disabled={busy} aria-describedby={rules}
                  autoCapitalize="none" autoComplete="off" spellCheck={false}
                  onChange={event => { setName(event.target.value); setConfirmed(false); setError(null); }} />
              </label>
              {name && !validName(name) && <p role="alert" className="nn-problem">Use 2 to 24 letters A–Z or a–z, digits or underscores.</p>}
              <div id={rules} className="nn-rules">
                <p>One name per wallet per network. Use 2 to 24 ASCII letters, digits or underscores.</p>
                <p className="nn-text">For availability, capitals and lowercase count alike, 0 counts as o, and 1 and i count as l.
                  {' '}NovaGift, NovaGiftStudio, admin, support, official, help, security and team are reserved, including those variations.
                  {' '}For reserved words we ignore underscores. No name may contain NovaGift anywhere.</p>
                <p>Lookup starts off: people find your name only after you turn it on. Capitals don’t matter for lookup. All letters and digits must match.</p>
              </div>
              <label className="nn-agree">
                <input type="checkbox" data-testid="name-confirm" disabled={!validName(name) || busy}
                  checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
                <span>I understand that I cannot change, transfer, recover or give up {validName(name) ? <strong>{name}</strong> : 'this name'} in this version.</span>
              </label>
              <button type="submit" className="st-btn st-primary"
                disabled={busy || reservationUnknown || wait > 0 || !confirmed || !validName(name)} data-testid="name-reserve">
                {wait ? `Reserve name in ${wait}s` : 'Reserve name'}
              </button>
            </form>
          ) : !unchecked && !unsupported && session?.accountStatus !== 'pending activation' && (
            <p>Sign in again to check whether this wallet is active.</p>
          )}
        </>
      )}
      {!!error && <p role="alert" className="nn-problem">{refusal(error)}</p>}
      {reservationUnknown && (
        <p role="alert">We couldn’t confirm the answer. This name may already be reserved for your wallet.
          Reservations are permanent. Check your name before trying again.</p>
      )}
      {(reservationUnknown || ['name_unavailable', 'no_name'].includes(errorCode(error) ?? '')) && (
        <button className="nn-link" onClick={() => {
          setReservationUnknown(false);
          setError(null);
          setOwner(null);
          retry();
        }}>Check your name</button>
      )}
      {needsSignIn && (
        <button className="st-btn" disabled={busy} onClick={signIn}>
          {signedIn ? 'Sign in again' : 'Sign in with your wallet'}
        </button>
      )}
    </section>
  );
}
