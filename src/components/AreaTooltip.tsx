import { blendHexWithWhite, getAreaFillIntensity } from '../shared/colors.ts';
import { formatDialogDateTime } from '../shared/datetime.ts';
import type { AreaInfo, AreaRecord } from '../shared/types.ts';
import { TargetDateBadge } from './TargetDateBadge.tsx';
import { UserBadge } from './UserBadge.tsx';

interface AreaTooltipProps {
  area: AreaInfo | null;
  record?: AreaRecord;
  position: { x: number; y: number } | null;
  accentColor: string;
}

export function AreaTooltip({
  area,
  record,
  position,
  accentColor,
}: AreaTooltipProps) {
  if (!area || !position) {
    return null;
  }

  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 800;

  const estimatedWidth = record ? 290 : 200;
  const estimatedHeight = record ? 160 : 62;
  const offset = 14;

  const left =
    position.x + offset + estimatedWidth > viewportWidth - 12
      ? Math.max(12, position.x - estimatedWidth - offset)
      : position.x + offset;

  const top =
    position.y + offset + estimatedHeight > viewportHeight - 12
      ? Math.max(12, position.y - estimatedHeight - offset)
      : position.y + offset;

  const isCompleted = Boolean(record?.isCompleted);
  const todos = record?.todos ?? [];
  const doneTodos = todos.filter((t) => t.completed).length;
  const isInProgress =
    !isCompleted && todos.length > 0 && (doneTodos > 0 || Boolean(record?.updatedAt));
  const hasDetailRecord = Boolean(
    record &&
      (record.updatedAt ||
        record.memo.trim() ||
        record.isCompleted ||
        record.targetDate)
  );
  const intensity = getAreaFillIntensity(record);
  const displayColor =
    intensity > 0
      ? blendHexWithWhite(record?.color ?? accentColor, intensity)
      : '#ffffff';

  return (
    <div
      className="pointer-events-none fixed z-50 max-w-xs rounded-lg border border-slate-200 bg-white/95 px-3.5 py-2.5 shadow-lg backdrop-blur-sm"
      style={{ left, top }}
      role="status"
      aria-live="polite"
    >
      <div className="flex items-center gap-2">
        <span
          className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-slate-300"
          style={{ backgroundColor: displayColor }}
        />
        <span className="text-sm font-bold text-slate-900">{area.name}</span>
        {record?.isTarget && (
          <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700">
            目標
          </span>
        )}
        {isCompleted ? (
          <span className="ml-auto rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700">
            完了
          </span>
        ) : isInProgress ? (
          <span className="ml-auto rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700">
            進行中 ({doneTodos}/{todos.length})
          </span>
        ) : todos.length > 0 ? (
          <span className="ml-auto rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
            未着手 (0/{todos.length})
          </span>
        ) : (
          <span className="ml-auto rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500">
            未完了
          </span>
        )}
      </div>

      {hasDetailRecord && record ? (
        <div className="mt-2 space-y-1.5 border-t border-slate-100 pt-2 text-xs">
          {record.targetDate && (
            <div>
              <TargetDateBadge
                targetDate={record.targetDate}
                isCompleted={isCompleted}
              />
            </div>
          )}
          {todos.length > 0 && (
            <div className="text-slate-600">
              <span className="font-medium text-slate-700">ToDo進捗: </span>
              {doneTodos} / {todos.length} 件完了
            </div>
          )}
          {record.updatedAt && (
            <div className="text-slate-500">
              <span className="font-medium text-slate-600">更新日時: </span>
              {formatDialogDateTime(record.updatedAt)}
            </div>
          )}
          {record.updatedBy && (
            <div className="flex items-center gap-1.5 text-slate-500">
              <span className="font-medium text-slate-600">更新者: </span>
              <UserBadge user={record.updatedBy} size="xs" />
            </div>
          )}
          <div className="whitespace-pre-wrap break-words text-slate-800">
            {record.memo.trim() ? (
              record.memo
            ) : (
              <span className="italic text-slate-400">（メモなし）</span>
            )}
          </div>
        </div>
      ) : todos.length > 0 ? (
        <div className="mt-2 space-y-1 border-t border-slate-100 pt-2 text-xs">
          <div className="text-slate-600">
            <span className="font-medium text-slate-700">ToDo進捗: </span>
            {doneTodos} / {todos.length} 件完了
          </div>
          <p className="text-slate-500">クリックして進捗・記録を更新</p>
        </div>
      ) : (
        <p className="mt-1 text-xs text-slate-500">クリックして進捗・記録を更新</p>
      )}
    </div>
  );
}
