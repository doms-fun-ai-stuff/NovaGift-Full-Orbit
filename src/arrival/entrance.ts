import type { ArrivalScene } from './scene';

/** How long the page waits in the dark for the moving sky. The page brings the still picture in at the same moment. */
export const GRACE_MS = 1200;
/** The scene's time once the introduction is over: the moment the still picture shows. */
export const SETTLED = 3.65;
/** From here on there is an oval, and pressed it comes a little towards the visitor and goes back, all in this time and not
 *  as far as the words. The browser is on its way meanwhile, by itself; if the other page does not come, this one is as it was. */
const OPEN_FROM = 1.82;
const OPENING_MS = 900;
const OPENS_BY = 0.28;
/** So many slow frames in a row (each longer than this) mean that this machine cannot draw the sky. */
const SLOW_FRAME_MS = 180;
const SLOW_FRAMES = 8;

type SceneModule = { makeScene: (canvas: HTMLCanvasElement) => Promise<ArrivalScene> };
type Options = { load?: () => Promise<SceneModule> };

/** The switch for motion a person may have set inside NovaGift (components/gift/useMotionPreference). Only read here. */
function motionIsOff() {
  try {
    return localStorage.getItem('nova.motion') === 'off';
  } catch {
    return false;
  }
}

/** Whether this browser draws WebGL 2; `well` leaves out one that would do it in software, slowly. */
function draws(well: boolean) {
  const gl = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: well });
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  return !!gl;
}

/**
 * The entrance page. Its link into NovaGift is plain HTML and the browser's own at every moment: this script never holds
 * a press back and hides nothing of it. It adds one thing: a moving sky in place of the still picture, on a machine that
 * can draw it and for a person who has not asked for less motion. The scene and its model are not even loaded otherwise,
 * unless Play is pressed. Returns what takes it all away again.
 */
