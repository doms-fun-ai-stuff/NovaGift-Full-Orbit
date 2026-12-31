/**
 * Local development only: seeds demo Studio projects for one wallet so the project
 * pages can be viewed at stages the app cannot reach yet (Build & Fund and Issue
 * are not implemented). Writes only to the local database; nothing is sent to the
 * Stellar network, and no transaction IDs are invented.
 *
 * Recipients use made-up names, example.test emails and deterministic dummy
 * testnet addresses that are never funded.
 *
 * From the NovaGift folder, with the Docker stack running:
 *   docker compose exec api npx tsx server/scripts/seed-demo-projects.ts <OWNER_WALLET>
 *   docker compose exec api npx tsx server/scripts/seed-demo-projects.ts <OWNER_WALLET> --remove
 * Re-running replaces the demo projects; other projects are never touched.
 */
import { createHash } from 'node:crypto';
import { PrismaClient, type RecipientStatus, type RecipientChannel } from '@prisma/client';
import { Keypair, StrKey } from '@stellar/stellar-sdk';

type DemoRecipient = { name: string; status: RecipientStatus; channel: RecipientChannel; amount: string };
type DemoProject = {
  key: string;
  name: string;
  status: 'FUNDED' | 'ACTIVE';
  budget: string;
  issueAt: Date;
  recipients: DemoRecipient[];
};

const DEMO_PROJECTS: DemoProject[] = [
  {
    key: 'funded',
    name: 'Demo · Team holiday gifts (funded)',
    status: 'FUNDED',
    budget: '250',
    issueAt: new Date('2026-12-22T15:00:00Z'),
    recipients: [
      { name: 'Avery Chen', status: 'DRAFT', channel: 'EMAIL', amount: '50' },
      { name: 'Jordan Patel', status: 'DRAFT', channel: 'EMAIL', amount: '50' },
      { name: 'Sam Rivera', status: 'DRAFT', channel: 'LINK', amount: '50' },
      { name: 'Taylor Brooks', status: 'DRAFT', channel: 'EMAIL', amount: '50' },
      { name: 'Morgan Lee', status: 'DRAFT', channel: 'LINK', amount: '50' },
    ],
  },
  {
    key: 'issued',
    name: 'Demo · Client thank-you gifts (issued)',
    status: 'ACTIVE',
    budget: '400',
    issueAt: new Date('2026-12-10T15:00:00Z'),
    recipients: [
      { name: 'Riley Nguyen', status: 'OPENED', channel: 'EMAIL', amount: '50' },
      { name: 'Casey Morgan', status: 'OPENED', channel: 'EMAIL', amount: '50' },
      { name: 'Jamie Ortiz', status: 'OPENED', channel: 'LINK', amount: '50' },
      { name: 'Drew Kim', status: 'OPENED', channel: 'EMAIL', amount: '50' },
      { name: 'Quinn Foster', status: 'ISSUED', channel: 'EMAIL', amount: '50' },
      { name: 'Reese Walker', status: 'ISSUED', channel: 'LINK', amount: '50' },
      { name: 'Parker Hayes', status: 'EXPIRED', channel: 'EMAIL', amount: '50' },
      { name: 'Skyler Grant', status: 'EXPIRED', channel: 'EMAIL', amount: '50' },
    ],
  },
];

/** Deterministic dummy testnet address for a label (never funded, never used to sign). */
export function dummyAddress(label: string): string {
  return Keypair.fromRawEd25519Seed(createHash('sha256').update(`novagift-demo:${label}`).digest()).publicKey();
}

function demoEmail(name: string): string {
  return `${name.toLowerCase().replace(/[^a-z]+/g, '.')}@example.test`;
}

function demoProjectId(key: string, owner: string): string {
  return `demo-${key}-${owner.slice(0, 10).toLowerCase()}`;
}

async function main() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed demo data with NODE_ENV=production.');
  }
  const [owner, flag] = process.argv.slice(2);
  if (!owner || !StrKey.isValidEd25519PublicKey(owner)) {
    throw new Error('Usage: seed-demo-projects.ts <OWNER_WALLET_G...> [--remove]');
  }

  const prisma = new PrismaClient();
  try {
    const ids = DEMO_PROJECTS.map((p) => demoProjectId(p.key, owner));
    if (flag === '--remove') {
      const removed = await prisma.$transaction([
        prisma.recipient.deleteMany({ where: { projectId: { in: ids } } }),
        prisma.project.deleteMany({ where: { id: { in: ids }, ownerWallet: owner } }),
      ]);
      console.log(`Removed ${removed[1].count} demo project(s) for ${owner}.`);
      return;
    }

    for (const demo of DEMO_PROJECTS) {
      const id = demoProjectId(demo.key, owner);
      await prisma.$transaction([
        prisma.recipient.deleteMany({ where: { projectId: id } }),
        prisma.project.upsert({
          where: { id },
          create: { id, name: demo.name, kind: 'STANDARD', assetCode: 'XLM', budget: demo.budget, status: demo.status, issueAt: demo.issueAt, ownerWallet: owner },
          update: { name: demo.name, budget: demo.budget, status: demo.status, issueAt: demo.issueAt, ownerWallet: owner },
        }),
        prisma.recipient.createMany({
          data: demo.recipients.map((r) => ({
            projectId: id,
            name: r.name,
            email: demoEmail(r.name),
            wallet: dummyAddress(`${demo.key}:${r.name}`),
            amount: r.amount,
            assetCode: 'XLM',
            status: r.status,
            channel: r.channel,
            metadata: { demo: true },
          })),
        }),
      ]);
      console.log(`Seeded "${demo.name}" (${demo.status}, ${demo.recipients.length} recipients) -> /studio/projects/${id}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
