import { lazy, Suspense, useLayoutEffect, useRef, useState, type ComponentType } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Download, Ticket, Wallet, X } from 'lucide-react';
import { passNftEnabled } from '@/api/ticketNft';
import { souvenir, type Face } from './visual/ticket';
import { PassInfo } from './PassActions';
import { canShowTicket } from './passPhase';
import { download, infoTitles, type InfoSheet } from './passModel';
import { ImprintDetail } from './visual/ImprintDetail';
import type { NftEntryProps } from './nft/NftEntry';
import type { SaveAsNftProps } from './nft/SaveAsNft';
import type { usePassWallet } from './usePassWallet';

export type Sheet = InfoSheet | 'device' | 'perk' | 'imprint' | 'nft';
export type WalletState = ReturnType<typeof usePassWallet>;
const titles = {
  imprint: 'Raised clover',
  ...infoTitles,
  device: 'On this device',
  perk: 'Your keepsake',
  nft: 'Save as NFT',
};

// Fetched only when rendered, so never while the pilot flag is off. If a file cannot be fetched,
// the keepsake sheet simply goes without it.
const NftEntry = lazy<ComponentType<NftEntryProps>>(() =>
  import('./nft/NftEntry').catch(() => ({ default: () => null }))
);
const SaveAsNft = lazy<ComponentType<SaveAsNftProps>>(() =>
  import('./nft/SaveAsNft').catch(() => ({ default: NftUnavailable }))
);
function NftUnavailable() {
  return (
    <p role="alert">
      Save as NFT is not available right now. Your stub and souvenir are safe in NovaPass.
    </p>
  );
}

export function PassDialog({
  wallet,
  leather,
  face,
  sheet,
  show,
}: {
  wallet: WalletState;
  leather: number;
  face: Face;
  sheet: Sheet;
  show: (value: Sheet | null) => void;
}) {
  const { pass, active, busy, read, otherDeviceHolder } = wallet;
  const { event, keepsake } = pass;
  const ref = useRef<HTMLDialogElement>(null);
  const [exporting, setExporting] = useState(false);
  const [failed, setFailed] = useState(false);
  const close = () => show(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    // Close while the dialog is still mounted so the browser restores focus.
    return () => el.close();
  }, []);
  async function savePrint() {
    if (exporting || !keepsake) return;
    setExporting(true);
    setFailed(false);
    try {
      download(await souvenir(face), 'NovaGift-keepsake.png');
    } catch {
      setFailed(true);
    } finally {
      setExporting(false);
    }
  }
  return (
    <dialog
      ref={ref}
      className={sheet === 'imprint' ? 'pw-dialog pw-imprint-dialog' : 'pw-dialog'}
      aria-labelledby="pw-title"
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div>
        <div className="pw-row">
          <h2 id="pw-title">{titles[sheet]}</h2>
          <button className="pw-icon" aria-label="Close" onClick={close}>
            <X />
          </button>
        </div>
        {sheet === 'imprint' && <ImprintDetail leather={leather} />}
        {(sheet === 'entry' ||
          sheet === 'reentry' ||
          sheet === 'calendar' ||
          sheet === 'details') && (
          <PassInfo
            sheet={sheet}
            event={event}
            guest={pass.guest}
            phase={wallet.phase}
            now={wallet.now}
            show={show}
          />
        )}
        {sheet === 'details' && (
          <>
            {active === pass.edition && canShowTicket(wallet.phase) && (
              <Link
                className="pw-link"
                to="/ticket?classic=1"
                target={window.parent !== window ? '_blank' : undefined}
                rel="noopener noreferrer"
              >
                Print ticket or manage RSVP <ArrowUpRight />
              </Link>
            )}
            <button className="pw-link" onClick={() => show('device')}>
              <Wallet />
              {pass.remembered ? 'Manage saved passes' : 'Remember this pass'}
            </button>
          </>
        )}
        {sheet === 'device' && (
          <>
            <p>
              Remember each invitation you open to see your passes together at /passes for up to 30
              days. Anyone using this browser can view them. Only save on a private device.
            </p>
            {otherDeviceHolder && (
              <p>
                Another guest has saved passes here. Use a private window for your own collection.
              </p>
            )}
            {active === pass.edition && !pass.remembered && !otherDeviceHolder && (
              <button
                className="pw-btn pw-primary"
                disabled={busy}
                onClick={() => {
                  close();
                  void read('remember');
                }}
              >
                Remember this pass
              </button>
            )}
            <button
              className="pw-link"
              disabled={busy}
              onClick={() => {
                close();
                void read('forget');
              }}
            >
              Forget all passes on this device
            </button>
          </>
        )}
        {sheet === 'perk' && keepsake && (
          <>
            <div className="pw-gold">
              <Ticket /> Edition {face.edition} · v{keepsake.version}
            </div>
            <h3>{face.name}</h3>
            <p>{keepsake.perk}</p>
            <button
              className="pw-btn pw-primary"
              disabled={exporting}
              onClick={() => void savePrint()}
            >
              <Download />
              {exporting ? 'Preparing print…' : 'Save souvenir'}
            </button>
            {failed && <p role="alert">Could not prepare the print. Please try again.</p>}
            <p className="pw-hint">
              A PNG with your artwork and gold stamp. No entry code or private link.
            </p>
            {passNftEnabled() && (
              <Suspense fallback={null}>
                <NftEntry edition={pass.edition} open={() => show('nft')} />
              </Suspense>
            )}
          </>
        )}
        {sheet === 'nft' && keepsake && passNftEnabled() && (
          <Suspense fallback={null}>
            <SaveAsNft
              edition={pass.edition}
              timeZone={event.timeZone}
              close={close}
              setMessage={wallet.setMessage}
            />
          </Suspense>
        )}
      </div>
    </dialog>
  );
}
