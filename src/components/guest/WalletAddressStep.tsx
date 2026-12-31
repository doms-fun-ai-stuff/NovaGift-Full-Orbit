import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Clock3 } from 'lucide-react';
import type { PayoutGift, ReceiveAsset } from '@/api/guest.api';
import { formatAsset } from '@/lib/stellarAmount';
import { canOpenUsdcLine, type LineStage } from '@/services/usdcLine';
import { OpenUsdcLine } from './OpenUsdcLine';
import { ReceiveAssetChooser } from './ReceiveAssetChooser';
import { usePayoutOptions } from './usePayoutOptions';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useWalletStore } from '@/stores/useWalletStore';
import { DEV_WALLET_ID } from '@/lib/wallet/devWallet';
import { usesDevWallet } from '@/lib/wallet/devWalletSession';
import { isValidStellarAddress, normalizeAddress } from '@/lib/stellarAddress';
import { classifyWalletError } from '@/lib/wallet/walletProblems';
import './guest.css';

interface WalletAddressStepProps {
  amount: string;
  assetCode: string;
  /** The gift (its ticket code or link token), to ask whether it can arrive as USDC; null skips the question. */
  gift: PayoutGift | null;
  busy: boolean;
  checkingTicket?: boolean;
  /** What the button says while `checkingTicket` holds it. */
  checkingLabel?: string;
  retrySeconds?: number;
  /**
   * What the wait is for: a refused claim (the default), one that the server refused for what came from this internet
   * connection, or only a limited ticket check that sent nothing.
   */
  waitReason?: 'claim' | 'connection' | 'check';
  error?: string | null;
  /** Changing this number puts the choice back on XLM and asks again (after a refused USDC claim). */
  resetAssetSignal?: number;
  /**
   * Changing this number asks for the USDC quote again and leaves the guest's choice as it is (after a claim refused
   * because the quote changed). Confirm stays off until the new figures are shown: no tap confirms another asset.
   */
  requoteSignal?: number;
  /** An address the server refused because it can never receive this gift: it gets no "looks good" and no summary. */
  refusedAddress?: string | null;
  /** What the claim button says for the gift as it is; with USDC chosen it adds "as USDC". */
  confirmLabel: string;
  /** With USDC goes the minimum the review showed, so the server can refuse a claim whose quote now promises less. */
  onConfirm: (address: string, receiveAsset: ReceiveAsset, shownMinReceiveAtomic?: string, shownUsdcIssuer?: string) => void;
  /** Only active, eligible tickets offer a way to return without entering an address now. */
  reservation?: ReactNode;
  /** Recovery controls under the claim. */
  children?: ReactNode;
}

const ADDRESS_LENGTH = 56;
const WALLET_GONE =
  'The wallet this address came from is no longer connected here, so the address was removed. Paste an address, or use your own wallet.';
const DEV_WALLET_NOTE =
  'This is a throwaway test wallet that exists only in this browser. To use another wallet, paste its address.';

// Closing the wallet or declining is the guest's choice: no note. Other problems point back to pasting.
function walletNoteFor(error: string | undefined): string | null {
  const problem = classifyWalletError(error ?? '');
  if (!error || problem?.kind === 'rejected') return null;
  return `${problem?.message ?? 'Your wallet could not connect.'} You can also paste your address instead.`;
}

function addressHint(address: string, valid: boolean): string {
  if (!address) return 'Paste or type your Stellar address. It starts with G.';
  if (valid) return 'Address looks good.';
  if (address.length < ADDRESS_LENGTH) return `Keep going: a Stellar address has 56 characters (you have ${address.length}).`;
  return 'That is not a valid Stellar address. Check it for typos.';
}

/**
 * Where the gift goes. The guest always types, pastes or reviews the address
 * themselves, and sees exactly what will be paid where before confirming;
 * a connected wallet only fills the field in.
 */
