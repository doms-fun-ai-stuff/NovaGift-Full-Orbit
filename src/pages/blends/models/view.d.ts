export type ModelId = 'green' | 'glow' | 'lava';

type Pose = { pitch: number; yaw: number; vx: number; vy: number };
export type View = {
  homePitch: number;
  homeYaw: number;
  load(): Promise<void>;
  draw(progress: number, dt: number, reduced: boolean, pose: Pose, focus: number): void;
  hit(event: PointerEvent): boolean;
  dispose(): void;
};

export function createView(canvas: HTMLCanvasElement, id: ModelId): View;
