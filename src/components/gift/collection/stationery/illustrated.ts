import { Mesh, NoColorSpace, type Group, type ShaderMaterial } from 'three';
import { engraver, gilt, ink } from './engraving';
import { postmark, seed } from './landscape';
import { receive } from './sleeve';
import { fibres, finish } from './stock';

type Dies = ReturnType<typeof engraver>;
type Point = [number, number];

function waterfront(dies: Dies) {
  const { c, line, dot, ring, pen, star, type } = dies;
  const random = seed(416);
  postmark(dies, 'TORONTO', 'ON', 'CANADA', 'CITY SERIES');
  const shore = -0.763;
  // Etched apartment blocks, windows, the stadium roof and the CN Tower.
  for (let x = -1.68; x < 1.6; x += 0.083 + random() * 0.03) {
    if ((x > -0.79 && x < -0.32) || (x > 0.14 && x < 0.38)) continue;
    const w = 0.058 + random() * 0.029,
      y = shore + 0.12 + random() * 0.217;
    const colour = random() < 0.23 ? gilt : ink;
    line(
      [
        [x, shore],
        [x, y],
        [x + w, y],
        [x + w, shore],
      ],
      0.006,
      colour
    );
    line(
      [
        [x + w * 0.72, y],
        [x + w * 0.72, shore],
      ],
      0.003,
      colour
    );
    for (let v = y - 0.019; v > shore + 0.014; v -= 0.026)
      for (let i = 0; i < 3; i++)
        dot(x + w * (i + 1) * 0.185, v, 0.0045, random() < 0.22 ? gilt : ink);
    if (random() > 0.6)
      line(
        [
          [x + w * 0.5, y],
          [x + w * 0.5, y + 0.034],
        ],
        0.004
      );
  }
  for (let i = 0; i < 5; i++) {
    pen(i % 2 ? gilt : ink, 0.0055);
    c.beginPath();
    c.ellipse(-0.52, shore + 0.044, 0.212 - 0.038 * i, 0.119, 0, 0, Math.PI);
    c.stroke();
  }
  line(
    [
      [-0.733, shore],
      [-0.733, shore + 0.043],
      [-0.31, shore + 0.043],
      [-0.31, shore],
    ],
    0.007,
    ink
  );
  for (const side of [-1, 1]) {
    line(
      [
        [0.267 + side * 0.051, shore],
        [0.267 + side * 0.012, -0.389],
        [0.267 + side * 0.012, -0.298],
      ],
      0.007,
      ink
    );
  }
  for (let i = 0; i < 4; i++) {
    const dx = 0.067 - Math.abs(i - 1.5) * 0.012;
    line(
      [
        [0.267 - dx, -0.387 + i * 0.017],
        [0.267 + dx, -0.387 + i * 0.017],
      ],
      0.011,
      i % 2 ? gilt : ink
    );
  }
  line(
    [
      [0.267, -0.327],
      [0.267, -0.198],
    ],
    0.009,
    ink
  );
  star(0.267, -0.188, 0.027);
  ring(1.3, -0.334, 0.071, 0.005);
  for (let i = 0; i < 110; i++) {
    const x = random() * 3.28 - 1.64,
      y = shore - 0.03 - random() * 0.119;
    line(
      [
        [x, y],
        [x + random() * 0.061 + 0.005, y],
      ],
      0.004,
      i % 3 ? ink : gilt
    );
  }
  line(
    [
      [-1.72, shore],
      [1.72, shore],
    ],
    0.008
  );
  type('TORONTO   /   ONTARIO', 0, -0.995, 0.052, ink, false, 0.012);
}

