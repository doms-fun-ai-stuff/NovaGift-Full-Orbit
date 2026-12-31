import type { ConfettiRun } from './useConfetti';
import { createContext, type ReactNode } from 'react';
import type { Presentation } from './designs';

// Art direction for the local preview only. Never persisted with a gift.
export const GiftPlatform = createContext(false);
export const GiftDisplayPicker = createContext<ReactNode>(null);
export const openingMs = 1560;
export const confettiMs = 2900;
export type Phase = 'closed' | 'opening' | 'open';
// Match the record player's Alabaster camera in art/gifts/displays.py.
export const vinylPitch = (22 * Math.PI) / 180;
export const initialView = { yaw: -0.21, pitch: 0.13, zoom: 1, roll: 0.076 };
export type View = typeof initialView;
export type StageModel = {
  design: Presentation;
  designPreview: boolean;
  view: View;
  phase: Phase;
  startedAt: number;
  active: boolean;
  floating: boolean;
  motion: boolean;
  confetti?: ConfettiRun;
  platform?: { lifted: boolean; motion: boolean };
  onReady: () => void;
  onFailure: () => void;
};
// A short twist keeps the base planted, including on the Alabaster platform.
export function shakeYaw(run: ConfettiRun | undefined, now: number) {
  if (!run?.shake) return 0;
  const t = Math.max(0, (now - run.shake) / 1000);
  return t < 0.68 ? Math.sin(39 * t) * Math.exp(-6.3 * t) * 0.205 : 0;
}
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
