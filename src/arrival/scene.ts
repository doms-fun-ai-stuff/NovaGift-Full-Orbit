import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import pendant from './charm.glb?url';
import landscape from './deep-field.webp';
import portrait from './deep-field-portrait.webp';
import screenVertex from './screen.vert.glsl?raw';
import skyFragment from './sky.frag.glsl?raw';
import jewelVertex from './jewel.vert.glsl?raw';
import jewelFragment from './jewel.frag.glsl?raw';
import starsVertex from './stars.vert.glsl?raw';
import starsFragment from './stars.frag.glsl?raw';
import bloomFragment from './bloom.frag.glsl?raw';

const { smoothstep } = THREE.MathUtils;

// Generate once, with a stable seed so that Replay follows the same stars.
function starField() {
  const coords = [],
    seeds = [];
  let state = 73;
  function random() {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  }
  for (let i = 0; i < 2400; i++) {
    coords.push((random() - 0.5) * 1.2, (random() - 0.5) * 1.25, random());
    seeds.push(random() ** 5, random(), 0);
  }
  for (const disk of [1, 2]) {
    for (let i = 0; i < 19000; i++) {
      const r = 0.017 + random() ** 1.4;
      const spread = random() < 0.66 ? 0.53 : 3.14;
      const a = 4.5 * Math.log(0.24 + r) + (i % 2) * Math.PI + (random() + random() - 1) * spread;
      coords.push(r, a, (random() + random() - 1) * (0.034 + r * 0.045));
      seeds.push(random() ** 5, random(), disk);
    }
  }
  // A loose, slow exhalation of stardust leaving the oval in model space.
  for (let i = 0; i < 6400; i++) {
    coords.push(random() * Math.PI * 2, random(), random() - 0.5);
    seeds.push(random() ** 4, random(), 3);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3));
  geometry.setAttribute('seed', new THREE.Float32BufferAttribute(seeds, 3));
  return geometry;
}

export type ArrivalScene = Awaited<ReturnType<typeof makeScene>>;

