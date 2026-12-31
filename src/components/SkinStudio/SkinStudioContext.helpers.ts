import { createContext, useContext } from 'react';
import type { Skin } from '@/store/skins';

export interface SkinStudioContextValue {
  selectedSkin: Skin | null;
  setSelectedSkin: (skin: Skin | null) => void;
}

export const SkinStudioContext = createContext<SkinStudioContextValue | null>(null);

export function useSkinStudio() {
  const context = useContext(SkinStudioContext);
  if (!context) {
    throw new Error('useSkinStudio must be used within SkinStudioProvider');
  }
  return context;
}
