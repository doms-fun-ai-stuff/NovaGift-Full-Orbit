import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import { balance, friendbot } from './ledger';
import type { Rig } from './rig';

/** Who takes part. Only the host signs anything; guests just receive. */
export interface Cast {
  host: Keypair;
  guestA: string;
  /** Must have no account yet: its payout has to create it. */
  guestB: string;
  thirdGuest: string;
}

interface WalletsFile {
  wallets: Record<'host' | 'guestA' | 'guestB', { publicKey: string; secret: string }>;
}

/** Sim: new keys every run, and the simulated Friendbot funds the host and guest A. */
async function simCast(rig: Rig): Promise<Cast> {
  const cast = { host: Keypair.random(), guestA: Keypair.random().publicKey(), guestB: Keypair.random().publicKey(), thirdGuest: Keypair.random().publicKey() };
  await friendbot(rig, cast.host.publicKey());
  await friendbot(rig, cast.guestA);
  return cast;
}

/**
 * Testnet: the disposable wallets made by npm run wallets (the host's secret
 * stays in memory). freshGuestB: the journey's payout must create guest B's account.
 */
async function testnetCast(rig: Rig, freshGuestB: boolean): Promise<Cast> {
  const { wallets } = JSON.parse(readFileSync(resolve('.rig/wallets.testnet.json'), 'utf8')) as WalletsFile;
  const cast = {
    host: Keypair.fromSecret(wallets.host.secret),
    guestA: wallets.guestA.publicKey,
    guestB: wallets.guestB.publicKey,
    thirdGuest: Keypair.random().publicKey(),
  };
  for (const [role, id] of [['host', cast.host.publicKey()], ['guestA', cast.guestA]]) {
    if ((await balance(rig, id)) === null) throw new Error(`${role} ${id} has no Testnet account: run npm run wallets -- fund`);
  }
  if (freshGuestB && (await balance(rig, cast.guestB)) !== null) {
    throw new Error(`guestB ${cast.guestB} already exists on Testnet (an earlier run's payout created it). Run npm run wallets -- rotate-guest-b, then run the Testnet journey again.`);
  }
  return cast;
}

export const prepareCast = (rig: Rig, { freshGuestB = true } = {}): Promise<Cast> =>
  rig.mode === 'testnet' ? testnetCast(rig, freshGuestB) : simCast(rig);
