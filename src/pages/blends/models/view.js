// Cameras for the Blend bottles. Each module is selected only after the preview opens.
import * as T from 'three';
import { studio } from './stage.js';

const scenes = {
  glow: () => import('./glow.js'),
  green: () => import('./green.js'),
  lava: () => import('./lava-model.js'),
};
const deg = Math.PI / 180;
const { clamp, lerp, smoothstep } = T.MathUtils;

function release(model) {
  const resources = new Set();
  model.root.traverse((object) => {
    if (object.geometry) resources.add(object.geometry);
    if (object.isInstancedMesh) resources.add(object);
    for (const material of [object.material].flat().filter(Boolean)) {
      resources.add(material);
      for (const value of Object.values(material)) {
        if (value?.isTexture) resources.add(value);
      }
    }
  });
  model.dispose?.();
  for (const item of resources) item.dispose();
}

export function createView(canvas, id) {
  const mobile = matchMedia('(max-width: 760px)').matches;
  const context = canvas.getContext('webgl2', { alpha: true, antialias: true, preserveDrawingBuffer: true });
  if (!context) throw Error('WebGL unavailable');
  const renderer = new T.WebGLRenderer({ canvas, context, alpha: true, antialias: true, preserveDrawingBuffer: true });
  renderer.setClearColor(0, 0);

  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(27, 1, 1, 1200);
  const center = new T.Vector3(), detail = new T.Vector3(), ray = new T.Raycaster();
  const initYaw = id === 'lava' ? .19 : .215;
  const initPitch = id === 'lava' ? .158 : id === 'green' ? .088 : .172;
  let model, lighting, disposed = false, w = 0, h = 0, time = 0;

  async function load() {
    const module = await scenes[id]();
    if (disposed) return;
    const local = await module.create({ mobile, renderer });
    if (disposed) {
      release(local);
      return;
    }
    model = local;
    // Lava Pop has its own lighting, eye shader, burst camera and timing.
    if (id !== 'lava') {
      lighting = studio(scene, renderer, id, model);
      scene.add(model.root);
    }
  }

  function draw(progress, dt, reduced, pose, focus) {
    const width = canvas.clientWidth, height = canvas.clientHeight;
    const yaw = -pose.yaw * deg, pitch = pose.pitch * deg;
    const drive = { yaw, pitch, reduced, vx: clamp(pose.vx, -10, 10), vy: clamp(pose.vy, -7, 7) };
    if (!reduced) time += dt;
    if (id === 'lava') {
      const ratio = Math.min(devicePixelRatio || 1, 2, Math.sqrt(1250000 / (width * height)));
      model.draw({ width, height, p: progress, t: time, dt, zoom: focus, ratio, ...drive });
      return;
    }
    if (width !== w || height !== h) {
      w = width;
      h = height;
      camera.aspect = w / h;
      renderer.setPixelRatio(Math.min(Math.max(1.25, devicePixelRatio), mobile ? 2 : 1.65, Math.sqrt(2080000 / (w * h))));
      renderer.setSize(w, h, false);
    }

    model.update(progress, time, dt, drive);
    lighting.update();
    const frame = model.framing(progress, drive);
    center.set(0, frame.y, 0);
    // End-on views expose a smaller silhouette. Ease closer to the cork or foot.
    const axial = Math.sin(pitch) ** 4;
    let span = Math.max(frame.span - (1 - progress) * 9 * axial, frame.width / camera.aspect);
    if (focus > 0) {
      const opened = clamp(progress / .18, 0, 1);
      const openSize = span * .71;
      let size = openSize;
      if (opened < 1) {
        if (id === 'green') size = model.inspection(1, detail);
        else {
          model.root.getObjectByName('CharmMount').localToWorld(detail.set(0, -.0106, 0));
          size = 30;
        }
        const front = clamp(Math.cos(yaw - initYaw) * Math.cos(pitch), 0, 1);
        const closeFocus = focus * (1 - opened);
        center.lerp(detail, closeFocus * front * front);
        const end = smoothstep(Math.abs(pitch), .62, 1.35);
        model.flask.localToWorld(detail.set(0, pitch < 0 ? 2 : 47, 0));
        center.lerp(detail, end * closeFocus);
        size = Math.max(size, 42 * (1 - front)) * (1 - end) + (pitch < 0 ? 51 : 47) * end;
        size = lerp(Math.max(size, size / camera.aspect), openSize, opened);
      }
      span += (size - span) * focus;
    }
    const distance = span / (2 * Math.tan(camera.fov * deg / 2));
    camera.position.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch))
      .multiplyScalar(distance).add(center);
    camera.lookAt(center);
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
  }

  function hit(event) {
    if (id === 'lava') return true;
    const rect = canvas.getBoundingClientRect();
    const x = 2 * (event.clientX - rect.left) / rect.width - 1;
    const y = 1 - 2 * (event.clientY - rect.top) / rect.height;
    ray.setFromCamera({ x, y }, camera);
    return ray.intersectObject(model.root, true).some(({ object }) => object.isMesh && object.visible);
  }

  function dispose() {
    disposed = true;
    if (model) release(model);
    lighting?.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
  return { load, draw, hit, dispose, homePitch: initPitch / deg, homeYaw: -initYaw / deg };
}
