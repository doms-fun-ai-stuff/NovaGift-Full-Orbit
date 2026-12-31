import {
  Vector3,
  CanvasTexture,
  DoubleSide,
  Mesh,
  RepeatWrapping,
  ShaderMaterial,
  type Group,
  type Texture,
} from 'three';
import { terrain, correspondence } from './landscape';
import { receive } from './sleeve';
import ridges from './ridges.json';

// A small, repeatable cotton-fibre height plate. Mips keep the fibres still on a turn.
export function fibres() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  let state = 83;
  const rand = () => ((state = (Math.imul(1664525, state) + 1013904223) | 0) >>> 0) / 4294967296;
  const data = ctx.createImageData(256, 256);
  for (let i = 0; i < data.data.length; i += 4) {
    const n = (rand() + rand()) * 127;
    data.data.set([n, n, n, 255], i);
  }
  ctx.putImageData(data, 0, 0);
  ctx.lineWidth = 0.68;
  for (let i = 0; i < 6800; i++) {
    const x = rand() * 256,
      y = rand() * 256;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + 2, y + 0.6, x + rand() * 5, y + rand() * 4 - 2);
    ctx.strokeStyle = rand() < 0.5 ? '#ffffff80' : '#00000070';
    ctx.stroke();
  }
  const tex = new CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

export function finish(grain: Texture, body: string, plate?: Texture, deform = '') {
  return new ShaderMaterial({
    side: DoubleSide,
    uniforms: {
      fibre: { value: grain },
      plate: { value: plate ?? grain },
      time: { value: 0 },
      liningTint: { value: [1, 1, 1] },
    },
    vertexShader: `
      uniform float time;
      varying vec3 stock,normalV,eye,axis;
      void main(){
        stock=position;axis=normal;
        normalV=normalMatrix*normal;
        vec3 vertex=position;
        ${deform}
        vec4 p=modelViewMatrix*vec4(vertex,1.);
        eye=-p.xyz;
        gl_Position=projectionMatrix*p;
      }`,
    fragmentShader: `
      varying vec3 stock,normalV,eye,axis;
      uniform sampler2D fibre,plate;
      uniform float time;
      uniform vec3 liningTint;
      float strip(float x,float width){return exp(-x*x/(width*width));}
      void main(){
        vec3 n=normalize(normalV)*(gl_FrontFacing?1.:-1.);
        vec3 v=normalize(eye);
        vec3 r=reflect(-v,n);
        vec2 p=stock.xy;
        float tooth=texture2D(fibre,p*.91).r-.5;
        float grain=(.72*tooth+.095*(texture2D(fibre,p*.52).r-.5));
        float light=dot(n,normalize(vec3(-.6,.78,1.3)));
        float grazing=1.-max(0.,dot(n,v));
        float band=r.x-r.y*.44;
        float satin=.5+.5*cos(6.*band+1.);
        float sheen=strip(band+.19,.083)+.75*strip(band-.64,.13);
        vec3 silver=mix(vec3(.49,.53,.65),vec3(1.,.982,.93),.37+.30*satin+.3*light+.49*sheen);
        vec3 gold=mix(vec3(.60,.274,.056),vec3(1.,.801,.345),.22+.37*satin+.36*light+.17*grain)
            +vec3(.23,.245,.38)*sheen + vec3(.093,.036,.015)*sin(band*8.);
        vec3 col=vec3(.8);
        ${body}
        gl_FragColor=vec4(col,1.);
      }`,
  });
}

const stocks: Record<string, [string, number]> = {
  Terracotta: ['cc844c', 0.2],
  Garnet: ['75112c', 0.21],
  Grove: ['5e112a', 0.23],
  Sky: ['fff0d8', 0.17],
  Distant: ['e7af72', 0.25],
  Ridge: ['981832', 0.28],
  Near: ['521520', 0.2],
  Stock: ['fff1d9', 0.14],
  Ivory: ['fff0da', 0.19],
  Core: ['94122e', 0.16],
  Insert: ['966029', 0.1],
  Deboss: ['9d592b', 0.15],
};
function contact(index: number) {
  // Derive contact directly from the cutter, in object space, on the supporting ply.
  const path = ridges[index];
  const n = (x: number) => x.toFixed(5);
  const line = path
    .slice(1)
    .map(([x, y], i) => {
      const [a, b] = path[i];
      return `if (p.x<=${n(x)}) h=${n(b)}+(p.x-(${n(a)}))*(${n((y - b) / (x - a))});`;
    })
    .join(' else ');
  return `{
    float h=-4.; ${line}
    float d=p.y-h;
    if (abs(p.x)<1.826 && d>-.004 && stock.z>0.) {
      col*=1.-.34*exp(-max(0.,d)*70.);
    }
  }`;
}

