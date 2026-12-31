/**
 * Contract ID management utility
 */

import { env } from '../config/env.js';

interface ContractIds {
  escrow: string;
  novagift: string;
  soroswapRouter?: string;
  wxlm?: string;
  usdc?: string;
}

/**
 * Get all configured contract IDs from environment
 */
export function getContractIds(): ContractIds {
  return {
    escrow: env.ESCROW_CONTRACT_ID,
    novagift: env.NOVAGIFT_CONTRACT_ID || '',
    soroswapRouter: env.SOROSWAP_ROUTER_ID || undefined,
    wxlm: env.WXLM_CONTRACT_ID || undefined,
    usdc: env.USDC_CONTRACT_ID || undefined,
  };
}

/**
 * Get a specific contract ID by name
 */
export function getContractId(name: keyof ContractIds): string | undefined {
  const ids = getContractIds();
  return ids[name];
}

/**
 * Validate that all required contract IDs are configured
 */
export function validateContractIds(): boolean {
  const ids = getContractIds();

  // Escrow is always required
  if (!ids.escrow) {
    console.error('Missing required ESCROW_CONTRACT_ID');
    return false;
  }

  // Check optional contracts only if their features are enabled
  if (env.ENABLE_AMM && !ids.soroswapRouter) {
    console.error('AMM enabled but missing SOROSWAP_ROUTER_ID');
    return false;
  }

  return true;
}
