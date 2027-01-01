import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Folder, Search } from 'lucide-react';
import type { useProjectList } from '@/hooks/useProjectList';
import { transformProjectsToSearchItems } from '@/lib/api/projects';

interface ProjectSearchProps {
  /** The list as it is loaded. The search looks through that and asks for nothing. */
  list: ReturnType<typeof useProjectList>;
  /** Something changed since the list was read, and it was not read again yet. */
  outdated?: boolean;
  /** In the narrow rail: a button in place of the field, which opens the rail. */
  compact: boolean;
  onExpand?: () => void;
  onNavigate?: () => void;
}

export function ProjectSearch({ list, outdated = false, compact, onExpand, onNavigate }: ProjectSearchProps) {
  const id = useId();
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const wanted = useRef(false);
  const [text, setText] = useState('');
  const [shown, setShown] = useState(false);
  const [at, setAt] = useState(0);
  const query = text.trim().toLowerCase();
  const found = query
    ? transformProjectsToSearchItems(list.lastRead ?? []).filter(({ name }) => name.toLowerCase().includes(query))
    : [];
  const open = shown && !!query;
  const message = found.length
    ? undefined
    : !list.signedIn
      ? 'Connect your wallet to search your projects.'
      : (list.problem ??
        (list.projects && !outdated
          ? 'No project has that name.'
          : list.reading
            ? 'Loading your projects…'
            : 'The latest list of your projects is not here yet.'));

  // The keyboard moves the choice through a list that is longer than its box.
  const chosen = open && found.length ? id + Math.min(at, found.length - 1) : undefined;
  useEffect(() => {
    if (chosen) document.getElementById(chosen)?.scrollIntoView?.({ block: 'nearest' });
  }, [chosen]);

  useEffect(() => {
    if (compact || !wanted.current) return;
    wanted.current = false;
    input.current?.focus();
  }, [compact]);

  if (compact)
    return (
      <button
        type="button"
        className="ng-search-open"
        aria-label="Search projects"
        title="Search projects"
        onClick={() => {
          wanted.current = true;
          onExpand?.();
        }}
      >
        <Search aria-hidden="true" />
      </button>
    );

  const go = (href: string) => {
    setText('');
    navigate(href);
    onNavigate?.();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') setText('');
    if (!open || !found.length) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) setAt((before) => Math.min(Math.max(before + step, 0), found.length - 1));
    else if (event.key === 'Enter') go(found[Math.min(at, found.length - 1)].href);
    else return;
    event.preventDefault();
  };
  return (
    <div className="ng-search">
      <Search aria-hidden="true" />
      <input
        ref={input}
        type="text"
        role="combobox"
        aria-label="Search projects"
        placeholder="Search projects"
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={open && !!found.length}
        aria-controls={id}
        aria-activedescendant={chosen}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setAt(0);
          setShown(true);
        }}
        onFocus={() => setShown(true)}
        onBlur={() => setShown(false)}
        onKeyDown={onKeyDown}
      />
      {/* Pressing a result keeps the cursor in the field, so the list is still there when the press ends. */}
      <div className="ng-found" hidden={!open} onMouseDown={(event) => event.preventDefault()}>
        <ul id={id} role="listbox" aria-label="Projects found" hidden={!found.length}>
          {found.map(({ name, href }, index) => (
            <li key={href} id={id + index} role="option" aria-selected={id + index === chosen} onClick={() => go(href)}>
              <Folder aria-hidden="true" />
              <span>{name}</span>
            </li>
          ))}
        </ul>
        <p role="status">{open && message}</p>
      </div>
    </div>
  );
}
