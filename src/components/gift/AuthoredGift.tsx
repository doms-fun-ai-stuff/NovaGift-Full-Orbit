import { useEffect, useRef, useState } from 'react';
import { createPortal, useFrame, useThree } from '@react-three/fiber';
import {
  AnimationMixer,
  DataTexture,
  EquirectangularReflectionMapping,
  HalfFloatType,
  DataUtils,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshStandardMaterial,
  RepeatWrapping,
  type Group,
  type Texture,
} from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { clamp, openingMs, type StageModel } from './stageModel';
import { finishes } from './finish';
import { finishEdition } from './editionMaterials';
import { familyOf } from './editions';

// A warm softbox, a narrow rim and a dark flag in the reflection only.
// No external environment map, image service or background pass.
function softboxes() {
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

function grain() {
  const bytes = new Uint8Array(128 * 128 * 4);
  let seed = 53777;
  for (let i = 0; i < bytes.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    bytes.fill(seed >>> 24, i, i + 3);
    bytes[i + 3] = 255;
  }
  const tex = new DataTexture(bytes, 128, 128);
  tex.wrapS = tex.wrapT = RepeatWrapping;
  tex.generateMipmaps = true;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function prepare(
  { scene, animations }: GLTF,
  design: Pick<StageModel['design'], 'skin' | 'inside' | 'wrap' | 'assetVersion'>
) {
  const paper = grain();
  const contact = { value: 1 };
  const materials = new Set<MeshStandardMaterial>();
  scene.traverse((node) => {
    if (!(node instanceof Mesh) || !(node.material instanceof MeshStandardMaterial)) return;
    const mat = node.material;
    if (materials.has(mat)) return;
    materials.add(mat);
    if (design.assetVersion === 2) finishEdition(mat, design, paper, contact);
    else if (['Cotton', 'Vellum', 'Laid ivory'].includes(mat.name)) {
      mat.bumpMap = paper;
      mat.bumpScale = 0.023;
      // Local coordinates stay registered to the stock when inspecting the back.
      // Fade the short contact shadows as the seal and flap leave the paper.
      const leaf = mat.name === 'Laid ivory';
      mat.customProgramCacheKey = () => mat.name;
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.contact = contact;
        shader.vertexShader =
          'varying vec3 stock;\n' +
          shader.vertexShader.replace(
            '#include <begin_vertex>',
            '#include <begin_vertex>\nstock=position;'
          );
        shader.fragmentShader =
          'varying vec3 stock; uniform float contact;\n' +
          shader.fragmentShader.replace(
            '#include <color_fragment>',
            `
          #include <color_fragment>
          vec2 p=stock.xy+vec2(0.,${leaf ? '1.24' : '0.'});
          float fibre=texture2D(bumpMap,vBumpMapUv*.83).r;
          float ao=1.;
          if(stock.z>0.){
            float wax=length(p-vec2(.018,-.135));
            ao-=.58*contact*(1.-smoothstep(.31,.494,wax));
            ${
              leaf
                ? ''
                : `
              float crease=abs(p.x)*.75-.316-p.y;
              ao-=.38*contact*(1.-smoothstep(-.04,.146,crease));
              float lower=p.y+abs(p.x)*.67-.105;
              if(stock.z<.053)ao-=.3*(1.-smoothstep(-.025,.093,lower));
            `
            }
          }
          diffuseColor.rgb*=max(.19,ao)*(.98+.24*(fibre-.5)-.05*p.x+.04*p.y);
        `
          );
      };
    }
    if (design.wrap === 'envelope' && ['Wax', 'Intaglio'].includes(mat.name)) {
      mat.color.set('#74361e');
      mat.metalness = 0.78;
    }
    const lining = familyOf(design) === 'heirloom' ? 'Velvet' : 'Silk';
    const insert = familyOf(design) === 'heirloom' ? 'Midnight' : 'Insert';
    if (design.inside && design.inside !== design.skin && [lining, insert].includes(mat.name)) {
      mat.color
        .set(finishes[design.inside].colors[0])
        .multiplyScalar(mat.name === insert ? 0.32 : 0.65);
    }
  });
  const mixer = new AnimationMixer(scene);
  const actions = animations.map((clip) => mixer.clipAction(clip).play());
  return {
    scene,
    pose(t: number) {
      contact.value = 1 - clamp((t - 0.04) / 0.18, 0, 1);
      for (const action of actions) action.time = Math.min(0.999999, t) * action.getClip().duration;
      mixer.update(0);
    },
    dispose() {
      mixer.stopAllAction();
      mixer.uncacheRoot(scene);
      scene.traverse((node) => {
        if (node instanceof Mesh) node.geometry.dispose();
      });
      materials.forEach((m) => m.dispose());
      paper.dispose();
    },
  };
}

export default function AuthoredGift({
  study,
  design,
  phase,
  startedAt,
  active,
  floating,
  view,
  onFailure,
  onReady,
  designPreview,
}: StageModel) {
  const root = useRef<Group>(null);
  const [asset, setAsset] = useState<ReturnType<typeof prepare>>();
  const { scene, viewport, size, invalidate } = useThree();
  const ready = useRef(false);
  const drift = useRef(0);
  const { skin, inside, wrap, assetVersion } = design;
  const keepsake = familyOf(design) === 'heirloom';
  const card = design.wrap === 'card';
  const url = keepsake
    ? '/gifts/heirloom-v1.glb'
    : design.assetVersion === 1
      ? '/gifts/signature-v1.glb'
      : card
        ? '/gifts/card-v2.glb'
        : '/gifts/wax-v2.glb';
  useEffect(() => {
    const controller = new AbortController();
    let model: ReturnType<typeof prepare> | undefined;
    let env: Texture | undefined;
    const load = async () => {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) throw new Error('Unavailable artwork');
      const data = await new GLTFLoader().parseAsync(await res.arrayBuffer(), '');
      model = prepare(data, { skin, inside, wrap, assetVersion });
      if (controller.signal.aborted) return model.dispose();
      if (!data.animations.length || !data.scene.getObjectByName('Note'))
        throw new Error('Missing insert');
      env = softboxes();
      scene.environment = env;
      scene.environmentIntensity = 0.62;
      setAsset(model);
    };
    load().catch(() => {
      if (!controller.signal.aborted) onFailure();
    });
    return () => {
      controller.abort();
      if (scene.environment === env) scene.environment = null;
      env?.dispose();
      model?.dispose();
    };
  }, [scene, onFailure, url, skin, inside, wrap, assetVersion]);
  useEffect(() => {
    drift.current = performance.now();
    invalidate();
  }, [asset, phase, startedAt, active, floating, invalidate]);
  useEffect(() => invalidate(), [view, invalidate]);
  useFrame(() => {
    if (!active || !root.current || !asset) return;
    const now = performance.now();
    const t =
      phase === 'open' ? 1 : phase === 'closed' ? 0 : clamp((now - startedAt) / openingMs, 0, 1);
    asset.pose(t);
    const u = clamp((now - drift.current) / 7600, 0, 1);
    const moving = floating && phase === 'closed' && u < 1;
    const sway = moving ? Math.sin(2 * Math.PI * u) * Math.sin(Math.PI * u) : 0;
    const tilt = Math.abs(Math.sin(view.pitch) * Math.sin(view.yaw));
    // The upright keepsake and its raised lid need clearance above and below
    // on short recipient stages. Envelopes are already constrained by width.
    const height = designPreview
      ? clamp(1 - 116 / size.height, 0.5, 0.66)
      : keepsake
        ? clamp(1 - 138 / size.height, 0.5, 0.68)
        : assetVersion === 2
          ? clamp(1 - 122 / size.height, 0.5, 0.66)
          : 0.68;
    const fit = keepsake
      ? Math.min((viewport.width * 0.73) / 2.74, (viewport.height * height) / 3.96)
      : Math.min((viewport.width * 0.755) / 4, (viewport.height * height) / (2.5 + 4 * tilt));
    const opening = clamp((t - 0.17) / 0.55, 0, 1);
    const ease = card ? 0 : opening * opening * (3 - 2 * opening);
    const scale = fit * view.zoom * (1 - (keepsake ? 0.12 : 0.31) * ease);
    root.current.scale.setScalar(scale);
    root.current.rotation.set(
      view.pitch + 0.024 * sway,
      view.yaw + 0.046 * sway,
      view.roll * (1 - 0.8 * ease)
    );
    root.current.position.y = scale * (0.046 * sway - (keepsake ? 0.26 : 0.54) * ease);
    const bail = asset.scene.getObjectByName('Bail');
    if (bail && study?.attachment) bail.rotation.z = 0.09 * sway;
    if (!ready.current) {
      ready.current = true;
      onReady();
    }
    if (moving || (phase === 'opening' && t < 1)) invalidate();
  });
  const anchor = asset?.scene.getObjectByName('Bail');
  return (
    <>
      {anchor && study?.attachment && createPortal(study.attachment, anchor)}
      <directionalLight position={[-4, 5, 4]} intensity={2.52} color="#fff6ec" />
      <directionalLight position={[3, 2, -4]} intensity={1.5} color="#f2f4ff" />
      <group ref={root}>{asset && <primitive object={asset.scene} dispose={null} />}</group>
    </>
  );
}
