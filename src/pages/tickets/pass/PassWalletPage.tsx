import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigationType } from 'react-router-dom';
import QRCode from 'qrcode';
import {
  ArrowLeft,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  MapPin,
  Moon,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  Sun,
  Ticket,
  Wallet,
  X,
  ZoomIn,
} from 'lucide-react';
import { useTheme } from '@/contexts/ThemeContext.helpers';
import { formatInZone } from '../ticketPresentation';
import { removeCalendarEntry } from '../../../../server/src/shared/calendar';
import { PassActions } from './PassActions';
import { EventTimes } from './EventTimes';
import { PassStage } from './visual/PassStage';
import { artworks, leathers, faceFor, saveStyle } from './passModel';
import { canShowTicket, passPhase } from './passPhase';
import { usePassWallet } from './usePassWallet';
import { PassDialog, type Sheet, type WalletState } from './PassDialog';
import { canReview, fromOverview, previewUrl, usePreviewFrame } from './usePreviewFrame';
import './wallet.css';
import './clover-wallet.css';

type View = 'wallet' | 'face' | 'qr';
function useMotion() {
  const [reduced, set] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [hidden, setHidden] = useState(document.hidden);
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => set(media.matches);
    const update = () => setHidden(document.hidden);
    media.addEventListener('change', change);
    document.addEventListener('visibilitychange', update);
    return () => {
      media.removeEventListener('change', change);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  return { reduced, hidden };
}

function PassDisplay({ wallet }: { wallet: WalletState }) {
  const { passes, index, pass, select, stamp, setMessage } = wallet;
  const [presentation, present] = useState<{ edition: string; view: View; code?: string | null }>();
  const location = useLocation();
  const navigation = useNavigationType();
  // Keep a sheet through the switch to directions. A new edition, admission,
  // cancellation or closure ends the interaction that belonged to the old state.
  const scope = [
    pass.edition,
    pass.event.status,
    pass.guest.status,
    pass.guest.code,
    pass.guest.checkedInAt,
    wallet.phase === 'closed',
  ].join('/');
  // The keepsake is the guest's own from admission on. Neither the end of the event nor its cancellation may
  // take its sheet away, least of all "Save as NFT" while a wallet is being asked.
  const keepsakeScope = [pass.edition, pass.guest.checkedInAt].join('/');
  const scopeOf = (sheet: Sheet | null) => (sheet === 'perk' || sheet === 'nft' ? keepsakeScope : scope);
  const [dialog, openDialog] = useState<{ scope: string; sheet: Sheet | null } | undefined>(() =>
    navigation === 'PUSH' &&
    location.state?.openKeepsakeFor === pass.event.id &&
    pass.edition === wallet.active &&
    pass.guest.checkedInAt &&
    pass.keepsake
      ? { scope: keepsakeScope, sheet: 'perk' }
      : undefined
  );
  const view =
    presentation?.edition === pass.edition &&
    (presentation.view !== 'qr' || presentation.code === pass.guest.code)
      ? presentation.view
      : 'wallet';
  const setView = (view: View) => present({ edition: pass.edition, view, code: pass.guest.code });
  const sheet = dialog && dialog.scope === scopeOf(dialog.sheet) ? dialog.sheet : null;
  const setSheet = (sheet: Sheet | null) => openDialog({ scope: scopeOf(sheet), sheet });
  const [paused, pause] = useState(false);
  const { reduced, hidden } = useMotion();
  const [leather, setLeather] = useState(wallet.leather ?? 0);
  const [imprint, setImprint] = useState<'clover' | 'signature'>('clover');
  const inspect = imprint === 'clover' ? () => setSheet('imprint') : undefined;
  const [choices, setChoices] = useState<Record<string, number>>({});
  const [qr, setQr] = useState<{ edition: string; code: string; src: string }>();
  const stage = useRef<HTMLDivElement>(null);
  const code = canShowTicket(wallet.phase) ? pass.guest.code : null;
  const faces = useMemo(
    () => passes.map((p) => faceFor(p, choices[p.edition] ?? p.artwork)),
    [passes, choices]
  );
  const notSaved = () =>
    setMessage('Appearance changed for this visit only. Reconnect and choose again to save it.');
  const face = faces[index];
  const count = passes.length;
  const step = (delta: number) => select((index + delta + count) % count);
  const showing = view === 'qr' && !code ? 'face' : view;
  function toggleView(v: View) {
    if (v === 'qr' && !canShowTicket(passPhase(pass.event, pass.guest, wallet.now()))) return;
    setView(v);
    if (v !== 'wallet' && stage.current && stage.current.getBoundingClientRect().top < 0) {
      stage.current.scrollIntoView({ block: 'start', behavior: reduced ? 'instant' : 'smooth' });
    }
  }
  useEffect(() => {
    if (!code) {
      setQr(undefined);
      return;
    }
    let live = true;
    QRCode.toDataURL(code, {
      errorCorrectionLevel: 'M',
      margin: 4,
      scale: 18,
      color: { dark: '#000000', light: '#ffffff' },
    })
      .then((src) => {
        if (live) setQr({ edition: pass.edition, code, src });
      })
      .catch(() => {
        if (live)
          setMessage('Could not display this code. Reload or ask staff to look up your name.');
      });
    return () => {
      live = false;
    };
  }, [code, pass.edition, setMessage]);
  useEffect(() => {
    if (stamp === pass.edition) {
      openDialog(undefined);
      present({ edition: pass.edition, view: 'face' });
    }
  }, [stamp, pass.edition]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        sheet ||
        e.defaultPrevented ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        (e.target instanceof HTMLElement && e.target.closest('select, input, textarea, dialog'))
      )
        return;
      if (e.key === 'Escape') present({ edition: '', view: 'wallet' });
      if (view !== 'wallet' || count < 2 || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.preventDefault();
      select((index + count + (e.key === 'ArrowLeft' ? -1 : 1)) % count);
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [index, count, sheet, select, view]);

  return (
    <>
      <main className="pw-main">
        <div className="pw-visual" ref={stage} data-view={showing}>
          <PassStage
            faces={faces}
            selected={index}
            leather={leather}
            imprint={imprint}
            view={showing}
            paused={paused || hidden || !!sheet || showing === 'qr'}
            reduced={reduced}
            qr={qr?.edition === pass.edition && qr.code === code ? qr.src : undefined}
            animateStamp={stamp === pass.edition}
            onOpen={() => toggleView(showing === 'wallet' ? 'face' : 'wallet')}
            onInspect={inspect}
            onSelect={select}
          />
          {showing === 'wallet' && count > 1 && (
            <nav className="pw-paging" aria-label="Passes">
              <button className="pw-icon" aria-label="Previous pass" onClick={() => step(-1)}>
                <ChevronLeft />
              </button>
              {count <= 6 ? (
                <div>
                  {passes.map((p, i) => (
                    <button
                      key={p.edition}
                      aria-label={'Select ' + p.event.name}
                      aria-pressed={i === index}
                      onClick={() => select(i)}
                    >
                      <i />
                    </button>
                  ))}
                </div>
              ) : (
                <span>
                  {index + 1} / {count}
                </span>
              )}
              <button className="pw-icon" aria-label="Next pass" onClick={() => step(1)}>
                <ChevronRight />
              </button>
            </nav>
          )}
          {showing !== 'wallet' && (
            <button className="pw-link pw-back" onClick={() => toggleView('wallet')}>
              <ArrowLeft />
              Back to wallet
            </button>
          )}
        </div>
        <section className="pw-info" aria-labelledby="pw-event">
          <div aria-live="polite" aria-atomic="true">
            <div className="pw-label">
              <Ticket />
              {face.access}
              <i />
              {face.edition}
            </div>
            <h1 id="pw-event">{face.name}</h1>
          </div>
          <div className="pw-meta">
            <p>
              <CalendarDays />
              <EventTimes event={pass.event} />
            </p>
            <p>
              <MapPin />
              {pass.event.venue}
            </p>
            {showing !== 'wallet' && (
              <p>
                <Ticket />
                {face.holder}
                {!face.admitted && pass.event.entrance ? ' · ' + pass.event.entrance : ''}
              </p>
            )}
            {pass.event.identityCheck && !face.admitted && (
              <p>
                <ShieldCheck />
                Bring matching photo ID
              </p>
            )}
          </div>
          {pass.guest.checkedInAt && (
            <div role="status" className="pw-arrived">
              <Check />
              Admitted {formatInZone(pass.guest.checkedInAt, pass.event.timeZone, 'h:mm a zzz')}
              {pass.guest.gate ? ' · ' + pass.guest.gate : ''}
            </div>
          )}
          {pass.event.status === 'CANCELLED' ? (
            <p role="status">This event was cancelled. {removeCalendarEntry}</p>
          ) : pass.guest.status === 'CANCELLED' ? (
            <p role="status">Your place was cancelled. {removeCalendarEntry}</p>
          ) : wallet.phase === 'closed' && !face.admitted ? (
            <p role="status" data-testid="pass-ended">
              {/* The clock alone does not know of an entry in the last seconds. Only an answer given after the end does. */}
              This event has ended.{pass.event.status === 'CLOSED' && ' No check-in was recorded.'}
            </p>
          ) : wallet.phase === 'unavailable' ? (
            <p role="status">Entry unavailable. Check with event staff.</p>
          ) : null}
          <PassActions
            event={pass.event}
            guest={pass.guest}
            phase={wallet.phase}
            now={wallet.now}
            showingQr={showing === 'qr'}
            showTicket={() => toggleView(showing === 'qr' ? 'face' : 'qr')}
            keepsake={pass.keepsake ? () => setSheet('perk') : undefined}
            onSheet={setSheet}
          />
          {showing !== 'qr' && (
            <div className="pw-custom">
              <div className="pw-row">
                <div>
                  Wallet style<strong>{leathers[leather]}</strong>
                </div>
                <div className="pw-swatches" role="group" aria-label="Wallet style">
                  {leathers.map((name, i) => (
                    <button
                      aria-label={name}
                      title={name}
                      key={name}
                      aria-pressed={leather === i}
                      onClick={() => {
                        setLeather(i);
                        void saveStyle(pass.edition, { leather: i }).catch(notSaved);
                        setView('wallet');
                      }}
                    >
                      <i style={{ backgroundImage: 'url(/pass-art/front' + i + '.webp)' }} />
                    </button>
                  ))}
                </div>
              </div>
              <div className="pw-row">
                {inspect ? (
                  <button
                    type="button"
                    className="pw-link pw-inspect"
                    aria-label="Inspect wallet imprint"
                    aria-haspopup="dialog"
                    onClick={inspect}
                  >
                    Wallet imprint <ZoomIn aria-hidden="true" />
                  </button>
                ) : (
                  'Wallet imprint'
                )}
                <div className="pw-imprints" role="group" aria-label="Wallet imprint">
                  {(['clover', 'signature'] as const).map((mark) => (
                    <button
                      key={mark}
                      type="button"
                      aria-pressed={mark === imprint}
                      onClick={() => {
                        setImprint(mark);
                        setView('wallet');
                      }}
                    >
                      {mark === 'clover' ? 'Clover' : 'Signature'}
                    </button>
                  ))}
                </div>
              </div>
              <label className="pw-row">
                Pass artwork
                <span className="pw-select">
                  <select
                    aria-label="Pass artwork"
                    value={face.artwork}
                    onChange={(e) => {
                      const value = Number(e.target.value);
                      setChoices({ ...choices, [pass.edition]: value });
                      void saveStyle(pass.edition, { artwork: value }).catch(notSaved);
                    }}
                  >
                    {artworks.map((name, i) => (
                      <option value={i} key={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                  <ChevronDown />
                </span>
              </label>
            </div>
          )}
          {showing === 'qr' && (
            <p className="pw-hint">
              Present this code at the door. Keep the screen open while staff verify entry.
            </p>
          )}
        </section>
      </main>
      <footer className="pw-footer">
        <button className="pw-link" onClick={() => setSheet('device')}>
          <Wallet />
          {pass.remembered ? 'Saved on device' : 'Device settings'}
        </button>
        {reduced ? (
          <span>Reduced motion</span>
        ) : (
          <button className="pw-link" onClick={() => pause(!paused)}>
            {paused ? <Play /> : <Pause />}
            {paused ? 'Play motion' : 'Pause motion'}
          </button>
        )}
      </footer>
      {sheet && (
        <PassDialog leather={leather} wallet={wallet} sheet={sheet} face={face} show={setSheet} />
      )}
    </>
  );
}

export default function PassWalletPage() {
  const wallet = usePassWallet();
  const { theme, toggleTheme } = useTheme();
  const root = useRef<HTMLDivElement>(null);
  const { inShell, ink } = usePreviewFrame(root);
  const dark = inShell ? ink : theme === 'dark';
  useEffect(() => {
    document.title = 'Clover Passes · NovaGift';
  }, []);
  return (
    <div ref={root} className="pass-wallet ng-clover" data-ink={dark} data-embedded={inShell}>
      {!inShell && (
        <header className="pw-header">
          <div>
            <div className="pw-brand">
              {canReview ? (
                <>
                  <img src="/NovaGift-Signature.svg" width="100" height="55" alt="NovaGift" />
                  <a className="pw-link" href={previewUrl(fromOverview ? 'passes' : 'overview')}>
                    <ArrowLeft />
                    {fromOverview ? 'Back to NovaGift' : 'Overview'}
                  </a>
                </>
              ) : (
                <>
                  <Link className="pw-link" to="/home" aria-label="Back to NovaGift">
                    <ArrowLeft />
                    <img src="/NovaGift-Signature.svg" width="100" height="55" alt="" />
                  </Link>
                  <span>Clover Passes</span>
                </>
              )}
            </div>
            <button
              className="pw-icon"
              aria-label={dark ? 'Use light mode' : 'Use Ink dark mode'}
              onClick={toggleTheme}
            >
              {dark ? <Sun /> : <Moon />}
            </button>
          </div>
        </header>
      )}
      {wallet.pending && (
        <div className="pw-alert" role="status">
          Verification pending. Reconnect to confirm entry.
          <button onClick={() => void wallet.read()}>
            <RefreshCw /> Retry
          </button>
        </div>
      )}
      {wallet.message && (
        <div className="pw-alert" role="status">
          {wallet.message}
          <button aria-label="Dismiss" onClick={() => wallet.setMessage('')}>
            <X />
          </button>
        </div>
      )}
      {wallet.pass ? (
        <PassDisplay key={wallet.holder} wallet={wallet} />
      ) : (
        <main className="pw-empty">
          <Wallet />
          {wallet.loading ? (
            <h1 role="status">Loading passes…</h1>
          ) : wallet.terminal || wallet.passes.length ? (
            <>
              <h1>{wallet.terminal?.event.name ?? 'Choose a pass'}</h1>
              {wallet.terminal && (
                <>
                  <EventTimes event={wallet.terminal.event} />
                  {wallet.terminal.event.status === 'CANCELLED' ? (
                    <p>This event was cancelled. {removeCalendarEntry}</p>
                  ) : wallet.terminal.status === 'CANCELLED' ? (
                    <p>Your place was cancelled. {removeCalendarEntry}</p>
                  ) : (
                    <p data-testid="pass-ended">This event has ended. No check-in was recorded.</p>
                  )}
                  <PassActions event={wallet.terminal.event} phase="unavailable" now={wallet.now} />
                </>
              )}
              {wallet.passes.map((pass, index) => (
                <button className="pw-btn" key={pass.edition} onClick={() => wallet.select(index)}>
                  Select {pass.event.name}
                </button>
              ))}
            </>
          ) : (
            <>
              <h1>{wallet.pending ? 'Passes unavailable' : 'No passes here yet'}</h1>
              <p>Open the private link in your invitation to get your ticket.</p>
              {canReview && !wallet.pending && (
                <a
                  className="pw-btn pw-primary"
                  href="http://127.0.0.1:32805/"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Try sample passes
                </a>
              )}
              <Link
                className={canReview ? 'pw-link' : 'pw-btn pw-primary'}
                to="/ticket"
                target={inShell ? '_blank' : undefined}
                rel="noopener noreferrer"
              >
                Find your ticket
              </Link>
            </>
          )}
        </main>
      )}
    </div>
  );
}
