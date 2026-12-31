import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import { skinIds, type SkinId } from '@/lib/presentation';
import { celebrationCount, onCelebrated, rememberCelebrated, wasCelebrated } from '@/store/rewards';
import { useAura } from './useAura';
import type { Notification } from './useNotifications';

const studioPage = (design: SkinId) => '/skins?reward=' + design;

/**
 * The design an unlock alert is about ("Holo Blue unlocked", server/src/lib/aura-alerts.ts), or null for any other
 * notification. Only an address of the studio page for a design the catalogue knows counts; no other is followed.
 */
export function unlockedDesign({ type, actionUrl }: Notification): SkinId | null {
  return (type === 'system' && skinIds.find((id) => actionUrl === studioPage(id))) || null;
}

/**
 * The bell's unlock alerts, in step with the two other places that speak of an unlock:
 *  - the studio page's own notice. A person is told once on a device, by whichever comes first: a design whose
 *    alert was opened or marked read with all others is not announced again by the page, and the alert of one the
 *    page has announced is read.
 *    The alert stays in the bell's list either way.
 *  - the points in the header. An alert for a design they still call locked means they were read before the
 *    payment: they are read again.
 *
 * openDesign: what a press on a notification does if it is such an alert, open its design in the studio page (true).
 * rememberUnread: to be called with "Mark all read"; the unread alerts listed there count as told.
 */
export function useUnlockAlerts(wallet: string | null, notifications: Notification[], markAsRead: (id: string) => unknown): { openDesign: (notification: Notification) => boolean; rememberUnread: () => void } {
  const navigate = useNavigate();
  const { aura, lockOf, refresh } = useAura();
  const told = useSyncExternalStore(onCelebrated, celebrationCount);

  useEffect(() => {
    for (const notification of notifications) {
      const design = unlockedDesign(notification);
      if (wallet && design && !notification.read && wasCelebrated(wallet, design)) markAsRead(notification.id);
    }
  }, [wallet, notifications, markAsRead, told]);

  const behind = !!aura && notifications.some((notification) => {
    const design = unlockedDesign(notification);
    return !!design && !lockOf(design)?.unlocked;
  });
  useEffect(() => {
    if (behind) void refresh();
  }, [behind, refresh]);

  const openDesign = useCallback(
    (notification: Notification) => {
      const design = unlockedDesign(notification);
      if (!design) return false;
      if (wallet) rememberCelebrated(wallet, [design]);
      navigate(studioPage(design));
      return true;
    },
    [wallet, navigate],
  );
  const rememberUnread = () => {
    const designs = notifications.flatMap((notification) => (!notification.read && unlockedDesign(notification)) || []);
    if (wallet && designs.length) rememberCelebrated(wallet, designs);
  };
  return { openDesign, rememberUnread };
}
