import type { NameMatch } from '@/api/names.api';
import { NETWORK_PASSPHRASE } from '@/config/stellar';
import { useNetworkName } from '@/hooks/useNetworkName';
import './names.css';

/** Keep all three values visible together before the caller offers confirmation. */
export function NameConfirmation({ match }: { match: NameMatch }) {
  // Named as everywhere else; a network that is not the application's own keeps the name it came with.
  const { label } = useNetworkName();
  return (
    <dl data-testid="name-confirmation" className="nn-match" aria-live="polite">
      <dt>Username</dt>
      <dd className="nn-name break-all">{match.name}</dd>
      <dt>Network</dt>
      <dd>{match.network === NETWORK_PASSPHRASE ? label : match.network}</dd>
      <dt>Wallet address</dt>
      <dd className="nn-address font-mono break-all select-all">{match.wallet}</dd>
    </dl>
  );
}
