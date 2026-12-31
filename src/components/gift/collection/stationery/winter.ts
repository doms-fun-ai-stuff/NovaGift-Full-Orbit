import { Mesh, type Group, type ShaderMaterial } from 'three';
import { fibres, finish } from './stock';
import { receive } from './sleeve';
import { engraver, frost, gilt, ink } from './engraving';
import { correspondence, seed } from './landscape';

function flurries() {
  const { line, texture, star, dot } = engraver(2560);
  const random = seed(572);
  for (let j = 0; j < 355; j++) {
    const x = 3.648 * (random() - 0.5),
      y = 0.022 + random() * 1.085;
    if (Math.hypot(x + 0.578, y - 0.724) < 0.254) continue;
    const r = 0.002 + random() ** 3 * 0.009;
    if (j % 18 === 0) {
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3,
          size = 0.012 + 4 * r;
        line(
          [
            [x, y],
            [x + size * Math.cos(a), y + size * Math.sin(a)],
          ],
          0.0028,
          frost
        );
        for (const side of [-1, 1])
          line(
            [
              [x + 0.61 * size * Math.cos(a), y + 0.61 * size * Math.sin(a)],
              [
                x + size * 0.866 * Math.cos(a + 0.33 * side),
                y + size * 0.866 * Math.sin(a + 0.33 * side),
              ],
            ],
            0.0019,
            frost
          );
      }
    } else if (j % 11 === 0) star(x, y, 0.01 + r * 1.8);
    else dot(x, y, r, j % 3 ? frost : gilt);
  }
  for (let i = 0; i < 1170; i++) {
    const x = random() * 3.524 - 1.817,
      y = -0.15 - random() * 0.948;
    const dx = random() ** 2 * 0.138 + 0.012;
    if (x + dx > 1.833) continue;
    line(
      [
        [x, y],
        [x + 0.42 * dx, y + 0.001],
        [x + dx, y - 0.0015],
      ],
      0.002 + random() * 0.0027,
      i % 2 ? ink : frost
    );
  }
  // Handfuls of short broken rays underneath the moon and the warm windows.
  for (const x of [-0.576, -0.984, 0.284, 0.693, 0.933]) {
    for (let j = 0; j < 60; j++) {
      const dx = random() * 0.13 - 0.075;
      const l = random() * 0.069 + 0.003;
      const y = -0.261 - random() * 0.433;
      line(
        [
          [x + dx - l, y],
          [x + dx + l, y + 0.001],
        ],
        0.002 + random() * 0.0038,
        gilt
      );
    }
  }
  return texture();
}

const papers: Record<string, string> = {
  Ivory: 'faeedb',
  Core: '9a1e31',
  Deboss: '783022',
  Shadow: '5181b0',
  Snow: 'e9f6ff',
  Glacier: '88aed1',
  Dusk: '152d4a',
  Fir: '135354',
  Cedar: 'ae512c',
  Oak: '5f3027',
  Timber: 'ed9550',
  Velvet: 'c31327',
};
const shaders: Record<string, string> = {
  Sky: `
    vec3 dusk=mix(vec3(.184,.398,.631),vec3(.015,.053,.177),smoothstep(.054,1.22,p.y));
    float aura=length(p-vec2(-.578,.724));
    col=dusk+.18*grain+vec3(.34,.331,.226)*exp(-aura*aura*5.6);
    col+=vec3(.026,.099,.111)*strip(p.y-.58-.065*sin(p.x*5.),.117);
    col=mix(col,gold,marks.r);
    col=mix(col,vec3(.915,.966,1.),marks.b*.88);
    if(stock.z<0.) col=vec3(.045,.119,.265)+.102*grain;
  `,
  Lake: `
    float ripp=.033*sin(161.*p.y+2.*sin(p.x*10.))+.016*sin(591.*p.y-p.x*29.);
    float moonbeam=strip(p.x+.575+ripp,.23)*.73;
    float glow=strip(p.x-.286+ripp,.095)+strip(p.x-.72+ripp,.169)+strip(p.x-.949+ripp,.07)+.65*strip(p.x+.99+ripp,.076);
    col=mix(vec3(.009,.044,.15),vec3(.076,.32,.49),smoothstep(-.969,-.18,p.y));
    float falloff=smoothstep(-.719,-.225,p.y);
    col+=(vec3(.53,.42,.248)*glow+vec3(.591,.661,.684)*moonbeam)*falloff*(.68+grain);
    col+=marks.b*vec3(.109,.201,.283)*(.38+falloff);
    col+=marks.r*vec3(.91,.745,.333)*(.31+.48*falloff);
    col*=1.-.29*marks.g;
    col+=.112*grain;
  `,
  Glow: `
    col=mix(vec3(1.,.471,.086),vec3(1.12,1.,.548),.62+.32*satin+.34*sin(33.*p.y));
  `,
  Moon: `
    float moonRadius=distance(p,vec2(-.578,.724));
    col=mix(vec3(1.,.993,.908),vec3(1.,.797,.422),smoothstep(.012,.25,moonRadius));
    col+=.125*grain;
  `,
  Snow: `
    col=mix(vec3(.58,.737,.901),vec3(.978,.988,1.04),.27+.79*light);
    col+=vec3(.096,.037,-.075)*strip(p.x-.318,.37);
    col+=.13*grain;
  `,
  Cedar: `
    col+=vec3(.116,.05,.023)*sin(p.y*187.+sin(17.*p.x));
    col+=vec3(.169,.093,.04)*strip(p.y-.05,.105);
  `,
  Fir: `
    col+=.046*sin(73.*p.y);
    col+=vec3(.12,.039,.019)*strip(p.x+.99,.16);
  `,
  Ivory: `
    if(stock.z<-.046){
      col*=liningTint;
      vec3 post=texture2D(letterpress,vec2(-p.x/4.,p.y/2.5)+.5).rgb;
      col=mix(col,vec3(.031,.19,.337),post.g);
      col=mix(col,gold,post.r);
    }
  `,
  Gilt: 'col=gold+.058*grain;',
  Polished: 'col=gold+vec3(.099,.091,.043)+.053*grain;',
};
export function christmas(root: Group) {
  const grain = fibres(),
    skies = flurries(),
    reverse = correspondence(true);
  const materials = new Set<ShaderMaterial>();
  root.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    const name = node.material.name;
    const colour = (papers[name] ?? 'f0dbb1')
      .match(/../g)!
      .map((ch) => (parseInt(ch, 16) / 255).toFixed(4))
      .join(',');
    const shader = finish(
      grain,
      `
     vec3 marks=texture2D(plate,p/vec2(4.,2.5)+.5).rgb;
     col=vec3(${colour})*(.8+.221*light)+.185*grain;
     ${shaders[name] ?? ''}
     if(abs(axis.z)<.65)col*=.87+.115*light;
   `,
      skies
    );
    shader.uniforms.letterpress = { value: reverse };
    shader.fragmentShader = 'uniform sampler2D letterpress;\n' + shader.fragmentShader;
    shader.name = name;
    receive(shader, name === 'Glow' ? 0.045 : 0.29);
    node.material = shader;
    node.castShadow = node.receiveShadow = true;
    materials.add(shader);
  });
  return () => {
    grain.dispose();
    skies.dispose();
    reverse.dispose();
    materials.forEach((m) => m.dispose());
  };
}
