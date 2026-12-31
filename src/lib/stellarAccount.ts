import { horizonEndpoint } from './stellarNet';

/**
 * Whether an account exists on the network the browser talks to. Null when
 * Horizon cannot be reached, so callers can let the wallet and API decide.
 */
export async function accountExists(address: string): Promise<boolean | null> {
  try {
    const res = await fetch(`${horizonEndpoint().url}/accounts/${encodeURIComponent(address)}`);
    if (res.status === 404) return false;
    return res.ok ? true : null;
  } catch {
    return null;
  }
}
