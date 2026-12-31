import { useCallback, useEffect, useState } from 'react';
import { studio3D, type Presentation } from '@/lib/presentation';
import { openingMs, type Phase } from './stageModel';
import { useMotionPreference } from './useMotionPreference';
import { confettiMs } from './collection/stageModel';

// This hook deliberately cannot accept a gift ID, a receipt or a payment callback.
// `sealedFirst`: an open gift that is seen sealed for a moment and opens by itself (its stage starts it). Its words are
// shown from the start, and without motion it is open from the start.
export function useReveal(design: Presentation, initiallyOpen = false, sealedFirst = false) {
  // The one motion setting: the device's reduced motion (which locks it), then the choice kept under
  // nova.motion. A change made anywhere reaches this gift at once, and this gift's switch reaches the rest.
  const { enabled, setMotion, locked: reduced } = useMotionPreference('recipient');
  const motion = studio3D && enabled;
  const [opensItself] = useState(sealedFirst && motion);
  const [phase, setPhase] = useState<Phase>(initiallyOpen && !opensItself ? 'open' : 'closed');
  const [revealed, setRevealed] = useState(initiallyOpen);
  const [startedAt, setStart] = useState(0);
  const [celebrating, setCelebrating] = useState(false);
  const toggle = () => setMotion(!enabled);
  const skip = useCallback(() => {
    setPhase('open');
    setRevealed(true);
    setCelebrating(false);
    setStart(0);
  }, []);
  const play = useCallback(() => {
    if (phase === 'opening') return;
    if (!motion) return skip();
    setCelebrating(false);
    setStart(Math.max(0.001, performance.now()));
    if (design.reveal === 'instant') {
      setRevealed(true);
      setCelebrating(design.celebration !== 'none');
    }
    setPhase(design.reveal === 'instant' ? 'open' : 'opening');
  }, [motion, phase, design.reveal, design.celebration, skip]);
  useEffect(() => {
    if (!motion || !startedAt) {
      if (startedAt) skip();
      return;
    }
    const duration = design.reveal === 'unfold' ? openingMs : 0;
    const end = window.setTimeout(() => {
      setPhase('open');
      setRevealed(true);
    }, duration);
    const burst = window.setTimeout(() => setCelebrating(true), duration * 0.75);
    // The confetti of editions 3 to 5 is a cannon whose pieces take longer to fall than the earlier burst.
    const cannon = design.celebration === 'confetti' && design.assetVersion >= 3;
    const settle = window.setTimeout(
      () => setCelebrating(false),
      cannon ? duration * 0.75 + confettiMs : duration + 1850
    );
    return () => {
      clearTimeout(end);
      clearTimeout(burst);
      clearTimeout(settle);
    };
  }, [motion, startedAt, design.reveal, design.celebration, design.assetVersion, skip]);
  const reset = useCallback(() => {
    setStart(0);
    setPhase('closed');
    setRevealed(false);
    setCelebrating(false);
  }, []);
  return {
    phase,
    opensItself,
    revealed,
    startedAt,
    play,
    skip,
    reset,
    toggle,
    motion,
    reduced,
    celebrating: motion && celebrating,
  };
}
export type Playback = ReturnType<typeof useReveal>;
