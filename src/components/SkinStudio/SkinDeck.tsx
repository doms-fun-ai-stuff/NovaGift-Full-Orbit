import { useState, type CSSProperties } from 'react';
import { ChevronLeft, ChevronRight, FlipHorizontal2, Heart, LockKeyhole } from 'lucide-react';
import { type edition, finishKey, label, palette } from '../gift/editions';
import { StaticGift } from '../gift/StaticGift';
import type { Editor } from '../gift/useDesign';
import { useDeckMotion } from './useDeckMotion';
import { fanOffset, positionInFan } from './deckTransition';
import { cardName, lockReason } from './lockReason';
import { UnlockProgress } from './UnlockProgress';
import './deck.css';

const pad = (value: number) => String(value).padStart(2, '0');
/** A kind has five or six designs. A longer list (the originals) shows the front card with two on each side, and no dots. */
const MANY = 8;

/**
 * The designs of one family dealt as a hand of cards: the chosen one in front, the others fanned
 * behind it. Choosing a card, the two arrows, the dots, the arrow keys and a swipe all do one thing:
 * change the design in the editor. A locked design can be brought to the front and looked at like
 * any other; whether it can be used is decided by the pane beside the deck and, finally, the server.
 */
export function SkinDeck({
  editor,
  items,
}: {
  editor: Editor;
  items: ReturnType<typeof edition>[];
}) {
  const { change, design, favourites, saved, available, aura } = editor;
  const [flipped, flip] = useState<string>();
  const selected = items.findIndex((item) => finishKey(item) === finishKey(design));
  const current = Math.max(0, selected);
  const size = items.length;
  const { prepare, swiped, enabled, handProps } = useDeckMotion(size, current, 'slide', step);

  function toggleFace() {
    const key = finishKey(design);
    flip((back) => (back === key ? undefined : key));
  }
  function choose(index: number, by?: number) {
    prepare((index + size) % size, by);
    flip(undefined);
    change(items[(index + size) % size]);
  }
  function step(by: number) {
    if (size > 1) choose(current + by, by);
  }

  return (
    <div
      className="nv-deck"
      data-count={size}
      data-motion={enabled}
      data-transition="slide"
      role="group"
      aria-label="Skin deck"
      onKeyDown={(e) => {
        // With a modifier an arrow key is the browser's own: Alt and Left is its Back.
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          const by = e.key === 'ArrowLeft' ? -1 : 1;
          step(by);
          // From a card or a dot the focus goes along to the one now in front, so Enter turns that card over.
          const row = (e.target as Element).closest('.nv-hand, .nv-deck-track');
          const next = row?.children[(current + by + size) % size] as HTMLElement | undefined;
          next?.focus({ preventScroll: true });
        }
        if (e.key === 'Escape') flip(undefined);
      }}
    >
      <div className="nv-hand" {...handProps}>
        {items.map((choice, index) => {
          const { skin } = choice;
          const item = label(choice);
          const key = finishKey(choice);
          const front = current === index;
          const chosen = key === finishKey(design);
          const locked = !available.includes(skin);
          const equipped = !locked && saved && key === finishKey(saved);
          const back = front && flipped === key;
          const position = positionInFan(index, current, size);
          const depth = Math.abs(position);
          const colors = palette(choice);
          const reason = locked ? lockReason(aura, skin) : undefined;
          const style = {
            '--pos': fanOffset(position, size),
            '--depth': depth,
            '--tint': colors[0],
            '--light': colors[1],
            zIndex: size - depth,
          } as CSSProperties;
          return (
            <button
              key={key}
              type="button"
              className="nv-thumb nv-specimen"
              style={style}
              data-testid="skin-card"
              data-skin-id={skin}
              data-locked={String(locked)}
              data-position={position}
              data-far={size > MANY && depth > 2}
              data-front={front}
              data-back={back}
              aria-pressed={chosen}
              aria-label={cardName(choice, locked)}
              aria-description={
                equipped
                  ? 'Equipped for future gifts'
                  : reason
                    ? reason
                    : front && chosen
                      ? back
                        ? 'Show artwork'
                        : 'Flip card for details'
                      : 'Select finish'
              }
              title={front && chosen ? 'Flip card' : item.name}
              onClick={(e) => {
                if (swiped.current && e.detail) return;
                if (chosen && front) toggleFace();
                else choose(index);
              }}
            >
              <span className="nv-specimen-inner">
                <span className="nv-face" aria-hidden={back}>
                  <span className="nv-card-no">
                    {locked ? (
                      <LockKeyhole size={13} />
                    ) : favourites.includes(key) ? (
                      <Heart size={13} fill="currentColor" />
                    ) : (
                      <FlipHorizontal2 size={15} />
                    )}
                    <span>{pad(index + 1)}</span>
                  </span>
                  <span className="nv-card-art">
                    <StaticGift {...choice} />
                  </span>
                  <span className="nv-card-copy">
                    <strong>{item.name}</strong>
                    {reason ? (
                      <em className="nv-card-lock" data-testid="skin-lock-reason">{reason}</em>
                    ) : (
                      <em>{equipped ? 'Equipped' : item.material.split(' · ')[0]}</em>
                    )}
                  </span>
                </span>
                <span className="nv-face nv-verso" aria-hidden={!back}>
                  <span className="nv-card-no">
                    <FlipHorizontal2 size={15} />
                    {locked ? 'Locked' : 'Unlocked'}
                  </span>
                  <span className="nv-card-art">
                    <StaticGift {...choice} back />
                  </span>
                  <strong>{item.name}</strong>
                  <span>{item.material}</span>
                  <span className="nv-card-swatches">
                    {colors.slice(0, 4).map((color, i) => (
                      <i key={i} style={{ background: color }} />
                    ))}
                  </span>
                  {/* The reason is on the card's front (once a card: tests and specs read it there); the back shows how far along. */}
                  {locked ? <UnlockProgress aura={aura} id={skin} /> : <span>Ready to use</span>}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      <div className="nv-deck-nav">
        <button
          type="button"
          className="nova-icon"
          aria-label="Previous finish"
          disabled={size < 2}
          onClick={() => step(-1)}
        >
          <ChevronLeft size={18} />
        </button>
        <div className="nv-deck-position" aria-live="polite">
          <span className="sr-only">{label(items[current]).name}</span>
          <span>{pad(current + 1)}</span>
          {size > MANY && <span aria-hidden="true">/</span>}
          {size > 1 && size <= MANY && (
            <div className="nv-deck-track">
              {items.map((choice, i) => (
                <button
                  type="button"
                  key={finishKey(choice)}
                  aria-label={'Go to finish ' + (i + 1)}
                  title={label(choice).name}
                  aria-current={i === current ? 'true' : undefined}
                  onClick={() => {
                    if (i !== selected) choose(i);
                  }}
                />
              ))}
            </div>
          )}
          <span>{pad(size)}</span>
        </div>
        <button
          type="button"
          className="nova-icon"
          aria-label="Next finish"
          disabled={size < 2}
          onClick={() => step(1)}
        >
          <ChevronRight size={18} />
        </button>
      </div>
    </div>
  );
}
