import { useLayoutEffect, useRef, useState } from 'react';
import { createDeck, type StageProps } from './deck';

export { type Face } from './ticket';

export function PassStage(props: StageProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const deck = useRef<ReturnType<typeof createDeck> | null>(null);
  const [flat, setFlat] = useState(false);
  useLayoutEffect(() => {
    if (deck.current) deck.current.update(props);
    else deck.current = createDeck(canvas.current!, setFlat, props);
  }, [props]);
  useLayoutEffect(
    () => () => {
      deck.current?.destroy();
      deck.current = null;
    },
    []
  );
  const interactive = props.view !== 'qr' && !!props.faces[props.selected];
  const presenting = props.view === 'qr' && props.qr && !props.faces[props.selected]?.admitted;
  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        touchAction: 'pan-y pinch-zoom',
        userSelect: 'none',
      }}
    >
      <div
        style={{
          paddingTop: props.view === 'wallet' ? '88%' : 'max(88%, min(144%, 480px))',
          transition: props.reduced ? 'none' : 'padding-top 260ms ease-out',
        }}
      />
      <canvas
        ref={canvas}
        role={interactive ? 'button' : undefined}
        tabIndex={interactive ? 0 : undefined}
        aria-hidden={!interactive}
        aria-label={
          interactive
            ? props.view === 'wallet'
              ? 'View ticket face'
              : 'Return to wallet'
            : undefined
        }
        onClick={(event) => {
          // Assistive technology can activate a button without a pointer sequence.
          if (interactive && event.detail === 0) props.onOpen();
        }}
        onKeyDown={(event) => {
          if (interactive && !event.repeat && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault();
            props.onOpen();
          }
        }}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          borderRadius: '20px',
          outlineOffset: '-3px',
          outlineColor: 'var(--tone, #4986ff)',
        }}
      />
      {flat && presenting && (
        <img
          alt="Entry QR code"
          src={props.qr}
          draggable={false}
          style={{
            position: 'absolute',
            top: '21%',
            left: '50%',
            height: '54%',
            width: 'auto',
            maxWidth: 'none',
            transform: 'translateX(-50%)',
            imageRendering: 'pixelated',
            background: 'white',
          }}
        />
      )}
    </div>
  );
}
