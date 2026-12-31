import { prisma } from '../db/client.js';

/**
 * PIPEDA-compliant data retention job
 * Deletes or anonymizes Profile records past their retention date
 *
 * Run periodically (e.g., daily) via cron or scheduled task:
 * npm run retention
 */
export async function runRetention(): Promise<void> {
  console.log('[Retention] Starting data retention job...');

  try {
    const now = new Date();

    // Find profiles with expired retention periods
    const expiredProfiles = await prisma.profile.findMany({
      where: {
        dataRetentionUntil: {
          not: null,
          lte: now,
        },
      },
    });

    if (expiredProfiles.length === 0) {
      console.log('[Retention] No profiles to process');
      return;
    }

    console.log(`[Retention] Found ${expiredProfiles.length} profiles to process`);

    // Process each expired profile
    for (const profile of expiredProfiles) {
      try {
        // Option 1: Full deletion (stricter compliance)
        await deleteProfile(profile.wallet);

        // Option 2: Anonymization (preserves analytics)
        // await anonymizeProfile(profile.wallet);

        console.log(`[Retention] Processed wallet: ${profile.wallet.slice(0, 8)}...`);
      } catch (error) {
        console.error(`[Retention] Failed to process wallet ${profile.wallet}:`, error);
      }
    }

    console.log('[Retention] Data retention job completed');
  } catch (error) {
    console.error('[Retention] Job failed:', error);
    process.exit(1);
  }
}

/**
 * Delete a profile and associated data
 */
async function deleteProfile(wallet: string): Promise<void> {
  await prisma.profile.delete({
    where: { wallet },
  });
}

// Note: anonymizeProfile function was removed as it's not being used
// If needed in the future, uncomment the call in line 40 and implement:
// async function anonymizeProfile(wallet: string): Promise<void> { ... }

// Execute if run directly
if (require.main === module) {
  runRetention()
    .then(() => {
      console.log('[Retention] Job finished successfully');
      process.exit(0);
    })
    .catch((error) => {
      console.error('[Retention] Job failed:', error);
      process.exit(1);
    });
}
