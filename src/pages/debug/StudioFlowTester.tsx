import { useEffect, useMemo, useState } from 'react';
import { EnvelopeCard } from '@/components/ui/EnvelopeCard';
import { useSkins, type SkinId } from '@/store/skins';

type AssetCode = 'USDC' | 'XLM' | 'EURC';

export default function StudioFlowTester() {
  const skins = useSkins();
  const [amountCents, setAmountCents] = useState<number>(2500);
  const [asset, setAsset] = useState<AssetCode>('USDC');
  const [toLabel, setToLabel] = useState<string>('GRECIPIENT...');
  const [fromLabel, setFromLabel] = useState<string>('GSENDER...');
  const [animateAmount, setAnimateAmount] = useState<boolean>(true);
  const [openingFx, setOpeningFx] = useState<boolean>(false);

  useEffect(() => {
    skins.hydrate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Note: skins.getById is stable, only re-compute when selected IDs change
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const sealedSkin = useMemo(() => skins.getById(skins.selectedSealedId), [skins.selectedSealedId]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const openedSkin = useMemo(() => skins.getById(skins.selectedOpenedId), [skins.selectedOpenedId]);

  const resetDefaults = () => {
    skins.setLinked(true);
    skins.setSelectedFor('sealed', 'holoBlue');
    skins.setSelectedFor('opened', 'holoBlue');
    setAmountCents(2500);
    setAsset('USDC');
    setAnimateAmount(true);
    setOpeningFx(false);
  };

  return (
    <div className="max-w-5xl mx-auto p-4">
      <h1 className="text-2xl font-bold text-gray-900 mb-4">Studio Flow Tester</h1>

      <div className="bg-white rounded-lg shadow p-4 mb-6">
        <h2 className="text-lg font-semibold text-gray-800 mb-3">Controls</h2>
        <div className="grid md:grid-cols-3 gap-3 text-sm">
          <div>
            <label className="block text-xs text-gray-600 mb-1">Amount (USD cents)</label>
            <input
              type="number"
              className="w-full px-2 py-1 border rounded"
              value={amountCents}
              onChange={(e) => setAmountCents(Math.max(0, parseInt(e.target.value || '0')))}
            />
          </div>
          <div>
            <label className="block text-xs text-gray-600 mb-1">Asset</label>
            <select
              className="w-full px-2 py-1 border rounded"
              value={asset}
              onChange={(e) => setAsset(e.target.value as AssetCode)}
            >
              <option value="USDC">USDC</option>
              <option value="XLM">XLM</option>
              <option value="EURC">EURC</option>
            </select>
          </div>
          <div className="flex items-center gap-2">
            <label className="text-xs text-gray-600">Animate amount</label>
            <input
              type="checkbox"
              checked={animateAmount}
              onChange={(e) => setAnimateAmount(e.target.checked)}
            />
          </div>
          <div className="flex items-center gap-2">
            <label className="text-xs text-gray-600">Opening FX</label>
            <input
              type="checkbox"
              checked={openingFx}
              onChange={(e) => setOpeningFx(e.target.checked)}
            />
          </div>
          <div>
            <label className="block text-xs text-gray-600 mb-1">To label</label>
            <input
              type="text"
              className="w-full px-2 py-1 border rounded"
              value={toLabel}
              onChange={(e) => setToLabel(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-xs text-gray-600 mb-1">From label</label>
            <input
              type="text"
              className="w-full px-2 py-1 border rounded"
              value={fromLabel}
              onChange={(e) => setFromLabel(e.target.value)}
            />
          </div>
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          <button className="px-3 py-2 bg-gray-700 text-white rounded" onClick={resetDefaults}>
            Reset Defaults
          </button>
          <label className="flex items-center gap-2 px-3 py-2 border rounded">
            <input
              type="checkbox"
              checked={skins.linked}
              onChange={(e) => skins.setLinked(e.target.checked)}
            />
            <span className="text-sm">Link sealed/opened skins</span>
          </label>
        </div>
      </div>

      <div className="grid md:grid-cols-2 gap-6">
        <div className="bg-white rounded-lg shadow p-4">
          <h3 className="text-sm font-semibold text-gray-800 mb-3">Sealed Preview</h3>
          <div className="grid gap-3 text-sm">
            <select
              className="px-2 py-1 border rounded"
              value={skins.selectedSealedId}
              onChange={(e) => skins.setSelectedFor('sealed', e.target.value as SkinId)}
            >
              {skins.presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <div className="mt-1">
              <EnvelopeCard
                variant="sealed"
                usdCents={amountCents}
                asset={asset}
                toLabel={toLabel}
                fromLabel={fromLabel}
                skin={sealedSkin}
                openingFx={openingFx}
              />
            </div>
          </div>
        </div>

        <div className="bg-white rounded-lg shadow p-4">
          <h3 className="text-sm font-semibold text-gray-800 mb-3">Opened Preview</h3>
          <div className="grid gap-3 text-sm">
            <select
              className="px-2 py-1 border rounded"
              value={skins.selectedOpenedId}
              onChange={(e) => skins.setSelectedFor('opened', e.target.value as SkinId)}
            >
              {skins.presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <div className="mt-1">
              <EnvelopeCard
                variant="opened"
                usdCents={amountCents}
                asset={asset}
                toLabel={toLabel}
                fromLabel={fromLabel}
                skin={openedSkin}
                animateAmount={animateAmount}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
