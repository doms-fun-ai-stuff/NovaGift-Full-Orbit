import { useEffect, useId, useRef } from 'react';
import type { ModelId, View } from './models/view.js';
import { bindOrbit } from './orbit';

export type RenderMode = 'loading' | 'webgl' | 'still';

type Props = {
  id: ModelId;
  name: string;
  image: string;
  openImage: string;
  open: boolean;
  inspect: boolean;
  resetKey: number;
  motion: boolean;
  mode: RenderMode;
  onToggle: () => void;
  onRendererChange: (mode: RenderMode) => void;
};

function approach(value: number, target: number, step: number) {
  return Math.max(value - step, Math.min(value + step, target));
}

export function BottleViewer(props: Props) {
  const { id, open, mode, name, image, openImage, onToggle } = props;
  const instructions = useId();
  const button = useRef<HTMLButtonElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const current = useRef(props);
  const refresh = useRef<() => void>(() => {});

  useEffect(() => {
    current.current = props;
    refresh.current();
  }, [props]);

  useEffect(() => {
    const host = button.current!;
    const surface = canvas.current!;
    if (!window.WebGL2RenderingContext || !window.ResizeObserver || !window.IntersectionObserver || !window.matchMedia) {
      current.current.onRendererChange('still');
      return;
    }

    let view: View | undefined;
    let orbit: ReturnType<typeof bindOrbit> | undefined;
    let ended = false, ready = false, visible = true;
    let frame = 0, last = 0, timeout = 0;
    let { open: previousOpen, resetKey } = current.current;
    let progress = Number(previousOpen), zoom = 0;
    const events = new AbortController();
    const resize = new ResizeObserver(request);
    const inView = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) request();
      else stop();
    });

    function stop() {
      cancelAnimationFrame(frame);
      frame = last = 0;
    }
    function close() {
      if (ended) return;
      ended = true;
      stop();
      window.clearTimeout(timeout);
      events.abort();
      resize.disconnect();
      inView.disconnect();
      refresh.current = () => {};
      view?.dispose();
    }
    function fail() {
      if (ended) return;
      current.current.onRendererChange('still');
      close();
    }
    function request() {
      if (!ended && orbit && visible && !document.hidden && !frame) frame = requestAnimationFrame(draw);
    }
    function draw(now: number) {
      frame = 0;
      if (ended || !view || !orbit || !visible || document.hidden || !surface.clientWidth || !surface.clientHeight) {
        last = 0;
        return;
      }
      const { open, inspect, motion } = current.current;
      const dt = last ? Math.max(0, (now - last) / 1000) : .016;
      last = now;
      const duration = id === 'lava' ? (open ? 3.25 : 1.18) : 2.5;
      progress = motion ? approach(progress, Number(open), dt / duration) : Number(open);
      zoom = motion ? approach(zoom, Number(inspect), dt / .42) : Number(inspect);
      try {
        view.draw(progress, Math.min(dt, .083), !motion, orbit.step(dt, !motion), zoom * zoom * (3 - 2 * zoom));
      } catch {
        fail();
        return;
      }
      surface.dataset.progress = progress.toFixed(3);
      if (!ready) {
        ready = true;
        window.clearTimeout(timeout);
        current.current.onRendererChange('webgl');
      }
      if (motion) request();
      else last = 0;
    }

    async function mount() {
      const { createView } = await import('./models/view.js');
      if (ended) return;
      view = createView(surface, id);
      await view.load();
      if (ended) return;
      orbit = bindOrbit(host, events.signal, view, () => current.current.inspect, request);
      // An opening requested while the model loaded is already visible in the still.
      progress = Number(current.current.open);
      refresh.current = () => {
        const next = current.current;
        if (resetKey !== next.resetKey || (id !== 'lava' && previousOpen !== next.open)) orbit?.reset();
        resetKey = next.resetKey;
        previousOpen = next.open;
        request();
      };
      request();
    }
    resize.observe(surface);
    inView.observe(surface);
    surface.addEventListener('webglcontextlost', fail, { signal: events.signal });
    document.addEventListener('visibilitychange', () => document.hidden ? stop() : request(), { signal: events.signal });
    timeout = window.setTimeout(fail, 15000);
    void mount().catch(fail);
    return close;
  }, [id]);

  return (
    <button
      ref={button}
      type="button"
      className="blend-scene"
      data-model={id}
      data-renderer={mode}
      data-open={open}
      aria-label={(open ? 'Close ' : 'Open ') + name}
      aria-describedby={mode === 'webgl' ? instructions : undefined}
      onClick={onToggle}
    >
      <canvas ref={canvas} aria-hidden="true" />
      {mode !== 'webgl' && <img src={open ? openImage : image} alt="" draggable={false} />}
      <span hidden id={instructions}>Use the arrow keys to rotate, Home to reset, and Enter to open or close.</span>
    </button>
  );
}
