import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { AlertCircle, Bell, CheckCircle2, TriangleAlert, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { type Toast as ToastItem, useToast } from '@/hooks/useToast.helpers';
import { useMotionPreference } from '@/components/gift/useMotionPreference';
import './notifications.css';

const icons = { info: Bell, success: CheckCircle2, warning: TriangleAlert, error: AlertCircle };
/** A drag this far to either side puts the notice away; a shorter one lets it fall back. */
const SWIPE_PX = 70;
/** Past this the press was a drag: the click that ends it is not a press on the notice. */
const DRAG_PX = 5;

function Notice({ toast, index }: { toast: ToastItem; index: number }) {
  const { removeToast } = useToast();
  const { id, type, project, message, duration = 0 } = toast;
  const Icon = icons[type];
  const start = useRef<number | undefined>(undefined);
  const dragged = useRef(false);
  const [offset, move] = useState(0);
  const dismiss = () => removeToast(id);
  return (
    <li
      className="nv-toast"
      data-tone={type}
      style={{ '--layer': index, '--shift': offset + 'px', '--duration': duration + 'ms' } as CSSProperties}
      onClick={() => {
        // As before the restyle: a press anywhere on a notice puts it away.
        if (dragged.current) dragged.current = false;
        else dismiss();
      }}
      onPointerDown={(event) => {
        dragged.current = false;
        if (event.button || (event.target as Element).closest('a,button')) return;
        start.current = event.clientX;
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (start.current !== undefined) move(event.clientX - start.current);
      }}
      onPointerCancel={() => {
        start.current = undefined;
        move(0);
      }}
      onPointerUp={(event) => {
        if (start.current === undefined) return;
        const distance = Math.abs(event.clientX - start.current);
        dragged.current = distance > DRAG_PX;
        start.current = undefined;
        move(0);
        if (distance > SWIPE_PX) dismiss();
      }}
    >
      <span className="nv-notice-icon">
        <Icon size={20} aria-hidden />
      </span>
      <div>
        {project && <b title={project.projectName}>{project.projectName}</b>}
        <p>{message}</p>
      </div>
      {project && (
        <Link to={'/studio/projects/' + encodeURIComponent(project.projectId)} onClick={dismiss}>
          View
        </Link>
      )}
      <button type="button" aria-label="Dismiss notification" onClick={dismiss}>
        <X size={15} aria-hidden />
      </button>
      {duration > 0 && <i aria-hidden="true" />}
    </li>
  );
}

/**
 * The notices, newest in front. Collapsed they are a small stack; the pointer or the keyboard focus opens the
 * stack into a list. The region is a <section>, never a div with the class "fixed", and a notice carries no
 * role="alert" or role="status": the browser journeys find the bell's panel as a div.fixed, count the alerts on a
 * page and write down every status line a page says.
 */
export const Toast = () => {
  const { toasts, clearToasts } = useToast();
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const region = useRef<HTMLElement>(null);
  // The one motion setting: off on the device or off in the app, the notices neither slide in nor run a life bar.
  const motion = useMotionPreference('recipient').enabled;

  // A browser sends no blur and no pointerleave for what was removed: a notice put away with its own button takes
  // the focus with it, and the last notice takes the whole region. Without this the stack would stay open.
  useEffect(() => {
    if (!region.current?.contains(document.activeElement)) setFocus(false);
    if (toasts.length === 0) setHover(false);
  }, [toasts]);

  if (toasts.length === 0) return null;

  return (
    <section
      ref={region}
      aria-label="Notices"
      className="nv-toasts"
      data-expanded={hover || focus}
      data-motion={motion ? 'on' : 'off'}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      onFocus={() => setFocus(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocus(false);
      }}
    >
      {toasts.length > 1 && (
        <button className="nv-clear" type="button" onClick={clearToasts}>
          Clear all ({toasts.length})
        </button>
      )}
      <ol>
        {[...toasts].reverse().map((toast, index) => (
          <Notice toast={toast} key={toast.id} index={index} />
        ))}
      </ol>
    </section>
  );
};
