import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { SRGBColorSpace, Texture, type Group } from 'three';
import { stationeryModel } from './designs';
import { usePlatformPose } from './usePlatformPose';
import { presentPose } from './presentPose';
import { ContactShadow } from './ContactShadow';
import { Present } from './Present';
import { boxPaper, ribbons } from '../boxPaper';
import { makeEnvelope } from '../paper';
import { artwork } from '../artwork';
import { Surface } from '../Surface';
import { finishes } from '../finish';
import { ConfettiFoil } from './ConfettiFoil';
import { clamp, openingMs, shakeYaw, type StageModel } from './stageModel';

const AuthoredGift = lazy(() => import('./AuthoredGift'));

const layers = ['lining', 'pocket', 'flap', 'seal', 'back', 'note'] as const;
type Maps = Record<(typeof layers)[number] | 'wrap', Texture>;

function usePlates({
  design: { skin, inside, wrap, assetVersion },
  designPreview,
  onFailure,
}: StageModel) {
  const [maps, setMaps] = useState<Maps>();
  useEffect(() => {
    let cancelled = false;
    const textures = {} as Maps;
    const selected = wrap === 'present' ? (['wrap', 'note'] as const) : layers;
    const load = selected.map(async (layer) => {
      const image = new Image();
      image.src =
        assetVersion !== 1 && layer === 'wrap'
          ? boxPaper(skin)
          : artwork(
              layer === 'note' ? (inside ?? skin) : skin,
              designPreview && layer === 'pocket' ? 'previewPocket' : layer,
              layer === 'seal' ? wrap : undefined
            );
      await image.decode();
      if (cancelled) return;
      const tex = new Texture(image);
      if (layer === 'seal') tex.colorSpace = SRGBColorSpace;
      tex.needsUpdate = true;
      tex.anisotropy = 2;
      textures[layer] = tex;
    });
    Promise.all(load).then(
      () => {
        if (!cancelled) setMaps(textures);
      },
      () => {
        if (!cancelled) onFailure();
      }
    );
    return () => {
      cancelled = true;
      Object.values(textures).forEach((texture) => texture.dispose());
    };
  }, [assetVersion, skin, inside, wrap, designPreview, onFailure]);
  return maps;
}

const ease = (progress: number, start: number, end: number) => {
  const t = clamp((progress - start) / (end - start), 0, 1);
  return t * t * (3 - 2 * t);
};

function RendererHealth({ onFailure }: Pick<StageModel, 'onFailure'>) {
  const gl = useThree((state) => state.gl);
  useEffect(() => {
    const canvas = gl.domElement;
    gl.debug.onShaderError = onFailure;
    const lost = (event: Event) => {
      event.preventDefault();
      onFailure();
    };
    canvas.addEventListener('webglcontextlost', lost);
    return () => canvas.removeEventListener('webglcontextlost', lost);
  }, [gl, onFailure]);
  return null;
}

