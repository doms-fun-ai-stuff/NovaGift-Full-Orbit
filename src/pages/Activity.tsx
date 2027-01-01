import { ActivityView } from '@/components/activity/ActivityView';
import { ThankYouList } from '@/components/thanks/ThankYouList';
import './activity.css';
import './activity-astra.css';

export const Activity = () => {
  return (
    <div className="nv-activity-page">
      <ActivityView />
      {/* Every thank-you the signed-in wallet received (the bell shows only the five newest notifications). */}
      <ThankYouList />
    </div>
  );
};
