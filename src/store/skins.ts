import { create } from 'zustand';
import type { ShaderSettings } from '../components/skins/GradientShader';
import { isFreeSkin } from '../../server/src/config/skins';
import { skinIds, type SkinId } from '@/lib/presentation';
export type { SkinId } from '@/lib/presentation';

/*
 * The skin catalogue: names and artwork. Whether a host has unlocked a skin,
 * and at how many Aura Points, is the server's decision (GET /api/aura, read
 * through useAura); nothing here counts sends or grants unlocks.
 */

export type AnimationKind = 'none' | 'shimmer' | 'stars' | 'pulse' | 'camo';

export type Skin = {
  id: SkinId;
  name: string;
  settings: ShaderSettings;
  animation?: AnimationKind;
};

// --- presets ---
export const PRESET_SKINS: Skin[] = [
  // Free starters
  {
    id: 'silver',
    name: 'Silver',
    settings: { angle: 35, noise: 0.1, stops: ['#EEEFF3', '#D5D8E0', '#B8BEC9', '#F7F9FF'] },
    animation: 'none',
  },
  {
    id: 'amethyst',
    name: 'Amethyst',
    settings: { angle: 24, noise: 0.1, stops: ['#B980FF', '#8733FF', '#6C28CC', '#E0C2FF'] },
    animation: 'none',
  },
  {
    id: 'vaporwave',
    name: 'Vaporwave',
    settings: { angle: 18, noise: 0.12, stops: ['#00E5E5', '#8A2BE2', '#FF66CC', '#00BBF9'] },
    animation: 'none',
  },
  {
    id: 'coral',
    name: 'Coral',
    settings: { angle: 22, noise: 0.08, stops: ['#FF7A59', '#FF9E80', '#FF6F91', '#FFC3A0'] },
    animation: 'none',
  },
  {
    id: 'iceglass',
    name: 'Iceglass',
    settings: { angle: 16, noise: 0.06, stops: ['#E6F2FF', '#CFE8FF', '#B3DAFF', '#EAF3FF'] },
    animation: 'none',
  },
  {
    id: 'pixelMint',
    name: 'Pixel Mint',
    settings: { angle: 12, noise: 0.14, stops: ['#D1FFF3', '#A1FFE0', '#6FFFD9', '#E1FFF8'] },
    animation: 'none',
  },

  {
    id: 'signature',
    name: 'Signature',
    settings: { angle: 30, noise: 0.11, stops: ['#e2c398', '#fff6e6', '#f8e7cd', '#f3dbba'] },
    animation: 'none',
  },
  {
    id: 'heirloom',
    name: 'Heirloom',
    settings: { angle: 30, noise: 0.04, stops: ['#006353', '#08b88d', '#073044', '#e3ac51'] },
    animation: 'none',
  },

  // Unlocked with Aura Points
  {
    id: 'holoBlue',
    name: 'Holo Blue',
    settings: { angle: 28, noise: 0.08, stops: ['#1E2FFF', '#4E6BFF', '#7AA2FF', '#C1D3FF'] },
    animation: 'shimmer',
  },
  {
    id: 'cameo',
    name: 'Cameo',
    settings: { angle: 20, noise: 0.12, stops: ['#606C38', '#283618', '#B7B78A', '#3A5A40'] },
    animation: 'camo',
  },
  {
    id: 'emerald',
    name: 'Emerald',
    settings: { angle: 20, noise: 0.1, stops: ['#00D49A', '#00B37E', '#089E78', '#34F2B3'] },
    animation: 'none',
  },
  {
    id: 'sunset',
    name: 'Sunset',
    settings: { angle: 15, noise: 0.12, stops: ['#FF9A1A', '#FF6A00', '#FF3D6E', '#8A64FF'] },
    animation: 'pulse',
  },
  {
    id: 'starlight',
    name: 'Starlight',
    settings: { angle: 14, noise: 0.06, stops: ['#0A1433', '#162447', '#1F4068', '#1B1B2F'] },
    animation: 'stars',
  },
  {
    id: 'auroraUnique',
    name: 'Aurora',
    settings: { angle: 18, noise: 0.08, stops: ['#7F5BFF', '#FF6EC7', '#FFD166', '#4BC0C8'] },
    animation: 'pulse',
  },

  {
    id: 'solarFlare',
    name: 'Solar Flare',
    settings: { angle: 26, noise: 0.1, stops: ['#FFB703', '#FD632F', '#FF3D00', '#FFE5A5'] },
    animation: 'pulse',
  },
  {
    id: 'lumenBeam',
    name: 'Lumen Beam',
    settings: { angle: 30, noise: 0.08, stops: ['#1D2BFF', '#3F5CFF', '#7AA2FF', '#E6EEFF'] },
    animation: 'shimmer',
  },
  {
    id: 'obsidian',
    name: 'Obsidian Gold',
    settings: { angle: 12, noise: 0.06, stops: ['#151923', '#2B3142', '#111722', '#2E3445'] },
    animation: 'none',
  },
];