function Card(props: StageModel) {
  const { design, view, phase, startedAt, active, floating, onReady } = props;
  const maps = usePlates(props);
  const id = design.skin;
  const box = design.wrap === 'present';
  const place = usePlatformPose(box ? 'present' : 'wax', props.platform);
  const wax = design.wrap === 'wax';
  const lid = useRef<Group>(null);
  const { metal } = finishes[id];
  const { viewport, size, invalidate } = useThree();
  const root = useRef<Group>(null);
  const hinge = useRef<Group>(null);
  const seal = useRef<Group>(null);
  const note = useRef<Group>(null);
  const ready = useRef(false);
  const drift = useRef(0);
  const [paper] = useState(makeEnvelope);
  useEffect(() => () => Object.values(paper).forEach((g) => g.dispose()), [paper]);
  useEffect(() => {
    drift.current = performance.now();
    invalidate();
  }, [active, floating, phase, maps, invalidate]);
  useEffect(() => invalidate(), [view, startedAt, invalidate]);

  useFrame(() => {
    if (!maps || !root.current || !active) return;
    const now = performance.now();
    const t =
      phase === 'open' ? 1 : phase === 'closed' ? 0 : clamp((now - startedAt) / openingMs, 0, 1);
    const release = ease(t, 0, 0.24);
    const open = ease(t, 0.17, 0.76);
    const lift = ease(t, 0.52, 1);
    const u = clamp((now - drift.current) / 7600, 0, 1);
    const float =
      floating && phase === 'closed' ? Math.sin(2 * Math.PI * u) * Math.sin(Math.PI * u) : 0;
    const group = root.current;
    const tilt = Math.abs(Math.sin(view.pitch) * Math.sin(view.yaw));
    // Reserve both toolbars and a little clearance on short design cards.
    // Turning the four-unit wide face also adds to its projected height.
    const envelopeHeight = props.designPreview ? clamp(1 - 116 / size.height, 0.5, 0.66) : 0.66;
    const projectedHeight = 2.5 + (props.designPreview ? 4 : 2.35) * tilt;
    const frame = box
      ? Math.min(
          (viewport.width * 0.76) / 3.86,
          (viewport.height * (size.height < 370 ? 0.63 : 0.695)) / 3.56
        )
      : Math.min(
          (viewport.width * 0.735) / 4,
          (viewport.height * envelopeHeight) / projectedHeight
        );
    // Give the bow headroom as soon as the fitted lid starts lifting.
    const fitted = box && design.assetVersion === 3;
    const framing = fitted ? ease(t, 0.025, 0.44) : open;
    const scale = frame * view.zoom * (1 - (box ? 0.115 : 0.235) * framing);
    group.scale.setScalar(scale);
    group.rotation.set(
      view.pitch + float * 0.032,
      view.yaw + float * 0.061,
      view.roll * (1 - 0.68 * open)
    );
    group.position.y = scale * (0.055 * float + (box ? 0.108 : 0) - (box ? 0.235 : 0.43) * open);
    if (fitted) {
      const pose = presentPose(t);
      // Centre the two pieces together, including when the viewer orbits.
      group.position
        .set(-0.66, -0.1, 0.52)
        .applyEuler(group.rotation)
        .multiplyScalar(scale * open);
      group.position.y += scale * (0.055 * float + 0.108 - 0.225 * open);
      lid.current!.position.set(pose.x, pose.y, pose.z);
      lid.current!.rotation.x = pose.angle;
      note.current!.position.y = pose.noteY;
    } else if (box) {
      const rise = ease(t, 0.055, 0.42),
        slide = ease(t, 0.21, 0.69),
        settle = ease(t, 0.54, 0.91);
      // Lift before sliding back. The lid clears the rim before turning
      // upright behind the box and the insert clears the lid before rising.
      lid.current!.position.set(
        0,
        0.595 + 0.77 * rise - 1.39 * settle,
        -2.51 * slide + 0.98 * settle
      );
      lid.current!.rotation.x = -1.48 * ease(t, 0.46, 0.9);
      note.current!.position.y = -0.38 + 1.32 * ease(t, 0.5, 1);
    } else {
      // Rotate around the top fold, which sits behind the card.
      hinge.current!.rotation.x = -open * 4.19;
      seal.current!.position.set(0, -1.31 + 0.1 * release, 0.064 + 0.29 * release);
      seal.current!.rotation.z = release * 0.48;
      seal.current!.scale.setScalar(1 - ease(t, 0.13, 0.3));
      seal.current!.visible = t < 0.3;
      // Keep the note's lower edge behind the pocket, even at full extension.
      note.current!.position.y = -0.047 + lift * 0.93;
    }
    if (props.platform) place(group, view, now, t);
    group.rotation.y += shakeYaw(props.confetti, now);
    if (!ready.current) {
      ready.current = true;
      onReady();
    }
    if ((phase === 'opening' && t < 1) || (floating && u < 1 && phase === 'closed')) invalidate();
  }, -1);
  if (!maps) return null;
  return (
    <group ref={root} name="GiftBody">
      {props.platform && <ContactShadow family={box ? 'present' : 'wax'} />}
      <group
        ref={note}
        name="Note"
        scale={box ? [0.605, 0.605, 1] : [0.917, 0.917, 1]}
        position-z={-0.01}
      >
        <Surface geometry={paper.note} map={maps.note} id={design.inside ?? id} />
      </group>
      {box ? (
        <Present
          id={id}
          map={maps.wrap}
          lid={lid}
          fitted={design.assetVersion === 3}
          inside={design.inside}
          ribbon={design.assetVersion !== 1 ? ribbons[id] : undefined}
        />
      ) : (
        <>
          <Surface
            geometry={paper.rear}
            map={maps.lining}
            reverse={maps.back}
            edge={maps.back}
            id={id}
            z={-0.038}
          />
          <Surface geometry={paper.seam} map={maps.back} id={id} z={-0.025} />
          <Surface
            geometry={paper.pocket}
            map={maps.pocket}
            edge={maps.back}
            reverse={maps.lining}
            id={id}
            z={0.019}
          />
          <group ref={hinge} position={[0, 1.241, -0.022]}>
            <Surface geometry={paper.fold} map={maps.back} id={id} y={-1.241} z={-0.002} />
            <Surface
              geometry={paper.flap}
              map={maps.flap}
              edge={maps.back}
              reverse={maps.lining}
              id={id}
              y={-1.241}
              z={0.053}
            />
            <group ref={seal}>
              {wax && (
                <mesh position-z={0.024}>
                  <torusGeometry args={[0.263, 0.032, 16, 64]} />
                  <meshStandardMaterial color="#c51122" metalness={0.06} roughness={0.3} />
                </mesh>
              )}
              <mesh rotation-x={Math.PI / 2} position-z={0.012}>
                <cylinderGeometry args={[0.291, 0.295, 0.025, 72]} />
                <meshStandardMaterial
                  color={wax ? '#a91624' : metal}
                  metalness={wax ? 0.07 : 0.48}
                  roughness={0.26}
                />
              </mesh>
              <mesh position-z={0.025}>
                <circleGeometry args={[0.294, 72]} />
                <meshBasicMaterial map={maps.seal} toneMapped={false} />
              </mesh>
            </group>
          </group>
        </>
      )}
    </group>
  );
}

