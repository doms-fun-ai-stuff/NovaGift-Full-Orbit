// Time is in seconds. Positions are fractions of the stage so the same burst
// reaches the far side of a phone and a widescreen preview.
export const fireAt = 0.36;
const tau = Math.PI * 2;
export const palette = [
  ['#da8220', '#ffd057', '#fff3ae'],
  ['#073398', '#2175f7', '#92d6ff'],
  ['#b11b50', '#fa4170', '#ffb7bd'],
  ['#016a70', '#00cfab', '#8bffdb'],
  ['#53219c', '#9a54ed', '#efb5ff'],
  ['#9a4700', '#ffa337', '#ffdf6c'],
];
const ease = (value: number) => {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
};

// A fixed distribution makes replay deterministic even at a different frame rate.
function charge() {
  let state = 12034;
  const rand = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
  return Array.from({ length: 136 }, (_, i) => {
    const depth = rand();
    const ribbon = i % 19 === 0;
    const angle = 0.585 + (rand() - 0.5) * 1.09;
    const speed = 2.8 + rand() * 1.85;
    return {
      delay: rand() ** 2 * 0.215,
      vx: Math.sin(angle) * speed * 0.79,
      vy: Math.cos(angle) * speed * (1 + depth * 0.18),
      offset: rand() - 0.5,
      drag: 2.9 + rand() * 1.08,
      terminal: 0.6 + rand() * 0.42,
      size: (0.62 + depth * 0.7) * (ribbon ? 1.2 : 0.75 + 0.53 * rand()),
      phase: rand() * tau,
      spin: (rand() - 0.5) * 19,
      flutter: 9 + rand() * 12,
      depth,
      ribbon,
      disc: i % 9 === 0,
      colour: palette[i % palette.length],
    };
  }).sort((a, b) => a.depth - b.depth);
}
const pieces = charge();
type Piece = (typeof pieces)[number];
type Context = CanvasRenderingContext2D;

// Linear drag slows the outward impulse. Gravity brings each piece to a
// different terminal speed. Flutter develops after leaving the jet.
function flight(piece: Piece, t: number) {
  const distance = (1 - Math.exp(-piece.drag * t)) / piece.drag;
  const wave = piece.phase + t * piece.flutter;
  const drift = ease(t * 2.7);
  return {
    x: piece.vx * distance + drift * (0.035 * Math.sin(wave * 0.46) + 0.008 * Math.sin(wave)),
    y: piece.terminal * t - (piece.vy + piece.terminal) * distance + 0.018 * drift * Math.cos(wave),
  };
}

function streamer(ctx: Context, p: Piece, t: number, size: number) {
  // A curled foil strip unrolls and turns over from highlight to shadow.
  const length = (2 + ease(t * 3.8) * 6.4) * size;
  ctx.lineWidth = 0.43 * size;
  ctx.lineCap = 'round';
  let x = 0,
    y = 0;
  for (let j = 1; j <= 30; j++) {
    const a = p.phase + t * 8 + j * 0.54;
    ctx.beginPath();
    ctx.moveTo(x, y);
    x = size * (0.72 * Math.sin(a) + 0.62 * Math.sin(j * 0.19 + t * 5));
    y = (j / 30) * length;
    ctx.lineTo(x, y);
    const normal = Math.cos(a);
    ctx.strokeStyle = p.colour[normal > 0.6 ? 2 : normal < -0.18 ? 0 : 1];
    ctx.stroke();
  }
}