export const DEFAULT_SKIN: SkinId = 'vaporwave';

/**
 * Free skins need no sign-in. Read from the server's own threshold table, so a
 * signed-out visitor sees the same free set the server enforces.
 */
export const isStarterSkin = (id: SkinId): boolean => isFreeSkin(id);

export function skinName(id: string): string {
  return PRESET_SKINS.find((skin) => skin.id === id)?.name ?? id;
}

export type SkinSide = 'sealed' | 'opened';

type SkinState = {
  presets: Skin[];
  selectedSealedId: SkinId;
  selectedOpenedId: SkinId;
  linked: boolean;
  setSelectedFor: (side: SkinSide, id: SkinId) => void;
  setLinked: (v: boolean) => void;
  getById: (id: SkinId) => Skin | undefined;
  hydrate: () => void;
  // Legacy support
  selectedId: SkinId;
  setSelected: (id: SkinId) => void;
};

export const useSkins = create<SkinState>((set, get) => ({
  presets: PRESET_SKINS,
  selectedSealedId: DEFAULT_SKIN,
  selectedOpenedId: DEFAULT_SKIN,
  linked: true,

  setSelectedFor: (side, id) => {
    const { linked } = get();
    if (linked) {
      // Update both sides when linked
      set({ selectedSealedId: id, selectedOpenedId: id });
      localStorage.setItem('soro.skin.sealed', id);
      localStorage.setItem('soro.skin.opened', id);
    } else {
      // Update only the requested side
      if (side === 'sealed') {
        set({ selectedSealedId: id });
        localStorage.setItem('soro.skin.sealed', id);
      } else {
        set({ selectedOpenedId: id });
        localStorage.setItem('soro.skin.opened', id);
      }
    }
  },

  setLinked: (v) => {
    set({ linked: v });
    localStorage.setItem('soro.skin.linked', JSON.stringify(v));
    // If linking, sync opened to sealed
    if (v) {
      const { selectedSealedId } = get();
      set({ selectedOpenedId: selectedSealedId });
      localStorage.setItem('soro.skin.opened', selectedSealedId);
    }
  },

  getById: (id) => {
    return PRESET_SKINS.find((skin) => skin.id === id);
  },


  hydrate: () => {
    // Reading an old preference is never a write or an equip operation.
    try {
      const read = (key: string) => skinIds.find(id => id === localStorage.getItem(key));
      const sealed = read('soro.skin.sealed') ?? read('soro.selectedSkin') ?? DEFAULT_SKIN;
      const linked = localStorage.getItem('soro.skin.linked') !== 'false';
      set({
        selectedSealedId: sealed,
        selectedOpenedId: linked ? sealed : read('soro.skin.opened') ?? sealed,
        linked,
      });
    } catch {
      // Denied storage or a corrupt preference leaves the in-memory defaults intact.
    }
  },

  // Legacy support for backward compatibility
  get selectedId() {
    return get().selectedSealedId;
  },
  setSelected: (id) => {
    get().setSelectedFor('sealed', id);
    get().setSelectedFor('opened', id);
  },
}));

// Helper hook for current skins
export const useCurrentSkins = () => {
  const { selectedSealedId, selectedOpenedId, getById } = useSkins.getState();
  return {
    sealed: getById(selectedSealedId),
    opened: getById(selectedOpenedId),
  };
};
