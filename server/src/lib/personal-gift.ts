// Standard send uses the recipient email regardless of the channel stored on the row.
// A bound gift (lib/bound-gift.ts) is tied by the wallet stored on it instead, with or without an email.
export function isPersonalGift(
  pass: {
    projectId: string; email: string | null; qrCodeId: string | null; boundWallet?: string | null;
    project: { kind: string; _count: { recipients: number }; qrEvent: { eventType: string } | null };
  },
  recipient: { projectId: string; email: string | null; wallet?: string | null } | null
): boolean {
  return pass.project.kind === 'STANDARD' && pass.project.qrEvent?.eventType === 'DIRECT' &&
    pass.project._count.recipients === 1 && !pass.qrCodeId && recipient?.projectId === pass.projectId &&
    (pass.boundWallet != null
      ? recipient.wallet === pass.boundWallet
      : !!pass.email?.trim() && recipient.email?.trim().toLowerCase() === pass.email.trim().toLowerCase());
}
