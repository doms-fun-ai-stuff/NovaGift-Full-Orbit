import { lazy, Suspense } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { PublicGift } from '@/components/gift/PublicGift';
import { GiftExperience } from '@/components/gift/GiftExperience';
import { storedPresentationSchema } from '@/lib/presentation';

const Atelier = lazy(() => import('./studies/Atelier'));

// Vite development only. No envelope identity, network operations or wallet controls.
export default function GiftFixture() {
  const [query] = useSearchParams();
  if (query.get('study') === 'heirloom' || query.get('study') === 'signature')
    return (
      <PublicGift>
        <Suspense fallback={<p>Loading study…</p>}>
          <Atelier />
        </Suspense>
      </PublicGift>
    );
  const parsed = storedPresentationSchema.safeParse({
    version: 1,
    assetVersion: Number(query.get('edition') ?? 1),
    skin: query.get('skin') ?? 'vaporwave',
    wrap: query.get('wrap') ?? undefined,
    inside: query.get('inside') ?? undefined,
    reveal: query.get('reveal') ?? 'unfold',
    celebration: query.get('celebration') ?? 'starlight',
  });
  return (
    <PublicGift>
      <p className="nv-fixture">Development preview · Sample gift, no funds</p>
      {parsed.success ? (
        <GiftExperience
          key={query.toString()}
          design={parsed.data}
          amount="100"
          asset="XLM"
          message="Here’s to your next adventure!"
        >
          <Link className="nv-button secondary" to="/skins">
            Explore the collection
          </Link>
        </GiftExperience>
      ) : (
        <p role="alert">
          Unknown finish or effect. <Link to="/dev/gift">Reset preview</Link>
        </p>
      )}
    </PublicGift>
  );
}
