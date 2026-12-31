import type { ReceiveAsset } from '@/api/guest.api';
import { CIRCLE_TESTNET_USDC_ISSUER } from '@/config/studioUsdc';
import { formatAsset } from '@/lib/stellarAmount';
import type { UsdcChoice } from './usePayoutOptions';
import './guest.css';

interface ReceiveAssetChooserProps {
  choice: UsdcChoice;
  /** null: neither is selected, and the guest has to pick one (after USDC was withdrawn and came back). */
  value: ReceiveAsset | null;
  onChange: (asset: ReceiveAsset) => void;
  disabled?: boolean;
  /** The address is not the connected wallet's own, so this page cannot add the trustline: say where else that can be done. */
  elsewhere?: boolean;
}

const option = 'nv-guest-option';

/**
 * XLM or USDC, for a wallet that can hold USDC. XLM is preselected; USDC is
 * converted from the gift's XLM on Stellar's exchange when the payment is sent.
 */
export function ReceiveAssetChooser({ choice, value, onChange, disabled, elsewhere = false }: ReceiveAssetChooserProps) {
  if (choice.state === 'hint') {
    return (
      <p data-testid="receive-usdc-hint" className="nv-guest-hint">
        Your wallet could also receive USDC after adding a USDC trustline (a wallet setting that lets it hold USDC). XLM needs no such setting.
        {/* The Swap page is there only with its switch on (App.tsx), works on Stellar Testnet only and adds Circle's test USDC
            only (lib/soroswap.ts). Named, not linked: the gift stays here. */}
        {elsewhere && choice.network === 'testnet' && choice.issuer === CIRCLE_TESTNET_USDC_ISSUER && import.meta.env.VITE_SOROSWAP_SWAP === 'true' &&
          ' NovaGift’s Swap page can add it too, with that wallet connected.'}
      </p>
    );
  }
  if (choice.state === 'waiting') {
    return choice.for === 'line' ? (
      <p data-testid="receive-usdc-opening" role="status" className="nv-guest-hint">
        Your wallet can hold USDC now. Getting a USDC quote…
      </p>
    ) : (
      <p data-testid="receive-usdc-waiting" role="status" className="nv-guest-hint">
        USDC can be offered once Stellar shows this new wallet. Looking again…
      </p>
    );
  }
  if (choice.state === 'no_offer') {
    return (
      <p data-testid="receive-usdc-no-offer" role="status" className="nv-guest-hint">
        Your wallet can hold USDC now, but there is no USDC quote for this gift at the moment. You can take the gift as XLM.
      </p>
    );
  }
  if (choice.state !== 'available') return null;

  return (
    <fieldset data-testid="receive-asset" className="nv-guest-choice" disabled={disabled}>
      <legend className="nv-guest-label">Receive as</legend>
      <label className={option}>
        <input type="radio" name="receive-asset" data-testid="receive-asset-xlm" checked={value === 'XLM'} onChange={() => onChange('XLM')} className="mt-1" />
        <span>
          <span className="nv-guest-option-name">XLM</span>
          <span className="nv-guest-option-hint">The gift exactly as sent.</span>
        </span>
      </label>
      <label className={option}>
        <input type="radio" name="receive-asset" data-testid="receive-asset-usdc" checked={value === 'USDC'} onChange={() => onChange('USDC')} className="mt-1" />
        <span>
          <span className="nv-guest-option-name">USDC</span>
          <span data-testid="receive-estimate" className="nv-guest-option-hint">
            about {formatAsset(choice.estimateAtomic, 'USDC')}, at least {formatAsset(choice.minReceiveAtomic, 'USDC')}
          </span>
        </span>
      </label>
      {choice.network === 'simulated' ? (
        <p data-testid="receive-simulated-note" className="nv-guest-small">
          This is the local simulation: its exchange prices are simulated.
        </p>
      ) : (
        choice.pricesAreTestnet && (
          <p data-testid="receive-testnet-note" className="nv-guest-small">
            This is Stellar Testnet: its exchange prices are not real.
          </p>
        )
      )}
    </fieldset>
  );
}