export function openEntrance({ load = () => import('./scene') }: Options = {}) {
  const page = document.querySelector('main')!;
  const canvas = document.querySelector('canvas')!;
  const enter = document.querySelector<HTMLAnchorElement>('#enter')!;
  const controls = document.querySelector<HTMLElement>('#controls')!;
  const motion = document.querySelector<HTMLButtonElement>('#motion')!;
  const replay = document.querySelector<HTMLButtonElement>('#replay')!;
  const transport = document.querySelector('#transport')!;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const opened = new AbortController();
  const { signal } = opened;

  const lessMotion = () => reduced.matches || motionIsOff();

  let scene: ArrivalScene | undefined;
  let loading = false;
  let asked = false; // the person pressed Play: then slowness is their choice
  let paused = true;
  let time = 0;
  let pressed = -OPENING_MS;
  let frame = 0;
  let previous = 0;
  let slow = 0;
  const pointer = { x: 0, y: 0, hover: 0, toX: 0, toY: 0 };

  function label() {
    const text = paused ? 'Play motion' : 'Pause motion';
    motion.setAttribute('aria-label', text);
    motion.title = text;
    transport.setAttribute('d', paused ? 'M7 4l12 8-12 8z' : 'M8 5v14M16 5v14');
    replay.hidden = !scene;
  }

  /** The still picture. `playable` offers the moving one; without it there is nothing to offer. */
  function still(playable: boolean) {
    cancelAnimationFrame(frame);
    const gone = scene;
    scene = undefined;
    gone?.dispose();
    paused = true;
    page.dataset.view = 'still';
    controls.hidden = !playable;
    label();
  }

  /** The middle of the oval under the top edge of the window (landing.html: #enter). */
  const middle = () => enter.offsetTop + enter.offsetWidth * 0.41;

  function draw() {
    const opening = (performance.now() - pressed) / OPENING_MS;
    scene?.draw(time, pointer.x, pointer.y, pointer.hover, opening < 1 ? OPENS_BY * Math.sin(Math.PI * opening) : 0);
  }

  function step() {
    frame = 0;
    if (!scene) return;
    const now = performance.now();
    const elapsed = now - previous;
    previous = now;
    // The introduction is not skipped while the graphics warm up; afterwards time is time.
    const dt = Math.min(elapsed / 1000, time < 2.4 ? 0.12 : 1);
    slow = elapsed > SLOW_FRAME_MS ? slow + 1 : 0;
    if (slow >= SLOW_FRAMES && !asked) return still(true);
    if (!paused) {
      time += dt;
      const k = 1 - Math.exp(-dt * 4.5);
      pointer.x += (pointer.toX - pointer.x) * k;
      pointer.y += (pointer.toY - pointer.y) * k;
      pointer.hover += (Number(enter.matches(':hover, :focus-visible')) - pointer.hover) * k;
    }
    draw();
    if (!paused && !document.hidden) frame = requestAnimationFrame(step);
  }

  /** Draws the present moment, and goes on from it unless paused. */
  function refresh() {
    cancelAnimationFrame(frame);
    frame = 0;
    previous = performance.now();
    pressed = -OPENING_MS;
    slow = 0;
    label();
    draw();
    if (scene && !paused && !document.hidden) frame = requestAnimationFrame(step);
  }

  async function play() {
    if (loading) return;
    loading = true;
    motion.setAttribute('aria-busy', 'true');
    try {
      const { makeScene } = await load();
      const made = await makeScene(canvas);
      if (signal.aborted) return made.dispose();
      if (!asked && lessMotion()) {
        made.dispose();
        return still(true);
      }
      scene = made;
    } catch {
      return still(false);
    } finally {
      loading = false;
      motion.removeAttribute('aria-busy');
    }
    // In time: the introduction, from the dark. Later the still picture is on the screen already: go on from there.
    time = page.dataset.view === 'still' || performance.now() > GRACE_MS ? SETTLED : 0;
    paused = false;
    void scene.resize(enter.offsetWidth, middle());
    refresh();
    page.dataset.view = 'live';
    controls.hidden = false;
  }

  motion.addEventListener(
    'click',
    () => {
      if (!scene) {
        asked = true;
        void play();
        return;
      }
      paused = !paused;
      if (paused) time = Math.max(time, 2.85); // never stop on a half-formed oval
      refresh();
    },
    { signal }
  );
  replay.addEventListener(
    'click',
    () => {
      if (!scene) return;
      time = pointer.x = pointer.y = pointer.hover = pointer.toX = pointer.toY = 0;
      paused = false;
      refresh();
    },
    { signal }
  );
  reduced.addEventListener(
    'change',
    () => {
      if (!scene || !reduced.matches) return;
      paused = true;
      time = SETTLED;
      refresh();
    },
    { signal }
  );
  enter.addEventListener(
    'click',
    () => {
      if (!paused && time >= OPEN_FROM) pressed = performance.now();
    },
    { signal }
  );
  // Enter pressed with nothing focused goes in too.
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Enter' && event.target === document.body && !event.repeat) enter.click();
    },
    { signal }
  );
  canvas.addEventListener('webglcontextlost', () => scene && still(false), { signal });
  document.addEventListener('visibilitychange', () => scene && refresh(), { signal });
  window.addEventListener(
    'resize',
    () => {
      if (!scene) return;
      // A window that was turned gets the other sky when it arrives; paused, nothing else would draw it.
      void scene.resize(enter.offsetWidth, middle())?.then(draw);
      draw();
    },
    { signal }
  );
  // Back from NovaGift, with the page as it was left: the introduction is over.
  window.addEventListener(
    'pageshow',
    (event) => {
      if (!event.persisted) return;
      time = Math.max(time, SETTLED);
      if (scene) refresh();
    },
    { signal }
  );
  window.addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerType === 'touch') return;
      const within = (value: number) => Math.max(-1, Math.min(1, value));
      pointer.toX = within(((event.clientX - innerWidth / 2) * 1.54) / enter.offsetWidth);
      pointer.toY = within(((middle() - event.clientY) * 2) / enter.offsetWidth);
    },
    { signal }
  );
  document.addEventListener('pointerleave', () => (pointer.toX = pointer.toY = 0), { signal });

  if (lessMotion() || !draws(true)) still(draws(false));
  else void play();

  return () => {
    opened.abort();
    cancelAnimationFrame(frame);
    scene?.dispose();
    scene = undefined;
  };
}
