/**
 * The guided "Volunteer Night" demo: two gifts of 3 XLM that a host can create
 * with one click and fund, activate and claim within minutes. Shown only when
 * the deployment sets VITE_DEMO_SHORTCUT=true.
 */
export type WizardPreset = {
  name: string;
  budget: string;
  poolSize: number;
  perClaimAmount: string;
  codeCount: number;
  graceMinutes: number;
  /** The event starts when the wizard opens and ends this many minutes later. */
  durationMinutes: number;
};

export const DEMO_ID = 'volunteer-night';
const DEFAULT_MINUTES = 5;
const MIN_MINUTES = 2;
const MAX_MINUTES = 120;

export function demoShortcutEnabled(env: { VITE_DEMO_SHORTCUT?: string } = import.meta.env): boolean {
  return env.VITE_DEMO_SHORTCUT === 'true';
}

/** Event length from the URL, kept between 2 and 120 minutes (5 when missing or unreadable). */
export function clampDemoMinutes(raw: string | null): number {
  const minutes = raw === null || raw.trim() === '' ? NaN : Number(raw);
  if (!Number.isFinite(minutes)) return DEFAULT_MINUTES;
  return Math.min(MAX_MINUTES, Math.max(MIN_MINUTES, Math.round(minutes)));
}

export function volunteerNightPreset(durationMinutes = DEFAULT_MINUTES): WizardPreset {
  return { name: 'Volunteer Night', budget: '6', poolSize: 2, perClaimAmount: '3', codeCount: 2, graceMinutes: 0, durationMinutes };
}

/** The preset a URL such as ?demo=volunteer-night&minutes=5 asks for, if any. */
export function demoPresetFromUrl(params: URLSearchParams): WizardPreset | null {
  return params.get('demo') === DEMO_ID ? volunteerNightPreset(clampDemoMinutes(params.get('minutes'))) : null;
}