export function WalletAddressStep({
  amount,
  assetCode,
  gift,
  busy,
  checkingTicket = false,
  checkingLabel = 'Checking ticket…',
  retrySeconds = 0,
  waitReason = 'claim',
  error,
  resetAssetSignal = 0,
  requoteSignal = 0,
  refusedAddress = null,
  confirmLabel,
  onConfirm,
  reservation,
  children,
}: WalletAddressStepProps) {
  const [address, setAddress] = useState('');
  // The wallet the button took the address in the field from, while the field still holds it untouched. An
  // address the guest typed, pasted or edited is theirs and has no wallet here (null).
  const [filledFrom, setFilledFrom] = useState<string | null>(null);
  // That wallet is this browser's throwaway one: made a moment ago, Stellar may not have opened its account yet.
  const [throwaway, setThrowaway] = useState(false);
  const [walletGone, setWalletGone] = useState(false);
  const [walletNote, setWalletNote] = useState<string | null>(null);
  // Even a disconnected guest gets the browser's temporary wallet when pressing this button in demo mode.
  const walletHelp = walletNote ?? (usesDevWallet()
    ? 'This button uses a temporary test wallet stored only in this browser. To use another wallet, paste its address above.'
    : null);
  const [connecting, setConnecting] = useState(false);
  // The guest put an address (or a part of one) in the field after pressing the button: that is their latest choice.
  const typedSince = useRef(false);
  const [receiveAsset, setReceiveAsset] = useState<ReceiveAsset>('XLM');
  // Set once USDC was withdrawn from a guest who had chosen it; only the guest's own next choice clears it.
  const [mustChoose, setMustChoose] = useState(false);
  // The connected wallet's USDC line (OpenUsdcLine): where that change is, and the address it was made for.
  const [lineStage, setLineStage] = useState<LineStage | null>(null);
  const [lineOpenedFor, setLineOpenedFor] = useState<string | null>(null);
  const [shownAgain, setShownAgain] = useState(0);
  const normalized = normalizeAddress(address);
  const valid = isValidStellarAddress(normalized);
  // Well formed but refused by the server (NovaGift's own payout address): treated as not yet usable until it changes.
  const refused = valid && !!refusedAddress && normalized === refusedAddress;
  const usable = valid && !refused;
  const waiting = retrySeconds > 0;
  const claiming = busy || checkingTicket;
  // While the wallet is asked for its USDC line nothing else here can be pressed or changed. Once NovaGift only looks for
  // the change on Stellar, the guest is free to go on in XLM.
  const held = lineStage !== null && lineStage !== 'looking';
  const locked = claiming || held;
  // The address is the connected wallet's own, as the page filled it in.
  const own = usable && filledFrom === normalized;
  const expected = usable && lineOpenedFor === normalized ? 'line' : own && throwaway ? 'account' : null;
  const { usdc, loading: quoting } = usePayoutOptions(usable ? normalized : null, gift, resetAssetSignal + requoteSignal, busy || waiting, {
    expected,
    again: shownAgain,
  });
  // The guest chose USDC and its quote is being asked for again: the review cannot say yet what a tap would confirm.
  const awaitingQuote = receiveAsset === 'USDC' && quoting;
  // The guest chose USDC and it is not on offer any more (the quote asked again came back without it, failed or
  // stalled). XLM is then the guest's to choose, with its amount, by a control of its own: never by the same button.
  const usdcWithdrawn = usable && receiveAsset === 'USDC' && !quoting && usdc.state !== 'available';
  // USDC counts only while the current address is offered it; otherwise the gift goes as XLM.
  const chosen: ReceiveAsset = usdc.state === 'available' ? receiveAsset : 'XLM';

  useEffect(() => {
    setReceiveAsset('XLM');
    setMustChoose(false);
  }, [resetAssetSignal, normalized]);
  // A quote that arrives after the page stopped waiting for it brings the chooser back, but confirms nothing by
  // itself: the guest was shown "USDC is not on offer" and has to choose again, XLM or USDC at the figures now shown.
  useEffect(() => {
    if (usdcWithdrawn) setMustChoose(true);
  }, [usdcWithdrawn]);
  // A refused USDC claim ends with "XLM is selected, so you can confirm again". That is about the choice it refused: once
  // the guest enters another address or chooses an asset, it is taken back. Any other answer stays as it is.
  const [usdcRefusal, setUsdcRefusal] = useState<'none' | 'stands' | 'past'>('none');
  const endRefusal = () => setUsdcRefusal((now) => (now === 'stands' ? 'past' : now));
  useEffect(() => {
    if (resetAssetSignal > 0) setUsdcRefusal('stands');
  }, [resetAssetSignal]);
  useEffect(endRefusal, [normalized]);
  const choose = (asset: ReceiveAsset) => {
    setReceiveAsset(asset);
    setMustChoose(false);
    endRefusal();
  };
  const confirm = () => {
    setUsdcRefusal('none');
    if (chosen === 'USDC' && usdc.state === 'available') onConfirm(normalized, chosen, usdc.minReceiveAtomic, usdc.issuer);
    else onConfirm(normalized, chosen);
  };
  // It binds only while the withdrawn choice is still USDC. A reset (a new address, an older refusal) puts the
  // choice on XLM and so ends it, also when both happen in the same render: the reset takes precedence.
  const needsChoice = mustChoose && receiveAsset === 'USDC';

  // A wallet that cannot take USDC yet may be able to when the guest comes back to this tab (the line was opened in the
  // wallet app or on the Swap page), so the question is asked again then, and never on a clock.
  const lookAgain = lineStage === null && (usdc.state === 'hint' || usdc.state === 'no_offer');
  useEffect(() => {
    if (!lookAgain) return;
    const onShown = () => {
      if (!document.hidden) setShownAgain((times) => times + 1);
    };
    document.addEventListener('visibilitychange', onShown);
    return () => document.removeEventListener('visibilitychange', onShown);
  }, [lookAgain]);

  // This page stays mounted when the browser's wallet changes (it is the guest's page, not the wallet's), so an
  // address the button took from a wallet is watched here: when that wallet signs out, or another one takes its
  // place, in this tab or another, the address leaves the field. The next person does not find it there.
  useEffect(() => {
    if (!filledFrom) return;
    const check = () => {
      const now = useWalletStore.getState();
      if (now.connected && now.publicKey === filledFrom) return;
      setFilledFrom(null);
      setAddress((held) => (normalizeAddress(held) === filledFrom ? '' : held));
      setWalletNote(null);
      setWalletGone(true);
    };
    check();
    return useWalletStore.subscribe?.(check);
  }, [filledFrom]);

  const fillFromWallet = async () => {
    typedSince.current = false;
    setConnecting(true);
    setWalletGone(false);
    try {
      const store = useWalletStore.getState();
      const restored = await store.restore();
      // Only an answer the wallet gives now counts: Freighter names its account when asked silently, and the
      // simulation's wallet is its own key. For any other wallet "restore" is just the address this browser
      // stored at an earlier visit, perhaps someone else's: the wallet itself is asked instead (review A4).
      const live = restored.connected && !!restored.publicKey && (restored.confirmed === true || useWalletStore.getState().walletType === DEV_WALLET_ID);
      const result = live ? restored : await store.connect();
      if (typedSince.current) return; // a wallet that answers late does not replace what the guest entered meanwhile
      if (!result.connected || !result.publicKey) {
        setWalletNote(walletNoteFor(result.error));
        return;
      }
      const isThrowaway = useWalletStore.getState().walletType === DEV_WALLET_ID;
      setAddress(result.publicKey);
      setFilledFrom(result.publicKey);
      setThrowaway(isThrowaway);
      setWalletNote(isThrowaway ? DEV_WALLET_NOTE : null);
    } catch {
      if (!typedSince.current) setWalletNote('Could not connect a wallet. Paste your address instead.');
    } finally {
      setConnecting(false);
    }
  };

  return (
    <div className="nv-guest-step">
      {/* What the page adds here (Save My Spot, for one) is away meanwhile, as the page takes it away during a claim. */}
      {!held && reservation}
      <p className="nv-guest-lead">
        Enter the Stellar address that should receive{' '}
        <strong data-testid="claim-amount" className="nv-guest-strong">
          {amount} {assetCode}
        </strong>
        .
      </p>

      {error && usdcRefusal !== 'past' && (
        <div
          data-testid="claim-error"
          role="alert"
          className="nv-guest-box is-bad"
        >
          {error}
        </div>
      )}

      <div className="nv-guest-field">
        <label htmlFor="wallet-address" className="nv-guest-label">
          Your Stellar address
        </label>
        <input
          id="wallet-address"
          data-testid="wallet-address-input"
          value={address}
          disabled={locked}
          onChange={(e) => {
            setAddress(e.target.value);
            setFilledFrom(null); // edited by hand: it is the guest's own now
            setWalletGone(false);
            setWalletNote(null);
          }}
          // Typing or pasting the same address again changes nothing that onChange sees, but it is the guest's own then too.
          onInput={(e) => {
            typedSince.current = e.currentTarget.value !== '';
            setFilledFrom(null);
          }}
          placeholder="G…"
          inputMode="text"
          autoCapitalize="characters"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={address !== '' && !usable}
          aria-describedby="wallet-address-hint"
          className="nv-guest-input font-mono"
        />
        <p id="wallet-address-hint" aria-live="polite" className="nv-guest-hint">
          {refused ? 'This address cannot receive the gift. Enter the address of your own Stellar wallet.' : addressHint(normalized, valid)}
        </p>
        {walletHelp && <p id="wallet-connect-help" className="nv-guest-note">{walletHelp}</p>}
        {walletGone && (
          <p data-testid="wallet-address-removed" role="status" className="nv-guest-note">
            {WALLET_GONE}
          </p>
        )}
        <button
          type="button"
          onClick={fillFromWallet}
          aria-describedby={walletHelp ? 'wallet-connect-help' : undefined}
          disabled={connecting || locked}
          className="nv-button secondary"
        >
          {connecting ? 'Connecting…' : 'Use my connected wallet'}
        </button>
      </div>

      {usable && <ReceiveAssetChooser choice={usdc} value={needsChoice ? null : chosen} onChange={choose} disabled={locked} elsewhere={!own} />}
      {own && usdc.state === 'hint' && canOpenUsdcLine(usdc.issuer, usdc.network) && (
        <OpenUsdcLine
          key={normalized}
          owner={normalized}
          issuer={usdc.issuer}
          network={usdc.network}
          disabled={claiming || connecting}
          onStage={setLineStage}
          onOpened={() => setLineOpenedFor(normalized)}
        />
      )}

      {usable && (
        <div data-testid="claim-review" className="nv-guest-box is-info">
          <p className="nv-guest-hint">You are claiming</p>
          <p className="nv-guest-amount">
            {amount} {assetCode}
          </p>
          {awaitingQuote ? (
            <p data-testid="claim-usdc-requoting" role="status" className="nv-guest-text">
              Getting a new USDC quote. Nothing can be confirmed until it is shown.
            </p>
          ) : usdcWithdrawn ? (
            <>
              <p data-testid="claim-usdc-withdrawn" role="status" className="nv-guest-text">
                USDC is not on offer for this gift right now. Nothing is sent until you choose.
              </p>
              <button type="button" data-testid="claim-choose-xlm" onClick={() => choose('XLM')} disabled={locked} className="nv-button secondary">
                Receive {amount} {assetCode} instead
              </button>
            </>
          ) : needsChoice ? (
            <p data-testid="claim-choose-again" role="status" className="nv-guest-text">
              A USDC quote has arrived after all. Choose XLM or USDC above. Nothing is sent until you do.
            </p>
          ) : chosen === 'USDC' && usdc.state === 'available' ? (
            <>
              <p className="nv-guest-text">
                delivered as USDC: at least {formatAsset(usdc.minReceiveAtomic, 'USDC')} at the current quote. The minimum is fixed
                when you confirm and shown on your receipt.
              </p>
              {/* Many assets are called USDC. The one that was quoted is named, and the claim is for that one only. */}
              <p data-testid="claim-usdc-issuer" className="nv-guest-small">
                USDC issued by <span className="font-mono break-all">{usdc.issuer}</span>
              </p>
              {/* Said before the choice is confirmed, with the amount: the payout worker pays XLM when USDC cannot be delivered. */}
              <p data-testid="claim-usdc-fallback" className="nv-guest-text">
                If USDC cannot be delivered, or cannot meet that minimum, when the payment is sent, NovaGift will try to pay you{' '}
                {amount} {assetCode} instead, and your receipt says so.
              </p>
            </>
          ) : (
            <p className="nv-guest-text">delivered as XLM</p>
          )}
          <p className="nv-guest-hint">to be paid to this address</p>
          <p className="font-mono break-all">{normalized}</p>
          <p className="nv-guest-small">Stellar payments cannot be reversed. Make sure this address is yours.</p>
        </div>
      )}

      {waiting && (
        <div
          data-testid="claim-retry"
          data-retry-seconds={retrySeconds}
          className="nv-guest-box is-warn is-row"
        >
          <Clock3 aria-hidden className="mt-0.5 size-5 shrink-0" />
          <div className="space-y-1">
            <p data-testid="claim-error" role="status" className="nv-guest-box-title">
              {waitReason === 'check' ? 'Too many checks' : 'Too many attempts'}
              {waitReason === 'connection' && ' from this internet connection'}. Please wait.
            </p>
            <p className="nv-guest-text">
              {waitReason === 'connection' && 'Guests on the same Wi-Fi are counted together. '}
              {waitReason === 'check' ? 'No claim is sent while you wait.' : 'The last attempt didn’t claim the gift.'}{' '}
              {/* The address is never stored, so after a reload the field is empty again. */}
              {normalized ? 'Keep your address here and confirm when the wait ends.' : 'Enter your address and confirm when the wait ends.'}
            </p>
          </div>
        </div>
      )}

      <button
        type="button"
        data-testid="claim-confirm"
        onClick={confirm}
        disabled={!usable || locked || waiting || connecting || awaitingQuote || usdcWithdrawn || needsChoice}
        className="nv-button w-full min-h-12 tabular-nums"
      >
        {checkingTicket ? checkingLabel : busy ? 'Claiming…' : waiting ? `Try again in ${retrySeconds} ${retrySeconds === 1 ? 'second' : 'seconds'}` : chosen === 'USDC' && !needsChoice ? `${confirmLabel} as USDC` : confirmLabel}
      </button>

      <NoWalletYet />

      {!held && children}
    </div>
  );
}