export async function makeScene(canvas: HTMLCanvasElement) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true });
  // Supersample just the jewellery. Fine lettering, inlay and bevelled edges
  // need more resolution than the sky, particularly on standard-density displays.
  const jewelScene = new THREE.Scene();
  const target = new THREE.WebGLRenderTarget(1, 1, {
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
  });
  const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 40);
  camera.position.z = 10;
  const detailCamera = camera.clone();
  const scene = new THREE.Scene();
  const loader = new THREE.TextureLoader();
  // One of the two skies is on the screen (the still picture shows the same one); the other is fetched if the
  // window is ever turned.
  const plates: { [upright in 'tall' | 'wide']?: THREE.Texture } = {};
  const upright = () => (canvas.clientWidth <= canvas.clientHeight ? 'tall' : 'wide');
  async function plate(side: 'tall' | 'wide') {
    plates[side] ??= await loader.loadAsync(side === 'tall' ? portrait : landscape);
    return plates[side];
  }
  const [{ scene: charm }, field] = await Promise.all([new GLTFLoader().loadAsync(pendant), plate(upright())]);
  const uniforms = {
    time: { value: 0 },
    jewel: { value: target.texture },
    tile: { value: new THREE.Vector2() },
    presence: { value: 0 },
    pose: { value: new THREE.Matrix4() },
    exitProgress: { value: 0 },
    viewport: { value: new THREE.Vector2() },
    pointer: { value: new THREE.Vector2() },
    field: { value: field },
    frame: { value: new THREE.Vector4() },
    pixelRatio: { value: 1 },
    center: { value: 0.54 },
    nova: { value: new THREE.Vector2() },
    galaxyA: { value: new THREE.Vector4() },
    galaxyB: { value: new THREE.Vector4() },
    glint: { value: new THREE.Vector2() },
    glintPower: { value: 0 },
  };
  const screen = new THREE.PlaneGeometry(2, 2);
  const sky = new THREE.Mesh(
    screen,
    new THREE.ShaderMaterial({
      uniforms,
      vertexShader: screenVertex,
      fragmentShader: skyFragment,
      depthTest: false,
      depthWrite: false,
    })
  );
  sky.renderOrder = -2;
  const stars = new THREE.Points(
    starField(),
    new THREE.ShaderMaterial({
      uniforms,
      vertexShader: starsVertex,
      fragmentShader: starsFragment,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      transparent: true,
    })
  );
  stars.frustumCulled = false;
  stars.renderOrder = -1;
  const bloom = new THREE.Mesh(
    screen,
    new THREE.ShaderMaterial({
      uniforms,
      vertexShader: screenVertex,
      fragmentShader: bloomFragment,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      premultipliedAlpha: true,
    })
  );
  bloom.renderOrder = 3;
  const finishes = new Map<string, THREE.ShaderMaterial>();
  function material(name: string) {
    if (!finishes.has(name))
      finishes.set(
        name,
        new THREE.ShaderMaterial({
          uniforms,
          vertexShader: jewelVertex,
          fragmentShader: jewelFragment,
          defines: { [name.toUpperCase()]: 1 },
        })
      );
    return finishes.get(name)!;
  }
  charm.traverse((obj) => {
    if (obj instanceof THREE.Mesh) obj.material = material(obj.material.name);
  });
  jewelScene.add(charm);
  scene.add(sky, stars, bloom);
  const specularPoint = new THREE.Vector3();
  const viewHeight = 2 * camera.position.z * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  let size = 1;
  let coverage = 1;
  let vertical = false;
  let cropX = 1,
    cropY = 1;
  /** The oval is as wide as `diameter` and stands `middle` pixels under the top edge, where the page has the way in.
   *  Resolves once the other sky is there, when this shape of window needs it for the first time. */
  function resize(diameter: number, middle: number): Promise<void> | undefined {
    const width = canvas.clientWidth,
      height = canvas.clientHeight;
    if (!width || !height) return;
    const dpr = Math.min(2, Math.max(1, devicePixelRatio), Math.sqrt(4_500_000 / (width * height)));
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    vertical = width <= height;
    uniforms.viewport.value.set(width, height);
    uniforms.pixelRatio.value = dpr;
    uniforms.center.value = 1 - middle / height;
    const side = upright();
    const ready = plates[side];
    if (ready) uniforms.field.value = ready;
    // Anchors in the two sky plates, measured from the lower left. The last
    // components are position angle and the signed cosine of the inclination.
    if (vertical) {
      uniforms.nova.value.set(0.81, 0.708);
      uniforms.galaxyA.value.set(0.466, 0.833, 0.49, 0.36);
      uniforms.galaxyB.value.set(0.393, 0.207, -0.225, -0.096);
    } else {
      uniforms.nova.value.set(0.792, 0.688);
      uniforms.galaxyA.value.set(0.117, 0.217, 0.49, 0.414);
      uniforms.galaxyB.value.set(0.731, 0.962, 0.445, -0.14);
    }
    const aspect = vertical ? 941 / 1672 : 1672 / 941;
    cropX = Math.min(1, Math.max(0.846, camera.aspect / aspect));
    cropY = Math.min(1, Math.max(vertical ? 0.851 : 0.761, aspect / camera.aspect));
    size = ((diameter / height) * viewHeight) / 4;
    coverage = Math.ceil(diameter * 1.34);
    const pixels = Math.min(1800, Math.ceil(coverage * dpr * 3));
    target.setSize(pixels, Math.ceil(pixels * 0.8));
    if (ready) return;
    return plate(side).then(
      (turned) => {
        if (side === upright()) uniforms.field.value = turned;
      },
      () => {} // the sky it had stays
    );
  }

  function draw(t: number, x: number, y: number, hover: number, leave: number) {
    uniforms.time.value = t;
    uniforms.pointer.value.set(x, y);
    // Breathe out into the stars, then re-form. Stay legible while focused.
    const breath = 0.5 + 0.5 * Math.cos((t - 3.65) * 0.8);
    uniforms.presence.value =
      smoothstep(t, 1.26, 2.31) * (0.09 + 0.91 * Math.max(hover, breath ** 0.76));
    uniforms.exitProgress.value = leave;
    const arrival = 1 - smoothstep(t, 1.04, 2.83);
    const zoom = 0.933 + 0.017 * Math.sin(t * 0.34) - 0.118 * leave + 0.032 * arrival;
    uniforms.frame.value.set(
      cropX * zoom,
      cropY * zoom,
      0.5 + 0.016 * Math.sin(t * 0.45) + x * 0.007 - (vertical ? 0 : 0.19 * (1 - cropX)),
      0.5 + 0.013 * Math.cos(t * 0.39) + y * 0.006 + (vertical ? 0.065 * (1 - cropY) : 0)
    );
    const scale = size * (1 - 0.49 * arrival + 0.061 * hover) * (1 + leave * leave * 5);
    charm.scale.setScalar(scale);
    charm.rotation.set(
      0.021 + 0.064 * Math.sin(t * 0.82) + y * 0.159 + 0.22 * arrival,
      -0.07 + 0.145 * Math.sin(t * 0.672) + x * 0.21 - 0.52 * arrival + 0.18 * leave,
      0.026 + 0.045 * Math.sin(t * 0.704) + 0.137 * arrival - 0.024 * hover,
      'YXZ'
    );
    charm.position.set(
      viewHeight * (0.004 * Math.sin(t * 0.743) + x * 0.008),
      viewHeight * (uniforms.center.value - 0.5 + 0.018 * Math.sin(t * 0.98 - 1.69) + y * 0.007),
      0
    );
    charm.updateMatrixWorld();
    camera.updateMatrixWorld();
    uniforms.pose.value.multiplyMatrices(camera.matrixWorldInverse, charm.matrixWorld);
    uniforms.pose.value.premultiply(camera.projectionMatrix);
    // Project a small highlight from the moving rim.
    const phase = (t + 0.24) % 5.3;
    const theta = 2.3 - 0.35 * (phase - 2.96);
    specularPoint
      .set(1.961 * Math.cos(theta), 0.976 * Math.sin(theta), 0.134)
      .applyMatrix4(charm.matrixWorld)
      .project(camera);
    uniforms.glint.value.set((1 + specularPoint.x) / 2, (1 + specularPoint.y) / 2);
    uniforms.glintPower.value =
      0.62 * uniforms.presence.value * Math.exp(-(((phase - 2.96) / 0.194) ** 2));
    const { x: width, y: height } = uniforms.viewport.value;
    const side = coverage * (1 + leave * leave * 5);
    uniforms.tile.value.set(side / height, (side * 0.8) / height);
    detailCamera.setViewOffset(
      width,
      height,
      (width - side) / 2,
      height * (1 - uniforms.center.value) - side * 0.4,
      side,
      side * 0.8
    );
    renderer.setRenderTarget(target);
    renderer.render(jewelScene, detailCamera);
    renderer.setRenderTarget(null);
    renderer.render(scene, camera);
  }
  function dispose() {
    target.dispose();
    renderer.dispose();
  }
  return { resize, draw, dispose };
}
