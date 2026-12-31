import { createContext, useCallback, useContext } from 'react';
import { useWalletScope, walletScopeNow } from '@/lib/walletScope';

export type ToastType = 'success' | 'error' | 'info' | 'warning';

/** The Studio project a notice is about: its name is shown above the message, with a link to its page. */
export interface ToastProject {
  projectId: string;
  projectName: string;
}

export interface Toast {
  id: string;
  message: string;
  type: ToastType;
  duration?: number;
  project?: ToastProject;
}

export interface ToastContextType {
  toasts: Toast[];
  addToast: (message: string, type?: ToastType, duration?: number, project?: ToastProject) => void;
  removeToast: (id: string) => void;
  clearToasts: () => void;
}

export const ToastContext = createContext<ToastContextType | null>(null);

export const useToast = (): ToastContextType => {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error('useToast must be used within a ToastProvider');
  }
  // A toast belongs to the wallet whose page raised it. `addToast` remembers the wallet scope of the render it
  // was handed out in; called later (an answer that arrived after another wallet took over), it shows nothing.
  const scope = useWalletScope();
  const show = context.addToast;
  const addToast = useCallback<ToastContextType['addToast']>(
    (message, type, duration, project) => {
      if (walletScopeNow() === scope) show(message, type, duration, project);
    },
    [show, scope],
  );
  return { toasts: context.toasts, addToast, removeToast: context.removeToast, clearToasts: context.clearToasts };
};
