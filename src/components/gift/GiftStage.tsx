import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Box,
  Hand,
  Maximize2,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Vibrate,
} from 'lucide-react';
import { studio3D, type Presentation } from '@/lib/presentation';
import { familyOf, label } from './editions';
import { StaticGift } from './StaticGift';
import { initialView, clamp, type View, type Study } from './stageModel';
import { patienceMs, sealedMs } from './arrival';
import { specialGift } from './collection/designs';
import { vinylPitch } from './collection/stageModel';
import { useConfetti } from './collection/useConfetti';
import type { Playback } from './useReveal';
import './stage.css';
import './collection/stage.css';

const boxView = { pitch: 0.32, yaw: -0.48, roll: 0, zoom: 1 };
// The two gifts of edition 4 are shown from the front, as their pictures are.
const atelierViews = {
  'velvet-bloom': { pitch: (11 * Math.PI) / 180, yaw: 0, roll: 0, zoom: 1 },
  'midnight-vinyl': { pitch: vinylPitch, yaw: 0, roll: 0, zoom: 1 },
};
// Two separate pieces of 3D code, each loaded only when a gift of its editions is about to be drawn.
// Editions 1 and 2 keep the model code they were issued with; editions 3 to 5 have the collection's.
const Model = lazy(() => import('./GiftModel'));
const CollectionModel = lazy(() => import('./collection/GiftModel'));
const Celebration = lazy(() => import('./Celebration'));
// The confetti of editions 3 to 5 (a cannon, and foil that settles on the gift). Editions 1 and 2 keep theirs.
const Confetti = lazy(() => import('./collection/Confetti'));

