/**
 * Type-safe constants for NovaGift application
 * Maps to Prisma enums and provides backward compatibility
 */

// EnvelopeStatus constants matching Prisma schema
export const EnvelopeStatusValues = {
  PENDING: 'PENDING',
  CREATED: 'CREATED',
  FUNDED: 'FUNDED',
  OPENED: 'OPENED',
  CANCELED: 'CANCELED',
  CLAIMED: 'CLAIMED'
} as const;

export type EnvelopeStatus = typeof EnvelopeStatusValues[keyof typeof EnvelopeStatusValues];

// EmailInviteStatus constants matching Prisma schema
export const EmailInviteStatusValues = {
  PENDING: 'PENDING',
  SENT: 'SENT',
  CLAIMED: 'CLAIMED',
  FAILED: 'FAILED'
} as const;

export type EmailInviteStatus = typeof EmailInviteStatusValues[keyof typeof EmailInviteStatusValues];

// QrEventType constants matching Prisma schema
export const QrEventTypeValues = {
  POOL: 'POOL',
  ASSIGNED: 'ASSIGNED',
  CHECKIN: 'CHECKIN',
  POOL_ENVELOPE_CREATED: 'POOL_ENVELOPE_CREATED'
} as const;

export type QrEventType = typeof QrEventTypeValues[keyof typeof QrEventTypeValues];

// QrCodeStatus constants matching Prisma schema
export const QrCodeStatusValues = {
  ACTIVE: 'ACTIVE',
  USED: 'USED',
  EXPIRED: 'EXPIRED'
} as const;

export type QrCodeStatus = typeof QrCodeStatusValues[keyof typeof QrCodeStatusValues];

// Asset constants matching Prisma schema
export const AssetValues = {
  XLM: 'XLM',
  USDC: 'USDC'
} as const;

export type Asset = typeof AssetValues[keyof typeof AssetValues];

// ProjectKind constants matching Prisma schema
export const ProjectKindValues = {
  STANDARD: 'STANDARD',
  QR_EVENT: 'QR_EVENT'
} as const;

export type ProjectKind = typeof ProjectKindValues[keyof typeof ProjectKindValues];

// ProjectStatus constants matching Prisma schema
export const ProjectStatusValues = {
  DRAFT: 'DRAFT',
  FUNDED: 'FUNDED',
  ACTIVE: 'ACTIVE',
  ENDED: 'ENDED'
} as const;

export type ProjectStatus = typeof ProjectStatusValues[keyof typeof ProjectStatusValues];

// WalletType constants matching Prisma schema
export const WalletTypeValues = {
  HOT: 'HOT',
  HARDWARE: 'HARDWARE',
  CONTRACT: 'CONTRACT'
} as const;

export type WalletType = typeof WalletTypeValues[keyof typeof WalletTypeValues];

/**
 * Map legacy envelope status strings to new enum values
 * Used for backward compatibility during migration
 */
export function mapEnvelopeStatus(status: string): EnvelopeStatus {
  const mapping: Record<string, EnvelopeStatus> = {
    'PENDING': EnvelopeStatusValues.PENDING,
    'CREATED': EnvelopeStatusValues.CREATED,
    'FUNDED': EnvelopeStatusValues.FUNDED,
    'OPENED': EnvelopeStatusValues.OPENED,
    'CANCELED': EnvelopeStatusValues.CANCELED,
    'CANCELLED': EnvelopeStatusValues.CANCELED, // Common typo/alternate spelling
    'CLAIMED': EnvelopeStatusValues.CLAIMED,
    // Legacy mappings
    'pending': EnvelopeStatusValues.PENDING,
    'created': EnvelopeStatusValues.CREATED,
    'funded': EnvelopeStatusValues.FUNDED,
    'opened': EnvelopeStatusValues.OPENED,
    'canceled': EnvelopeStatusValues.CANCELED,
    'claimed': EnvelopeStatusValues.CLAIMED,
  };

  return mapping[status] || EnvelopeStatusValues.CREATED; // Default to CREATED for unknown values
}

/**
 * Map legacy email invite status strings to new enum values
 */
export function mapEmailInviteStatus(status: string): EmailInviteStatus {
  const mapping: Record<string, EmailInviteStatus> = {
    'PENDING': EmailInviteStatusValues.PENDING,
    'SENT': EmailInviteStatusValues.SENT,
    'CLAIMED': EmailInviteStatusValues.CLAIMED,
    'FAILED': EmailInviteStatusValues.FAILED,
    // Legacy mappings
    'pending': EmailInviteStatusValues.PENDING,
    'sent': EmailInviteStatusValues.SENT,
    'claimed': EmailInviteStatusValues.CLAIMED,
    'failed': EmailInviteStatusValues.FAILED,
  };

  return mapping[status] || EmailInviteStatusValues.PENDING; // Default to PENDING for unknown values
}

/**
 * Map QR event type strings to enum values
 */
export function mapQrEventType(type: string): QrEventType {
  const mapping: Record<string, QrEventType> = {
    'POOL': QrEventTypeValues.POOL,
    'ASSIGNED': QrEventTypeValues.ASSIGNED,
    'CHECKIN': QrEventTypeValues.CHECKIN,
    'POOL_ENVELOPE_CREATED': QrEventTypeValues.POOL_ENVELOPE_CREATED,
    // Legacy mappings
    'pool': QrEventTypeValues.POOL,
    'assigned': QrEventTypeValues.ASSIGNED,
    'checkin': QrEventTypeValues.CHECKIN,
    'pool_envelope_created': QrEventTypeValues.POOL_ENVELOPE_CREATED,
  };

  return mapping[type] || QrEventTypeValues.POOL; // Default to POOL for unknown values
}

/**
 * Check if a status represents a terminal state (no further transitions possible)
 */
export function isTerminalStatus(status: EnvelopeStatus): boolean {
  return status === EnvelopeStatusValues.OPENED ||
         status === EnvelopeStatusValues.CANCELED ||
         status === EnvelopeStatusValues.CLAIMED;
}

/**
 * Check if an envelope can be funded based on its status
 */
export function canFund(status: EnvelopeStatus): boolean {
  return status === EnvelopeStatusValues.PENDING ||
         status === EnvelopeStatusValues.CREATED;
}

/**
 * Check if an envelope can be opened based on its status
 */
export function canOpen(status: EnvelopeStatus): boolean {
  return status === EnvelopeStatusValues.FUNDED;
}

/**
 * Check if an envelope can be canceled based on its status
 */
export function canCancel(status: EnvelopeStatus): boolean {
  return status === EnvelopeStatusValues.CREATED ||
         status === EnvelopeStatusValues.FUNDED;
}

// Export all constants for convenience
export const Constants = {
  EnvelopeStatus: EnvelopeStatusValues,
  EmailInviteStatus: EmailInviteStatusValues,
  QrEventType: QrEventTypeValues,
  QrCodeStatus: QrCodeStatusValues,
  Asset: AssetValues,
  ProjectKind: ProjectKindValues,
  ProjectStatus: ProjectStatusValues,
  WalletType: WalletTypeValues,
} as const;