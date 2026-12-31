import { useMemo, useState } from 'react';
import type { Presentation, SkinId } from '@/lib/presentation';
import { artwork } from './artwork';
import { familyOf, poster } from './editions';
import { finishes } from './finish';

export function StaticGift({
  skin,
  assetVersion = 1,
  wrap,
  designPreview = false,
  inside,
  back = false,
  opened = false,
  loading,
}: {
  skin: SkinId;
  assetVersion?: Presentation['assetVersion'];
  wrap?: Presentation['wrap'];
  designPreview?: boolean;
  inside?: SkinId;
  back?: boolean;
  opened?: boolean;
  loading?: 'eager' | 'lazy';
}) {
  const layers = useMemo(() => {
    // Every edition but the original set has its own still pictures.
    if (assetVersion !== 1)
      return [poster(familyOf({ skin, assetVersion, wrap }), skin, opened, back, assetVersion)];
    if (skin === 'heirloom') {
      const face = opened ? (back ? '-reverse' : '-open') : back ? '-back' : '';
      return ['/gifts/heirloom-v1' + face + '.webp'];
    }
    if (wrap === 'present') return [artwork(skin, 'sealed', wrap, opened, inside)];
    if (skin === 'signature') {
      const face = opened ? (back ? 'reverse' : 'open') : back ? 'back' : (wrap ?? 'wax');
      return ['/gifts/signature-v1-' + face + '.webp'];
    }
    if (back) return [artwork(skin, 'back')];
    if (!opened) return [artwork(skin, designPreview ? 'previewSealed' : 'sealed', wrap)];
    return [
      artwork(skin, 'lining'),
      artwork(inside ?? skin, 'note'),
      artwork(skin, designPreview ? 'previewPocket' : 'pocket'),
    ];
  }, [skin, inside, wrap, opened, back, designPreview, assetVersion]);
  const [failed, setFailed] = useState<string>();
  return failed === layers[0] ? (
    <span
      aria-hidden="true"
      className="nv-paper"
      style={{ background: `linear-gradient(125deg,${finishes[skin].colors.join(',')})` }}
    >
      <span>✦</span>
    </span>
  ) : layers.length === 1 ? (
    <img
      className={assetVersion === 1 && skin === 'heirloom' ? 'nv-keepsake' : undefined}
      style={
        assetVersion === 1 && back && wrap === 'present' ? { transform: 'scaleX(-1)' } : undefined
      }
      alt=""
      draggable="false"
      loading={loading}
      src={layers[0]}
      onError={() => setFailed(layers[0])}
    />
  ) : (
    <span className="nv-flat-open" aria-hidden="true">
      {layers.map((src, i) => (
        <img key={i} alt="" draggable="false" src={src} onError={() => setFailed(layers[0])} />
      ))}
    </span>
  );
}
