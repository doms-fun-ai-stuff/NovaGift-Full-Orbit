import { Moon, Sun } from 'lucide-react';
import { useTheme } from '@/contexts/ThemeContext.helpers';

export const ThemeToggle = () => {
  const { theme, toggleTheme } = useTheme();
  const Icon = theme === 'light' ? Moon : Sun;
  return (
    <button
      type="button"
      onClick={toggleTheme}
      className="nova-icon"
      aria-label="Toggle theme"
      title={theme === 'light' ? 'Dark theme' : 'Light theme'}
    >
      <Icon size={19} />
    </button>
  );
};
