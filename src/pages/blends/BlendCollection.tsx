import { useLayoutEffect, useState, type CSSProperties } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ChevronLeft, ChevronRight, Grid2X2, Move3D, Pause, Play, RotateCcw, Scan, ZoomIn, ZoomOut,
} from 'lucide-react';
import { useMotionPreference } from '@/components/gift/useMotionPreference';
import { BottleViewer, type RenderMode } from './BottleViewer';
import rose from './art/glow.webp';
import roseOpen from './art/glow-open.webp';
import green from './art/green.webp';
import greenOpen from './art/green-open.webp';
import lava from './art/lava.webp';
import lavaOpen from './art/lava-open.webp';
import './blends.css';

// Display pieces only. These never enter the gift editor or design catalogue.
const bottles = [
  {
    id: 'glow', slug: 'rose-pop', name: 'Rose Pop', material: 'Pink elixir · Pixel heart',
    tint: '#f8dce2', accent: '#921145', image: rose, openImage: roseOpen,
  },
  {
    id: 'green', slug: 'green-blend', name: 'Green Blend', material: 'Lime fizz · Clear glass',
    tint: '#d7e9d7', accent: '#195436', image: green, openImage: greenOpen,
  },
  {
    id: 'lava', slug: 'lava-pop', name: 'Lava Pop', material: 'Molten glow · Clear glass',
    tint: '#fae0cf', accent: '#8f2615', image: lava, openImage: lavaOpen,
  },
] as const;

function swatch(piece: (typeof bottles)[number]) {
  return { '--piece': piece.tint, '--tone': piece.accent } as CSSProperties;
}

export default function BlendCollection() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const piece = bottles.find((item) => item.slug === params.get('bottle')) ?? bottles[1];
  const index = bottles.indexOf(piece);
  const [first, last] = piece.name.split(' ');
  const [open, setOpen] = useState(false);
  const [inspect, zoom] = useState(false);
  const [reset, recenter] = useState(0);
  const [mode, setMode] = useState<RenderMode>('loading');
  const motion = useMotionPreference('giftPreview');
  const moving = mode === 'webgl';

  // Keep the navigation controls mounted so keyboard focus survives a change.
  useLayoutEffect(() => {
    setMode('loading');
    setOpen(false);
    zoom(false);
  }, [piece.id]);

  function toggle() {
    zoom(false);
    setOpen((wasOpen) => !wasOpen);
  }

  function step(by: number) {
    const next = bottles[(index + by + bottles.length) % bottles.length];
    navigate('?bottle=' + next.slug, { replace: true });
  }

  return (
    <section className="ng-blends" aria-label="Blend Collection" style={swatch(piece)}>
      <header className="blend-bar">
        <span>Blend <em>Collection</em></span>
        <Link to="/skins"><Grid2X2 /> All designs</Link>
      </header>
      <div className="blend-pair">
        <div className="blend-stage" aria-label={piece.name + ' preview'} role="region">
          <BottleViewer
            key={piece.id}
            id={piece.id}
            name={piece.name}
            image={piece.image}
            openImage={piece.openImage}
            open={open}
            inspect={inspect}
            resetKey={reset}
            motion={motion.enabled}
            mode={mode}
            onToggle={toggle}
            onRendererChange={setMode}
          />
          <div className="blend-corner">
            <span className="blend-count">
              {String(index + 1).padStart(2, '0')} / {String(bottles.length).padStart(2, '0')}
            </span>
            {moving && (
              <div className="blend-tools">
                <button
                  type="button" aria-pressed={inspect} aria-label={inspect ? 'Zoom out' : 'Zoom in'}
                  title={inspect ? 'Zoom out' : 'Zoom in'} onClick={() => zoom(!inspect)}
                >
                  {inspect ? <ZoomOut /> : <ZoomIn />}
                </button>
                <button
                  type="button" aria-label="Reset view" title="Reset view"
                  onClick={() => { zoom(false); recenter((n) => n + 1); }}
                >
                  <Scan />
                </button>
                <button
                  type="button" aria-label={motion.enabled ? 'Reduce motion' : 'Enable motion'}
                  title={motion.enabled ? 'Reduce motion' : 'Enable motion'}
                  onClick={() => motion.setMotion(!motion.enabled)}
                >
                  {motion.enabled ? <Pause /> : <Play />}
                </button>
              </div>
            )}
          </div>
          <div className="blend-floor">
            <button type="button" aria-label="Previous design" onClick={() => step(-1)}><ChevronLeft /></button>
            <span role="status">
              {moving ? <><Move3D />{piece.id === 'lava' ? 'Drag to rotate' : 'Drag to rotate and stir'}</> :
                mode === 'loading' ? 'Preparing 3D…' : 'Still preview'}
            </span>
            <button type="button" aria-label="Next design" onClick={() => step(1)}><ChevronRight /></button>
          </div>
        </div>
        <div className="blend-info">
          <h1 aria-live="polite" aria-atomic="true">{first} <em>{last}</em></h1>
          <div className="blend-meta">
            <span>{piece.material}</span>
            <b>Preview only</b>
          </div>
          <nav className="blend-thumbs" aria-label="Featured designs">
            {bottles.map((item) => (
              <Link
                replace key={item.id} to={'?bottle=' + item.slug}
                aria-current={item.id === piece.id ? 'page' : undefined}
                aria-label={item.name + ', preview only'} title={item.name + ' · Preview only'}
                style={swatch(item)}
              >
                <img src={item.image} alt="" />
              </Link>
            ))}
          </nav>
          <p className="blend-note">{!open && 'Try the opening. '}This bottle is available to preview only.</p>
          <button type="button" onClick={toggle} className="blend-action">
            {open ? <RotateCcw /> : <Play />} {open ? 'Close gift' : 'Preview opening'}
          </button>
        </div>
      </div>
    </section>
  );
}
