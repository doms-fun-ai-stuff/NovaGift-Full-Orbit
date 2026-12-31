import { skinIds, type SkinId } from '@/lib/presentation';
import { currentSkins, edition, familyOf, familyNames, label } from './editions';
import type { Editor } from './useDesign';
import { finishes } from './finish';

export function SkinSelect({
  editor,
  inspect = false,
  expanded = false,
}: {
  editor: Editor;
  inspect?: boolean;
  expanded?: boolean;
}) {
  const { design, change, available } = editor;
  const family = familyOf(design);
  const current = design.assetVersion !== 1;
  const option = (id: SkinId, original: boolean) => {
    const locked = !available.includes(id);
    const name = original ? finishes[id].name : label(edition(family, id)).name;
    return (
      <option key={id} value={original ? 'original:' + id : id} disabled={locked && !inspect}>
        {name}
        {locked ? ' (locked)' : original && editor.favourites.includes(id) ? ' ★' : ''}
      </option>
    );
  };
  return (
    <label className="nv-row-label">
      Skin
      <select
        value={current ? design.skin : 'original:' + design.skin}
        onChange={(e) => {
          const value = e.target.value;
          if (value.startsWith('original:')) {
            editor.chooseOriginal(value.slice(9) as SkinId);
          } else change(edition(family, value as SkinId));
        }}
      >
        {(!expanded || current) && (
          <optgroup label={familyNames[family]}>
            {currentSkins(family).map((id) => option(id, false))}
          </optgroup>
        )}
        {((inspect && !expanded) || !current) && (
          <optgroup label="Original designs">{skinIds.map((id) => option(id, true))}</optgroup>
        )}
      </select>
    </label>
  );
}
