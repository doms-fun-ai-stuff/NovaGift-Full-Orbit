import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'dotenv';

export type RigMode = 'sim' | 'testnet';

/** Where the running rig listens (values stay in memory, never logged). */
export interface Rig {
  mode: RigMode;
  web: string;
  horizon: string;
  mailSink: string;
  networkPassphrase: string;
  /** Test clock file; sim mode only. */
  clockFile: string | null;
  reminderIntervalMs: number;
}

/** What the app calls the ledger of this copy in the middle of a sentence: "The refund of 3 XLM was confirmed on ...". */
export const ledgerWords = ({ mode }: Pick<Rig, 'mode'>): string => (mode === 'sim' ? 'the local simulation' : 'Stellar');

const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

/**
 * A stack outside .rig (the Docker stack) is described by RIG_WEB_URL,
 * RIG_MAIL_URL, RIG_HORIZON_URL, RIG_CLOCK_FILE and RIG_REMINDER_INTERVAL_MS.
 */
function fromEnvironment(mode: RigMode): Rig | null {
  const env = process.env;
  if (!env.RIG_WEB_URL) return null;
  if (!env.RIG_MAIL_URL) throw new Error('RIG_WEB_URL is set but RIG_MAIL_URL is not');
  return {
    mode,
    web: env.RIG_WEB_URL,
    horizon: env.RIG_HORIZON_URL ?? 'https://horizon-testnet.stellar.org',
    mailSink: env.RIG_MAIL_URL,
    networkPassphrase: TESTNET_PASSPHRASE,
    clockFile: env.RIG_CLOCK_FILE ? resolve(env.RIG_CLOCK_FILE) : null,
    reminderIntervalMs: Number(env.RIG_REMINDER_INTERVAL_MS ?? 5000),
  };
}

/**
 * The rig started by scripts/rig, read from .rig/<mode>.env, or from
 * .rig/<mode>-<offset>.env for the copy that RIG_PORT_OFFSET names.
 */
function fromRigEnvFile(mode: RigMode): Rig {
  const offset = Number(process.env.RIG_PORT_OFFSET || 0);
  const file = `.rig/${mode}${offset ? `-${offset}` : ''}.env`;
  let env: Record<string, string>;
  try {
    env = parse(readFileSync(resolve(file)));
  } catch {
    throw new Error(`${file} is missing: run npm run demo:verify${mode === 'testnet' ? ':testnet' : ''}`);
  }
  return {
    mode,
    web: env.APP_BASE_URL,
    horizon: env.HORIZON_URL,
    mailSink: env.RESEND_BASE_URL,
    networkPassphrase: env.NETWORK_PASSPHRASE,
    clockFile: env.NOVAGIFT_CLOCK_FILE ? resolve(env.NOVAGIFT_CLOCK_FILE) : null,
    reminderIntervalMs: Number(env.REMINDER_INTERVAL_MS),
  };
}

export function loadRig(): Rig {
  const mode = process.env.RIG_MODE ?? 'sim';
  if (mode !== 'sim' && mode !== 'testnet') throw new Error(`RIG_MODE must be sim or testnet, not ${mode}`);
  return fromEnvironment(mode) ?? fromRigEnvFile(mode);
}
