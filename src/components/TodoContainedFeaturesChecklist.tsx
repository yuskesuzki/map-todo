import { useMemo, useState } from 'react';
import { setTodoFeatureCheck } from '../api/client.ts';
import {
  getContainedSyncFeaturesForTodo,
  type TodoContainedGisFeature,
} from '../shared/gis.ts';
import type {
  GisLayer,
  ProjectDetail,
  TodoItem,
  UserSnapshot,
} from '../shared/types.ts';

interface TodoContainedFeaturesChecklistProps {
  projectId?: string;
  todo: Pick<TodoItem, 'id' | 'geometry' | 'geometryBBox'>;
  gisLayers: readonly GisLayer[];
  completedCheckKeys: ReadonlySet<string>;
  activeUserSnapshot?: UserSnapshot | null;
  onProjectUpdated?: (updated: ProjectDetail) => void;
  compact?: boolean;
}

export function TodoContainedFeaturesChecklist({
  projectId,
  todo,
  gisLayers,
  completedCheckKeys,
  activeUserSnapshot,
  onProjectUpdated,
  compact = false,
}: TodoContainedFeaturesChecklistProps) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const containedFeatures = useMemo<TodoContainedGisFeature[]>(
    () => getContainedSyncFeaturesForTodo(todo, gisLayers, completedCheckKeys),
    [todo, gisLayers, completedCheckKeys]
  );

  if (containedFeatures.length === 0) {
    return null;
  }

  const doneCount = containedFeatures.filter((f) => f.completed).length;
  const layerIds = new Set(containedFeatures.map((f) => f.layer.id));
  const showLayerName = layerIds.size > 1 || !compact;
  const canToggle = Boolean(projectId && onProjectUpdated);

  const handleToggle = async (
    item: TodoContainedGisFeature,
    nextCompleted: boolean
  ) => {
    if (!projectId || !onProjectUpdated || busyKey) return;
    setBusyKey(item.checkKey);
    setErrorMsg(null);
    try {
      const updated = await setTodoFeatureCheck(projectId, todo.id, {
        layerId: item.layer.id,
        featureId: item.feature.id,
        completed: nextCompleted,
        actor: activeUserSnapshot ?? null,
      });
      onProjectUpdated(updated);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : '地物チェックの更新に失敗しました'
      );
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div
      className={
        compact
          ? 'mt-2 rounded-lg border border-slate-200/90 bg-slate-50/80 p-1.5'
          : 'rounded-lg border border-slate-200 bg-slate-50/70 p-2.5'
      }
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="mb-1 flex items-center justify-between gap-2 px-0.5 text-[10px] font-semibold text-slate-500">
        <span>範囲内の対象地物</span>
        <span
          className={
            doneCount === containedFeatures.length
              ? 'text-emerald-700'
              : 'text-slate-600'
          }
        >
          {doneCount}/{containedFeatures.length}
        </span>
      </div>
      <ul
        className={`space-y-0.5 overflow-y-auto ${
          compact ? 'max-h-28' : 'max-h-40'
        }`}
      >
        {containedFeatures.map((item) => {
          const isBusy = busyKey === item.checkKey;
          return (
            <li key={item.checkKey}>
              <label
                className={`flex items-center gap-1.5 rounded px-1 py-0.5 text-[11px] ${
                  canToggle
                    ? 'cursor-pointer hover:bg-white'
                    : 'cursor-default opacity-80'
                }`}
              >
                <input
                  type="checkbox"
                  checked={item.completed}
                  disabled={!canToggle || Boolean(busyKey)}
                  onChange={(e) => void handleToggle(item, e.target.checked)}
                  className="h-3.5 w-3.5 shrink-0 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span
                  className="h-2 w-2 shrink-0 rounded-full border border-black/15"
                  style={{ backgroundColor: item.layer.color }}
                />
                <span
                  className={`min-w-0 flex-1 truncate ${
                    item.completed
                      ? 'text-slate-400 line-through'
                      : 'text-slate-700'
                  }`}
                >
                  {item.label}
                </span>
                {showLayerName && (
                  <span className="shrink-0 rounded bg-slate-200/70 px-1 py-0.2 text-[9px] text-slate-500">
                    {item.layer.name}
                  </span>
                )}
                {isBusy && (
                  <span className="shrink-0 text-[9px] text-slate-400">
                    ...
                  </span>
                )}
              </label>
            </li>
          );
        })}
      </ul>
      {errorMsg && (
        <p className="mt-1 px-0.5 text-[10px] font-medium text-rose-600">
          {errorMsg}
        </p>
      )}
    </div>
  );
}
