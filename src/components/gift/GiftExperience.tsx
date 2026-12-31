import { useEffect, useRef, type ReactNode, type Ref } from 'react';
import { ArrowLeft, FastForward, Gift, MailOpen, RotateCcw } from 'lucide-react';
import { formatDecimalAmount } from '@/lib/stellarAmount';
import type { Presentation } from '@/lib/presentation';
import { GiftStage } from './GiftStage';
import { useReveal } from './useReveal';
import { familyOf, label } from './editions';

type GiftProps = {
  design: Presentation;
  amount?: string;
  asset?: string;
  message?: string;
  senderName?: string;
  preview?: () => void;
  children?: ReactNode;
  deadline?: string;
  status?: string;
  terminal?: boolean;
  initiallyOpen?: boolean;
  /** Seen sealed first, then open by itself. The words and the claim step are there from the start (initiallyOpen). */
  sealedFirst?: boolean;
  /** The gift has begun to open by itself, or was opened before it did. */
  onOpened?: () => void;
  /** The place of the claim step, and of its result once the claim is made. */
  claimRef?: Ref<HTMLDivElement>;
};

export function GiftExperience({
  design,
  amount,
  asset,
  message,
  senderName,
  preview,
  children,
  deadline,
  status,
  terminal,
  initiallyOpen,
  sealedFirst,
  onOpened,
  claimRef,
}: GiftProps) {
  const player = useReveal(design, initiallyOpen, sealedFirst);
  const { phase, opensItself } = player;
  const sealed = opensItself && phase === 'closed';
  const seen = phase === 'open';
  const show = player.revealed || !!terminal;
  const playing = phase === 'opening' || (player.celebrating && design.celebration !== 'none');
  const canReplay = player.motion && (design.reveal === 'unfold' || design.celebration !== 'none');
  const { skip } = player;
  useEffect(() => {
    if (terminal && (playing || sealed)) skip();
  }, [terminal, playing, sealed, skip]);
  const opened = useRef(onOpened);
  useEffect(() => {
    if (opensItself && !sealed) opened.current?.();
  }, [opensItself, sealed]);
  const Heading = preview ? 'h2' : 'h1';
  // Keep wallet state outside the player and mounted throughout replays.
  return (
    <div className="nv-experience">
      {preview && (
        <div className="nv-title">
          <div>
            <h1>Recipient preview</h1>
            <p>Preview only. No gift will be sent.</p>
          </div>
          <button type="button" className="nv-button secondary nv-back" onClick={preview}>
            <ArrowLeft size={16} />
            Back to design
          </button>
        </div>
      )}
      <div className="nv-showcase">
        <GiftStage design={design} player={player} received={!preview} />
        <div className="nv-panel nv-reveal">
          <div className="nv-eyebrow">{label(design).name}</div>
          <Heading>
            {terminal
              ? status
              : show
                ? 'A gift for you'
                : senderName
                  ? 'A gift from ' + senderName
                  : 'You have a gift'}
          </Heading>
          <div aria-live="polite" className="nv-message">
            {show && (
              <>
                {amount && asset && <strong>{formatDecimalAmount(amount, asset)}</strong>}
                {message && <blockquote>{message}</blockquote>}
                {senderName && <p>From {senderName}</p>}
              </>
            )}
          </div>
          {/* Above an open claim step the button keeps one size in every moment, so that it never moves the step. */}
          {!terminal && ((phase === 'closed' && !sealed) || playing || canReplay) && (
            <button
              type="button"
              className={initiallyOpen || (seen && !playing) ? 'nv-link' : playing ? 'nv-button secondary' : 'nv-button'}
              onClick={playing || sealed ? skip : player.play}
            >
              {playing || sealed ? (
                <>
                  <FastForward size={16} />
                  Skip animation
                </>
              ) : seen ? (
                <>
                  <RotateCcw size={15} />
                  Replay animation
                </>
              ) : (
                <>
                  {familyOf(design) === 'heirloom' || design.wrap === 'present' ? (
                    <Gift size={18} />
                  ) : (
                    <MailOpen size={18} />
                  )}
                  Open gift
                </>
              )}
            </button>
          )}
          {!terminal && !show && <p className="nv-muted">Opening only reveals the gift.</p>}
          {preview && seen && (
            <p className="nv-muted">Recipients can claim separately with their wallet.</p>
          )}
          {deadline && (
            <p className="nv-muted">
              Gift deadline · <time dateTime={deadline}>{new Date(deadline).toLocaleString()}</time>
            </p>
          )}
          {!terminal && status && (
            <p role="status" className="nv-muted">
              {status}
            </p>
          )}
          {children && (
            <div ref={claimRef} hidden={!show} className="nv-claim">
              {children}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function Preview({
  close,
  ...gift
}: Omit<GiftProps, 'preview' | 'children'> & { close: () => void }) {
  useEffect(() => {
    const top = window.scrollY;
    window.scrollTo(0, 0);
    return () => window.scrollTo(0, top);
  }, []);
  return <GiftExperience {...gift} preview={close} />;
}
