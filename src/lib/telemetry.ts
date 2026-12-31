/**
 * Client-side telemetry utilities
 * Non-blocking event logging for analytics and debugging
 */
import type { ConnectOutcome } from './wallet/kit';

interface TelemetryEvent {
  type: string;
  envelopeId?: string;
  walletAddress?: string;
  walletType?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Send a telemetry event to the server
 * Fails silently to avoid disrupting user experience
 */
export async function sendTelemetryEvent(event: TelemetryEvent): Promise<void> {
  try {
    await fetch('/api/events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ...event,
        metadata: {
          ...event.metadata,
          timestamp: Date.now(),
        },
      }),
    });
  } catch (error) {
    // Silently fail - telemetry should never disrupt user experience
    console.debug('Telemetry event failed:', error);
  }
}

/**
 * Wallet-specific telemetry helpers
 */
export const walletTelemetry = {
  /** Wallet connection attempt started */
  connectAttempt: (walletType?: string) =>
    sendTelemetryEvent({
      type: 'wallet_connect_attempt',
      walletType,
      metadata: { userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined },
    }),

  /** Wallet connected successfully */
  connectSuccess: (walletAddress: string, walletType?: string) =>
    sendTelemetryEvent({
      type: 'wallet_connect_success',
      walletAddress,
      walletType,
    }),

  /** Wallet connection failed: `error` is a fixed word of ours, never the wallet's text */
  connectFailure: (error: ConnectOutcome, walletType?: string) =>
    sendTelemetryEvent({
      type: 'wallet_connect_failure',
      walletType,
      metadata: { error },
    }),

  /** Wallet disconnected */
  disconnect: (walletAddress: string, walletType?: string) =>
    sendTelemetryEvent({
      type: 'wallet_disconnect',
      walletAddress,
      walletType,
    }),

  /** Wallet session restored from localStorage */
  sessionRestored: (walletAddress: string, walletType?: string) =>
    sendTelemetryEvent({
      type: 'wallet_session_restored',
      walletAddress,
      walletType,
    }),

  /** Wallet detection check */
  walletDetected: (isInstalled: boolean) =>
    sendTelemetryEvent({
      type: 'wallet_detected',
      metadata: { isInstalled },
    }),

  /** Transaction signing started */
  signAttempt: (walletType?: string) =>
    sendTelemetryEvent({
      type: 'wallet_sign_attempt',
      walletType,
    }),

  /** Transaction signing succeeded */
  signSuccess: (walletType?: string) =>
    sendTelemetryEvent({
      type: 'wallet_sign_success',
      walletType,
    }),

  /** Transaction signing failed */
  signFailure: (error: string, walletType?: string) =>
    sendTelemetryEvent({
      type: 'wallet_sign_failure',
      walletType,
      metadata: { error },
    }),
};
