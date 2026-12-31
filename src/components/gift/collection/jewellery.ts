import {
  DataTexture,
  EquirectangularReflectionMapping,
  HalfFloatType,
  DataUtils,
  type MeshStandardMaterial,
} from 'three';

// A warm softbox, a narrow rim and a dark flag in the reflection only.
// No external environment map, image service or background pass.
export function softboxes() {
  const pixels = new Uint16Array(256 * 128 * 4);
  for (let i = 0; i < 256 * 128; i++) {
    const x = (i % 256) / 256,
      y = Math.floor(i / 256) / 128;
    const light = (cx: number, cy: number, w: number, h: number) =>
      Math.exp(-(((x - cx) / w) ** 6 + ((y - cy) / h) ** 6));
    const v =
      0.09 +
      0.24 * y +
      4 * light(0.68, 0.66, 0.1, 0.125) +
      3 * light(0.85, 0.46, 0.019, 0.18) +
      2 * light(0.23, 0.47, 0.16, 0.16) +
      1.2 * light(0.58, 0.32, 0.14, 0.043);
    pixels.fill(DataUtils.toHalfFloat(v), i * 4, i * 4 + 3);
    pixels[i * 4 + 3] = DataUtils.toHalfFloat(1);
  }
  const map = new DataTexture(pixels, 256, 128, undefined, HalfFloatType);
  map.mapping = EquirectangularReflectionMapping;
  map.needsUpdate = true;
  return map;
}

// The surface and a second optical interface sit in the same local space.
// The only object visible THROUGH a closed wall is an anonymous soft mass.
// Neither the insert texture nor a copy of the message is passed to this material.
const glassLight = `
 varying vec3 stonePosition;
 varying vec3 stoneRay;
 uniform float crown;
 uniform float insertY;
 uniform mat4 modelMatrix;
 float panel(vec3 d, vec3 center, vec2 size, float blur){
   vec3 z=normalize(center);
   vec3 x=normalize(cross(vec3(0.,1.,0.),z));
   vec3 y=cross(z,x);
   vec2 uv=vec2(dot(d,x),dot(d,y))/max(.001,dot(d,z));
   vec2 mask=1.-smoothstep(size-vec2(blur),size+vec2(blur),abs(uv));
   return mask.x*mask.y;
 }
 vec3 room(vec3 r){
   float sky=.5+.5*r.y;
   vec3 skyColor=mix(vec3(.011,.022,.061),vec3(.19,.32,.66),sky*sky);
   skyColor+=vec3(1.18,1.52,1.87)*panel(r,vec3(-.63,.72,.61),vec2(.42,.41),.04);
   skyColor+=vec3(.91,1.28,1.94)*panel(r,vec3(.81,-.12,.53),vec2(.093,.61),.029);
   skyColor+=vec3(1.16,.58,.36)*panel(r,vec3(-.85,-.33,.37),vec2(.16,.52),.052);
   skyColor+=vec3(.55,.77,1.01)*panel(r,vec3(.5,.44,-.73),vec2(.44,.12),.052);
   skyColor+=vec3(.84,.54,.72)*panel(r,vec3(.16,.85,.42),vec2(.22,.062),.023);
   skyColor*=1.-.93*panel(r,vec3(.24,.07,.96),vec2(.065,.63),.052);
   skyColor+=vec3(.17,.11,.13)*smoothstep(.38,.97,-r.y);
   return skyColor;
 }
 vec3 toStudio(vec3 r){return normalize(mat3(modelMatrix)*r);}
 // Signed distance from the refracted ray to the frosted shape. Its
 // exaggerated thickness keeps it legible looking through a short edge.
 float silhouette(vec3 p,vec3 ray){
   vec3 h=vec3(.89,.368,.187);
   vec3 rel=(p-vec3(0.,insertY-.115,.24))/h;
   vec3 d=ray/h;
   float t=max(0.,-dot(rel,d)/dot(d,d));
   vec3 v=abs(rel+t*d);
   float dist=pow(dot(v*v,v*v),.25);
   return (1.-smoothstep(.66,1.26,dist))*smoothstep(.03,.6,t);
 }
`;

