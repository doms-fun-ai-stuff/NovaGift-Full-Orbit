/**
 * The door camera: one rear-camera stream kept open between scans and decoded
 * locally with jsQR (no downloads, no frames leave the phone). The stream stops
 * whenever `enabled` is false (screen hidden, lookup open, access ended).
 * Sample the centre crop about seven times a second while idle. During a
 * pending scan or approval, inspect each new video frame so a different
 * ticket can immediately retire the previous guest's feedback.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';

export type CameraState = 'off' | 'starting' | 'live' | 'denied' | 'unavailable' | 'insecure' | 'error';

const TICK_MS = 140;
const FRAME_TIMEOUT_MS = 4_000;
/** The decoded crop's longest side, in pixels. */
const CROP_PX = 420;

function cameraFailure(error: unknown): CameraState {
  const name = (error as { name?: string } | null)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') return 'unavailable';
  return 'error';
}

export function useDoorCamera(
  enabled: boolean,
  onCode: (code: string | null) => void,
  trackChanges: () => boolean,
) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const onCodeRef = useRef(onCode);
  const [state, setState] = useState<CameraState>('off');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    onCodeRef.current = onCode;
  }, [onCode]);

  useEffect(() => {
    if (!enabled) {
      // A refusal stays known while the camera is off, so the lookup can explain it.
      setState((s) => (s === 'denied' || s === 'unavailable' || s === 'insecure' || s === 'error' ? s : 'off'));
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setState(window.isSecureContext === false ? 'insecure' : 'unavailable');
      return;
    }

    // The <video> is rendered whenever the camera is enabled, so it exists by now.
    const video = videoRef.current;
    if (!video) {
      setState('error');
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    let frameId: number | undefined;
    let lastFrame = 0;
    let lastDecoded = 0;
    let started = 0;
    let live = false;
    const hasFrames = typeof video.requestVideoFrameCallback === 'function';

    function stop() {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (frameId !== undefined) video?.cancelVideoFrameCallback(frameId);
      stream?.getTracks().forEach((t) => {
        t.removeEventListener('ended', interrupted);
        t.stop();
      });
      if (video && video.srcObject === stream) video.srcObject = null;
    }

    function interrupted() {
      if (cancelled) return;
      stop();
      setState('error');
    }

    const sample = () => {
      if (cancelled) return;
      const now = performance.now();
      const track = stream?.getVideoTracks()[0];
      if (!track || track.readyState === 'ended' || !ctx) return interrupted();
      const drawable = !track.muted && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;
      const current = hasFrames ? lastFrame : video.currentTime;
      if (drawable && current > 0 && current !== lastDecoded) {
        lastDecoded = current;
        started = now;
        try {
          const side = Math.floor(Math.min(video.videoWidth, video.videoHeight) * 0.85);
          const size = Math.min(side, CROP_PX);
          if (canvas.width !== size) {
            canvas.width = size;
            canvas.height = size;
          }
          const sx = Math.floor((video.videoWidth - side) / 2);
          const sy = Math.floor((video.videoHeight - side) / 2);
          ctx.drawImage(video, sx, sy, side, side, 0, 0, size, size);
          const image = ctx.getImageData(0, 0, size, size);
          const found = jsQR(image.data, size, size, { inversionAttempts: 'dontInvert' });
          if (!live) {
            setState('live');
            live = true;
          }
          onCodeRef.current(found?.data || null);
        } catch {
          return interrupted();
        }
      } else if (now - started >= FRAME_TIMEOUT_MS) {
        return interrupted();
      } else if (live && (track.muted || now - started > 1_000)) {
        live = false;
        setState('starting');
      }
    };

    // Use the frame callback itself to clear an approval before the next
    // preview paint. The timer still monitors stalled tracks and provides
    // a currentTime-based fallback on browsers without frame callbacks.
    const frame: VideoFrameRequestCallback = () => {
      if (cancelled) return;
      lastFrame++;
      frameId = video.requestVideoFrameCallback(frame);
      if (trackChanges()) sample();
    };

    const tick = () => {
      sample();
      if (!cancelled) timer = setTimeout(tick, !hasFrames && trackChanges() ? 32 : TICK_MS);
    };

    setState('starting');
    navigator.mediaDevices
      .getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      })
      .then((media) => {
        if (cancelled) {
          media.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = media;
        stream.getVideoTracks().forEach(t => t.addEventListener('ended', interrupted));
        video.srcObject = media;
        started = performance.now();
        if (hasFrames) frameId = video.requestVideoFrameCallback(frame);
        void video.play().catch(interrupted);
        tick();
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        stop();
        setState(cameraFailure(error));
      });

    return stop;
  }, [enabled, attempt, trackChanges]);

  /** Asks for the camera again (after staff changed the browser's permission). */
  const retry = useCallback(() => {
    setState('off');
    setAttempt((n) => n + 1);
  }, []);

  return { videoRef, state, retry };
}
