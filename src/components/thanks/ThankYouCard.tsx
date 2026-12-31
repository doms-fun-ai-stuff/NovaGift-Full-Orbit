import { useState, type ReactNode } from 'react';
import { StaticGift } from '@/components/gift/StaticGift';
import { useMotionPreference } from '@/components/gift/useMotionPreference';
import { readPresentation } from '@/lib/presentation';
import './thanks.css';

/**
 * A small card with the gift's artwork beside its content. The artwork is the existing still
 * rendering of the gift's design (StaticGift), so it needs no 3D and never moves; only the card's
 * short entrance is animated, and not at all with reduced motion. `gift` is anything that carries
 * the gift's `presentation`; without it the card has no artwork.
 */
export function ThankYouCard({
  gift,
  testId,
  children,
}: {
  gift?: { presentation?: unknown } | null;
  testId?: string;
  children: ReactNode;
}) {
  // Motion is on only when neither the device (prefers-reduced-motion) nor the app's "Motion off" choice asks
  // for stillness: the one motion setting, read only, and as it stood when the card appeared (a card already on
  // the page does not play its entrance because the setting changed).
  const [motion] = useState(useMotionPreference('recipient').enabled);
  const design = gift ? readPresentation(gift) : null;
  return (
    <div
      data-testid={testId}
      data-motion={motion ? 'on' : 'off'}
      className="ng-thanks-card"
    >
      {design && (
        <div className="ng-thanks-art" data-testid="thanks-art" data-skin={design.skin} aria-hidden="true">
          <StaticGift assetVersion={design.assetVersion} wrap={design.wrap} skin={design.skin} inside={design.inside} />
        </div>
      )}
      <div className="ng-thanks-body space-y-2">{children}</div>
    </div>
  );
}