function birthday(dies: Dies) {
  const { line, star, ring, dot, type, c, pen } = dies;
  postmark(dies, 'BIRTHDAY', '★', 'WISH', 'OCCASIONS');
  const random = seed(821);
  for (const side of [-1, 1]) {
    // Swags, a double row of gold beads, ribbon tails and pennants.
    c.save();
    c.scale(side, 1);
    for (let k = 0; k < 2; k++) {
      const path: Point[] = [];
      const x0 = 0.42 + 0.65 * k,
        y0 = -0.536 + 0.135 * k;
      for (let i = 0; i <= 40; i++) {
        const t = i / 40,
          x = x0 + 0.65 * t,
          y = y0 + 0.135 * t - 0.16 * Math.sin(t * Math.PI);
        path.push([x, y]);
        if (i % 2 === 0) dot(x, y - 0.022, 0.006);
        if (i % 8 === 4)
          line(
            [
              [x - 0.035, y - 0.043],
              [x + 0.007, y - 0.147],
              [x + 0.044, y - 0.04],
            ],
            0.007,
            i % 16 === 4 ? ink : gilt,
            true
          );
      }
      line(path, 0.006, ink);
    }
    for (let i = 0; i < 14; i++) {
      const a = (i * Math.PI) / 7;
      const r = 0.11 + random() * 0.084;
      line(
        [
          [0.779 + 0.053 * Math.sin(a), -0.345 + 0.053 * Math.cos(a)],
          [0.779 + r * Math.sin(a), -0.345 + r * Math.cos(a)],
        ],
        0.004
      );
    }
    for (let i = 0; i < 36; i++) {
      const x = 0.427 + random() * 1.27,
        y = -0.228 - random() * 0.684;
      if (i % 6 === 0) star(x, y, 0.014 + random() * 0.022);
      else dot(x, y, 0.003 + random() * 0.006, i % 5 === 0 ? ink : gilt);
    }
    c.restore();
  }
  // A tiny line engraving of the cake on its fluted pedestal.
  line(
    [
      [-0.27, -0.68],
      [-0.27, -0.455],
      [0.27, -0.455],
      [0.27, -0.68],
    ],
    0.011,
    ink
  );
  for (let j = 0; j < 3; j++) {
    for (let i = 0; i < 2; i++) {
      pen(i ? ink : gilt, 0.006);
      c.beginPath();
      c.arc((j - 1) * 0.18, -0.46, 0.09 - 0.021 * i, Math.PI, 2 * Math.PI);
      c.stroke();
    }
    const x = (j - 1) * 0.149;
    line(
      [
        [x, -0.44],
        [x, -0.315],
      ],
      0.021,
      ink
    );
    star(x, -0.266, 0.039);
  }
  for (let i = 0; i <= 18; i++) ring(-0.27 + i * 0.03, -0.665, 0.012, 0.005);
  line(
    [
      [-0.335, -0.697],
      [0.335, -0.697],
    ],
    0.012
  );
  line(
    [
      [-0.118, -0.712],
      [-0.026, -0.77],
      [-0.026, -0.832],
      [-0.145, -0.896],
      [0.145, -0.896],
      [0.026, -0.832],
      [0.026, -0.77],
      [0.118, -0.712],
    ],
    0.009,
    ink
  );
  type('MAKE A WISH', 0, -0.995, 0.052, ink, false, 0.014);
}

// The top of the flame follows the draught. The base remains on the wick.
// The animation is in paper coordinates, so it tilts and foreshortens with the card.
const bend = `
  float h=clamp((position.y-.70697)/.229,0.,1.);
  float pulse=.08*sin(time*6.8)+.055*sin(time*10.7)+.032*sin(time*18.5);
  float sway=.044*sin(time*4.4-h)+.028*sin(time*7.65-h*1.7)+.014*sin(time*12.3-h*.6);
  vertex.x+=h*h*sway-.75*pulse*(position.x-.7248);
  vertex.y+=.229*h*pulse;
  vertex.z+=h*h*.013*sin(time*5.7);
`;

const fire = `
  float h=clamp((p.y-.70697)/.229,0.,1.);
  float hot=smoothstep(.06,.31,h+.08*grazing)*(1.-smoothstep(.67,1.,h));
  float rim=smoothstep(.19,.96,1.-grazing);
  col=mix(vec3(1.,.47,.048),vec3(1.,.942,.47),rim);
  col+=vec3(.18,.30,.58)*hot;
  col=mix(vec3(.77,.198,.022),col,smoothstep(0.,.16,h));
`;

