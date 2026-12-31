// Shared types for price ticker components

export interface Asset {
  code: string;
  display: string;
  decimals?: number;
}

export interface PricePoint {
  asset: Asset;
  priceUsd: number;
  ts: number;
}

export interface PriceData {
  symbol: string;
  priceUsd: number;
}

export interface TickerHealth {
  ok: boolean;
  services: { api: boolean; db: boolean; horizon: boolean; rpc: boolean };
  elapsed_ms: number;
  ts: string;
}

// Feature flag types
export interface FeatureFlagMetadata {
  [key: string]: string | number | boolean | null;
}

export interface FeatureFlagConditions {
  userIds?: string[];
  percentage?: number;
  environment?: string[];
  [key: string]: unknown;
}

export interface FeatureFlag {
  id: string;
  key: string;
  name: string;
  description?: string;
  enabled: boolean;
  rollout: number;
  metadata?: FeatureFlagMetadata;
  conditions?: FeatureFlagConditions;
  createdAt: string;
  updatedAt: string;
}

// Contact types
export interface Contact {
  id: string;
  name: string;
  email?: string;
  publicKey?: string;
  memo?: string;
  tags?: string[];
}

// Skin/Theme types
export interface SkinTheme {
  id: string;
  name: string;
  primary: string;
  secondary: string;
  accent: string;
  background: string;
  surface: string;
  text: string;
  gradient?: string;
}

// Progress/Graph types
export interface ProgressDataPoint {
  date: string;
  value: number;
  label?: string;
}

// API Response types
export interface ApiResponse<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

// Stellar/XLM types
export interface TransactionResult {
  hash: string;
  success: boolean;
  ledger?: number;
  error?: string;
}
