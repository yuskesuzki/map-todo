import { Calendar } from 'lucide-react';
import {
  formatCountdownLabel,
  formatTargetDate,
  getDaysUntilTargetDate,
} from '../shared/datetime.ts';

interface TargetDateBadgeProps {
  targetDate: string | null | undefined;
  isCompleted: boolean;
  showDate?: boolean;
}

export function TargetDateBadge({
  targetDate,
  isCompleted,
  showDate = true,
}: TargetDateBadgeProps) {
  if (!targetDate) {
    return null;
  }
  const diffDays = getDaysUntilTargetDate(targetDate);
  if (diffDays === null) {
    return null;
  }

  const formattedDate = formatTargetDate(targetDate);

  if (isCompleted) {
    return (
      <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
        <Calendar className="h-3 w-3 shrink-0" />
        {showDate ? `目標 ${formattedDate}・達成済` : '達成済'}
      </span>
    );
  }

  const isOverdue = diffDays < 0;
  const isToday = diffDays === 0;
  const countdownText = formatCountdownLabel(diffDays);

  const badgeStyle = isOverdue
    ? 'border-rose-200 bg-rose-50 text-rose-600 font-bold'
    : isToday
    ? 'border-amber-200 bg-amber-50 text-amber-700 font-semibold'
    : 'border-sky-200 bg-sky-50 text-sky-700 font-semibold';

  return (
    <span
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] ${badgeStyle}`}
    >
      <Calendar className="h-3 w-3 shrink-0" />
      {showDate ? (
        <>
          <span>目標 {formattedDate}</span>
          <span>({countdownText})</span>
        </>
      ) : (
        <span>{countdownText}</span>
      )}
    </span>
  );
}
