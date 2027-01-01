import { useMemo, useState } from 'react';
import { formatInZone } from '../ticketPresentation';
import { PassStage } from './visual/PassStage';
import { artworks } from './passModel';

export default function StudioPreview({
  name,
  venue,
  start,
  timeZone,
  accessLabel,
  passArtwork,
}: {
  name: string;
  venue: string;
  start?: string;
  timeZone: string;
  accessLabel: string;
  passArtwork: number;
}) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const [paused, pause] = useState(false);
  const [open, setOpen] = useState(false);
  const faces = useMemo(
    () => [
      {
        name: name.trim() || 'Your event',
        holder: 'Guest preview',
        venue: venue.split(',').at(-1)?.trim() || 'Venue',
        date: start ? formatInZone(start, timeZone, 'dd MMM').toUpperCase() : 'Date',
        time: start ? formatInZone(start, timeZone, 'HH:mm') : 'Time',
        access: accessLabel.trim() || 'General admission',
        edition: 'Preview',
        artwork: passArtwork,
        admitted: false,
        colour: passArtwork === 0 ? 0 : passArtwork === 3 ? 2 : 1,
      },
    ],
    [name, venue, start, timeZone, accessLabel, passArtwork]
  );
  return (
    <div className="te-preview rounded-3xl bg-[#131314] px-3 pb-3 text-center text-sm text-white">
      <div className="mx-auto max-w-sm">
        <PassStage
          faces={faces}
          selected={0}
          leather={0}
          view={open ? 'face' : 'wallet'}
          paused={paused}
          reduced={reduced}
          onSelect={() => undefined}
          onOpen={() => setOpen(!open)}
        />
      </div>
      <div className="te-preview-name flex flex-wrap items-center justify-center gap-4">
        {artworks[passArtwork]}
        {!reduced && (
          <button
            type="button"
            className="min-h-11 rounded-full bg-white/10 px-4"
            onClick={() => pause(!paused)}
          >
            {paused ? 'Play' : 'Pause'} motion
          </button>
        )}
      </div>
    </div>
  );
}
