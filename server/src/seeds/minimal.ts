import { prisma } from '../db/client.js';

export async function ensureSeed() {
  try {
    // Ensure at least one project exists for testing
    const demoProjectId = 'demo-project-001';
    await prisma.project.upsert({
      where: { id: demoProjectId },
      update: {},
      create: {
        id: demoProjectId,
        name: 'Demo Project',
        assetCode: 'XLM',
        budget: 1000,
        status: 'DRAFT',
        kind: 'STANDARD',
      },
    });

    // Ensure feature flags exist
    await prisma.featureFlag.upsert({
      where: { key: 'enable_xlm' },
      update: {},
      create: {
        key: 'enable_xlm',
        name: 'Enable XLM',
        enabled: true,
        description: 'Enable XLM transactions',
      },
    });

    await prisma.featureFlag.upsert({
      where: { key: 'enable_amm' },
      update: {},
      create: {
        key: 'enable_amm',
        name: 'Enable AMM',
        enabled: false,
        description: 'Enable AMM swapping',
      },
    });

    console.log('[seed] minimal seed data ensured');
  } catch (error) {
    console.error('[seed] error ensuring seed data:', error);
  } finally {
    await prisma.$disconnect();
  }
}

// Run if executed directly (ESM version)
import { fileURLToPath } from 'url';
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  ensureSeed()
    .then(() => process.exit(0))
    .catch((error) => {
      console.error('Seed failed:', error);
      process.exit(1);
    });
}
