import {
  BufferGeometry,
  CylinderGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  SRGBColorSpace,
  TextureLoader,
  Vector3,
  type Object3D,
} from 'three';
import type { AtelierModel } from './designs';
import letters from './initials.json';
import logoSource from '@/brand/NovaGift-Signature.svg';

// Keep the weave and figured walnut attached to the local pieces through opening.
function surface(node: Mesh, material: MeshStandardMaterial) {
  const kind = material.name;
  const silk = kind.startsWith('Camellia');
  const velvet = kind === 'Bordeaux velvet' || kind === 'Velvet piping';
  const wood = kind.startsWith('Walnut');
  const vinyl = kind === 'Microgroove';
  if (!silk && !wood && !vinyl && !velvet && kind !== 'Satin') return;
  const geometry = node.geometry;
  const a = geometry.getAttribute('position');
  const p = new Vector3();
  node.updateMatrix();
  const coords = new Float32Array(a.count * 3);
  for (let i = 0; i < a.count; i++) {
    p.fromBufferAttribute(a, i)
      .applyMatrix4(node.matrix)
      .toArray(coords, 3 * i);
  }
  geometry.setAttribute('basisPoint', new Float32BufferAttribute(coords, 3));
  material.side = DoubleSide;
  material.customProgramCacheKey = () => kind;
  material.onBeforeCompile = (shader) => {
    shader.vertexShader =
      'attribute vec3 basisPoint; varying vec3 localPos; varying vec2 thread;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nlocalPos=basisPoint; thread=vec2(uv.x,1.-uv.y);'
      );
    shader.fragmentShader =
      `
   uniform mat4 modelMatrix;
   varying vec3 localPos; varying vec2 thread;
   float grainHash(vec2 s){
     vec3 v=fract(vec3(s.xyx)*vec3(.1031,.103,.0973));
     v+=dot(v,v.yzx+33.33);
     return fract((v.x+v.y)*v.z);
   }
   float valueNoise(vec2 s){
     vec2 f=fract(s); f=f*f*(3.-2.*f);
     vec2 k=floor(s);
     return mix(mix(grainHash(k),grainHash(k+vec2(1,0)),f.x),mix(grainHash(k+vec2(0,1)),grainHash(k+vec2(1,1)),f.x),f.y);
   }
  ` + shader.fragmentShader;
    const pigment = wood
      ? `
    float longAxis=localPos.x+localPos.z*.67;
    vec2 woodPos=vec2(longAxis,localPos.y-.074*localPos.z);
    float curl=valueNoise(woodPos*vec2(1.22,3.5));
    float wave=woodPos.y+.087*curl+.008*sin(longAxis*8.+3.*curl)+.004*sin(longAxis*21.);
    float grain=.5+.5*cos(wave*218.+13.*valueNoise(vec2(longAxis*2.3,wave*12.)));
    float pores=valueNoise(vec2(longAxis*18.,wave*275.));
    float growth=valueNoise(vec2(longAxis*3.,wave*52.));
    diffuseColor.rgb=mix(vec3(.045,.009,.003),vec3(.35,.111,.031),pow(.15*grain+.31*curl+.21*pores+.33*growth,1.64));
    diffuseColor.rgb*=.73+.36*pores;
  `
      : silk
        ? `
    vec2 grainUV=vec2(thread.x+.0017*sin(thread.y*7.),thread.y);
    float filament=.32*valueNoise(grainUV*vec2(198.,7.))+.68*valueNoise(grainUV*vec2(407.,26.));
    float tip=smoothstep(.83,1.,thread.y);
    float lip=smoothstep(.975,1.,thread.y);
    float shade=.13+.91*smoothstep(.18,.96,thread.y);
    diffuseColor.rgb*=shade*(.79+.38*filament)+.25*lip;
  `
        : velvet
          ? `
    vec2 pileUV=vec2(localPos.x+localPos.z*.87,localPos.y+localPos.z*.46);
    float nap=valueNoise(pileUV*272.)*.6+valueNoise(pileUV*110.)*.4;
    diffuseColor.rgb*=.49+.99*nap;
    diffuseColor.rgb*=.62+.38*smoothstep(-1.31,-1.21,localPos.y);
  `
          : '';
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      '#include <color_fragment>\n' + pigment
    );
    const finish = vinyl
      ? `
   // Concentric pressing with anisotropic light bands. Lighting stays still as
   // the small eccentricities, label, and fine groove variation travel together.
   vec2 d=localPos.xz;
   float rad=length(d);
   vec3 viewRay=normalize(vViewPosition);
   vec3 worldRay=inverseTransformDirection(viewRay,viewMatrix);
   vec3 radial=normalize(mat3(modelMatrix)*vec3(d.x,0,d.y));
   vec3 N=inverseTransformDirection(normal,viewMatrix);
   vec3 tangent=normalize(cross(N,radial));
   vec3 source=normalize(vec3(-.79,.71,-.31)+worldRay*.33);
   float arc=abs(dot(tangent,source));
   float arcB=abs(dot(tangent,normalize(vec3(.54,.49,-.81)+worldRay*.18)));
   float arcC=abs(dot(tangent,normalize(vec3(-.92,.71,.23)+worldRay*.18)));
   float a=atan(d.x,d.y);
   float groove=rad*1250.+a*3.+.6*sin(7.*a);
   float frequency=.54+.32*sin(groove)*clamp(1.8/fwidth(groove),.0,1.);
   float band=valueNoise(vec2(rad*414.,15.+.35*sin(a*5.)));
   float turn=pow(max(0.,cos(30.*rad+sin(a*4.))),8.);
   vec3 bands=vec3(1.,.441,.127)*exp(-66.*arc*arc)+vec3(.75,.845,1.)*exp(-55.*arcB*arcB)+vec3(.13,.32,.68)*exp(-69.*arcC*arcC);
   vec3 body=vec3(.006,.006,.012)*(.45+frequency*.66+.58*band);
   outgoingLight=body+outgoingLight*.22+bands*(.045+.6*pow(.4*frequency+.61*band,2.)+.05*turn);
  `
      : silk
        ? `
   float fuzz=pow(1.-abs(dot(normal,normalize(vViewPosition))),2.);
   float lay=pow(max(0.,dot(normal,normalize(vec3(-.43,.69,.55)))),8.);
   vec3 satin=vec3(.361,.054,.089)*(.62+filament*.74);
   float glisten=pow(max(0.,dot(normal,normalize(vec3(.34,.71,.67)))),3.);
   outgoingLight=outgoingLight*vec3(.47,.162,.31)*(.65+.49*filament)+satin*(.21*fuzz+.27*lay+.16*lip+.027*tip+.098*glisten)*shade;
  `
        : velvet
          ? `
   float edgeFur=pow(1.-abs(dot(normal,normalize(vViewPosition))),2.);
   outgoingLight=outgoingLight*vec3(.55,.29,.41)+vec3(.171,.011,.032)*edgeFur*(.19+.91*nap);
  `
          : '';
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      finish + '\n#include <opaque_fragment>'
    );
  };
}

