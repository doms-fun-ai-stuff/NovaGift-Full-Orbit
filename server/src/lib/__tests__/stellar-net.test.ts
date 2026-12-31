import { describe, it, expect } from 'vitest';
import {
  assertTestnetOnly,
  configureStellarNetwork,
  isLoopbackUrl,
  TESTNET_PASSPHRASE,
} from '../stellar-net.js';

describe('stellar-net', () => {
  it('recognises loopback hosts only', () => {
    expect(isLoopbackUrl('http://127.0.0.1:24080')).toBe(true);
    expect(isLoopbackUrl('http://localhost:8000/rpc')).toBe(true);
    expect(isLoopbackUrl('https://horizon-testnet.stellar.org')).toBe(false);
    expect(isLoopbackUrl('http://127.0.0.1.example.com')).toBe(false);
    expect(isLoopbackUrl('not a url')).toBe(false);
  });

  it('accepts the Testnet passphrase and an unset one', () => {
    expect(() => assertTestnetOnly(TESTNET_PASSPHRASE)).not.toThrow();
    expect(() => assertTestnetOnly(undefined)).not.toThrow();
  });

  it('refuses any other network before a key can sign for it', () => {
    expect(() => assertTestnetOnly('Public Global Stellar Network ; September 2015')).toThrow(/Testnet/);
    expect(() => assertTestnetOnly('Standalone Network ; February 2017')).toThrow(/Testnet/);
  });

  it('allows https and loopback http endpoints', () => {
    expect(() => configureStellarNetwork(['https://horizon-testnet.stellar.org', undefined])).not.toThrow();
    expect(() => configureStellarNetwork(['http://127.0.0.1:24080'])).not.toThrow();
  });

  it('refuses a clear-text endpoint that is not loopback', () => {
    expect(() => configureStellarNetwork(['http://horizon.example.com'])).toThrow(/plain-http/);
  });
});