function scatter(
  ctx: Context,
  p: Piece,
  age: number,
  x: number,
  y: number,
  w: number,
  h: number,
  unit: number
) {
  const t = age - p.delay;
  const pos = flight(p, t);
  const size = unit * p.size;
  const altitude = y + pos.y * h;
  // Most of the shower falls past the frame. Only the near plane has a floor.
  const floor = p.depth < 0.68 ? h + 12 * size : h - size * (0.45 + 3.5 * (1 - p.depth));
  const landed = Math.max(0, (altitude - floor) / (p.terminal * h));
  const bounce = Math.abs(Math.sin(landed * 21)) * Math.exp(-landed * 8);
  const roll = p.phase + p.spin * (t - landed);
  const tilt = Math.sin(p.phase + (t - landed) * p.flutter);
  const glint = Math.cos(roll * 0.65) * tilt;
  const px = x + pos.x * w;
  if (px < -size * 10 || px > w + size * 10 || altitude < -size * 10) return;
  ctx.save();
  ctx.translate(px, Math.min(altitude, floor) - bounce * h * 0.062);
  if (p.ribbon) {
    ctx.rotate(Math.atan2(p.vx, p.vy) * (1 - ease(t * 2.3)) + 0.37 * Math.sin(roll * 0.47));
    streamer(ctx, p, t, size);
  } else {
    ctx.rotate(roll);
    ctx.scale(1, 0.12 + 0.88 * Math.abs(tilt));
    ctx.fillStyle = p.colour[glint > 0.69 ? 2 : glint < -0.38 ? 0 : 1];
    if (p.disc) {
      ctx.beginPath();
      ctx.arc(0, 0, 0.58 * size, 0, tau);
      ctx.fill();
    } else {
      ctx.fillRect(-0.46 * size, -0.85 * size, 0.92 * size, 1.7 * size);
      ctx.fillStyle = p.colour[glint > 0 ? 2 : 1];
      ctx.fillRect(-0.46 * size, -0.85 * size, 0.15 * size, 1.7 * size);
    }
  }
  ctx.restore();
}

function recoil(age: number) {
  return age > 0 ? Math.exp(-age * 10) * Math.sin(age * 23) : 0;
}

export function muzzle(w: number, h: number) {
  const unit = Math.max(3.2, Math.min(w, h, 630) * 0.011);
  const length = Math.min(h * 0.454, w * 0.512, 270);
  const angle = Math.atan((0.49 * w) / h);
  const x = length * 0.83 * Math.sin(angle) + unit * 3;
  const y = h - length * 0.8 * Math.cos(angle);
  return { x, y, length, angle, unit };
}

export function drawBurst(
  ctx: Context,
  barrel: HTMLImageElement,
  seconds: number,
  w: number,
  h: number
) {
  const age = seconds - fireAt;
  const { x, y, length, angle, unit } = muzzle(w, h);
  const enter = ease(seconds / 0.33) * (1 - ease((age - 0.35) / 0.47));
  const kick = recoil(age);
  const retreat = length * ((1 - enter) * 1.14 + 0.16 * kick);
  ctx.clearRect(0, 0, w, h);
  if (enter > 0 && barrel.naturalWidth) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle - 0.1 * kick - 0.18 * (1 - enter));
    ctx.translate(0, retreat);
    // The centre of the elliptical lip is 38 pixels from the top in Blender.
    ctx.drawImage(
      barrel,
      (-length * 104) / 704,
      (-length * 38) / 704,
      (length * 208) / 704,
      length
    );
    ctx.restore();
  }
  if (age < 0) return;
  ctx.globalAlpha = 1 - ease((age - 2.03) / 0.43);
  // A brief plume of paper dust at the mouth, with no flash.
  if (age < 0.29) {
    ctx.save();
    ctx.globalAlpha = 0.44 * (1 - ease(age / 0.29));
    ctx.translate(
      x + Math.sin(angle) * length * age * 1.58,
      y - Math.cos(angle) * length * age * 1.58
    );
    const mist = ctx.createRadialGradient(0, 0, 0, 0, 0, length * (0.12 + age * 0.74));
    mist.addColorStop(0, '#fffbe1');
    mist.addColorStop(1, '#fffdf000');
    ctx.fillStyle = mist;
    ctx.fillRect(-length, -length, 2 * length, 2 * length);
    ctx.restore();
  }
  // Each piece starts on the moving lip at the instant it leaves the barrel.
  for (const piece of pieces) {
    if (age < piece.delay) continue;
    const impulse = recoil(piece.delay);
    const a = angle - 0.1 * impulse;
    const radial = piece.offset * 0.19 * length;
    const setback = 0.16 * length * impulse;
    scatter(
      ctx,
      piece,
      age,
      x + radial * Math.cos(a) - setback * Math.sin(a),
      y + radial * Math.sin(a) + setback * Math.cos(a),
      w,
      h,
      unit
    );
  }
  ctx.globalAlpha = 1;
}
