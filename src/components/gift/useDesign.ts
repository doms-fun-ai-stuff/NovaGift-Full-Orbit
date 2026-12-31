import { useEffect, useState } from 'react';
import { edition, editionKeys, familyOf, finishKey } from './editions';
import { DEFAULT_SKIN, useSkins, type SkinId } from '@/store/skins';
import { useAura } from '@/hooks/useAura';
import {
  currentEdition,
  newPresentationSchema,
  selectedSkins,
  skinIds,
  storedPresentationSchema,
  studio3D,
  type Presentation,
} from '@/lib/presentation';

const defaultKey = 'nova.gift.default';
const favouritesKey = 'nova.gift.favourites';
function readFavourites() {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(favouritesKey) ?? '[]');
    if (Array.isArray(stored))
      return [...skinIds, ...editionKeys].filter((id) => stored.includes(id));
  } catch {
    /* Storage may be unavailable. */
  }
  return [];
}

export const starter: Presentation = {
  skin: DEFAULT_SKIN,
  version: 1,
  assetVersion: 1,
  celebration: 'starlight',
  reveal: 'unfold',
};

/**
 * A design the sender can still change: this device's saved default, or one handed to the
 * editor. It is taken only if it is a design this application knows, and then moved to the
 * edition a new gift is issued in, so the editor never holds a design that is no longer
 * issued. A gift that was issued is never passed through here: it keeps its edition.
 *
 * The saved default is kept under a storage key the design preview application also writes.
 * Whatever is found there goes through this same reading: a design of the collection is used
 * like the visitor's own choice (still subject to the points check), anything else is ignored.
 */
export function readDraft(input: unknown): Presentation | undefined {
  const parsed = storedPresentationSchema.safeParse(input);
  if (!parsed.success) return;
  const design = { ...parsed.data };
  if (design.assetVersion === 1) return design;
  const family = familyOf(design);
  // A retired postcard gives way to the first free postcard of the collection.
  const skin = currentEdition(family, design.skin) ? design.skin : family === 'card' ? 'silver' : undefined;
  return ribboned({ ...design, ...edition(family, skin) });
}

/** Only the two gifts of edition 4 have a ribbon that carries an initial: on any other design it is dropped. */
function ribboned(design: Presentation): Presentation {
  if (design.initial === undefined || design.assetVersion === 4) return design;
  const rest = { ...design };
  delete rest.initial;
  return rest;
}

export function readDefault(): Presentation | undefined {
  try {
    const stored = readDraft(JSON.parse(localStorage.getItem(defaultKey) ?? 'null'));
    if (stored) return stored;
    const old =
      localStorage.getItem('soro.skin.sealed') ?? localStorage.getItem('soro.selectedSkin');
    const inside =
      localStorage.getItem('soro.skin.linked') === 'false'
        ? localStorage.getItem('soro.skin.opened')
        : null;
    const legacy = newPresentationSchema.safeParse({
      ...starter,
      skin: old,
      inside: inside ?? undefined,
    });
    if (legacy.success) return legacy.data;
  } catch {
    /* Storage can be disabled. */
  }
}

// A design is an unsaved draft until the dedicated default or send action.
// Unlocks are the server's (Aura Points); it rechecks every gated skin on save.
export function useDesign(
  initial?: unknown,
  fallback: Presentation = { ...starter, ...edition('wax') }
) {
  const [saved, setSaved] = useState(readDefault);
  const [favourites, setFavourites] = useState(readFavourites);
  const [draft, set] = useState<Presentation>(() => {
    const current = readDraft(initial) ?? saved ?? fallback;
    return studio3D ? current : { ...current, reveal: 'instant', celebration: 'none' };
  });
  // Original keepsakes have no wrap. Remember the last original wrapping in
  // the editor only, so browsing away restores it without sending it.
  const design =
    draft.assetVersion === 1 && draft.skin === 'heirloom' ? { ...draft, wrap: undefined } : draft;
  const chooseOriginal = (skin: SkinId) => {
    setNotice('');
    set((old) => ({
      ...old,
      assetVersion: 1,
      initial: undefined,
      skin,
      wrap: old.assetVersion === 1 ? old.wrap : skin === 'signature' ? 'wax' : 'envelope',
    }));
  };
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState('');
  const aura = useAura();
  const hydrate = useSkins((s) => s.hydrate);
  useEffect(() => hydrate(), [hydrate]);
  const available = skinIds.filter((id) => aura.isUnlocked(id));
  const allowed = selectedSkins(design).every((id) => available.includes(id));
  const toggleFavourite = () => {
    if (!available.includes(design.skin)) return;
    const key = finishKey(design);
    const next = favourites.includes(key)
      ? favourites.filter((id) => id !== key)
      : [...favourites, key];
    try {
      localStorage.setItem(favouritesKey, JSON.stringify(next));
      setFavourites(next);
      setNotice('');
    } catch {
      setNotice('Enable browser storage to save favourites.');
    }
  };
  const check = async () => {
    if (checking) return;
    setChecking(true);
    try {
      await aura.signIn();
      setNotice('Signed in. Your Aura Points decide which finishes you can use.');
    } catch {
      setNotice('Could not sign in. Connect your wallet and try again.');
    } finally {
      setChecking(false);
    }
  };
  const change = (value: Partial<Presentation>) => {
    setNotice('');
    set((old) => ribboned({ ...old, ...value }));
  };
  const useChoice = (choice: Presentation) => {
    setNotice('');
    set(ribboned(choice));
  };
  const save = () => {
    if (!allowed) return;
    try {
      localStorage.setItem(defaultKey, JSON.stringify(design));
      const store = useSkins.getState();
      store.setLinked(!design.inside);
      store.setSelectedFor('sealed', design.skin);
      if (design.inside) store.setSelectedFor('opened', design.inside);
      setSaved(design);
      setNotice('Saved for future gifts on this device.');
    } catch {
      setNotice('Enable browser storage to save a default.');
    }
  };
  return {
    design,
    saved,
    favourites: favourites.filter((key) => available.includes(key.split(':').pop() as SkinId)),
    toggleFavourite,
    save,
    change,
    useChoice,
    chooseOriginal,
    available,
    allowed,
    check,
    checking,
    notice,
    aura,
  };
}
export type Editor = ReturnType<typeof useDesign>;
