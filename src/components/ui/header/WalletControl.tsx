import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, LoaderCircle, Unplug } from 'lucide-react';
import { useToast } from '@/hooks/useToast.helpers';
import { shortAddress } from '@/lib/stellarAddress';
import { formatAddress } from '@/lib/utils/address';
import './wallet.css';

interface WalletControlProps {
  wallet: { publicKey: string } | null;
  connecting?: boolean;
  /** The button's one press: connects, or disconnects the wallet that is connected. */
  onPress: () => void;
  onCopy: () => void;
}

/**
 * Where a person begins: "Connect wallet" in words, and once connected the short address with a button beside it that
 * disconnects. One press either way, no menu. The browser journeys find the button by its class or its name, and read
 * the wallet from the tip ("Disconnect GABC...WXYZ"), so those stay as they are.
 */
export function WalletControl({ wallet, connecting = false, onPress, onCopy }: WalletControlProps) {
  // The notice that says why a connection failed is only drawn (Toast.tsx has no live region), so after a press on
  // this button the first new notice is also said here.
  const { toasts } = useToast();
  const newest = toasts?.at(-1);
  const pressed = useRef(false);
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (!pressed.current || !newest) return;
    pressed.current = false;
    setReason(newest.message);
  }, [newest]);

  const Icon = wallet ? Unplug : connecting ? LoaderCircle : ArrowRight;
  return (
    <div className="nova-wallet-switch">
      {wallet && (
        <span className="nh-address">
          <span className="sr-only">Connected wallet </span>
          {shortAddress(wallet.publicKey)}
        </span>
      )}
      <button
        className="nova-connect"
        type="button"
        aria-label={wallet ? 'Disconnect wallet' : connecting ? 'Connecting wallet' : 'Connect wallet'}
        disabled={connecting}
        onClick={() => {
          pressed.current = !wallet;
          setReason('');
          onPress();
        }}
      >
        <span className="nova-power" data-connected={!!wallet} aria-hidden="true">
          <Icon size={wallet ? 18 : 16} />
        </span>
        {!wallet && <span className="nh-words">{connecting ? 'Connecting…' : <>Connect<span className="nh-rest"> wallet</span></>}</span>}
      </button>
      {/* At the end of the page, not in here: an open dialog hides the page around a live region piece by piece, down
          to the region, and would take the header's buttons apart instead of hiding the header whole. */}
      {createPortal(
        <span className="sr-only" aria-live="polite">
          {wallet ? '' : connecting ? 'Connecting wallet' : reason}
        </span>,
        document.body
      )}
      <div className="nova-wallet-tip">
        {wallet ? (
          <>
            Disconnect {formatAddress(wallet.publicKey)} ·{' '}
            <button type="button" onClick={onCopy}>
              Copy address
            </button>
          </>
        ) : (
          <>
            Connect ·{' '}
            <a href="https://stellar.org/ecosystem/projects?tag=wallet" target="_blank" rel="noopener noreferrer">
              Find a wallet
            </a>
          </>
        )}
      </div>
    </div>
  );
}
