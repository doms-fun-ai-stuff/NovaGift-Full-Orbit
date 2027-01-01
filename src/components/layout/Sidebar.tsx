import { useEffect, useId, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { ArrowUpRight, BookOpen, Bug, ChevronDown, Layers, LayoutGrid, Plus } from 'lucide-react';
import { useMotionPreference } from '@/components/gift/useMotionPreference';
import { detectPersona, orderedNav, type NavItem } from '@/config/nav';
import { useProjectList } from '@/hooks/useProjectList';
import { useListOutdated } from './useListOutdated';
import { Brand } from './Brand';
import { ProjectSearch } from './ProjectSearch';
import './rail.css';

interface SidebarProps {
  /** Called when a link is followed: the phone's drawer closes on it. */
  onNavigate?: () => void;
  /** The narrow rail: icons, with the same names. */
  compact?: boolean;
  /** Not on the screen: a phone has the drawer in its place. */
  hidden?: boolean;
  onExpand?: () => void;
  /** In the drawer: the entry of the profile, for which a phone's header has no room. */
  profile?: { face: ReactNode; open: () => void };
}

export const Sidebar = ({ onNavigate, compact = false, hidden = false, onExpand, profile }: SidebarProps) => {
  const id = useId();
  const { pathname } = useLocation();
  const motion = useMotionPreference('recipient').enabled;
  const [navigation] = useState(() => orderedNav(detectPersona()));
  const [groupOpen, setGroupOpen] = useState(true);
  // The Projects page's own list: one read for that page, this rail and the search in it.
  // Folded or hidden it shows neither the count nor the search, and reads nothing.
  const list = useProjectList({ needed: !compact && !hidden });
  // A gift was sent or a project made or deleted since the list was read: no figure of before, unless its reason stands here.
  const outdated = useListOutdated(!compact && !hidden && list.signedIn);
  const studio = navigation.find((item) => item.id === 'studio')?.children ?? [];
  const settings = navigation.find((item) => item.id === 'settings');
  const links = navigation.filter((item) => !['studio', 'settings', 'create'].includes(item.id));
  const inStudio = studio.some((item) => pathname.startsWith(item.path!));
  const showGroup = groupOpen || compact;
  useEffect(() => {
    if (inStudio) setGroupOpen(true);
  }, [inStudio, pathname]);

  const row = ({ id: item, path, label, icon }: Pick<NavItem, 'id' | 'path' | 'label' | 'icon'>) => {
    const count = item === 'projects' && !compact && (!outdated || list.problem) ? list.lastRead?.length : undefined;
    return (
      <NavLink
        key={item}
        className="ng-row"
        to={path!}
        end={item !== 'projects'}
        onClick={onNavigate}
        aria-label={label}
        aria-describedby={count === undefined ? undefined : id + 'count'}
        title={compact ? label : undefined}
      >
        <span className="ng-icon">{icon}</span>
        <span className="ng-label">{label}</span>
        {count !== undefined && (
          <span className="ng-count" id={id + 'count'}>
            {count}
            <span className="sr-only">{count === 1 ? ' project' : ' projects'}</span>
          </span>
        )}
      </NavLink>
    );
  };

  return (
    <aside className="ng-menu" data-compact={compact} data-motion={motion}>
      <div className="ng-mast">
        <div onClick={onNavigate}>
          <Brand compact to="/home" />
        </div>
        <ProjectSearch list={list} outdated={outdated} compact={compact} onExpand={onExpand} onNavigate={onNavigate} />
      </div>
      <Link className="ng-cover" to="/studio/projects" onClick={onNavigate} inert={compact} aria-hidden={compact}>
        <span>
          <strong>Studio Projects</strong>
          <small>View all projects</small>
        </span>
        <ArrowUpRight size={18} aria-hidden="true" />
      </Link>
      {list.problem && !compact && (
        <p className="ng-problem" role="status">
          {list.problem}
        </p>
      )}
      <nav aria-label="Main">
        {row({ id: 'overview', path: '/overview', label: 'Overview', icon: <LayoutGrid /> })}
        <button
          type="button"
          className="ng-disclosure"
          aria-expanded={showGroup}
          aria-controls={id}
          aria-current={inStudio && !showGroup ? 'true' : undefined}
          onClick={() => setGroupOpen(!groupOpen)}
        >
          <Layers aria-hidden="true" />
          Studio
          <ChevronDown aria-hidden="true" />
        </button>
        <div className="ng-group" id={id} data-open={showGroup}>
          <div inert={!showGroup}>{studio.map(row)}</div>
        </div>
        <div className="ng-links">
          {links.map(row)}
          {/* As the page itself (App.tsx): not in a build. */}
          {import.meta.env.DEV && import.meta.env.VITE_ENABLE_DEBUG === 'true' &&
            row({ id: 'debug', path: '/debug', label: 'Debug tools', icon: <Bug /> })}
          {profile && (
            <button type="button" className="ng-row" aria-haspopup="dialog" onClick={profile.open}>
              <span className="ng-icon">{profile.face}</span>
              <span className="ng-label">My profile</span>
            </button>
          )}
        </div>
      </nav>
      <footer>
        <div className="ng-tools">
          {row({ id: 'guide', path: '/guide', label: 'Guide', icon: <BookOpen /> })}
          {settings && row(settings)}
        </div>
        <NavLink className="ng-create" to="/create" end onClick={onNavigate} title={compact ? 'Create' : undefined}>
          <Plus size={20} aria-hidden="true" />
          <span className="ng-label">Create</span>
        </NavLink>
      </footer>
    </aside>
  );
};
