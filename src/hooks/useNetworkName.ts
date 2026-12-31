import { NETWORK } from '@/config/env';
import { useAppSettings } from './useAppSettings';

export type NetworkKind = 'simulated' | 'testnet' | 'mainnet';

const LABELS: Record<NetworkKind, string> = {
  simulated: 'Local simulation',
  testnet: 'Stellar Testnet',
  mainnet: 'Stellar Mainnet',
};

/** The server's answer (GET /api/qr/settings) first; the build's VITE_NETWORK until it arrives. */
export function networkKind(serverNetwork: 'testnet' | 'simulated' | null, buildNetwork: string = NETWORK): NetworkKind {
  if (serverNetwork) return serverNetwork;
  return buildNetwork === 'mainnet' ? 'mainnet' : 'testnet';
}

/**
 * The network the stack runs on, named the one way the UI names it:
 * "Local simulation" in the simulator, "Stellar Testnet" on Testnet.
 * known is false until the server has answered: the name is a guess until then, and the wrong one in the simulator.
 */
export function useNetworkName(hint?: 'testnet' | 'simulated'): { kind: NetworkKind; label: string; known: boolean } {
  const { network, loaded } = useAppSettings(!hint);
  const kind = networkKind(hint ?? network);
  return { kind, label: LABELS[kind], known: !!hint || loaded };
}
