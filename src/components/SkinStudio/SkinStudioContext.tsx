import { useState, useCallback, ReactNode } from 'react';
import type { Skin } from '@/store/skins';
import { SkinStudioContext } from './SkinStudioContext.helpers';

export function SkinStudioProvider({ children }: { children: ReactNode }) {
  const [selectedSkin, setSelectedSkinState] = useState<Skin | null>(null);

  const setSelectedSkin = useCallback((skin: Skin | null) => {
    setSelectedSkinState(skin);
  }, []);

  return (
    <SkinStudioContext.Provider
      value={{
        selectedSkin,
        setSelectedSkin,
      }}
    >
      {children}
    </SkinStudioContext.Provider>
  );
}
