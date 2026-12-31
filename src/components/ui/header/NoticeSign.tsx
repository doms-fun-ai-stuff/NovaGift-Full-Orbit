import { Bell, Clock, Mail } from 'lucide-react';
import type { Notification } from '@/hooks/useNotifications';
import { unlockedDesign } from '@/hooks/useUnlockAlerts';
import { StaticGift } from '../../gift/StaticGift';
import { rewardDesign } from '../../SkinStudio/rewardDesign';

const icons: Partial<Record<Notification['type'], typeof Bell>> = { envelope_received: Mail, envelope_expired: Clock };

/**
 * What stands before a row of the bell: a still picture of the design an unlock is about, else a sign for its kind.
 * It says nothing the row's words do not, so it is hidden from assistive technology.
 */
export function NoticeSign({ notification }: { notification: Notification }) {
  const design = unlockedDesign(notification);
  const Icon = icons[notification.type] ?? Bell;
  return (
    <span aria-hidden="true" className="nh-thumb">
      {design ? <StaticGift {...rewardDesign(design)} loading="lazy" /> : <Icon size={22} />}    </span>
  );
}
