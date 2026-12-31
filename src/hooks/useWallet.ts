import { useCallback, useEffect } from 'react';
import { useWalletStore } from '../stores/useWalletStore';
import { useToast } from './useToast.helpers';
import { walletTelemetry } from '../lib/telemetry';

interface UseWalletReturn {
  publicKey: string;
  connected: boolean;
  isInstalled: boolean;
  connecting: boolean;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
}

export function useWallet(): UseWalletReturn {
  const publicKey = useWalletStore((s) => s.publicKey);
  const connected = useWalletStore((s) => s.connected);
  const isInstalled = useWalletStore((s) => s.isInstalled);
  const connecting = useWalletStore((s) => s.connecting);
  const storeConnect = useWalletStore((s) => s.connect);
  const storeDisconnect = useWalletStore((s) => s.disconnect);
  const storeInit = useWalletStore((s) => s.init);
  const storeGetWalletType = useWalletStore((s) => s.getWalletType);
  const { addToast } = useToast();

  // Trigger init once at first mount; store guards against re-entry
  useEffect(() => {
    storeInit().then(() => {
      const s = useWalletStore.getState();
      walletTelemetry.walletDetected(s.isInstalled);
      if (s.connected && s.publicKey) {
        walletTelemetry.sessionRestored(s.publicKey, s.getWalletType());
      }
    });
  }, [storeInit]);

  const connect = useCallback(async (): Promise<void> => {
    // Guard repeated clicks at the hook layer (store also guards as defense-in-depth)
    if (useWalletStore.getState().connecting) return;

    walletTelemetry.connectAttempt();

    const result = await storeConnect();

    switch (result.outcome) {
      case 'connected':
        addToast('Wallet connected successfully', 'success');
        walletTelemetry.connectSuccess(result.publicKey, useWalletStore.getState().getWalletType());
        break;
      case 'cancelled':
        addToast('Wallet selection cancelled', 'info');
        break;
      case 'timed_out':
        addToast('Connection timed out — please try again', 'warning');
        walletTelemetry.connectFailure('timed_out');
        break;
      case 'modal_open_failed':
        addToast('Could not open wallet — please try again', 'warning');
        walletTelemetry.connectFailure(result.outcome);
        break;
      case 'no_public_key':
      case 'error':
        addToast(result.error || 'Connection failed', 'error');
        walletTelemetry.connectFailure(result.outcome);
        break;
    }
  }, [storeConnect, addToast]);

  const disconnect = useCallback(async (): Promise<void> => {
    const walletType = storeGetWalletType();
    const currentPublicKey = publicKey;

    try {
      await storeDisconnect();
      addToast('Wallet disconnected', 'info');

      if (currentPublicKey) {
        walletTelemetry.disconnect(currentPublicKey, walletType);
      }
    } catch (error) {
      console.error('Failed to disconnect:', error);
      addToast('Failed to disconnect wallet', 'error');
    }
  }, [publicKey, storeDisconnect, storeGetWalletType, addToast]);

  return {
    publicKey,
    connected,
    isInstalled,
    connecting,
    connect,
    disconnect,
  };
}
