import { useState, useCallback, useEffect, ReactNode } from 'react';
import { onWalletScopeReset } from '@/lib/walletScope';
import { Toast, ToastContext, type ToastContextType } from './useToast.helpers';

let serial = 0;

export const ToastProvider = ({ children }: { children: ReactNode }) => {
  const [toasts, setToasts] = useState<Toast[]>([]);

  // Toasts sit outside the pages that are mounted afresh for another wallet: what was said to the previous
  // wallet (a project name, an amount) leaves the screen with it.
  useEffect(() => onWalletScopeReset(() => setToasts([])), []);

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);

  const clearToasts = useCallback(() => setToasts([]), []);

  const addToast = useCallback<ToastContextType['addToast']>(
    (message, type = 'info', duration = 3000, project) => {
      // Two toasts in the same millisecond are still two toasts.
      const id = `${Date.now()}-${(serial += 1)}`;
      const toast: Toast = { id, message, type, duration, project };

      setToasts((prev) => [...prev, toast]);

      if (duration > 0) {
        setTimeout(() => {
          removeToast(id);
        }, duration);
      }
    },
    [removeToast]
  );

  return (
    <ToastContext.Provider value={{ toasts, addToast, removeToast, clearToasts }}>
      {children}
    </ToastContext.Provider>
  );
};
