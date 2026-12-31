import { useEffect, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import {
  AnimationMixer,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  type DirectionalLight,
  Mesh,
  MeshStandardMaterial,
  RepeatWrapping,
  type Group,
  type Texture,
} from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { clamp, openingMs, shakeYaw, type StageModel } from './stageModel';
import { ContactShadow } from './ContactShadow';
import { softboxes, cutStone } from './jewellery';
import { finishes } from '../finish';
import { finishEdition } from './editionMaterials';
import { usePlatformPose } from './usePlatformPose';
import { familyOf, specialGift } from './designs';
import { stationeryModel } from './designs';
import type { dressStationery } from './stationery';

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
  design: Pick<StageModel['design'], 'skin' | 'inside' | 'wrap' | 'assetVersion'>,
  decorate?: typeof dressStationery
) {
  const piece = design.assetVersion === 3 ? stationeryModel(design.wrap, design.skin) : undefined;
  const paper = grain();
  const contact = { value: 1 };
  const insertY = { value: -0.532 };
  const insertNode = scene.getObjectByName('Note');
  const materials = new Set<MeshStandardMaterial>();
  scene.traverse((node) => {
    if (!(node instanceof Mesh) || !(node.material instanceof MeshStandardMaterial)) return;
    const mat = node.material;
    if (materials.has(mat) && mat.name !== 'Aurora facets') return;
    materials.add(mat);
    if (piece) return;
    if (design.wrap === 'present' && design.skin === 'auroraUnique') {
      // The crown and the lower case need their own optical coordinates.
      if (mat.name === 'Aurora facets' && node.parent?.name === 'Crown') {
        const lid = mat.clone();
        node.material = lid;
        materials.add(lid);
        cutStone(lid, true, insertY);
      }
      cutStone(mat, false, insertY);
    } else if (design.assetVersion !== 1 && design.assetVersion !== 4)
      finishEdition(mat, design, paper, contact);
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
  const tint =
    design.inside && design.inside !== design.skin ? finishes[design.inside].colors[0] : undefined;
  const print = piece && decorate?.(scene, piece, tint);
  const mixer = new AnimationMixer(scene);
  const actions = animations.map((clip) => mixer.clipAction(clip).play());
  return {
    scene,
    illuminate: print && 'illuminate' in print ? print.illuminate : undefined,
    pose(t: number) {
      contact.value = 1 - clamp((t - 0.04) / 0.18, 0, 1);
      for (const action of actions) action.time = Math.min(0.999999, t) * action.getClip().duration;
      mixer.update(0);
      if (insertNode) insertY.value = insertNode.position.y;
      if (print && 'pose' in print) print.pose(t);
    },
    dispose() {
      mixer.stopAllAction();
      mixer.uncacheRoot(scene);
      scene.traverse((node) => {
        if (node instanceof Mesh) node.geometry.dispose();
      });
      materials.forEach((m) => {
        // The illustrated postcards embed a full-size print in the GLB.
        if (m.map) {
          m.map.image?.close?.();
          m.map.dispose();
        }
        m.dispose();
      });
      print?.dispose();
      paper.dispose();
    },
  };
}

export default function AuthoredGift({
  confetti,
  design,
  phase,
  startedAt,
  active,
  motion,
  floating,
  platform,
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
  const family = familyOf(design);
  const art = specialGift(design);
  const vinyl = art === 'midnight-vinyl';
  const crystal = family === 'present' && !art;
  const details = useRef<Awaited<ReturnType<typeof import('./atelier').dressAtelier>> | undefined>(
    undefined
  );
  const keyLight = useRef<DirectionalLight>(null);
  const shadowPose = useRef({ matrix: new Matrix4(), t: -1, initial: design.initial });
  const spin = useRef({ time: 0, angle: 0 });
  const place = usePlatformPose(family, platform, crystal, art);
  const keepsake = family === 'heirloom';
  const card = design.wrap === 'card';
  const piece = assetVersion === 3 ? stationeryModel(wrap, skin) : undefined;
  const url = art
    ? '/gifts/' + art + '.glb'
    : crystal
      ? '/gifts/aurora-case.glb'
      : piece
        ? '/gifts/' + piece + '.glb'
        : keepsake
          ? assetVersion === 3
            ? '/gifts/heirloom-v3.glb'
            : '/gifts/heirloom-v1.glb'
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
      const loader = new GLTFLoader();
      const [bytes, stationery, decoder] = await Promise.all([
        res.arrayBuffer(),
        piece ? import('./stationery') : undefined,
        piece || crystal || art ? import('three/addons/libs/meshopt_decoder.module.js') : undefined,
      ]);
      if (controller.signal.aborted) return;
      if (decoder) loader.setMeshoptDecoder(decoder.MeshoptDecoder);
      const data = await loader.parseAsync(bytes, '');
      // A fast deck swipe can supersede a decode. Skip the offscreen print plates.
      const decorate = controller.signal.aborted ? undefined : stationery?.dressStationery;
      model = prepare(data, { skin, inside, wrap, assetVersion }, decorate);
      if (controller.signal.aborted) return model.dispose();
      if (!data.animations.length || !data.scene.getObjectByName('Note'))
        throw new Error('Missing insert');
      if (art) {
        const { dressAtelier } = await import('./atelier');
        if (controller.signal.aborted) return;
        const atelier = await dressAtelier(model.scene, art);
        if (controller.signal.aborted) {
          atelier.dispose();
          return;
        }
        details.current = atelier;
      }
      if (!piece) {
        env = softboxes();
        scene.environment = env;
        scene.environmentIntensity = 0.62;
      }
      setAsset(model);
    };
    load().catch(() => {
      if (!controller.signal.aborted) onFailure();
    });
    return () => {
      controller.abort();
      if (scene.environment === env) scene.environment = null;
      details.current?.dispose();
      details.current = undefined;
      env?.dispose();
      model?.dispose();
    };
  }, [scene, onFailure, url, skin, inside, wrap, assetVersion, piece, art, crystal]);
  useEffect(() => {
    drift.current = performance.now();
    invalidate();
  }, [asset, phase, startedAt, active, floating, invalidate]);
  useEffect(() => {
    details.current?.setInitial(design.initial);
    invalidate();
  }, [asset, design.initial, invalidate]);
  useEffect(() => {
    spin.current.time = 0;
    invalidate();
  }, [motion, active, invalidate]);
  useEffect(() => invalidate(), [view, invalidate]);
  // Only animate a visible printed face. The Note turns through pi on opening,
  // so turning an opened postcard around can put the illustration back in view.
  const elapsed = useRef(0);
  const printVisible = phase === 'opening' || Math.cos(view.yaw) * (phase === 'open' ? -1 : 1) > 0;
  const illuminate = asset?.illuminate;
  useEffect(() => {
    if (!illuminate || !active || !motion || !printVisible) return;
    const start = performance.now() - elapsed.current;
    const timer = window.setInterval(() => {
      elapsed.current = performance.now() - start;
      illuminate(elapsed.current / 1000);
      invalidate();
    }, 1000 / 24);
    return () => window.clearInterval(timer);
  }, [illuminate, active, motion, printVisible, invalidate]);
  useFrame(() => {
    if (!active || !root.current || !asset) return;
    const now = performance.now();
    const t =
      phase === 'open' ? 1 : phase === 'closed' ? 0 : clamp((now - startedAt) / openingMs, 0, 1);
    asset.pose(t);
    if (vinyl && motion) {
      const disk = spin.current;
      // A 33 1/3 rpm LP. Advance only while visible and playing.
      if (disk.time)
        disk.angle = (disk.angle + ((now - disk.time) * Math.PI) / 900) % (Math.PI * 2);
      disk.time = now;
      details.current?.turn(disk.angle);
      invalidate();
    }
    const u = clamp((now - drift.current) / 7600, 0, 1);
    const moving = floating && phase === 'closed' && u < 1;
    const sway = moving ? Math.sin(2 * Math.PI * u) * Math.sin(Math.PI * u) : 0;
    if (platform) {
      place(root.current, view, now, t);
    } else {
      const tilt = Math.abs(Math.sin(view.pitch) * Math.sin(view.yaw));
      // The upright keepsake and its raised lid need clearance above and below
      // on short recipient stages. Envelopes are already constrained by width.
      const height = designPreview
        ? clamp(1 - 116 / size.height, 0.5, 0.66)
        : keepsake
          ? clamp(1 - 138 / size.height, 0.5, 0.68)
          : assetVersion !== 1
            ? clamp(1 - 122 / size.height, 0.5, 0.66)
            : 0.68;
      const fit = art
        ? Math.min(
            (viewport.width * 0.79) / (vinyl ? 3.97 : 3.5),
            (viewport.height * height) / (vinyl ? 2.72 : 3.11)
          )
        : crystal
          ? Math.min((viewport.width * 0.78) / 3.85, (viewport.height * height) / 3.12)
          : keepsake
            ? Math.min((viewport.width * 0.73) / 2.74, (viewport.height * height) / 3.96)
            : Math.min((viewport.width * 0.755) / 4, (viewport.height * height) / (2.5 + 4 * tilt));
      const opening = clamp((t - 0.17) / 0.55, 0, 1);
      const ease = card ? 0 : opening * opening * (3 - 2 * opening);
      const folio = piece === 'blue-folio';
      const scale =
        fit *
        view.zoom *
        (1 - (art ? (vinyl ? 0.18 : 0.32) : keepsake ? 0.12 : folio ? 0.235 : 0.31) * ease);
      root.current.scale.setScalar(scale);
      root.current.rotation.set(
        view.pitch + 0.024 * sway,
        view.yaw + 0.046 * sway,
        view.roll * (1 - 0.8 * ease)
      );
      // Track the tip of the taller flap as it passes over the hinge.
      const clearance = folio ? 0.39 * Math.sin(Math.PI * clamp((t - 0.255) / 0.6, 0, 1)) ** 2 : 0;
      root.current.position.set(
        0,
        scale *
          (0.046 * sway +
            (vinyl ? 0.415 : 0) -
            (art ? (vinyl ? -0.03 : 0.73) : keepsake ? 0.26 : folio ? 0.43 : 0.54) * ease -
            clearance),
        0
      );
    }
    root.current.rotation.y += shakeYaw(confetti, now);
    // A spinning record, firelight and ripples leave the shadow geometry
    // unchanged. Refresh the shadow only as the model itself moves.
    if ((vinyl || illuminate) && keyLight.current) {
      const last = shadowPose.current;
      root.current.updateMatrix();
      if (
        last.t !== t ||
        last.initial !== design.initial ||
        !last.matrix.equals(root.current.matrix)
      ) {
        keyLight.current.shadow.needsUpdate = true;
        last.matrix.copy(root.current.matrix);
        last.t = t;
        last.initial = design.initial;
      }
    }
    if (!ready.current) {
      ready.current = true;
      onReady();
    }
    if (moving || (phase === 'opening' && t < 1)) invalidate();
  }, -1);
  return (
    <>
      {piece && (
        <directionalLight
          position={[-3.4, 5.6, 5.7]}
          ref={keyLight}
          shadow-autoUpdate={!asset?.illuminate}
          intensity={0.1}
          castShadow
          shadow-mapSize={[2048, 2048]}
          shadow-camera-left={-3.55}
          shadow-camera-right={3.55}
          shadow-camera-top={3.55}
          shadow-camera-bottom={-3.55}
          shadow-camera-near={1}
          shadow-camera-far={15}
          shadow-bias={-0.00032}
          shadow-normalBias={0.0068}
          shadow-radius={3.25}
        />
      )}
      <directionalLight
        position={[-4, 5, 4]}
        intensity={art ? 2.86 : 2.52}
        color="#fff6ec"
        ref={piece ? undefined : keyLight}
        shadow-autoUpdate={!vinyl}
        castShadow={!!art}
        shadow-mapSize={[1536, 1536]}
        shadow-camera-left={-3.68}
        shadow-camera-right={3.68}
        shadow-camera-top={3.68}
        shadow-camera-bottom={-3.68}
        shadow-normalBias={0.006}
        shadow-bias={-0.00018}
        shadow-radius={3.5}
      />
      <directionalLight position={[3, 2, -4]} intensity={1.5} color="#f2f4ff" />
      <group ref={root} name="GiftBody">
        {platform && <ContactShadow family={family} crystal={crystal} art={art} />}
        {asset && <primitive object={asset.scene} dispose={null} />}
      </group>
    </>
  );
}
