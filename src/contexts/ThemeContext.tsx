import { useState, useLayoutEffect, ReactNode } from 'react';
import { Theme, ThemeContext } from './ThemeContext.helpers';

function getInitialTheme(): Theme {
  // 1. Trust the class already applied by the index.html bootstrap script
  const cls = document.documentElement.classList;
  if (cls.contains('dark')) return 'dark';
  if (cls.contains('light')) return 'light';

  // 2. Fallback to localStorage (e.g. if bootstrap script was stripped)
  try {
    const saved = localStorage.getItem('novagift_theme');
    if (saved === 'dark') return 'dark';
  } catch { /* storage unavailable */ }

  return 'light';
}

export const ThemeProvider = ({ children }: { children: ReactNode }) => {
  const [theme, setTheme] = useState<Theme>(getInitialTheme);

  useLayoutEffect(() => {
    // Synchronously update class before browser paints
    document.documentElement.className = theme;
    try { localStorage.setItem('novagift_theme', theme); } catch { /* Session theme only. */ }
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  };

  return <ThemeContext.Provider value={{ theme, toggleTheme }}>{children}</ThemeContext.Provider>;
};
