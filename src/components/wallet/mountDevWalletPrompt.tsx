/**
 * Puts the simulated wallet's window (DevWalletPrompt.tsx, local rig only) on the page, once, in a place of its
 * own outside the app: the wallet is not part of the page that asks it to sign.
 */
import { createRoot } from 'react-dom/client';
import { DevWalletPrompt } from './DevWalletPrompt';

let mounted = false;

export function mountDevWalletPrompt(): void {
  if (mounted) return;
  mounted = true;
  const host = document.createElement('div');
  host.id = 'novagift-dev-wallet';
  document.body.appendChild(host);
  createRoot(host).render(<DevWalletPrompt />);
}
