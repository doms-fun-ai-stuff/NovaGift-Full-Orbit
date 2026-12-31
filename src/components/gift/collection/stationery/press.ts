import { CanvasTexture } from 'three';

export function emboss(face: 'lining' | 'note') {
  const canvas = document.createElement('canvas');
  canvas.width = 1600;
  canvas.height = 1000;
  const ctx = canvas.getContext('2d')!;
  ctx.translate(800, 500);
  ctx.scale(400, -400);
  ctx.strokeStyle = ctx.fillStyle = '#fff';
  const star = (x: number, y: number, r: number) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.moveTo(r, 0);
    for (let i = 0; i < 4; i++) {
      ctx.quadraticCurveTo(0.088 * r, 0.088 * r, 0, r);
      ctx.rotate(Math.PI / 2);
    }
    ctx.fill();
    ctx.restore();
  };
  const text = (label: string, size: number, y: number) => {
    ctx.save();
    ctx.scale(1, -1);
    ctx.font = '500 ' + size + 'px Georgia, "DejaVu Serif",serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 0, -y);
    ctx.restore();
  };
  const orbit = (x: number, y: number, w: number, h: number, a: number, stroke = 0.007) => {
    ctx.beginPath();
    ctx.ellipse(x, y, w, h, a, 0, Math.PI * 2);
    ctx.lineWidth = stroke;
    ctx.stroke();
  };
  if (face === 'lining') {
    for (let i = 0; i < 9; i++)
      orbit(0, 0.08, 1.35 + i * 0.14, 0.34 + i * 0.063, 0.36 + i * 0.08, 0.006);
    for (let i = 0; i < 36; i++)
      star(1.92 * Math.sin(i * 7.87), 1.19 * Math.cos(i * 2.9), i % 3 ? 0.017 : 0.037);
  } else {
    ctx.lineWidth = 0.009;
    ctx.strokeRect(-1.89, -1.146, 3.78, 2.292);
    text('For you', 0.283, 0.635);
    star(0, 0.943, 0.081);
    orbit(0, 0.31, 0.577, 0.012, 0, 0.005);
    star(0, 0.31, 0.046);
  }
  const tex = new CanvasTexture(canvas);
  tex.anisotropy = 4;
  return tex;
}
