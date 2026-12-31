import { Component, createRef, type ReactElement } from 'react';

type Props = {
  children: ReactElement[];
  /** Guest with a question open or an action in progress. */
  activeId?: string;
};
type State = {
  pressed: HTMLElement | null;
  focused: HTMLElement | null;
  order: Map<ReactElement['key'], number> | null;
};
type Position = { element: HTMLElement; top: number; row: HTMLElement; focus: Element | null };

/**
 * Hold the order, never the data. New matches go at the end during an
 * interaction. A row can still leave a filter or grow taller, so measure
 * the control before React edits the DOM and adjust before paint.
 */
export class GuestRows extends Component<Props, State, Position | null> {
  private list = createRef<HTMLUListElement>();
  private releaseTimer?: number;
  state: State = { pressed: null, focused: null, order: null };

  static getDerivedStateFromProps({ children, activeId }: Props, { pressed, focused, order }: State) {
    if (!activeId && !pressed && !focused) return order && { order: null };
    return order ? null : { order: new Map(children.map((child, i) => [child.key, i])) };
  }

  private release = () => {
    window.clearTimeout(this.releaseTimer);
    if (this.state.pressed) this.setState({ pressed: null });
  };

  // A touch need not focus its button. Let the click following pointerup
  // reach that same button before alphabetising any newly arrived rows.
  private afterClick = () => {
    if (this.state.pressed) this.releaseTimer = window.setTimeout(this.release, 0);
  };

  componentDidMount() {
    window.addEventListener('pointerup', this.afterClick, true);
    window.addEventListener('pointercancel', this.release, true);
    window.addEventListener('blur', this.release);
  }

  componentWillUnmount() {
    window.clearTimeout(this.releaseTimer);
    window.removeEventListener('pointerup', this.afterClick, true);
    window.removeEventListener('pointercancel', this.release, true);
    window.removeEventListener('blur', this.release);
  }

  getSnapshotBeforeUpdate(previous: Props, before: State): Position | null {
    const list = this.list.current;
    if (!list || previous.children === this.props.children) return null;
    const focus = list.contains(document.activeElement) ? document.activeElement : null;
    const control = before.pressed ?? before.focused;
    const row = control?.closest('li') ?? focus?.closest('li') ??
      (previous.activeId && Array.from(list.children).find(item => item.getAttribute('data-guest-id') === previous.activeId));
    if (!(row instanceof HTMLElement)) return null;
    const element = control ?? row;
    return { element, top: element.getBoundingClientRect().top, row, focus };
  }

  componentDidUpdate(_props: Props, _state: State, before: Position | null) {
    if (!before) return;
    if (before.element.isConnected) {
      const shift = before.element.getBoundingClientRect().top - before.top;
      if (shift) window.scrollBy(0, shift);
    } else {
      this.setState({ focused: null, pressed: null });
    }
    if (before.focus && !before.focus.isConnected && document.activeElement === document.body) {
      const target = before.row.isConnected ? before.row : document.getElementById('roster-search');
      target?.focus({ preventScroll: true });
    }
  }

  render() {
    const { children } = this.props;
    if (!children.length) return <p className="py-8 text-center text-[14px] text-slate-500 dark:text-slate-400">No guests match.</p>;
    const { order } = this.state;
    const rows = order ? [...children].sort((a, b) => (order.get(a.key) ?? order.size) - (order.get(b.key) ?? order.size)) : children;
    return (
      <ul
        ref={this.list}
        className="mt-2 divide-y divide-slate-100 dark:divide-white/5"
        aria-label="Guests"
        onPointerDownCapture={e => {
          window.clearTimeout(this.releaseTimer);
          this.setState({ pressed: (e.target as Element).closest('button') });
        }}
        onFocus={e => this.setState({ focused: e.target.closest('[role="dialog"]') ? null : e.target })}
        onBlur={() => this.setState({ focused: null })}
      >
        {rows}
      </ul>
    );
  }
}
