import React from 'react';
import { 
  ArrowLeftRight,
  Gift,
  Inbox,
  CalendarDays,
  Tickets,
  Users,
  Activity,
  Palette,
  Settings,
  Folder,
  Paintbrush
} from 'lucide-react';

export type Persona = "sender" | "recipient";
type Weights = Partial<Record<Persona, number>>;

export type NavItem = {
  id: string;
  label: string;
  path?: string;
  icon: React.ReactNode;
  children?: NavItem[];
  weights: Weights;  // lower = higher in list
  badge?: "new" | "beta";
};

export const NAV: NavItem[] = [
  { 
    id: "create", 
    label: "Create", 
    path: "/create", 
    icon: React.createElement(Gift, { className: "w-5 h-5" }), 
    weights: { sender: 10 } 
  },
  // Soroswap swaps on Testnet, only with VITE_SOROSWAP_SWAP=true (see src/lib/soroswap.ts).
  ...(import.meta.env.VITE_SOROSWAP_SWAP === 'true'
    ? [
        {
          id: "swap",
          label: "Swap",
          path: "/swap",
          icon: React.createElement(ArrowLeftRight, { className: "w-5 h-5" }),
          weights: { sender: 25 },
        },
      ]
    : []),
  { 
    id: "open", 
    label: "Open", 
    path: "/open", 
    icon: React.createElement(Inbox, { className: "w-5 h-5" }), 
    weights: { sender: 30, recipient: 5 } 
  },
  ...(import.meta.env.VITE_TICKET_EVENTS === 'true'
    ? [{ id: 'passes', label: 'Clover Passes', path: '/passes',
        icon: React.createElement(Tickets, { className: 'w-5 h-5' }),
        weights: { sender: 35, recipient: 10 } }]
    : []),
  { 
    id: "contacts", 
    label: "Contacts", 
    path: "/contacts", 
    icon: React.createElement(Users, { className: "w-5 h-5" }), 
    weights: { sender: 40 } 
  },
  { 
    id: "activity", 
    label: "Activity", 
    path: "/activity", 
    icon: React.createElement(Activity, { className: "w-5 h-5" }), 
    weights: { sender: 50, recipient: 20 } 
  },
  {
    id: "studio",
    label: "Studio",
    path: "/studio",
    icon: React.createElement(Palette, { className: "w-5 h-5" }),
    weights: { sender: 60 },
    children: [
      {
        id: "projects",
        label: "Projects",
        path: "/studio/projects",
        icon: React.createElement(Folder, { className: "w-4 h-4" }),
        weights: { sender: 61 },
        badge: "new"
      },
      ...(import.meta.env.VITE_TICKET_EVENTS === 'true'
        ? [{ id: 'events', label: 'Events', path: '/studio/events',
            icon: React.createElement(CalendarDays, { className: 'w-4 h-4' }),
            weights: { sender: 62 } }]
        : []),
      {
        id: "studio-skins",
        label: "Gift Studio",
        path: "/skins",
        icon: React.createElement(Paintbrush, { className: "w-4 h-4" }),
        weights: { sender: 63 }
      },
    ],
  },
  { 
    id: "settings", 
    label: "Settings", 
    path: "/settings", 
    icon: React.createElement(Settings, { className: "w-5 h-5" }), 
    weights: { sender: 999, recipient: 999 } 
  },
];

export function orderedNav(persona: Persona = "sender") {
  const orderOf = (n: NavItem) => n.weights[persona] ?? 500;
  const sortTree = (items: NavItem[]): NavItem[] =>
    items
      .slice()
      .sort((a, b) => orderOf(a) - orderOf(b))
      .map(i => i.children ? { ...i, children: sortTree(i.children) } : i);
  return sortTree(NAV);
}

// Persona detection logic
export function detectPersona(): Persona {
  // Check for JWT token in URL params (recipient mode)
  const urlParams = new URLSearchParams(window.location.search);
  const hasJwtToken = urlParams.has('t');
  
  // Check if we're on a deep link route for opening envelopes
  const isOpenRoute = window.location.pathname.startsWith('/open/') || 
                     (window.location.pathname === '/open' && hasJwtToken);
  
  if (isOpenRoute || hasJwtToken) {
    return "recipient";
  }
  
  return "sender";
}