const glassBody = `
 vec3 p=stonePosition;
 vec3 rd=normalize(stoneRay);
 vec3 n=normalize(cross(dFdx(p),dFdy(p)));
 if(dot(n,rd)>0.)n=-n;
 float face=clamp(-dot(rd,n),0.,1.);
 float fresnel=.054+.946*pow(1.-face,5.);
 vec3 reflectRay=reflect(rd,n);
 vec3 r=refract(rd,n,.642);
 vec3 bodyP=p+vec3(0.,.16*crown,0.);
 float hidden=silhouette(bodyP,r);
 float fullness=1.-smoothstep(.13,.72,insertY);
 float depthMask=mix(hidden,hidden*fullness,crown);
 vec3 absP=abs(p);
 // Inset facets in the pavilion vary the hue and brightness along the
 // optical path. The central table stays clear enough for the soft shadow.
 vec3 pane=normalize(sign(p)*pow(absP/vec3(1.43,1.64,1.09),vec3(8.))+.001);
 if(crown>.5)pane=normalize(pane+vec3(0.,smoothstep(.21,.73,p.y)*3.,0.));
 vec3 inner=normalize(mix(pane,n,.07));
 vec3 exitRay=refract(r,inner,1.576);
 float tir=1.-smoothstep(.0,.02,dot(exitRay,exitRay));
 vec3 insideRay=reflect(r,inner);
 vec3 key=room(toStudio(reflectRay));
 vec3 transmitted=room(toStudio(mix(exitRay,insideRay,tir)));
 vec3 internal=room(toStudio(insideRay));
 vec3 field=p+.53*r;
 float gradient=dot(field,vec3(-1.34,1.63,.86))+.89*dot(n,vec3(.96,-.77,.32));
 float flare=.5+.5*sin(gradient*2.4+dot(insideRay,vec3(-1.5,3.4,.5)));
 float aqua=.5+.5*cos(4.*field.y+3.2*field.x-dot(r,vec3(1.13,-.5,3.8)));
 vec3 polar=mix(vec3(.023,.169,.407),vec3(.011,.49,.765),aqua);
 vec3 tint=mix(polar,vec3(.417,.227,.713),flare*flare);
 float skew=sqrt(max(0.,1.-abs(dot(n,inner))));
 float spectrum=.5+.5*sin(12.*gradient+7.*dot(n,insideRay));
 vec3 dispersion=.52+.48*cos(vec3(.17,2.3,4.38)+gradient*4.7+1.46*spectrum);
 float sideLight=pow(.5+.5*cos(gradient*5.+p.y*7.4),6.);
 // Trace the ray to the opposite cut. Its image slides behind the
 // front tables as the viewer turns the box. Limit the path near a hinge.
 vec3 extent=vec3(1.4,1.14,1.05);
 vec3 reach=(extent-sign(r)*bodyP)/max(abs(r),vec3(.0001));
 float path=min(reach.x,min(reach.y,reach.z));
 vec3 hit=bodyP+r*max(0.,path);
 vec2 cut=abs(hit.z)>1.04 ? hit.xy : abs(hit.x)>1.39 ? hit.zy : hit.xz;
 vec2 cell=fract((cut+vec2(0.,.59))*vec2(1.57,.97))-.5;
 float border=dot(abs(cell),vec2(1.));
 vec2 edges=sign(cell)*smoothstep(.46,.47,border);
 vec3 bounce=normalize(insideRay+vec3(edges*.65,.0));
 float streak=1.-smoothstep(.003,.036,abs(border-.465));
 vec3 glint=room(toStudio(bounce));
 float band=.5+.5*sin(3.1*hit.x+6.7*hit.z+6.1*hit.y+dot(edges,vec2(2.5,-.8)));
 vec3 through=tint*(.23+.46*transmitted+.3*internal)+vec3(.004,.013,.026);
 vec3 core=through*(.61+band*.74)+(.56*glint+.48*streak)*mix(tint,dispersion,.26)*(.24+.81*band);

 core+=dispersion*(.04+.55*skew)*(.16+.84*sideLight);
 // Frost the insert separately. A narrow, defocused glint along its rim
 // hints at the object without drawing any marks or letters.
 vec3 frost=vec3(.38,.28,.15)*pow(4.*hidden*(1.-hidden),3.)*.31;
 core=mix(core,core*vec3(.041,.073,.173)+vec3(.004,.008,.028),.98*depthMask)+frost*fullness;
 // Internal glints from the metal lip and a hazy floor bounce.
 float bevel=smoothstep(.055,.29,skew);
 float rail=mix(exp(-abs(p.y+.073)*9.)+exp(-abs(p.y+1.124)*12.),exp(-abs(p.y-.13)*14.),crown);
 vec3 transmittedBand=(.08+.4*spectrum)*mix(vec3(.37,.7,1.),dispersion,.48);
 core+=rail*transmittedBand*(.45+.41*flare);
 vec3 fire=vec3(.33,.66,1.)*internal*(.027+.73*bevel)*(.07+.83*spectrum)*(.99-.88*depthMask);
 vec3 shine=key*(fresnel+.033+.31*bevel)+outgoingLight*.043;
 // A slim window stays legible across adjacent faces and splits on
 // their bevels. Vary the direction across the surface for a near light.
 vec3 windowRay=normalize(toStudio(reflectRay)+mat3(modelMatrix)*p*.31);
 float window=panel(windowRay,vec3(-.64,.31,.76),vec2(.31,.072),.017)
             +panel(windowRay,vec3(.44,.38,.79),vec2(.017,.46),.007);
 shine+=vec3(.78,1.19,1.53)*window*(.41+.45*bevel);
 outgoingLight=core*(1.-fresnel)+fire+shine;
`;