class ArtBoundary extends Component<{ children: ReactNode; fail?: () => void }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.fail?.();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function useVisible() {
  const element = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(!document.hidden);
  // Whether the stage has been on screen at least once: a model is not loaded for a stage nobody has scrolled to.
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined');
  // Whether at least half of it is on the screen: what happens in it is then seen.
  const [watched, setWatched] = useState(seen);
  useEffect(() => {
    let inView = true;
    const update = () => setVisible(inView && !document.hidden);
    const observer =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(([entry]) => {
            inView = entry.isIntersecting;
            if (inView) setSeen(true);
            setWatched(inView && !(entry.intersectionRatio < 0.5));
            update();
          }, { threshold: [0, 0.5] });
    if (element.current) observer?.observe(element.current);
    document.addEventListener('visibilitychange', update);
    return () => {
      observer?.disconnect();
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  return { element, visible, seen, watched: visible && watched };
}

export function GiftStage({
  design,
  player,
  demo = false,
  study,
  onExpand,
  platform: onPlatform = false,
  received = false,
}: {
  design: Presentation;
  player: Playback;
  demo?: boolean;
  study?: Study;
  onExpand?: () => void;
  /** The sender's way of looking at a design: standing on the pale platform. Never part of a gift. */
  platform?: boolean;
  /** A gift somebody was sent, which is no preview: the caption names what it is made of. */
  received?: boolean;
}) {
  const { phase, startedAt, motion } = player;
  const { element, visible, seen, watched } = useVisible();
  const [failedKey, setFailedKey] = useState<string>();
  const [ready, setReady] = useState('');
  const keepsake = familyOf(design) === 'heirloom';
  const collection = design.assetVersion >= 3;
  // Only the collection's models can stand on the platform; an earlier design stays as it always was.
  const platform = onPlatform && collection;
  const [lifted, setLifted] = useState(false);
  const piece = specialGift(design);
  const [paused, setPaused] = useState(false);
  const initial = piece
    ? atelierViews[piece]
    : keepsake || design.wrap === 'present'
      ? boxView
      : initialView;
  const [view, setView] = useState(initial);
  const [touched, setTouched] = useState(false);
  const drag = useRef<{ x: number; y: number; view: View; id: number } | undefined>(undefined);
  const key = [design.assetVersion, design.skin, design.inside, design.wrap].join(':');
  const failed = !studio3D || !window.WebGL2RenderingContext || failedKey === key;
  // A recipient's stage loads its model once the stage has been on screen, so a guest's page loads no
  // 3D code for a gift nobody has scrolled to. An editor's stage (the gift form, Gift Studio) mounts it
  // on arrival, as it always has: the live gift is the feature there. Either way the design's own
  // picture stands in until the model has drawn, and whenever it cannot.
  const wanted = !failed && (demo || seen);
  const finish = label(design);
  const loaded = ready === key && !failed;
  const foil = useConfetti(
    visible && motion && collection && design.celebration === 'confetti' ? startedAt : 0
  );
  const held = platform && loaded && lifted;
  const seated = platform && !held;
  const minZoom = seated ? 1 : 0.72;
  const maxZoom = seated ? 1.2 : held ? 1.1 : 1.32;
  const onReady = useCallback(() => setReady(key), [key]);
  const onFailure = useCallback(() => {
    setReady('');
    setFailedKey(key);
  }, [key]);
  const open = phase === 'open';
  const canReplay = motion && (design.reveal === 'unfold' || design.celebration !== 'none');
  const playing = phase === 'opening' || (player.celebrating && design.celebration !== 'none');
  const back = Math.cos(view.yaw) < 0;
  const move = (values: Partial<View>) => {
    setTouched(true);
    setView((current) => ({ ...current, ...values }));
  };
  const side = (reverse: boolean) =>
    move({ yaw: reverse ? Math.PI : 0, pitch: seated ? initial.pitch : 0, roll: 0 });
  const zoom = (step: number) => move({ zoom: clamp(view.zoom + step, minZoom, maxZoom) });
  const reset = () => {
    if (demo) player.reset();
    drag.current = undefined;
    setLifted(false);
    setView(initial);
    setTouched(false);
  };
  // Putting a gift on the platform, taking it off, or changing the design while it stands there starts
  // from the upright pose. Without the platform the view is kept across designs, as it always was.
  const stood = useRef(platform);
  useLayoutEffect(() => {
    if (!platform && !stood.current) return;
    stood.current = platform;
    drag.current = undefined;
    setLifted(false);
    setView(initial);
    setTouched(false);
  }, [initial, key, platform]);
  useEffect(() => setPaused(false), [key]);
  const toggleLift = () => {
    drag.current = undefined;
    setView({ ...initial, yaw: view.yaw, roll: 0 });
    setLifted(!held);
    setTouched(false);
  };
  useEffect(() => {
    setView(initial);
    setTouched(false);
  }, [phase, startedAt, initial]);
  // The cannon's code is fetched with the model of a gift that has confetti, so the burst is not cut
  // short by its own download the first time the gift is opened.
  const cannon = wanted && motion && collection && design.celebration === 'confetti';
  useEffect(() => {
    if (cannon) void import('./collection/Confetti').catch(() => undefined);
  }, [cannon]);
  useEffect(() => {
    if (!wanted || loaded || !visible) return;
    const timer = window.setTimeout(onFailure, 6000);
    return () => clearTimeout(timer);
  }, [wanted, loaded, visible, onFailure, key]);
  // A recipient's gift opens by itself, once it has been drawn, is on the screen and has been seen sealed. The person
  // never waits for a slow model: then the open picture stands there, and the model joins it when it arrives.
  const { opensItself, play, skip } = player;
  const sealed = opensItself && phase === 'closed';
  useEffect(() => {
    if (!sealed) return;
    if (failed || !motion) return skip();
    if (!watched) return;
    const timer = window.setTimeout(loaded ? play : skip, loaded ? sealedMs : patienceMs);
    return () => clearTimeout(timer);
  }, [sealed, failed, motion, watched, loaded, play, skip]);
  return (
    <div
      className="nv-stage"
      ref={element}
      data-placement={platform ? (held ? 'held' : 'seated') : undefined}
      style={platform ? ({ '--stand-zoom': seated ? view.zoom : 1 } as CSSProperties) : undefined}
      data-renderer={failed ? 'static' : loaded ? 'webgl' : 'poster'}
      data-phase={phase}
      data-confetti={
        loaded && foil.active
          ? foil.active.shake
            ? 'shaking'
            : foil.shake
              ? 'caught'
              : 'falling'
          : undefined
      }
      data-motion={platform ? motion : undefined}
      data-skin={design.skin}
      data-edition={design.assetVersion}
      data-artwork={piece}
      data-initial={piece ? design.initial : undefined}
      data-wrap={keepsake ? 'heirloom' : (design.wrap ?? 'envelope')}
      data-side={back ? 'back' : 'front'}
      data-zoom={view.zoom.toFixed(2)}
    >
      <div className="nv-stage-top">
        {demo ? (
          <button
            type="button"
            className="nv-demo"
            onClick={playing ? player.skip : open && !canReplay ? player.reset : player.play}
          >
            {playing
              ? 'Skip animation'
              : open
                ? canReplay
                  ? 'Replay animation'
                  : 'Close gift'
                : 'Demo opening'}
          </button>
        ) : (
          <span>
            {failed || received ? (
              <>{finish.material}</>
            ) : (
              <>
                <Box size={16} />
                3D preview
              </>
            )}
          </span>
        )}
        {studio3D && (
          <button
            type="button"
            disabled={player.reduced}
            aria-pressed={motion}
            title={
              player.reduced
                ? 'Reduced motion enabled on this device'
                : motion
                  ? 'Turn off animation and particles'
                  : 'Enable motion and effects'
            }
            onClick={() => {
              player.toggle();
              setTouched(false);
            }}
          >
            {motion ? <Pause size={14} /> : <Play size={14} />}
            {player.reduced ? 'Reduced motion' : motion ? 'Motion on' : 'Motion off'}
          </button>
        )}
        {onExpand && (
          <button
            type="button"
            aria-label="Expand showroom"
            title="Expand showroom"
            aria-haspopup="dialog"
            onClick={onExpand}
          >
            <Maximize2 size={16} />
          </button>
        )}
      </div>
      {platform && !failed && (
        <button
          className="ng-lift"
          type="button"
          disabled={!loaded}
          title={
            held ? 'Return upright to the platform' : 'Lift off the platform to inspect all sides'
          }
          onClick={toggleLift}
        >
          {held ? (
            <ArrowDownToLine aria-hidden size={16} />
          ) : (
            <ArrowUpFromLine aria-hidden size={16} />
          )}
          {held ? 'Set down' : 'Pick up'}
        </button>
      )}
      {piece === 'midnight-vinyl' && loaded && motion && (
        <button
          type="button"
          className="nv-record-spin"
          onClick={() => setPaused(!paused)}
          aria-label={paused ? 'Spin record' : 'Pause record'}
          title={paused ? 'Spin record' : 'Pause record'}
        >
          {paused ? <Play size={15} /> : <Pause size={15} />}
        </button>
      )}
      <div
        className="nv-interact"
        role="group"
        tabIndex={0}
        aria-label={
          (design.assetVersion !== 1
            ? finish.name + '. '
            : keepsake
              ? 'Heirloom keepsake. '
              : finish.name +
                (design.wrap === 'present'
                  ? ' present with a white bow. '
                  : design.wrap === 'wax'
                    ? ' red wax seal envelope. '
                    : ' envelope. ')) +
          (piece && design.initial ? 'Ribbon initial ' + design.initial + '. ' : '') +
          (failed
            ? 'Use front and back controls.'
            : seated
              ? 'On the platform. Drag sideways or use left and right arrows to turn. Pick up to tilt. Plus and minus zoom. Home resets.'
              : 'Drag or use arrow keys to rotate. Plus and minus zoom. Home resets.')
        }
        onPointerDown={(e) => {
          if (failed || !e.isPrimary || e.button !== 0) return;
          foil.drag(e.clientX, e.timeStamp, true);
          drag.current = { x: e.clientX, y: e.clientY, view, id: e.pointerId };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const start = drag.current;
          if (!start || start.id !== e.pointerId || failed) return;
          foil.drag(e.clientX, e.timeStamp);
          move({
            yaw: start.view.yaw + (e.clientX - start.x) * 0.013,
            pitch: seated
              ? initial.pitch
              : clamp(start.view.pitch + (e.clientY - start.y) * 0.009, -Math.PI / 2, Math.PI / 2),
            roll: 0,
          });
        }}
        onLostPointerCapture={() => {
          drag.current = undefined;
        }}
        onPointerCancel={() => {
          drag.current = undefined;
        }}
        onPointerUp={() => {
          drag.current = undefined;
        }}
        onKeyDown={(e) => {
          if (e.ctrlKey || e.metaKey || e.altKey) return;
          switch (e.key) {
            case 'ArrowLeft':
            case 'ArrowRight':
              if (failed) side(!back);
              else move({ yaw: view.yaw + (e.key === 'ArrowLeft' ? -0.28 : 0.28), roll: 0 });
              break;
            case 'ArrowUp':
            case 'ArrowDown':
              if (failed) return;
              if (seated) break;
              move({
                pitch: clamp(
                  view.pitch + (e.key === 'ArrowUp' ? -0.18 : 0.18),
                  -Math.PI / 2,
                  Math.PI / 2
                ),
              });
              break;
            case '+':
            case '=':
              zoom(0.1);
              break;
            case '-':
              zoom(-0.1);
              break;
            case 'Home':
              reset();
              break;
            default:
              return;
          }
          e.preventDefault();
        }}
      >
        {!loaded && (
          <div
            className="nv-poster"
            aria-hidden="true"
            style={{
              transform: `scale(${view.zoom}) rotate(${design.assetVersion !== 1 ? 0 : view.roll * -1}rad)`,
            }}
          >
            <StaticGift
              designPreview={demo}
              assetVersion={design.assetVersion}
              wrap={design.wrap}
              skin={design.skin}
              inside={design.inside}
              opened={open}
              back={back}
            />
            {piece && design.initial && !back && (
              <PosterMonogram
                initial={design.initial}
                vinyl={piece === 'midnight-vinyl'}
                opened={open}
                seated={seated}
              />
            )}
          </div>
        )}
        {wanted && (
          <div aria-hidden="true" className="nv-canvas" style={{ opacity: loaded ? 1 : 0 }}>
            <ArtBoundary fail={onFailure}>
              <Suspense fallback={null}>
                {collection ? (
                  <CollectionModel
                    designPreview={demo}
                    {...{ design, phase, startedAt, view, onReady, onFailure }}
                    active={visible}
                    confetti={loaded && open ? foil.active : undefined}
                    motion={motion && !paused}
                    platform={platform ? { lifted: held, motion } : undefined}
                    floating={!platform && motion && !touched}
                  />
                ) : (
                  <Model
                    study={study}
                    designPreview={demo}
                    {...{ design, phase, startedAt, view, onReady, onFailure }}
                    active={visible}
                    floating={motion && !touched}
                  />
                )}
              </Suspense>
            </ArtBoundary>
          </div>
        )}
      </div>
      {visible && player.celebrating && design.celebration !== 'none' && (
        <ArtBoundary>
          <Suspense fallback={null}>
            {collection && design.celebration === 'confetti' ? (
              <Confetti key={startedAt} onLaunch={foil.launch} />
            ) : (
              <Celebration key={startedAt} design={design} />
            )}
          </Suspense>
        </ArtBoundary>
      )}
      <div className="nv-controls">
        <div>
          <button type="button" aria-pressed={!back} onClick={() => side(false)}>
            Front
          </button>
          <button type="button" aria-pressed={back} onClick={() => side(true)}>
            Back
          </button>
        </div>
        {loaded && foil.shake ? (
          <button
            type="button"
            className="nv-shake"
            aria-label="Shake off confetti"
            title="Shake off confetti or drag the gift quickly from side to side"
            onClick={(e) => {
              if (!e.detail)
                element.current
                  ?.querySelector<HTMLElement>('.nv-interact')
                  ?.focus({ preventScroll: true });
              foil.shake?.();
            }}
          >
            <Vibrate aria-hidden size={17} /> Shake off
          </button>
        ) : (
          !failed && (
            <span>
              <Hand size={14} />
              {seated ? 'Drag to turn' : held ? 'Drag to inspect in 360°' : 'Drag to rotate'}
            </span>
          )
        )}
        <div>
          <button
            type="button"
            aria-label="Zoom out"
            disabled={view.zoom <= minZoom}
            onClick={() => zoom(-0.1)}
          >
            <Minus size={17} />
          </button>
          <button
            type="button"
            aria-label="Zoom in"
            disabled={view.zoom >= maxZoom}
            onClick={() => zoom(0.1)}
          >
            <Plus size={17} />
          </button>
          <button type="button" aria-label="Reset view" onClick={reset}>
            <RotateCcw size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}

// The initial on the ribbon, drawn over the still picture when 3D is not there to draw it. Its place
// matches the crop of the edition 4 pictures. The flower's ribbon turns out of sight with its lid.
function PosterMonogram({
  initial,
  vinyl,
  opened,
  seated,
}: {
  initial: string;
  vinyl: boolean;
  opened: boolean;
  seated: boolean;
}) {
  if (!vinyl && opened) return null;
  const [width, height, x, y, rx, ry] = vinyl
    ? opened
      ? [536, 466, 462, 307, 20, 21]
      : [662, 486, 572, 374, 24, 26]
    : [556, 540, 278, 373, 41, 24];
  return (
    <svg
      aria-hidden="true"
      className="nv-static-initial"
      viewBox={'0 0 ' + width + ' ' + height}
      preserveAspectRatio={seated ? 'xMidYMax meet' : 'xMidYMid meet'}
    >
      <g transform={'translate(' + x + ' ' + y + ')'}>
        <ellipse rx={rx} ry={ry} fill="#131d40" stroke="#d3a052" strokeWidth={3} />
        <ellipse rx={rx - 2} ry={ry - 2} fill="none" stroke="#ffe0a4" />
        <text
          fontFamily="Georgia, serif"
          fontSize={ry * 1.45}
          fontWeight="bold"
          textAnchor="middle"
          y={ry * 0.46}
          fill="#ffe2a7"
        >
          {initial}
        </text>
      </g>
    </svg>
  );
}
