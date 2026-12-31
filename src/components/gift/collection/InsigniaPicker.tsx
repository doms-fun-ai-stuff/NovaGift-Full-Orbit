import { ChevronDown, Music2 } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { specialGift } from './designs';
import type { Editor } from '../useDesign';
import './personal.css';

export function InsigniaPicker({ editor }: { editor: Editor }) {
  const [expanded, setExpanded] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const gift = specialGift(editor.design);
  if (!gift) return null;
  const initial = editor.design.initial;
  const vinyl = gift === 'midnight-vinyl';
  function choose(letter?: string) {
    editor.change({ initial: letter });
    setExpanded(false);
    if (letter) button.current?.focus({ preventScroll: true });
  }
  return (
    <div
      className="nv-personal"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && expanded) {
          e.stopPropagation();
          e.preventDefault();
          setExpanded(false);
          button.current?.focus();
        }
      }}
    >
      <div role="group" aria-label="Ribbon detail" className="nv-detail">
        <span>Ribbon detail</span>
        <div>
          <button type="button" aria-pressed={!initial} onClick={() => choose()}>
            {vinyl ? (
              <>
                <Music2 size={15} />
                Note
              </>
            ) : (
              'Logo'
            )}
          </button>
          <button
            ref={button}
            type="button"
            aria-expanded={expanded}
            aria-controls={id}
            aria-pressed={!!initial}
            onClick={() => setExpanded(!expanded)}
          >
            {initial ? 'Initial · ' + initial : 'Initial'} <ChevronDown size={14} />
          </button>
        </div>
      </div>
      {expanded && (
        <div id={id} className="nv-letters" role="group" aria-label="Choose a ribbon initial">
          {Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ', (letter) => (
            <button
              key={letter}
              type="button"
              aria-label={'Initial ' + letter}
              aria-pressed={letter === initial}
              onClick={() => choose(letter)}
            >
              {letter}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}