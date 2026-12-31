import { useState } from 'react';
import { Check, Heart, LockKeyhole, Layers3, LayoutGrid } from 'lucide-react';
import { families, skinIds, type SkinId } from '@/lib/presentation';
import { currentSkins, familyNames, familyOf, edition, finishKey, label } from '../gift/editions';
import { StaticGift } from '../gift/StaticGift';
import type { Editor } from '../gift/useDesign';
import { cardName, lockReason } from './lockReason';
import { UnlockProgress } from './UnlockProgress';
import './collection.css';
import { SkinDeck } from './SkinDeck';

export function SkinCatalog({ editor }: { editor: Editor }) {
  const { available, design, change, saved, favourites, aura } = editor;
  const active = familyOf(design);
  // The original designs are a list of their own, beside the four kinds of the collection.
  const original = design.assetVersion === 1;
  const inside = original ? skinIds : currentSkins(active);
  const choiceOf = (id: SkinId) =>
    original ? { assetVersion: 1 as const, skin: id, wrap: design.wrap } : edition(active, id);
  const [filter, setFilter] = useState('All');
  // The designs are dealt as a deck; the grid shows them all at once. The originals are many: they are first seen as a
  // grid, unless the page was opened at one of them (the bell, a saved default), which then stands in front.
  const [grids, setGrids] = useState({ kinds: false, originals: !original });
  const shown = original ? 'originals' : 'kinds';
  const grid = grids[shown];
  const matches = (mode: string) =>
    inside.filter((id) =>
      mode === 'Favourites'
        ? favourites.includes(finishKey(choiceOf(id)))
        : mode === 'All' || (mode === 'Unlocked') === available.includes(id)
    );
  const items = matches(filter);
  return (
    <section className="nv-collection" aria-label="Skin collection">
      <div className="nv-families" role="group" aria-label="Gift type">
        {families.map((f) => (
          <button
            key={f}
            type="button"
            aria-pressed={!original && active === f}
            onClick={() => {
              if (original || f !== active) change(edition(f));
              setFilter('All');
            }}
          >
            <StaticGift {...edition(f, f === 'card' ? 'starlight' : undefined)} />
            {familyNames[f]}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="nv-originals"
        aria-pressed={original}
        onClick={() => {
          if (!original) editor.chooseOriginal(skinIds[0]);
          setFilter('All');
        }}
      >
        Original designs
      </button>
      <div className="nv-collection-header">
        <h2>
          {original ? 'Original designs' : familyNames[active]} <span>{items.length}</span>
        </h2>
        <div className="nv-filter" role="group" aria-label="Filter skins">
          {['All', 'Unlocked', 'Locked', 'Favourites'].map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => {
                // The design on the stage is always one of those shown: a filter that leaves it out moves to its first.
                const next = matches(value);
                if (next.length && !next.some((id) => id === design.skin)) change(choiceOf(next[0]));
                setFilter(value);
              }}
            >
              {value}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="nova-icon"
          aria-label={grid ? 'Show deck' : 'Show grid'}
          title={grid ? 'Show deck' : 'Show grid'}
          disabled={!items.length}
          onClick={() => setGrids({ ...grids, [shown]: !grid })}
        >
          {grid ? <Layers3 size={16} /> : <LayoutGrid size={16} />}
        </button>
      </div>
      {!grid && items.length > 0 ? (
        <SkinDeck
          key={(original ? 'original' : active) + ':' + items.join(',')}
          editor={editor}
          items={items.map(choiceOf)}
        />
      ) : (
        <div className="nv-thumbnails" id="nv-skins">
          {items.map((id) => {
            const choice = choiceOf(id);
            const { name } = label(choice);
            const key = finishKey(choice);
            const selected = finishKey(design) === key;
            const locked = !available.includes(id);
            const equipped = !locked && saved && finishKey(saved) === key;
            return (
              <button
                className="nv-thumb"
                key={key}
                type="button"
                data-testid="skin-card"
                data-skin-id={id}
                data-locked={String(locked)}
                aria-pressed={selected}
                aria-label={cardName(choice, locked)}
                aria-description={
                  equipped ? 'Equipped for future gifts' : locked ? lockReason(aura, id) : undefined
                }
                onClick={() => {
                  change(choice);
                  const panel = document.querySelector('.nv-shop .nv-config');
                  if (
                    panel &&
                    window.matchMedia('(max-width: 760px)').matches &&
                    panel.getBoundingClientRect().top > window.innerHeight - 310
                  )
                    panel.scrollIntoView({ block: 'start' });
                }}
              >
                <span>
                  <StaticGift {...choice} />
                  {equipped && <small>Equipped</small>}
                  {favourites.includes(key) && (
                    <Heart className="nv-saved-heart" size={15} fill="currentColor" aria-hidden />
                  )}
                </span>
                <b>
                  {name}
                  {locked ? <LockKeyhole size={14} /> : selected ? <Check size={16} /> : null}
                </b>
                {locked && (
                  <em className="nv-thumb-lock">
                    <span data-testid="skin-lock-reason">{lockReason(aura, id)}</span>
                    <UnlockProgress aura={aura} id={id} />
                  </em>
                )}
              </button>
            );
          })}
          {!items.length && (
            <p className="nv-muted nv-empty">
              {filter === 'Favourites'
                ? 'Choose the heart on an unlocked finish to save it here.'
                : 'No matching finishes in this collection.'}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
