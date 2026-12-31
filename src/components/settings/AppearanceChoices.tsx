import { Moon, Sun } from 'lucide-react';
import { useMotionPreference } from '@/components/gift/useMotionPreference';
import { useTheme } from '@/contexts/ThemeContext.helpers';
import { Choice } from './Choice';
import { offOn } from './options';

const themes = [
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
] as const;

/** The theme and less motion, in Settings and in the profile: the same two choices in both places. */
export function AppearanceChoices() {
  const { theme, toggleTheme } = useTheme();
  const motion = useMotionPreference('recipient');
  return (
    <>
      <Choice
        label="Colour theme"
        value={theme}
        options={themes}
        onChange={(mode) => {
          if (theme !== mode) toggleTheme();
        }}
      />
      <Choice
        label="Reduce motion"
        hint={
          motion.locked
            ? 'Your device asks for reduced motion, so it is always on.'
            : 'Gifts open without animation, and the page moves less.'
        }
        value={motion.enabled ? 'off' : 'on'}
        options={offOn}
        disabled={motion.locked}
        onChange={(reduce) => motion.setMotion(reduce === 'off')}
      />
    </>
  );
}