function letterMesh(initial: string) {
  const [vertices, indices] = letters[initial as keyof typeof letters];
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(vertices, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.scale(0.000234, 0.000234, 0.000234);
  return new Mesh(
    geo,
    new MeshStandardMaterial({ color: '#ffcc65', metalness: 0.89, roughness: 0.216 })
  );
}

export async function dressAtelier(scene: Object3D, art: AtelierModel) {
  const pin = scene.getObjectByName('Insignia')!;
  const platter = scene.getObjectByName('Spindle');
  const music = scene.getObjectByName('Music');
  const vinyl = art === 'midnight-vinyl';
  if (!pin || (vinyl && (!platter || !music))) throw new Error('Missing moving parts');
  scene.traverse((child) => {
    if (child instanceof Mesh && child.material instanceof MeshStandardMaterial) {
      if (child.material.name === 'Bright edge' || child.material.name === 'Champagne foil') {
        child.material.emissive.set('#83511d');
        child.material.emissiveIntensity = 0.62;
      }
      child.castShadow = true;
      child.receiveShadow = true;
      surface(child, child.material);
    }
  });
  const logo = await new TextureLoader().loadAsync(logoSource);
  logo.colorSpace = SRGBColorSpace;
  logo.anisotropy = 8;
  const branding = new MeshStandardMaterial({
    map: logo,
    alphaTest: 0.28,
    roughness: 0.3,
    metalness: 0.58,
  });
  branding.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <map_fragment>',
      `
    #include <map_fragment>
    diffuseColor.rgb=mix(vec3(.004,.021,.126),vec3(1.,.72,.265),diffuseColor.r);
   `
    );
  };
  const width = vinyl ? 0.35 : 0.421;
  const stamp = new Mesh(new PlaneGeometry(width, width * 0.55), branding);
  stamp.name = 'NovaGift imprint';
  if (platter) {
    stamp.rotation.x = -Math.PI / 2;
    stamp.position.set(0, 0.043, 0.22);
    platter.add(stamp);
  }
  const bezel = new Mesh(
    new CylinderGeometry(0.215, 0.215, 0.032, 72),
    new MeshStandardMaterial({ color: '#ffca64', metalness: 0.92, roughness: 0.19 })
  );
  if (!vinyl) {
    bezel.rotation.x = Math.PI / 2;
    // The clover rises above the oval. Centre the gold backing on the oval itself.
    bezel.scale.z = 0.524;
    bezel.position.set(0, -0.115, 0);
    stamp.position.set(0, -0.115 + width * (35.25 / 1630), 0.017);
    pin.add(bezel, stamp);
  }
  let letter: ReturnType<typeof letterMesh> | undefined;
  function unmount() {
    if (!letter) return;
    pin.remove(letter);
    letter.geometry.dispose();
    letter.material.dispose();
    letter = undefined;
  }
  return {
    setInitial(initial?: string) {
      unmount();
      if (music) music.visible = !initial;
      if (!vinyl) stamp.visible = bezel.visible = !initial;
      if (initial && /^[A-Z]$/.test(initial)) {
        letter = letterMesh(initial);
        letter.name = 'Monogram ' + initial;
        letter.castShadow = true;
        pin.add(letter);
      }
    },
    turn(radians: number) {
      if (platter) platter.rotation.y = -radians;
    },
    dispose() {
      unmount();
      logo.dispose();
      branding.dispose();
      bezel.geometry.dispose();
      bezel.material.dispose();
    },
  };
}