const contextOptions = { alpha: true, antialias: true, powerPreference: 'low-power' } as const;

export default function GiftModel(props: StageModel) {
  // Chromium may expose the WebGL2 constructor but deny a context. Check
  // the actual Fiber canvas before its first resize, reusing that context.
  const { onFailure } = props;
  const detailed =
    props.design.assetVersion === 3 && !!stationeryModel(props.design.wrap, props.design.skin);
  const atelier = props.design.assetVersion === 4;
  const authored =
    atelier ||
    (props.design.assetVersion === 3 &&
      props.design.wrap === 'present' &&
      props.design.skin === 'auroraUnique') ||
    (props.design.assetVersion !== 1 && props.design.wrap !== 'present') ||
    props.design.skin === 'heirloom' ||
    (props.design.skin === 'signature' && props.design.wrap !== 'present');
  // Spend fewer pixels on the moving PBR layers. Inspect and settle at full detail.
  const revealing = authored && props.phase === 'opening';
  const checkContext = useCallback(
    (canvas: HTMLCanvasElement | null) => {
      if (!canvas) return;
      try {
        if (!canvas.getContext('webgl2', contextOptions)) onFailure();
      } catch {
        onFailure();
      }
    },
    [onFailure]
  );
  return (
    <Canvas
      dpr={revealing ? 1 : atelier || props.design.skin === 'auroraUnique' ? [1.32, 2] : [1, 1.5]}
      shadows={detailed || atelier ? 'percentage' : false}
      ref={checkContext}
      gl={contextOptions}
      frameloop="demand"
      camera={{ fov: 18, position: [0, 0, 14], near: 0.1, far: 25 }}
    >
      <RendererHealth onFailure={onFailure} />
      {authored ? (
        <Suspense fallback={null}>
          <AuthoredGift
            key={[
              props.design.assetVersion,
              props.design.skin,
              props.design.inside,
              props.design.wrap,
            ].join(':')}
            {...props}
          />
        </Suspense>
      ) : (
        <>
          <ambientLight intensity={0.95} />
          <directionalLight position={[-3, 5, 4]} intensity={3.18} />
          <directionalLight position={[4, -2, -1]} intensity={1.65} color="#bdedff" />
          <Card
            key={[
              props.design.assetVersion,
              props.design.skin,
              props.design.inside,
              props.design.wrap,
            ].join(':')}
            {...props}
          />
        </>
      )}
      {props.confetti && (
        <ConfettiFoil key={props.confetti.launch} design={props.design} run={props.confetti} />
      )}
    </Canvas>
  );
}
