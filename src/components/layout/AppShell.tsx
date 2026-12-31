import { PropsWithChildren, useState, useEffect } from 'react';
import { Menu, X, ChevronRight } from 'lucide-react';
import { NavLink, useLocation } from 'react-router-dom';
import { orderedNav, detectPersona, NavItem } from '@/config/nav';
import clsx from 'clsx';

// Navigation component used in both desktop and mobile views
function Navigation({ onItemClick, className }: { onItemClick?: () => void; className?: string }) {
  const location = useLocation();
  const [navigation, setNavigation] = useState<NavItem[]>([]);
  const [expandedItems, setExpandedItems] = useState<string[]>([]);

  useEffect(() => {
    const persona = detectPersona();
    const navItems = orderedNav(persona);
    setNavigation(navItems);

    // Auto-expand parent items if a child is active
    const path = location.pathname;
    const expanded: string[] = [];
    navItems.forEach((item) => {
      if (item.children) {
        const isChildActive = item.children.some((child) => child.path === path);
        if (isChildActive) {
          expanded.push(item.id);
        }
      }
    });
    setExpandedItems(expanded);
  }, [location.pathname]);

  const toggleExpanded = (id: string) => {
    setExpandedItems((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const renderNavItem = (item: NavItem, depth = 0) => {
    const isActive = item.path === location.pathname;
    const isExpanded = expandedItems.includes(item.id);
    const hasChildren = item.children && item.children.length > 0;

    return (
      <li key={item.id} className={depth > 0 ? 'ml-6' : ''}>
        {hasChildren ? (
          <div className="space-y-1">
            <button
              onClick={() => toggleExpanded(item.id)}
              className={clsx(
                'w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg transition-colors',
                'hover:bg-slate-100 dark:hover:bg-slate-800',
                isExpanded && 'bg-slate-50 dark:bg-slate-800/50'
              )}
            >
              <div className="flex items-center gap-3">
                <span className="text-slate-600 dark:text-slate-400">{item.icon}</span>
                <span className="font-medium text-slate-900 dark:text-slate-100">{item.label}</span>
                {item.badge && (
                  <span
                    className={clsx(
                      'text-xs px-1.5 py-0.5 rounded-full',
                      item.badge === 'new'
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900 dark:text-emerald-300'
                        : 'bg-amber-100 text-amber-700 dark:bg-amber-900 dark:text-amber-300'
                    )}
                  >
                    {item.badge}
                  </span>
                )}
              </div>
              <ChevronRight
                className={clsx(
                  'w-4 h-4 transition-transform text-slate-400',
                  isExpanded && 'rotate-90'
                )}
              />
            </button>
            {isExpanded && (
              <ul className="space-y-1">
                {item.children?.map((child) => renderNavItem(child, depth + 1))}
              </ul>
            )}
          </div>
        ) : item.path ? (
          <NavLink
            to={item.path}
            onClick={onItemClick}
            className={({ isActive }) =>
              clsx(
                'flex items-center gap-3 px-3 py-2 rounded-lg transition-colors',
                isActive
                  ? 'bg-sky-100 text-sky-900 dark:bg-sky-900/30 dark:text-sky-300'
                  : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
              )
            }
          >
            <span
              className={
                isActive ? 'text-sky-600 dark:text-sky-400' : 'text-slate-600 dark:text-slate-400'
              }
            >
              {item.icon}
            </span>
            <span className="font-medium">{item.label}</span>
            {item.badge && (
              <span
                className={clsx(
                  'text-xs px-1.5 py-0.5 rounded-full ml-auto',
                  item.badge === 'new'
                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900 dark:text-emerald-300'
                    : 'bg-amber-100 text-amber-700 dark:bg-amber-900 dark:text-amber-300'
                )}
              >
                {item.badge}
              </span>
            )}
          </NavLink>
        ) : null}
      </li>
    );
  };

  return (
    <nav className={className}>
      <ul className="space-y-1">{navigation.map((item) => renderNavItem(item))}</ul>
    </nav>
  );
}

export function AppShell({ children }: PropsWithChildren) {
  const [open, setOpen] = useState(false);
  return (
    <div className="min-h-dvh grid grid-cols-1 lg:grid-cols-[260px,1fr]">
      <div className="lg:hidden sticky top-0 z-40 border-b bg-background/80 backdrop-blur">
        <div className="container flex h-14 items-center justify-between">
          <button aria-label="Open navigation" className="p-2" onClick={() => setOpen(true)}>
            <Menu className="h-6 w-6" />
          </button>
          <div className="text-base font-semibold">NovaGift</div>
          <div className="w-6" />
        </div>
      </div>

      <aside className="hidden lg:block border-r bg-background">
        <div className="sticky top-0 h-dvh overflow-y-auto">
          <div className="p-4 border-b">
            <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">NovaGift</h2>
          </div>
          <Navigation className="p-4" />
        </div>
      </aside>

      {open && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true">
          <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
          <div className="absolute left-0 top-0 h-full w-[80%] max-w-[320px] bg-white dark:bg-slate-900 shadow-xl overflow-y-auto">
            <div className="p-4 border-b flex items-center justify-between">
              <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">NovaGift</h2>
              <button
                onClick={() => setOpen(false)}
                aria-label="Close navigation"
                className="p-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
              >
                <X className="h-5 w-5 text-slate-600 dark:text-slate-400" />
              </button>
            </div>
            <Navigation className="p-4" onItemClick={() => setOpen(false)} />
          </div>
        </div>
      )}

      <main className="min-w-0">
        <div className="container py-6">{children}</div>
      </main>
    </div>
  );
}