/** For a guest without a wallet. The settings, which name the network, are read once this is opened, not for every guest. */
function NoWalletYet() {
  const [open, setOpen] = useState(false);
  const { network } = useAppSettings(open);
  return (
    <details className="nv-guest-help" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer py-2">No Stellar wallet yet?</summary>
      {/* Nothing paid on the simulation reaches a wallet app: nobody is sent to install one for it. */}
      {network === 'simulated' ? (
        <p>
          This is the local simulation: a wallet app does not show its gifts, so there is nothing to install.
          {usesDevWallet() && ' To try it, press “Use my connected wallet”: it fills in a temporary test wallet.'}
        </p>
      ) : (
      <ul className="ml-4 list-disc space-y-1">
        <li>
          Install a{' '}
          <a href="https://stellar.org/ecosystem/projects?tag=wallet" target="_blank" rel="noreferrer" className="nv-guest-link">
            Stellar wallet
          </a>{' '}
          such as{' '}
          <a href="https://varialwallet.com" target="_blank" rel="noreferrer" className="nv-guest-link">
            Varial (formerly Freighter)
          </a>
          , then paste its address above.
        </li>
        {network === 'testnet' && (
          <li>In Varial, open Settings, then Network, and choose Test Net. On another network the wallet does not show this gift.</li>
        )}
      </ul>
      )}
    </details>
  );
}
