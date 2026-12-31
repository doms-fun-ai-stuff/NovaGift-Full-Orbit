import { StrKey } from '@stellar/stellar-sdk';

/** Stellar account addresses are upper-case base32; trimming and upper-casing forgives typing slips. */
export function normalizeAddress(input: string): string {
  return input.trim().toUpperCase();
}

/** True for a well-formed ed25519 account address (G...), checksum included. */
export function isValidStellarAddress(input: string): boolean {
  return StrKey.isValidEd25519PublicKey(normalizeAddress(input));
}

/** "GABC…WXYZ" for tight spaces; always show the full address where money is about to move. */
export function shortAddress(address: string, keep = 4): string {
  return address.length > keep * 2 + 1 ? `${address.slice(0, keep)}…${address.slice(-keep)}` : address;
}
