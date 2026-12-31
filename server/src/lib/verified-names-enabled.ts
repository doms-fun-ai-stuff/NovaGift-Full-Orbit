/** Validated at boot. The rollback switch is read on each request. */
export function verifiedNamesEnabled(): boolean {
  return process.env.VERIFIED_NAMES === 'true';
}
