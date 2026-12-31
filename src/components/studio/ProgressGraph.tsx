import {
  PieChart,
  Pie,
  Cell,
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
} from 'recharts';
import { useState } from 'react';
import { Stats } from '@/api/projects.api';
import { summarizeProgress } from './progressSummary';
import type { TooltipProps } from 'recharts';

interface ProgressGraphProps {
  stats: Stats;
  totalRecipients?: number;
  className?: string;
  /** The event is not open yet (a draft or funded, not active): there is no progress to show. */
  notOpen?: boolean;
}

type ChartType = 'donut' | 'bar';

const COLORS = {
  opened: '#10b981', // emerald-500
  pending: '#38bdf8', // sky-400
  expired: '#f59e0b', // amber-500
};

export default function ProgressGraph({
  stats,
  totalRecipients = 0,
  className = '',
  notOpen = false,
}: ProgressGraphProps) {
  const [chartType, setChartType] = useState<ChartType>('donut');
  if (notOpen) {
    // Unclaimed tickets of an event that has not opened are not "pending" claims (it read "Pending 100%").
    return (
      <div className={`st-panel st-card ${className}`}>
        <div className="st-label mb-2">PROGRESS</div>
        <p data-testid="progress-not-open" className="text-sm text-slate-600 dark:text-slate-400">
          Progress appears once the event is active and guests start claiming.
        </p>
      </div>
    );
  }
  const summary = summarizeProgress(stats, totalRecipients);

  const donutData = [
    { name: 'Opened', value: summary.opened.pct, count: summary.opened.count, color: COLORS.opened },
    { name: 'Pending', value: summary.pending.pct, count: summary.pending.count, color: COLORS.pending },
    { name: 'Expired', value: summary.expired.pct, count: summary.expired.count, color: COLORS.expired },
  ];

  // If all values are zero, show a placeholder
  const hasData = donutData.some((item) => item.count > 0);
  const displayDonutData = hasData
    ? donutData.filter((item) => item.count > 0)
    : [{ name: 'No Data', value: 100, count: 0, color: '#e2e8f0' }];

  const barData = [
    { status: 'Opened', percentage: summary.opened.pct, count: summary.opened.count, fill: COLORS.opened },
    { status: 'Pending', percentage: summary.pending.pct, count: summary.pending.count, fill: COLORS.pending },
    { status: 'Expired', percentage: summary.expired.pct, count: summary.expired.count, fill: COLORS.expired },
  ];

  const CustomTooltip = ({ active, payload, label }: TooltipProps<number, string>) => {
    if (active && payload && payload.length) {
      return (
        <div className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg p-3 shadow-lg">
          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">{label}</p>
          {payload.map((entry, index) => (
            <p key={index} className="text-sm" style={{ color: entry.color }}>
              {entry.name}: {entry.value}%
              {entry.payload?.count !== undefined && ` (${entry.payload.count} recipients)`}
            </p>
          ))}
        </div>
      );
    }
    return null;
  };

  const renderChart = () => {
    switch (chartType) {
      case 'donut':
        return (
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={displayDonutData}
                innerRadius={35}
                outerRadius={65}
                dataKey="value"
                paddingAngle={hasData ? 2 : 0}
                animationBegin={0}
                animationDuration={800}
              >
                {displayDonutData.map((entry, index) => (
                  <Cell key={`cell-${index}`} fill={entry.color} />
                ))}
              </Pie>
              {hasData && <Tooltip content={<CustomTooltip />} />}
            </PieChart>
          </ResponsiveContainer>
        );

      case 'bar':
        return (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={barData} margin={{ top: 20, right: 10, left: 10, bottom: 20 }}>
              <XAxis
                dataKey="status"
                tick={{ fontSize: 12 }}
                axisLine={false}
                tickLine={false}
                className="fill-slate-600 dark:fill-slate-400"
              />
              <YAxis
                tick={{ fontSize: 12 }}
                axisLine={false}
                tickLine={false}
                className="fill-slate-600 dark:fill-slate-400"
                domain={[0, 'dataMax']}
              />
              <Tooltip content={<CustomTooltip />} />
              <Bar
                dataKey="percentage"
                radius={[4, 4, 0, 0]}
                animationBegin={0}
                animationDuration={800}
              />
            </BarChart>
          </ResponsiveContainer>
        );

      default:
        return null;
    }
  };

  return (
    <div
      className={`st-panel st-card ${className}`}
    >
      {/* Header with chart type selector */}
      <div className="st-between mb-4">
        <div className="st-label">PROGRESS</div>
        <div className="st-chart-controls">
          <button
            onClick={() => setChartType('donut')}
            aria-pressed={chartType === 'donut'}
          >
            Donut
          </button>
          <button
            onClick={() => setChartType('bar')}
            aria-pressed={chartType === 'bar'}
          >
            Bar
          </button>
        </div>
      </div>

      {/* Chart area */}
      <div className="h-40 mb-4">{renderChart()}</div>

      {/* Stats summary */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-sm">
          <div className="flex items-center gap-2">
            <div className="w-3 h-3 rounded-full" style={{ backgroundColor: COLORS.opened }}></div>
            <span className="text-slate-600 dark:text-slate-400">Opened</span>
          </div>
          <div className="font-medium text-slate-900 dark:text-slate-100">
            {summary.opened.pct}% ({summary.opened.count})
          </div>
        </div>
        <div className="flex items-center justify-between text-sm">
          <div className="flex items-center gap-2">
            <div className="w-3 h-3 rounded-full" style={{ backgroundColor: COLORS.pending }}></div>
            <span className="text-slate-600 dark:text-slate-400">Pending</span>
          </div>
          <div className="font-medium text-slate-900 dark:text-slate-100">
            {summary.pending.pct}% ({summary.pending.count})
          </div>
        </div>
        <div className="flex items-center justify-between text-sm">
          <div className="flex items-center gap-2">
            <div className="w-3 h-3 rounded-full" style={{ backgroundColor: COLORS.expired }}></div>
            <span className="text-slate-600 dark:text-slate-400">Expired</span>
          </div>
          <div className="font-medium text-slate-900 dark:text-slate-100">
            {summary.expired.pct}% ({summary.expired.count})
          </div>
        </div>
      </div>

      {/* Additional metrics */}
      <div className="mt-4 pt-3 border-t border-slate-200 dark:border-slate-700">
        <div className="grid grid-cols-2 gap-4 text-xs">
          <div>
            <div className="text-slate-500">Success Rate</div>
            <div className="font-semibold text-emerald-700 dark:text-emerald-400">
              {summary.successRatePct === null ? '—' : `${summary.successRatePct}%`}
            </div>
          </div>
          <div>
            <div className="text-slate-500">Completion</div>
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              {summary.completionPct}%
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
