import { useEffect, useRef, useState } from 'react';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { TESTNET_MONEY } from '@/lib/ledgerName';
import { openUsdcLine, UsdcLineError, type LineRequest, type LineStage } from '@/services/usdcLine';
import { useWalletStore } from '@/stores/useWalletStore';
import './guest.css';

/**
 * What the change is for: the wallet connected here, whose address the page filled in, and the USDC and the ledger that the
 * server's answer for this gift and this address named.
 */
interface OpenUsdcLineProps extends LineRequest {
  /** The claim is under way, or a wallet is being connected: nothing else is started meanwhile. */
  disabled: boolean;
  /** Where the change is, so that the page can hold the claim's controls; null once it is over. */
  onStage: (stage: LineStage | null) => void;
  /** Stellar has the line. */
  onOpened: () => void;
}

const STAGES: Record<LineStage, string> = {
  checking: 'Reading your wallet on Stellar…',
  approving: 'Waiting for your wallet to sign, two minutes at most…',
  submitting: 'Your wallet signed. Waiting for Stellar to confirm…',
  looking: 'Stellar has not confirmed the change yet. Looking for it; it is not sent again…',
};

/** Which ledger the change is made on, as the chooser says it (ReceiveAssetChooser): the claim pages carry no other label. */
const LEDGER: Record<NonNullable<LineRequest['network']>, string> = {
  simulated: 'This is the local simulation: nothing here is on a real network.',
  testnet: TESTNET_MONEY,
};

/**
 * Under the trustline hint, for the connected wallet's own address only: one press, one signature, and the wallet can
 * hold USDC. It is no part of the claim. The page shows it only while the hint stands, so leaving the page or changing
 * the address, the gift or the wallet takes it away, and with it the permission to ask the wallet or to submit.
 */
export function OpenUsdcLine({ owner, issuer, network, disabled, onStage, onOpened }: OpenUsdcLineProps) {
  const { busy, run } = useSingleFlight();
  const [stage, setStage] = useState<LineStage | null>(null);
  const [problem, setProblem] = useState<{ message: string; hash: string | null } | null>(null);
  const here = useRef(false);
  const tellStage = useRef(onStage);
  useEffect(() => {
    tellStage.current = onStage;
  });
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      tellStage.current(null); // taken away in the middle: the page must not stay held
    };
  }, []);

  const mayAsk = () => {
    const { connected, publicKey } = useWalletStore.getState();
    return here.current && connected && publicKey === owner;
  };
  const show = (next: LineStage | null) => {
    if (!here.current) return;
    setStage(next);
    onStage(next);
  };
  const open = () =>
    run(async () => {
      setProblem(null);
      try {
        await openUsdcLine({ owner, issuer, network }, { mayAsk, onStage: show });
        if (here.current) onOpened();
      } catch (error) {
        const known = error instanceof UsdcLineError;
        if (here.current && !(known && error.problem === 'left')) {
          setProblem(known ? error : { message: 'USDC could not be added to your wallet just now. You can still take the gift as XLM.', hash: null });
        }
        if (!known) throw error; // a fault of ours: run() logs it
      } finally {
        show(null);
      }
    });

  const simulated = network === 'simulated' && ' (simulated)';
  return (
    <div className="nv-guest-field">
      <p id="receive-usdc-open-note" className="nv-guest-hint">
        Your wallet signs one small change. Stellar locks 0.5 XLM of its balance as a reserve (it is not charged), and the network fee is at most
        0.0001 XLM. Nothing is claimed yet.
      </p>
      {network && (
        <p id="receive-usdc-ledger" data-testid="receive-usdc-ledger" className="nv-guest-small">
          {LEDGER[network]}
        </p>
      )}
      <button
        type="button"
        data-testid="receive-usdc-open-line"
        aria-describedby={network ? 'receive-usdc-open-note receive-usdc-ledger' : 'receive-usdc-open-note'}
        onClick={open}
        disabled={disabled || busy}
        className="nv-button secondary"
      >
        Let this wallet hold USDC
      </button>
      {stage && (
        <p data-testid="receive-usdc-opening" role="status" className="nv-guest-hint">
          {STAGES[stage]}
          {simulated}
        </p>
      )}
      {problem && (
        <div data-testid="receive-usdc-open-error" role="alert" className="nv-guest-box is-bad">
          {problem.message}
          {problem.hash && (
            <p className="nv-guest-small">
              Transaction hash{simulated} <span className="font-mono break-all">{problem.hash}</span>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
