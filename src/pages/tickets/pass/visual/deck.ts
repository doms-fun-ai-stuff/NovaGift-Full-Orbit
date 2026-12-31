import { cloverPlate, imprintFit, pocketSizes } from './pocket';
import { artLayer, drawTicket, stock, type Face } from './ticket';

export interface StageProps {
  faces: Face[];
  selected: number;
  leather: number;
  imprint?: 'clover' | 'signature';
  view: 'wallet' | 'face' | 'qr';
  qr?: string;
  paused: boolean;
  reduced: boolean;
  onSelect: (index: number) => void;
  onOpen: () => void;
  onInspect?: () => void;
  animateStamp?: boolean;
}

// NovaGift Pass Kit, source/stage.js. Coordinates use a 700 × 616 drawing space.
// Only the selected ticket and its immediate neighbours need canvases.
const poses = [
  [
    [350, 269, -0.039, 1.013],
    [453, 301, 0.46, 0.878],
    [247, 301, -0.46, 0.878],
  ],
  [
    [367, 272, 0.182, 0.99],
    [438, 349, 0.337, 0.854],
    [252, 250, -0.22, 0.903],
  ],
  [
    [350, 337, 0, 0.968],
    [362, 263, 0.036, 0.894],
    [338, 212, -0.046, 0.874],
  ],
];
const lipInset = 25;
const { sin, cos, PI, min, max, abs } = Math;
const clamp = (x: number) => max(0, min(1, x));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const blend = (a: number[], b: number[], t: number) => a.map((x, i) => mix(x, b[i], t));
const ease = (x: number) => {
  const t = clamp(x);
  return t * t * (3 - 2 * t);
};
const out = (t: number) => 1 - (1 - clamp(t)) ** 3;
const target = (p: StageProps) => (p.view === 'wallet' ? 0 : p.view === 'face' ? 1 : 2);

interface Card {
  id: number;
  x: number;
  y: number;
  scale: number;
  angle: number;
  order: number;
}
interface Layer {
  face: Face;
  front: HTMLCanvasElement;
  back?: HTMLCanvasElement;
}

