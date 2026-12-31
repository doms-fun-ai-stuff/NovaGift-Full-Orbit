import { useState } from 'react';
import type { ProjectKind } from '@/api/projects.api';
import { label } from '@/components/gift/editions';
import { readDefault, starter } from '@/components/gift/useDesign';
import type { AuraView } from '@/hooks/useAura';
import { readPresentation, selectedSkins, type Presentation } from '@/lib/presentation';
import type { WizardSuggestion } from '@/lib/runAgain';
import { DEFAULT_SKIN, PRESET_SKINS } from '@/store/skins';
import { skinProgress } from '@/utils/rewards';

type Option = { value: string; name: string; design: Presentation };

/** "locked · 50 AP, 30 to go", or just "locked" before the server's thresholds are known. */
function lockedSkinNote(minAuraPoints: number | undefined, auraPoints: number | undefined): string {
  if (minAuraPoints === undefined) return 'locked';
  const toGo = auraPoints === undefined ? '' : `, ${skinProgress(minAuraPoints, auraPoints).pointsToGo} to go`;
  return `locked · ${minAuraPoints} AP${toGo}`;
}

/**
 * The design a new project starts with: the one carried by Run it again, else the default this browser saved in Gift
 * Studio, else what a project of its kind gets when nobody chooses. A design the host has not unlocked is listed with
 * the points it needs and never chosen; the server refuses one too.
 */
export function useDesignPick(aura: AuraView, kind: ProjectKind | null, suggested?: WizardSuggestion | null) {
  const [own] = useState<Option | null>(() => {
    const design = suggested ? suggested.presentation : readDefault();
    if (!design) return null;
    // The initial on a ribbon is one person's, and everyone in the project gets this design.
    return { value: 'own', name: `${suggested ? 'As before' : 'Your default'}: ${label(design).name}`, design: { ...design, initial: undefined } };
  });
  const [picked, pick] = useState<string | null>(null);
  const unchosen = kind === 'STANDARD' ? readPresentation(null).skin : DEFAULT_SKIN;

  const all: Option[] = [...(own ? [own] : []), ...PRESET_SKINS.map(({ id, name }) => ({ value: id, name, design: { ...starter, skin: id } }))];
  const options = all.map((option) => {
    const locked = selectedSkins(option.design).find((id) => !aura.isUnlocked(id));
    const note = locked && lockedSkinNote(aura.lockOf(locked)?.minAuraPoints, aura.aura?.auraPoints);
    return { ...option, name: note ? `${option.name} (${note})` : option.name, locked: !!locked };
  });
  const free = (value: string | null | undefined) => options.find((option) => option.value === value && !option.locked);
  const chosen = free(picked) ?? free(own?.value) ?? free(suggested?.skin) ?? free(unchosen) ?? options[0];

  return { options, value: chosen.value, design: chosen.design, pick, unchosen: chosen.value === unchosen };
}
