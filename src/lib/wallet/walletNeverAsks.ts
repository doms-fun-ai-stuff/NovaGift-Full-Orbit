import { devWalletPromptOn } from './devWalletPrompt';
import { devWalletActive } from './devWalletSession';

/**
 * True where no wallet window ever opens: a local copy's throwaway test wallet signs at once, unless its simulated prompt is
 * switched on (devWalletPrompt.ts). A sentence that sends a person to a wallet window would have them wait for nothing, so
 * the page says what happens instead. Never in a production build, and never with a wallet of the person's own.
 */
export const walletNeverAsks = (): boolean => import.meta.env.DEV && devWalletActive() && !devWalletPromptOn();
