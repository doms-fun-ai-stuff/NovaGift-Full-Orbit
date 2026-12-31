import type { Presentation } from '@/lib/presentation';

export const openingMs = 1560;
export type Phase = 'closed' | 'opening' | 'open';
export const initialView = { yaw: -0.21, pitch: 0.13, zoom: 1, roll: 0.076 };
export type View = typeof initialView;
// Local art review only. This type is never a field in the stored presentation.
export type Study = {
  attachment?: import('react').ReactNode;
};
export type StageModel = {
  study?: Study;
  design: Presentation;
  designPreview: boolean;
  view: View;
  phase: Phase;
  startedAt: number;
  active: boolean;
  floating: boolean;
  onReady: () => void;
  onFailure: () => void;
};
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
