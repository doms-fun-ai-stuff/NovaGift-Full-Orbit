// Wallet event system for TestEnvelope compatibility

export interface WalletEvent {
  type: 'connected' | 'disconnected' | 'accountChanged';
  address?: string;
}

type WalletEventListener = (event: WalletEvent) => void;

const listeners: WalletEventListener[] = [];

export function subscribeWalletEvents(listener: WalletEventListener): () => void {
  listeners.push(listener);
  return () => {
    const index = listeners.indexOf(listener);
    if (index > -1) {
      listeners.splice(index, 1);
    }
  };
}

export function initFreighterWatch(): () => void {
  // Stub for Freighter watch initialization
  return () => {
    // Cleanup function
  };
}
