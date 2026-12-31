import { UserRound } from 'lucide-react';
import type { LocalProfile } from '@/lib/localProfile';

/** The photo, or the first letter of the name, or a figure. */
export function Face({ profile: { name, photo } }: { profile: LocalProfile }) {
  const letter = [...name.trim()][0];
  return (
    <span className="nh-face" aria-hidden="true">
      {photo ? <img src={photo} alt="" /> : letter ? letter.toUpperCase() : <UserRound />}
    </span>
  );
}
