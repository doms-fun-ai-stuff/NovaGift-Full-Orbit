import { useRef } from 'react';

/**
 * The keyboard of a Radix dialog that a button of the page opens: to the dialog's title when it opens, or to the field
 * that a form marks with data-autofocus, and back to that button when it closes (Radix gives it back to its own Trigger
 * only). Put `heading` on the title, with tabIndex -1, and the two handlers on Dialog.Content.
 */
export function useDialogFocus() {
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<Element | null>(null);
  return {
    heading,
    onOpenAutoFocus: (event: Event) => {
      // As in the reference: the title is read first, and no control is pressed by a stray Enter.
      event.preventDefault();
      opener.current = document.activeElement;
      const first = heading.current?.closest('[role="dialog"]')?.querySelector<HTMLElement>('[data-autofocus]');
      (first ?? heading.current)?.focus();
    },
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      if (opener.current instanceof HTMLElement) opener.current.focus();
    },
  };
}