// Pixel coordinates place the small sources precisely on the Blender dies.
// Only a warm pool of light remains under the moving flame, never a second wick.
const candlelight = `
  vec2 wick=px-vec2(1087.,196.);
  float breathe=.54+.22*sin(time*6.8)+.15*sin(time*10.7)+.09*sin(time*18.5);
  float flutter=13.*sin(time*4.4-1.)+8.*sin(time*7.65-1.7);
  vec2 centre=wick-vec2(.34*flutter,-31.-breathe*8.);
  float glow=length(centre*vec2(1.,.72));
  float flameField=length((wick+vec2(0.,35.))*vec2(1.,.465));
  float under=1.-smoothstep(20.,32.,flameField);
  under*=1.-smoothstep(8.,26.,wick.y);
  vec3 amber=mix(vec3(.55,.13,.016),vec3(1.,.59,.037),strip(glow,26.+breathe*8.));
  // Underprint the wick and cherry stems in velvet where the raised details
  // take their place. This keeps the lines single at an oblique angle.
  if(stock.z<.038) {
    float stemL=(1.-smoothstep(15.,24.,abs(px.x-892.)))*(1.-smoothstep(337.,354.,px.y));
    float stemR=(1.-smoothstep(18.,26.,abs(px.x-1291.)))*(1.-smoothstep(337.,354.,px.y));
    float innerL=(1.-smoothstep(14.,18.,abs(px.x-1002.)))*smoothstep(284.,299.,px.y);
    float innerR=(1.-smoothstep(24.,32.,abs(px.x-1195.)))*smoothstep(260.,269.,px.y);
    float stems=max(max(stemL,stemR)*smoothstep(231.,250.,px.y),
      max(innerL,innerR)*(1.-smoothstep(321.,337.,px.y)));
    col=mix(col,vec3(.286,.017,.031)+grain*.055,stems);
    under=max(under,(1.-smoothstep(2.,9.,abs(wick.x)))*(1.-smoothstep(22.,31.,abs(wick.y))));
  }
  col=mix(col,amber,under);
  col+=vec3(.295,.153,.026)*(.17+.83*breathe)*strip(glow,68.);
  col+=vec3(.22,.104,.025)*breathe*strip(glow,167.);
  col+=vec3(.22,.132,.068)*breathe*strip(length(wick-vec2(0.,194.)),141.)*rgb.r;
  // The gilded rays around the taper and sugar pearls pick up its changes in intensity.
  col+=vec3(.27,.185,.085)*foil*breathe*strip(glow-105.,51.);
`;

const lakeLights = `
  // Interference between narrow wave crests breaks up each column of reflected
  // light. Preserve the dark mooring posts and the stone edge of the promenade.
  float shoreline=680.+(px.x-654.)*.174;
  float lake=smoothstep(580.,598.,px.y)*(1.-smoothstep(shoreline-14.,shoreline,px.y));
  lake*=smoothstep(650.,680.,px.x)*smoothstep(.16,.62,rgb.b+rgb.r*.43);
  float bright=smoothstep(.28,.84,rgb.r+.24*rgb.g);
  float swell=sin(px.y*.28+time*4.3+2.7*sin(.03*px.x-time*1.57));
  float ripple=sin(px.y*.49+time*2.83+.035*px.x+1.4*swell);
  float crest=smoothstep(.29,.97,ripple);
  float path=strip(px.x-1260.,45.)+.75*strip(px.x-1077.,65.)+.64*strip(px.x-918.,32.);
  col*=1.+lake*(.32*ripple+.12*swell);
  col+=lake*crest*(.19+.27*bright)*vec3(.42,.77,1.);
  col+=lake*path*vec3(1.,.52,.27)*crest*.38;
  // A slow red aviation beacon, a warm Fresnel lens and a pool on the wet track.
  float beacon=pow(.5+.5*cos(time*3.6),6.);
  vec2 antenna=px-vec2(1259.,45.);
  col+=vec3(1.,.027,.043)*beacon*(.9*strip(length(antenna),15.)+.26*strip(length(antenna),38.));
  vec2 lamp=px-vec2(558.,642.);
  float warmth=.61+.26*sin(time*3.16)+.12*sin(8.35*time);
  col+=vec3(.62,.317,.096)*warmth*strip(length(lamp),74.);
  col+=vec3(.42,.24,.055)*warmth*strip(length(lamp*vec2(.26,2.3)),30.);
  col+=vec3(.34,.186,.041)*warmth*strip(length(px-vec2(141.,369.)),69.);
  col+=vec3(.26,.13,.043)*warmth*strip(length((lamp-vec2(0.,237.))*vec2(1.,.47)),87.)*bright;
  // Fine diagonal rain, held back from the lettering and skyline.
  float sky=(1.-smoothstep(271.,478.,px.y))*smoothstep(.08,.24,rgb.b-rgb.r);
  vec2 rain=vec2(px.x+px.y*.088,px.y-time*266.);
  vec2 cell=floor(rain/vec2(34.,154.));
  float drop=fract(sin(dot(cell,vec2(71.13,19.71)))*1125.);
  vec2 local=mod(rain,vec2(34.,154.))-vec2(4.+25.*drop,36.+76.*drop);
  float aa=max(fwidth(px.x),1.);
  col+=sky*vec3(.54,.72,1.)*.42*strip(local.x,1.1+aa*.39)*strip(local.y,16.+11.*drop)/sqrt(aa);
`;

