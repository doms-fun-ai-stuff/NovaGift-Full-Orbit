import { loadRig, type Rig } from '../../support/rig';
import { assertLocalRig } from './loopback.mjs';

/**
 * The rig of a USDC funding spec: the local simulation, every address on loopback, or an error before any
 * request is made (the USDC contract, section 12: local simulation only). The USDC specs never call loadRig() themselves.
 * The description is frozen, so no later step can point it somewhere else.
 */
export function localRig(): Rig {
  return assertLocalRig(loadRig()) as Rig;
}

export { assertLocalRig };