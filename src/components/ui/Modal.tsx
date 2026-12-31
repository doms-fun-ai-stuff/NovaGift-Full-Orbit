// The dialog frame of the new look: the design reference's ProjectDialog (adapted from Untitled UI React's modal,
// MIT, see ../untitled-ui/LICENSE) built on the Radix Dialog this app already uses, so it needs no new package.
import type { ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X, type LucideIcon } from 'lucide-react';
import { useDialogFocus } from './useDialogFocus';
import '@/components/untitled-ui/fields.css';
import './modal.css';

/**
 * Open for as long as it is mounted. `onClose` is called by the Close button and Escape, and by none of them while
 * `busy`. A press outside the frame calls it too, unless the dialog has a field to fill in: what was typed would be
 * gone (the rule of the New Project dialog). Footer buttons take the shared pill classes: "st-btn st-primary" for
 * the action, "np-cancel" for the one that gives up (it moves to the right edge).
 */
export function Modal({
  title,
  description,
  icon: Icon,
  onClose,
  children,
  footer,
  busy = false,
  wide = false,
  error,
  testId,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  description?: ReactNode;
  icon?: LucideIcon;
  footer?: ReactNode;
  busy?: boolean;
  wide?: boolean;
  error?: string;
  testId?: string;
}) {
  const { heading, onOpenAutoFocus, onCloseAutoFocus } = useDialogFocus();
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="np-overlay">
          <Dialog.Content
            data-testid={testId}
            // Radix keeps the keyboard inside and hides the page behind; this says the same in the dialog's own words.
            aria-modal="true"
            className="np-modal"
            data-wide={wide ? 'true' : undefined}
            {...(description ? {} : { 'aria-describedby': undefined })}
            onOpenAutoFocus={onOpenAutoFocus}
            onCloseAutoFocus={onCloseAutoFocus}
            onInteractOutside={(event) => {
              if (heading.current?.closest('[role="dialog"]')?.querySelector('input, textarea, select')) event.preventDefault();
            }}
          >
            <div className="np-dialog">
              <div className="np-top">
                <div className="np-title">
                  {Icon && (
                    <span aria-hidden="true">
                      <Icon size={23} />
                    </span>
                  )}
                  <div className="np-heading">
                    <Dialog.Title ref={heading} tabIndex={-1}>
                      {title}
                    </Dialog.Title>
                    {description && <Dialog.Description>{description}</Dialog.Description>}
                  </div>
                  <Dialog.Close disabled={busy} aria-label="Close">
                    <X size={20} aria-hidden="true" />
                  </Dialog.Close>
                </div>
              </div>
              <div className="np-body">{children}</div>
              {error && (
                <p className="st-form-error np-error" role="alert">
                  {error}
                </p>
              )}
              {footer && <div className="np-footer">{footer}</div>}
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