const printed = `
  // Position in sheet space keeps the lettering continuous across each die.
  // glTF images start in the upper left. The ink values here are in sRGB.
  vec2 coord=p/vec2(3.91,-2.41)+.5;
  vec3 rgb=texture2D(plate,coord).rgb;
  vec2 px=coord*vec2(1586.,992.);
  float foil=smoothstep(.16,.46,rgb.r-rgb.b)*smoothstep(.55,.91,rgb.r)*smoothstep(.27,.61,rgb.g);
  float sparkle=strip(band+.08-.13*p.x+.15*p.y,.105);
  float inkLight=.867+.164*light+.049*grain;
  col=rgb*inkLight;
  // A narrower softbox tracks the bends of the raised foil and domed glass.
  float gleam=strip(r.x-.38*r.y+.22*p.y-.14*p.x-.21,.064);
  float raised=smoothstep(.038,.068,stock.z);
  col+=foil*(.19*sheen+.225*sparkle+.068*satin-.085)*vec3(1.,.94,.63);
  col+=raised*vec3(1.,.92,.8)*(.094*gleam+.038*sheen);
  col*=1.+raised*(.082*light-.062);
  col+=.12*gleam*foil;
  col+=vec3(.106,.091,.06)*grazing;
  if(abs(axis.z)<.62) col*=.69+.22*light;
`;

export function illustrated(root: Group, model: 'toronto' | 'make-a-wish') {
  const city = model === 'toronto';
  const dies = engraver(2560);
  if (city) waterfront(dies);
  else birthday(dies);
  const reverse = dies.texture(),
    grain = fibres();
  const materials = new Set<ShaderMaterial>();
  const colours: Record<string, string> = {
    'Champagne foil': 'col=gold+.032*grain;',
    'Gilded return': `
      float rise=smoothstep(.031,.094,stock.z);
      col=mix(ink*.38,gold,.32+.46*rise+.16*sheen);
      col*=.88+.13*light+.027*grain;
    `,
    'Cherry lacquer': 'col=vec3(.68,.039,.031)*(.84+.36*light)+.39*sheen+.16*satin;',
    'Ivory board': 'col=vec3(1.,.946,.861)*(.87+.134*light)+.135*grain;',
    'Colour seam': 'col=ink*(.82+.28*light)+.087*grain;',
    Intaglio: 'col=ink*(.83+.26*light)+.078*sheen;',
    Stamp: 'col=ink+.044*grain+.051*light;',
    Letterpress: `
      col=vec3(1.,.958,.875)*(.893+.134*light)+.14*grain;
      col*=mix(vec3(1.),liningTint,.6);
      vec3 marks=texture2D(plate,vec2(-p.x/4.,p.y/2.5)+.5).rgb;
      col=mix(col,ink,marks.g);
      col=mix(col,gold,marks.r);
    `,
    Illustration: printed + (city ? lakeLights : candlelight),
    Flame: fire,
  };
  root.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    const { name, map } = node.material;
    if (map) {
      map.colorSpace = NoColorSpace;
      map.anisotropy = 8;
    }
    const palette = city ? 'vec3(.062,.175,.32)' : 'vec3(.44,.035,.118)';
    const isFlame = name === 'Flame';
    const shader = finish(
      grain,
      'vec3 ink=' + palette + ';' + colours[name],
      map ?? reverse,
      isFlame ? bend : ''
    );
    shader.name = name;
    if (!isFlame) receive(shader, name === 'Illustration' ? 0.29 : 0.25);
    node.material = shader;
    node.castShadow = node.receiveShadow = !isFlame;
    materials.add(shader);
  });
  const live = [...materials].filter((m) => m.name === 'Illustration' || m.name === 'Flame');
  return {
    illuminate(seconds: number) {
      for (const shader of live) shader.uniforms.time.value = seconds;
    },
    dispose() {
      materials.forEach((m) => m.dispose());
      reverse.dispose();
      grain.dispose();
    },
  };
}
