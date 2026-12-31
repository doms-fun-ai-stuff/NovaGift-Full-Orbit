import type { Family, AtelierModel } from './designs';
import { bottom } from './usePlatformPose';

// A translucent footprint turns with the model, keeping even an edge-on
// postcard in contact. The diffuse shadow on the photograph stays behind.
const footprint = {
  heirloom: [1.52, 1.52],
  card: [3.91, 0.09],
  wax: [3.9, 0.13],
  present: [2.73, 2.21],
};
export function ContactShadow({
  family,
  crystal = false,
  art,
}: {
  family: Family;
  crystal?: boolean;
  art?: AtelierModel;
}) {
  const bloom = art === 'velvet-bloom';
  const vinyl = art === 'midnight-vinyl';
  const [w, d] = bloom ? [2.76, 2.76] : vinyl ? [3.04, 2.58] : footprint[family];
  return (
    <mesh name="Contact" position-y={bottom[family] - 0.002} rotation-x={-Math.PI / 2}>
      <planeGeometry args={[w + 0.55, d + 0.55]} />
      <shaderMaterial
        transparent
        depthWrite={false}
        vertexShader={`
        varying vec2 p;
        void main() {
          p=position.xy;
          gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
        }
      `}
        fragmentShader={`
        varying vec2 p;
        void main() {
          vec2 edge=abs(p)-vec2(${w / 2},${d / 2});
          float distanceToEdge=${bloom ? 'length(p)-1.348' : family === 'heirloom' ? 'length(p)-.76' : 'length(max(edge,0.))'};
          float alpha=.62*exp(-16.*max(distanceToEdge,0.));
          ${
            vinyl
              ? `vec2 foot=(abs(p)-vec2(1.203,1.031))/.15;
 alpha=.36*(1.-smoothstep(-.17,.21,length(max(edge+.18,0.))-.14))+.51*exp(-dot(foot,foot));`
              : crystal
                ? `
          // Match the four feet in art/gifts/jewellery.py. The case itself
          // sits above them, so its shadow has softer edges and a wider falloff.
          vec2 foot=(abs(p)-vec2(1.087,.782))/vec2(.144,.125);
          vec2 corner=abs(p)-vec2(1.05,.73);
          float penumbra=length(max(corner,0.))+min(max(corner.x,corner.y),0.);
          alpha=.37*(1.-smoothstep(-.13,.48,penumbra))+.47*exp(-dot(foot,foot));
          `
                : ''
          }
          gl_FragColor=vec4(.028,.019,.054,alpha);
        }
      `}
      />
    </mesh>
  );
}