export function cutStone(material: MeshStandardMaterial, roof: boolean, insert: { value: number }) {
  const kind = material.name;
  if (kind === 'Aurora facets') {
    material.customProgramCacheKey = () => kind;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.crown = { value: roof ? 1 : 0 };
      shader.uniforms.insertY = insert;
      shader.vertexShader =
        'varying vec3 stonePosition; varying vec3 stoneRay;\n' +
        shader.vertexShader.replace(
          '#include <project_vertex>',
          `
       #include <project_vertex>
       stonePosition=position;
       stoneRay=(vec4(mvPosition.xyz,0.)*modelViewMatrix).xyz;
      `
        );
      shader.fragmentShader =
        glassLight +
        shader.fragmentShader.replace(
          '#include <opaque_fragment>',
          glassBody + '\n#include <opaque_fragment>'
        );
    };
    return;
  }
  if (kind === 'Palladium' || kind === 'Antique silver') {
    material.roughness = kind === 'Palladium' ? 0.173 : 0.238;
    material.envMapIntensity = 1.21;
    return;
  }
  if (kind !== 'Brilliant' && kind !== 'Ceylon sapphire') return;
  const blue = kind === 'Ceylon sapphire';
  material.customProgramCacheKey = () => kind;
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader =
      glassLight +
      shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `
    vec3 d=normalize(vViewPosition);
    vec3 r=reflect(-d,normal);
    vec3 beam=room(r);
    vec3 caustic=room(reflect(r,normalize(vec3(.65,-.46,.32))));
    float band=pow(.5+.5*cos(11.*r.x+8.*r.y),3.);
    vec3 gem=${blue ? 'vec3(.004,.028,.39)' : 'vec3(.485,.63,.85)'};
    vec3 flash=${blue ? 'vec3(.04,.35,.93)' : 'vec3(.87,.77,.6)'};
    outgoingLight=outgoingLight*.31+gem*(.11+.74*beam+band*.91)
      +flash*caustic*band*.64+beam*beam*.42;
    #include <opaque_fragment>
   `
      );
  };
}