// Bake the actual raised foil triangles onto a small contact plate once per load.
// Keep back and front impressions apart and never cast through a higher ply.
function imprint(root: Group) {
  const plate = document.createElement('canvas');
  plate.width = 1024;
  plate.height = 640;
  const ctx = plate.getContext('2d')!;
  ctx.translate(513.3, 322.1);
  ctx.scale(256, -256);
  ctx.globalCompositeOperation = 'lighter';
  root.updateMatrixWorld(true);
  root.traverse((node) => {
    if (!(node instanceof Mesh) || !['Polished', 'Gilt'].includes(node.material.name)) return;
    const g = node.geometry,
      attr = g.attributes.position;
    const a = new Vector3(),
      b = new Vector3(),
      c = new Vector3();
    const point = (p: Vector3, i: number) =>
      p.fromBufferAttribute(attr, g.index ? g.index.getX(i) : i).applyMatrix4(node.matrixWorld);
    for (let i = 0; i < (g.index?.count ?? attr.count); i += 3) {
      point(a, i);
      point(b, i + 1);
      point(c, i + 2);
      const z = (a.z + b.z + c.z) / 3;
      if (z < 0.026 && z > -0.026) continue;
      if ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) < 0) continue;
      ctx.fillStyle = z < 0 ? '#0000ff' : z < 0.044 ? '#ff0000' : '#00ff00';
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineTo(c.x, c.y);
      ctx.fill();
    }
  });
  const shadow = document.createElement('canvas');
  shadow.width = 1024;
  shadow.height = 640;
  const blur = shadow.getContext('2d')!;
  blur.filter = 'blur(1.25px)';
  blur.drawImage(plate, 0, 0);
  return new CanvasTexture(shadow);
}

// Ink stays in stock coordinates. The foil follows the light independently.
export function mountainHigh(root: Group) {
  const drop = dressCard(root);
  const cover = terrain(),
    verso = correspondence();
  root.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    const mat = node.material as ShaderMaterial;
    const back = mat.name === 'Ivory';
    const metal = mat.name === 'Gilt' || mat.name === 'Polished';
    const closeup = back
      ? `
      if(stock.z<-.046){
        col*=liningTint;
        vec2 backUV=vec2(-p.x/4.,p.y/2.5)+.5;
        vec3 marks=texture2D(detail,backUV).rgb;
        col=mix(col,vec3(.376,.148,.118),marks.g*.92);
        col=mix(col,gold,marks.r*.91);
        col*=1.-.12*texture2D(detail,backUV+vec2(.00064,.001)).r;
      }
    `
      : metal
        ? `
      if (stock.z>.028 && stock.z<.044 && distance(p,vec2(.664,.314))<.409) {
        vec2 sun=p-vec2(.664,.314);
        float radius=length(sun);
        float angle=atan(sun.y,sun.x);
        // Fade tiny cuts below the sampling limit to prevent moire at phone size.
        float visibleCut=1.-smoothstep(.003,.009,fwidth(radius));
        col*=1.-.121*visibleCut*strip(sin(radius*214.),.37)*smoothstep(.06,.16,radius);
        col+=.125*visibleCut*strip(sin(angle*60.),.33)*smoothstep(.357,.367,radius);
        col+=.186*strip(radius-.09,.004);
        col+=.135*strip(min(abs(sun.x),abs(sun.y)),.009)*(1.-smoothstep(.016,.094,radius));
      }
    `
        : `
      if(stock.z>.024){
        vec3 marks=texture2D(detail,p/vec2(4.,2.5)+.5).rgb;
        col*=1.-.283*marks.g;
        col+=marks.b*vec3(.119,.078,.048);
        col=mix(col,gold+.04,marks.r*.82);
      }
    `;
    mat.uniforms.detail = { value: back ? verso : cover };
    mat.fragmentShader =
      'uniform sampler2D detail;\n' +
      mat.fragmentShader.replace('gl_FragColor=', closeup + '\ngl_FragColor=');
    receive(mat, metal ? 0.145 : 0.185);
    node.castShadow = node.receiveShadow = true;
  });
  return () => {
    drop();
    cover.dispose();
    verso.dispose();
  };
}

function dressCard(root: Group) {
  const shadows = imprint(root);
  const grain = fibres();
  const materials = new Map<string, ShaderMaterial>();
  root.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    const name = node.material.name;
    if (!materials.has(name)) {
      const [hex, amplitude] = stocks[name] ?? ['fff0d8', 0.17];
      const tint = hex
        .match(/../g)!
        .map((x) => (parseInt(x, 16) / 255).toFixed(4))
        .join(',');
      const level = ['Sky', 'Distant', 'Ridge'].indexOf(name);
      const foil = name === 'Gilt' || name === 'Polished';
      const shader = finish(
        grain,
        foil
          ? `
        col=gold+vec3(.025,.017,.007)+.04*grain;
        if (abs(axis.z)<.48) col*=.78+.16*light;
        if (stock.z>.026 && stock.z<.043 && p.y>-.24) {
          ${contact(0)} ${contact(1)}
        }
      `
          : `
        col=vec3(${tint})*(.806+.217*light-.018*p.x+.026*p.y)+${amplitude}*grain;
        vec3 ao=texture2D(plate,p/vec2(4.,2.5)+.5).rgb;
        col*=1.-(stock.z<0.? .17*ao.b : (stock.z<.033?.16*ao.r:0.)+.32*ao.g);
        col+=.07*pow(grazing,3.);
        if (abs(axis.z)<.72) col*=.88+.09*light;
        ${
          level < 0
            ? ''
            : ridges
                .slice(level)
                .map((_, i) => contact(level + i))
                .join('\n')
        }
        ${name === 'Near' ? `col*=1.-.14*strip(p.y+.82,.09)*step(abs(p.x),.72);` : ''}
        ${name === 'Ivory' ? `if(stock.z<-.042 && abs(axis.z)<.8) col*=.76;` : ''}
      `
      );
      shader.uniforms.plate.value = shadows;
      shader.name = name;
      materials.set(name, shader);
    }
    node.material = materials.get(name)!;
  });
  return () => {
    shadows.dispose();
    grain.dispose();
    materials.forEach((mat) => mat.dispose());
  };
}
