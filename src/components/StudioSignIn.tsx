import { useStudioAuthBootstrap } from '@/hooks/useStudioAuthBootstrap';

/**
 * Runs the same sign-in step the Studio pages run, on pages that show the Aura
 * chip and skin locks (the gift builder and Gift Studio), so they match the
 * connected wallet. Like Studio, it signs in by itself only with wallets that can
 * be asked outside a click (the local dev wallet, extensions such as Freighter);
 * pop-up wallets sign in from the chip's Sign in button. Renders nothing.
 */
export function StudioSignIn() {
  useStudioAuthBootstrap();
  return null;
}