export function createDeck(
  canvas: HTMLCanvasElement,
  showCode: (visible: boolean) => void,
  initial: StageProps
) {
  const g = canvas.getContext('2d')!;
  let props = initial;
  let active = true,
    frame = 0,
    last = 0,
    clock = 1.65;
  let flat = false;
  let oldLeather = props.leather,
    oldSelection = props.selected;
  let change = 1,
    turn = 1,
    entry = props.view === 'wallet' ? 0 : 1,
    show = target(props),
    stamp = 1;
  let drag = 0,
    hover = -1,
    tiltX = 0,
    tiltY = 0;
  let down: { x: number; y: number; hit: number | 'imprint' } | undefined;
  let imprintHit: { x: number; y: number; radius: number } | undefined;
  let cards: Card[] = [],
    rim = 0;
  const layers = new Map<number, Layer>();
  const art = new Map<number, ReturnType<typeof artLayer> & { paintedAt: number }>();
  const images = new Map<string, HTMLImageElement>();

  function request() {
    if (active && !frame && !document.hidden) frame = requestAnimationFrame(paint);
  }

  // Decorative media is optional. Loading it never gates the readable ticket or the QR.
  function image(name: string) {
    let pic = images.get(name);
    if (!pic) {
      pic = new Image();
      pic.onload = request;
      pic.src = '/pass-art/' + name + '.webp';
      images.set(name, pic);
    }
    return pic.naturalWidth ? pic : undefined;
  }

  function resize() {
    const { width, height } = canvas.getBoundingClientRect();
    if (!(width && height)) return;
    const w = Math.round(min(1550, max(840, width * window.devicePixelRatio * 1.1)));
    const h = Math.round((w * height) / width);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    request();
  }

  function panel(
    back: boolean,
    index: number,
    x: number,
    y: number,
    w: number,
    h: number,
    alpha: number
  ) {
    if (!alpha) return;
    const texture = image((back ? 'back' : 'front') + index);
    g.save();
    g.globalAlpha *= alpha;
    g.translate(x, y);
    if (texture) {
      if (!back) {
        g.shadowColor = '#10092172';
        g.shadowBlur = 7;
        g.shadowOffsetY = -3;
      }
      g.drawImage(texture, 0, 0, w, h);
    } else {
      g.scale(w / 486, h / 213);
      g.fillStyle = ['#222328', '#914322', '#18388f'][index];
      g.beginPath();
      g.roundRect(4, 6, 478, 201, 31);
      g.fill();
    }
    if (!back && texture) {
      const inlay = image(props.imprint ?? 'clover');
      if (inlay) {
        const { size, centre, unit } = imprintFit(index, w, h);
        g.shadowColor = 'transparent';
        g.translate(w / 2, centre);
        if (props.imprint === 'signature') {
          const width = size * (inlay.naturalWidth / inlay.naturalHeight);
          g.drawImage(inlay, -width / 2, -size / 2, width, size);
        } else {
          g.scale(unit, unit);
          const plate = cloverPlate;
          g.drawImage(inlay, plate.x, plate.y, plate.width, plate.height);
          if (props.onInspect && change === 1 && show === 0) {
            imprintHit = { x: x + w / 2, y: rim - lipInset + centre, radius: size / 2 };
          }
        }
      }
    }
    g.restore();
  }

  function paint(ms: number) {
    frame = 0;
    if (!active || document.hidden) return;
    const { faces, selected, leather, reduced, paused, view } = props;
    const goal = target(props);
    const dt = last ? min(0.1, (ms - last) / 1000) : 0;
    last = ms;
    const movingArt = !paused && !reduced && view !== 'qr';
    if (movingArt) clock += dt;
    const delta = reduced ? 1 : dt;
    change = clamp(change + delta / 0.49);
    turn = clamp(turn + delta / 0.58);
    entry = clamp(entry + delta / 0.8);
    if (reduced) show = goal;
    else if (show < goal) show = min(goal, show + dt / (show < 1 ? 0.295 : 0.41));
    else if (show > goal) show = max(goal, show - dt / 0.27);
    if (show <= 1) stamp = clamp(stamp + delta / 0.65);
    const settled = show === 2 && goal === 2;
    if (flat !== settled) {
      flat = settled;
      showCode(flat);
    }
    const height = (canvas.height * 700) / canvas.width;
    g.setTransform(canvas.width / 700, 0, 0, canvas.width / 700, 0, 0);
    g.clearRect(0, 0, 700, height);
    imprintHit = undefined;
    if (!faces[selected]) return;
    g.imageSmoothingQuality = 'high';
    const t = ease(change),
      fold = sin(PI * t),
      pop = out(show),
      flip = ease(show - 1);
    const alpha = 1 - ease((show - 0.18) / 0.82);
    const slip = ease(show) * 235 + fold * 48;
    const [left, top, width, h, back] = blend(pocketSizes[oldLeather], pocketSizes[leather], t);
    const bottom = top + h + slip,
      style = t < 0.5 ? oldLeather : leather;
    const offset = (height - 616) / 2;
    g.save();
    g.translate(0, offset);
    rim = top + slip + lipInset + offset;
    if (alpha) {
      g.save();
      g.translate(350, bottom);
      g.scale(width * 0.68, 36);
      const shade = g.createRadialGradient(0, 0, 0, 0, 0, 1);
      shade.addColorStop(0, '#160e2ca0');
      shade.addColorStop(1, '#160b2b00');
      g.fillStyle = shade;
      g.globalAlpha = alpha;
      g.fillRect(-1, -1, 2, 2);
      g.restore();
      panel(true, style, left, back + slip, width, top + h - back, alpha);
    }
    const neighbours = (i: number) => [
      ...new Set([i, (i + 1) % faces.length, (i + faces.length - 1) % faces.length]),
    ];
    const old = neighbours(oldSelection);
    const leap = sin(PI * turn);
    const fan = out(entry / 0.91) + 0.047 * sin(PI * ease((entry - 0.43) / 0.57));
    const pose = (slot: number) => blend(poses[oldLeather][slot], poses[leather][slot], t);
    cards = neighbours(selected)
      .map((id, slot) => {
        const from = old.indexOf(id);
        const a = from < 0 ? [350, 390, 0, 0.78] : pose(from);
        let [x, y, angle, scale] = blend(a, pose(slot), ease((turn - 0.08) / 0.84));
        if (slot === 0) {
          y -= 63 * leap;
          x += leap * (from === 1 ? 42 : -42);
        } else {
          const spread = fan * (1 - max(ease(show), fold * 0.75));
          x = mix(350, x, spread);
          angle *= spread;
          y += (id === oldSelection ? 35 : 86) * leap + fold * 94;
        }
        y += (1 - fan) * 222;
        if (hover === id && movingArt && !show) y -= 9;
        if (slot === 0) {
          x = mix(x + drag * 0.76, 350, pop);
          angle = mix(angle + 0.0008 * drag, 0, pop);
          y = mix(y, 308, pop) - 36 * sin(PI * pop);
          scale = mix(scale, height / 482, pop);
          // A tilted corner must stay visible during the lift, including short desktop stages.
          const halfHeight = scale * (150 * abs(sin(angle)) + 225 * abs(cos(angle)));
          y = max(y, 6 - offset + halfHeight);
        }
        return {
          id,
          x,
          y: y + offset,
          angle,
          scale,
          order: turn < 0.36 && from >= 0 ? from : slot,
        };
      })
      .sort((a, b) => b.order - a.order);

    const visible = cards.filter((c) => c.id === selected || alpha);
    for (const id of layers.keys()) if (!visible.some((card) => card.id === id)) layers.delete(id);
    for (const card of visible) {
      const front = card.id === selected;
      const face = faces[card.id];
      let layer = layers.get(card.id);
      if (!layer || face !== layer.face) {
        layer = { face, front: stock(face) };
        layers.set(card.id, layer);
      }
      g.save();
      if (!front || !show) {
        if (!front) g.globalAlpha = alpha;
        const edge = left + 13,
          limit = rim - offset;
        g.beginPath();
        g.rect(0, -50, 700, limit + 50);
        g.rect(edge, limit, 700 - edge * 2, bottom - limit - 20);
        g.clip();
      }
      g.translate(card.x, card.y - offset);
      g.rotate(card.angle);
      g.scale(card.scale, card.scale);
      if (front && flip)
        g.transform(
          max(0.015, abs(cos(PI * flip))),
          -0.074 * sin(PI * 2 * flip),
          0,
          1 + 0.05 * sin(PI * flip),
          0,
          0
        );
      const shadow = image('shadow');
      if (shadow) g.drawImage(shadow, -210, -272, 420, 570);
      g.translate(-150, -225);
      if (front && flip > 0.5) {
        layer.back ??= stock(face, true);
        drawTicket(g, layer.back, undefined, 0);
      } else {
        const key = face.artwork;
        let scene = art.get(key);
        if (!scene) {
          scene = { ...artLayer(key), paintedAt: -1 };
          art.set(key, scene);
        }
        // Share a scene when two passes use the same design. Refresh the exposed edges
        // less often than the main artwork. Wallet movement still follows the display.
        const featured = key === faces[selected].artwork;
        if (clock - scene.paintedAt >= (featured ? 0.03 : 0.1)) {
          scene.paint(clock, featured ? tiltX : 0, featured ? tiltY : 0);
          scene.paintedAt = clock;
        }
        drawTicket(
          g,
          layer.front,
          scene.canvas,
          face.admitted ? (front ? stamp : 1) : 0,
          front ? min(turn, entry) : 0
        );
      }
      g.restore();
    }
    panel(false, style, left, top + slip, width, h, alpha);
    g.restore();
    if (
      movingArt ||
      show !== goal ||
      change < 1 ||
      turn < 1 ||
      entry < 1 ||
      (stamp < 1 && show <= 1)
    )
      request();
    else last = 0;
  }

  function hit(e: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) * 700) / rect.width;
    const y = ((e.clientY - rect.top) * 700) / rect.width;
    if (props.view === 'wallet' && y > rim) {
      if (imprintHit && props.onInspect) {
        const radius = max(imprintHit.radius, (22 * 700) / rect.width);
        if (Math.hypot(x - imprintHit.x, y - imprintHit.y) <= radius) return 'imprint';
      }
      return -1;
    }
    for (const c of [...cards].reverse()) {
      if (props.view !== 'wallet' && c.id !== props.selected) continue;
      const dx = x - c.x,
        dy = y - c.y;
      if (
        abs(dx * cos(c.angle) + dy * sin(c.angle)) < 149 * c.scale &&
        abs(dy * cos(c.angle) - dx * sin(c.angle)) < 224 * c.scale
      )
        return c.id;
    }
    return -1;
  }

  canvas.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0 || props.view === 'qr') return;
    down = { x: e.clientX, y: e.clientY, hit: hit(e) };
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove = (e) => {
    if (!e.isPrimary || props.view === 'qr') return;
    if (down && props.view === 'wallet' && props.faces.length > 1) {
      if (!props.reduced)
        drag = min(100, max(-100, ((e.clientX - down.x) * 700) / canvas.clientWidth));
      hover = -1;
      request();
    } else if (e.pointerType !== 'touch') {
      const id = hit(e);
      hover = id === 'imprint' ? -1 : id;
      canvas.style.cursor = id === 'imprint' ? 'zoom-in' : id >= 0 ? 'pointer' : 'default';
      tiltX = (e.offsetX / canvas.clientWidth - 0.5) * 0.4;
      tiltY = (0.5 - e.offsetY / canvas.clientHeight) * 0.4;
    }
  };
  canvas.onpointerup = (e) => {
    if (!e.isPrimary || !down) return;
    const { x, y, hit: id } = down;
    down = undefined;
    drag = 0;
    request();
    const dx = e.clientX - x,
      dy = e.clientY - y,
      n = props.faces.length;
    if (abs(dx) > 30 && abs(dx) > abs(dy) && props.view === 'wallet' && n > 1) {
      props.onSelect((props.selected + (dx > 0 ? -1 : 1) + n) % n);
    } else if (abs(dx) < 10 && abs(dy) < 12) {
      if (id === 'imprint') props.onInspect?.();
      else if (id === props.selected) props.onOpen();
      else if (id >= 0) props.onSelect(id);
    }
  };
  canvas.onpointercancel = () => {
    down = undefined;
    drag = 0;
    request();
  };
  canvas.onpointerleave = () => {
    hover = -1;
    tiltX = tiltY = 0;
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  document.addEventListener('visibilitychange', request);
  document.fonts.load('650 21px PassInter').then(() => {
    layers.clear();
    request();
  }, request);
  resize();
  return {
    update(next: StageProps) {
      if (next.selected !== props.selected) {
        oldSelection = props.selected;
        turn = next.view === 'wallet' && oldSelection < next.faces.length ? 0 : 1;
        hover = -1;
      }
      if (next.leather !== props.leather) {
        oldLeather = props.leather;
        change = 0;
      }
      if (!next.animateStamp || next.selected !== props.selected) stamp = 1;
      else if (!props.animateStamp && next.faces[next.selected]?.admitted) stamp = 0;
      if (next.view !== props.view) {
        turn = entry = change = 1;
        hover = -1;
        canvas.style.cursor = 'default';
      }
      props = next;
      request();
    },
    destroy() {
      active = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener('visibilitychange', request);
      canvas.onpointerdown =
        canvas.onpointermove =
        canvas.onpointerup =
        canvas.onpointercancel =
        canvas.onpointerleave =
          null;
    },
  };
}
