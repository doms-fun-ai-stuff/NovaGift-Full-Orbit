import { useMemo } from 'react';
import type { BufferGeometry, Texture } from 'three';
import { DoubleSide } from 'three';
import type { SkinId } from '@/lib/presentation';

// The vector base is already in display space. Keep the foil bands in the
// same space so the poster and the resting pose agree. Reflect a broad softbox
// and two thin strips in view space as the user turns the object.
const vertex = `
  varying float face;
  varying vec2 plateUV;
  varying vec3 normalV;
  varying vec3 positionV;
  void main(){
    plateUV = uv;
    face = normal.z;
    normalV = normalize(normalMatrix * normal);
    vec4 p = modelViewMatrix * vec4(position,1.);
    positionV = p.xyz;
    gl_Position = projectionMatrix * p;
  }
`;
const fragment = `
  uniform sampler2D plate;
  uniform sampler2D reversePlate;
  uniform sampler2D edgePlate;
  uniform float foil;
  uniform bool wrapping;
  uniform float sheen;
  varying float face;
  varying vec2 plateUV;
  varying vec3 normalV;
  varying vec3 positionV;
  void main(){
    vec2 st = plateUV;
    vec4 albedo = texture2D(plate, st);
    if (!wrapping && face < -.98) albedo = texture2D(reversePlate,vec2(1.-st.x,st.y));
    // Sample the adjacent paper along the perimeter, including the bevel.
    if (!wrapping && (abs(face) <= .98 || albedo.a < .45))
      albedo = texture2D(edgePlate,clamp(st,.031,.969));
    vec3 normal = normalize(normalV);
    vec3 eye = normalize(-positionV);
    vec3 reflection = reflect(-eye, normal);
    float angle = abs(dot(normal, eye));
    float band = dot(reflection.xy,vec2(.92,.5)) + dot(plateUV-.5,vec2(.68,.24));
    float softbox = exp(-28.*pow(abs(band+.04),2.));
    float strip = exp(-380.*pow(abs(band-.64),2.));
    float edge = pow(max(0., 1.0-angle),2.);
    vec3 spectral = .5 + .5*cos(vec3(0.,2.,4.) + 12.*band);
    vec3 c = albedo.rgb * (.73+.26*angle) + edge*vec3(.12,.145,.19);
    c = mix(c, spectral, foil*.19*softbox);
    c += (softbox*.13+strip*.17)*sheen;
    if (wrapping) {
      float light = dot(normal, normalize(vec3(-.55,.82,.45)));
      c *= gl_FrontFacing ? .88 + .23*light : .49;
      // Contact shadow beneath the bow and either side of the satin bands.
      vec2 dist = abs(st-.5);
      float occlusion = abs(face) < .15 && normal.y > .65 ? exp(-dot(dist,dist)*11.) : 0.;
      c *= 1. - .26*occlusion - .16*exp(-max(dist.x-.064,0.)*102.);
    }
    gl_FragColor = vec4(c,1.);
  }
`;

export function Surface({
  map,
  id,
  geometry,
  wrapping = false,
  reverse = map,
  edge = map,
  z = 0,
  y = 0,
}: {
  map: Texture;
  id: SkinId;
  geometry: BufferGeometry;
  wrapping?: boolean;
  reverse?: Texture;
  edge?: Texture;
  z?: number;
  y?: number;
}) {
  const uniforms = useMemo(
    () => ({
      plate: { value: map },
      wrapping: { value: wrapping },
      reversePlate: { value: reverse },
      edgePlate: { value: edge },
      foil: { value: id === 'vaporwave' ? 1 : id === 'auroraUnique' ? 0.55 : 0 },
      sheen: { value: id === 'iceglass' ? 0.38 : id === 'obsidian' ? 0.57 : 1 },
    }),
    [id, map, reverse, edge, wrapping]
  );
  return (
    <mesh position={[0, y, z]} geometry={geometry}>
      <shaderMaterial
        side={DoubleSide}
        uniforms={uniforms}
        vertexShader={vertex}
        fragmentShader={fragment}
      />
    </mesh>
  );
}
