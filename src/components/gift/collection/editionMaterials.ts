import type { MeshStandardMaterial, Texture } from 'three';
import { velvetFinish } from './textile';
import type { Presentation } from './designs';

// Named slots from the Blender masters. Keep all colours local to this edition.
const enamel = {
  obsidian: ['#131223', '#ac9764', '#171523', '#0a0817'],
  amethyst: ['#4b1881', '#c478fc', '#2f103f', '#210c3d'],
  signature: ['#ffeacc', '#6da39a', '#503426', '#362f37'],
  coral: ['#981022', '#ff6154', '#540f1e', '#360c26'],
};
const stock = {
  signature: ['#ffefd0', '#d6ac7c', '#752036', '#4e1228', '#cb8e36'],
  vaporwave: ['#aaa6f6', '#64539d', '#85417f', '#441b60', '#ffccd0'],
  iceglass: ['#bbe2ff', '#7690ae', '#18566e', '#0f2e4c', '#829bb3'],
  obsidian: ['#201c26', '#110d16', '#4e2c23', '#191622', '#f1b94e'],
  starlight: ['#162554', '#090e2a', '#3b3665', '#13132f', '#ffcd70'],
  emerald: ['#005042', '#00221e', '#4c9880', '#06241e', '#ffc978'],
  coral: ['#ffa993', '#95353b', '#c43754', '#76243a', '#a34821'],
};

export function finishEdition(
  mat: MeshStandardMaterial,
  design: Pick<Presentation, 'skin' | 'inside' | 'wrap' | 'assetVersion'>,
  paper: Texture,
  contact: { value: number }
) {
  const { skin, wrap } = design;
  // The same poured seal and gold lettering as v2, with NovaGift's blue wax
  // and a deeper colour in the engraved rings. Issued v2 seals stay carmine.
  if (design.assetVersion === 5 && wrap === 'wax') {
    if (mat.name === 'Carmine') mat.color.set('#0500f1');
    if (mat.name === 'Die') mat.color.set('#030653');
  }
  if (wrap === 'heirloom') {
    if (design.assetVersion === 3 && mat.name === 'Velvet') {
      // Warm silk and jewel-toned velvet pick up the shape of the gores.
      const velvet = {
        heirloom: '#096554',
        signature: '#ac7162',
        obsidian: '#302b49',
        coral: '#891c36',
        amethyst: '#622775',
      };
      mat.color.set(velvet[skin as keyof typeof velvet]);
      mat.roughness = 0.78;
      mat.onBeforeCompile = velvetFinish;
      return;
    }
    // Preserve the original model and Emerald Filigree materials exactly.
    if (!(skin in enamel)) return;
    const colors = enamel[skin as keyof typeof enamel];
    const slot = ['Malachite enamel', 'Jade', 'Velvet', 'Midnight'].indexOf(mat.name);
    if (slot >= 0) mat.color.set(colors[slot]);
    if (skin === 'signature' && slot === 0) mat.metalness = 0.17;
    return;
  }
  const [base, shadow, lining, insert, foil] = stock[skin as keyof typeof stock];
  const tint: Record<string, string> = {
    Stock: base,
    Face: base,
    Fold: base,
    Pressed: shadow,
    Silk: lining,
    Insert: insert,
    Gilt: foil,
    Sky: base,
    Distant: shadow,
    Ridge: lining,
    Near: insert,
  };
  if (tint[mat.name]) mat.color.set(tint[mat.name]);
  if (mat.name === 'Fold') mat.color.multiplyScalar(0.86);
  if (mat.name === 'Polished' && skin === 'iceglass') mat.color.set('#e8faff');
  if (wrap === 'card' && mat.name === 'Polished') {
    mat.color.set(skin === 'coral' ? '#ffebc4' : skin === 'vaporwave' ? '#f8dfed' : '#ffda86');
    mat.metalness = 0.66;
    mat.roughness = 0.29;
  }
  if (mat.name === 'Gilt') mat.roughness = 0.31;
  if (!['Stock', 'Face', 'Fold', 'Sky', 'Ridge', 'Distant', 'Near', 'Insert'].includes(mat.name))
    return;
  const spectral = skin === 'vaporwave';
  const pearl = skin === 'iceglass';
  mat.roughness = spectral ? 0.37 : pearl ? 0.43 : skin === 'obsidian' ? 0.6 : 0.8;
  mat.metalness = spectral ? 0.31 : pearl ? 0.21 : skin === 'obsidian' ? 0.29 : 0.035;
  mat.bumpMap = paper;
  mat.bumpScale = pearl ? 0.008 : 0.021;
  const wax = wrap === 'wax' && ['Stock', 'Face', 'Fold'].includes(mat.name);
  mat.customProgramCacheKey = () => [skin, mat.name, wrap].join('/');
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.contact = contact;
    shader.vertexShader =
      'varying vec3 local;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nlocal=position;'
      );
    shader.fragmentShader =
      'varying vec3 local; uniform float contact;\n' +
      shader.fragmentShader.replace(
        '#include <color_fragment>',
        `
      #include <color_fragment>
      vec2 p=local.xy;
      float shade=1.;
      ${
        wax
          ? `
        bool leaf=local.z>.087;
        if(leaf)p.y+=1.197;
        float u=abs(p.x);
        float rim=min(2.-u,1.25-abs(p.y));
        shade-=.18*exp(-max(0.,rim)*39.);
        if(local.z>0.){
          float pool=length(p-vec2(.016,-.156));
          shade-=.68*contact*(1.-smoothstep(.315,.463,pool));
          if(!leaf){
            float crease=-.351+.765*sqrt(u*u+.025)-.053*u*u-p.y;
            shade-=contact*.49*exp(-max(.0,crease)*18.);
            if(local.z<.04)shade-=.52*exp(-abs(p.y+.669*u-.173)*22.);
          }
        }else{
          float crest=length(p-vec2(0.,.215));
          shade-=.31*exp(-abs(crest-.427)*49.);
          shade-=.19*exp(-abs(crest-.31)*62.);
          shade+=.045*sin(crest*178.)*(1.-smoothstep(.25,.32,crest));
          shade-=.21*exp(-abs(rim-.132)*68.);
        }
      `
          : ''
      }
      ${wrap === 'card' ? `shade*=.86+.19*smoothstep(-1.1,1.15,p.y+.2*p.x);` : ''}
      float grain=texture2D(bumpMap,vBumpMapUv*.69).r;
      float laid=texture2D(bumpMap,vBumpMapUv*vec2(.27,1.6)).r;
      diffuseColor.rgb*=max(.14,shade)*(.99+.20*(grain-.5)+.12*(laid-.5)-.038*p.x+.04*p.y);
      ${
        spectral
          ? `
        float band=dot(normalize(vViewPosition),vec3(1.7,1.1,.3))+dot(p,vec2(.74,.49));
        vec3 spectrum=.5+.5*cos(band*2.4+vec3(.5,2.6,4.5));
        diffuseColor.rgb*=.50+.88*spectrum;
      `
          : ''
      }
      `
      );
  };
}
