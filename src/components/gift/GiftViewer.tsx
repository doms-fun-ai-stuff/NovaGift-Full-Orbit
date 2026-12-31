import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { skinIds, type Presentation } from '@/lib/presentation';
import type { Editor } from './useDesign';
import type { Study } from './stageModel';
import { GiftStage } from './GiftStage';
import { SkinSelect } from './SkinSelect';
import { WrapChoice } from './DesignControls';
import { currentSkins, edition, familyOf, label } from './editions';
import { useReveal } from './useReveal';
import { DisplayPicker } from './collection/DisplayPicker';
import { InsigniaPicker } from './collection/InsigniaPicker';

// One host moves into the native modal. Its canvas, textures, rotation and
// zoom survive the transition. No second renderer runs behind the dialog.
export function GiftViewer({
  design,
  editor,
  inspect = false,
  study,
}: {
  design: Presentation;
  editor?: Editor;
  inspect?: boolean;
  study?: Study;
}) {
  const home = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [host] = useState(() => document.createElement('div'));
  const [expanded, expand] = useState(false);
  const player = useReveal(design);
  // How the sender looks at the design: on nothing (White) or standing on the pale platform (Alabaster).
  // It belongs to this viewer alone. It is not part of the design, is not saved, and is never sent.
  const [platform, setPlatform] = useState(false);
  useLayoutEffect(() => () => host.remove(), [host]);
  const { reset } = player;
  useLayoutEffect(
    () => reset(),
    [
      reset,
      design.assetVersion,
      design.wrap,
      design.skin,
      design.inside,
      design.celebration,
      design.reveal,
    ]
  );
  useLayoutEffect(() => {
    const el = dialog.current!;
    const parent = home.current!;
    if (expanded) {
      parent.style.height = host.offsetHeight + 'px';
      el.showModal();
      el.querySelector('.nv-showroom-body')!.append(host);
    } else {
      parent.append(host);
      parent.style.removeProperty('height');
      if (el.open) {
        el.close();
        host
          .querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')
          ?.focus({ preventScroll: true });
      }
    }
  }, [expanded, host]);

  const choices = (design.assetVersion !== 1 ? currentSkins(familyOf(design)) : skinIds).filter(
    (id) => inspect || editor?.available.includes(id)
  );
  const cycle = (by: number) => {
    const i = choices.indexOf(design.skin);
    const skin = choices[(i + by + choices.length) % choices.length];
    if (!skin) return;
    if (design.assetVersion !== 1) editor?.change(edition(familyOf(design), skin));
    else editor?.chooseOriginal(skin);
  };
  // Only the collection's models can stand on the platform, and only the two gifts of edition 4 have a ribbon.
  const details = editor && design.assetVersion >= 3 && (
    <>
      <DisplayPicker platform={platform} change={setPlatform} />
      <InsigniaPicker editor={editor} />
    </>
  );
  return (
    <>
      <div className="nv-inline" ref={home} />
      {!expanded && details}
      {editor && !inspect && <WrapChoice editor={editor} />}
      <dialog
        className="nv-showroom"
        ref={dialog}
        aria-label="Gift showroom"
        onCancel={(e) => {
          e.preventDefault();
          expand(false);
        }}
      >
        <header>
          <div>
            <h2>{label(design).name}</h2>
            <p className="nv-muted">
              {label(design).material}
              {editor && !editor.allowed ? ' · Locked preview' : ''}
            </p>
          </div>
          <button
            type="button"
            className="nova-icon"
            aria-label="Close showroom"
            onClick={() => expand(false)}
          >
            <X size={22} />
          </button>
        </header>
        <div className="nv-showroom-body" />
        {expanded && details}
        {expanded && editor && (
          <footer>
            <WrapChoice editor={editor} />
            <button
              type="button"
              className="nova-icon"
              aria-label="Previous skin"
              onClick={() => cycle(-1)}
            >
              <ChevronLeft />
            </button>
            <SkinSelect editor={editor} inspect={inspect} expanded />
            <button
              type="button"
              className="nova-icon"
              aria-label="Next skin"
              onClick={() => cycle(1)}
            >
              <ChevronRight />
            </button>
          </footer>
        )}
      </dialog>
      {createPortal(
        <GiftStage
          study={study}
          design={design}
          player={player}
          demo={true}
          platform={platform && !!editor}
          onExpand={
            typeof HTMLDialogElement !== 'undefined' &&
            typeof HTMLDialogElement.prototype.showModal === 'function'
              ? () => expand(true)
              : undefined
          }
        />,
        host
      )}
    </>
  );
}
