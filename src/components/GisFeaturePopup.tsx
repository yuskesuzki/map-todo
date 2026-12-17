import { useMemo, useState } from 'react';
import { CheckCircle2, Circle, Layers, X } from 'lucide-react';
import { setTodoFeatureCheck } from '../api/client.ts';
import {
  buildPolygonTodoIndex,
  buildTodoFeatureCheckSet,
  buildTodoIndexByTitle,
  makeTodoFeatureCheckKey,
  resolveGisFeatureTodoMatch,
  resolveGisFeatureVisualStyle,
} from '../shared/gis.ts';
import type {
  AreaRecord,
  GisLayer,
  KanbanColumn,
  ProjectDetail,
  TodoFeatureCheck,
  UserSnapshot,
} from '../shared/types.ts';
import type { GisFeatureSelection } from './GisOverlayLayer.tsx';

interface GisFeaturePopupProps {
  projectId?: string;
  selection: GisFeatureSelection | null;
  records?: Record<string, AreaRecord>;
  kanbanColumns?: readonly KanbanColumn[];
  todoFeatureChecks?: readonly TodoFeatureCheck[];
  allLayers?: GisLayer[];
  activeUserSnapshot?: UserSnapshot | null;
  onProjectUpdated?: (updated: ProjectDetail) => void;
  onClose: () => void;
}

export function GisFeaturePopup({
  projectId,
  selection,
  records,
  kanbanColumns,
  todoFeatureChecks,
  allLayers,
  activeUserSnapshot,
  onProjectUpdated,
  onClose,
}: GisFeaturePopupProps) {
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const todoIndex = useMemo(() => buildTodoIndexByTitle(records ?? {}), [records]);
  const polygonTodos = useMemo(
    () => buildPolygonTodoIndex(records ?? {}),
    [records]
  );
  const completedCheckKeys = useMemo(
    () => buildTodoFeatureCheckSet(todoFeatureChecks),
    [todoFeatureChecks]
  );

  if (!selection) {
    return null;
  }

  const { layer, feature, clientX, clientY } = selection;
  const activeLayer = allLayers?.find((l) => l.id === layer.id) ?? layer;
  const todoMatch = resolveGisFeatureTodoMatch(feature, activeLayer, todoIndex, undefined, {
    layerId: activeLayer.id,
    polygonTodos,
    completedCheckKeys,
  });
  const visualStyle = resolveGisFeatureVisualStyle(activeLayer, todoMatch.status, {
    matchedTodos: todoMatch.matchedTodos,
    kanbanColumns,
  });
  const displayTodos = todoMatch.allMatchedTodos ?? todoMatch.matchedTodos;
  const primaryTodoIdSet = new Set(todoMatch.matchedTodos.map((m) => m.todo.id));
  const showTodoSection =
    activeLayer.todoSyncEnabled || displayTodos.length > 0;
  const entries = Object.entries(feature.properties ?? {});

  const canCheckFeature = Boolean(projectId && onProjectUpdated && feature.id);

  const handleToggleFeatureCheck = async (todoId: string, nextCompleted: boolean) => {
    if (!projectId || !onProjectUpdated || !feature.id || busy) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const updated = await setTodoFeatureCheck(projectId, todoId, {
        layerId: activeLayer.id,
        featureId: feature.id,
        completed: nextCompleted,
        actor: activeUserSnapshot ?? null,
      });
      onProjectUpdated(updated);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '更新に失敗しました');
    } finally {
      setBusy(false);
    }
  };

  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 800;
  const width = 300;
  const height = Math.min(420, 96 + (showTodoSection ? 110 : 0) + entries.length * 26);

  const left = Math.min(Math.max(12, clientX + 12), Math.max(12, viewportWidth - width - 12));
  const top = Math.min(Math.max(12, clientY + 12), Math.max(12, viewportHeight - height - 12));

  return (
    <div
      className="fixed z-50 w-[300px] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
      style={{ left, top }}
      role="dialog"
      aria-label="GIS地物プロパティ"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-full border border-black/15"
            style={{ backgroundColor: visualStyle.color }}
          />
          <Layers className="h-3.5 w-3.5 shrink-0 text-slate-500" />
          <span className="truncate text-xs font-bold text-slate-800">{activeLayer.name}</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-0.5 text-slate-400 hover:bg-slate-200/60 hover:text-slate-600"
          aria-label="閉じる"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="max-h-72 overflow-y-auto px-3 py-2 text-xs">
        <div className="mb-1.5 text-[10px] font-medium text-slate-400">
          {feature.geometry.type} / ID: {feature.id}
        </div>
        {showTodoSection && (
          <div className="mb-2 rounded-lg border border-slate-200 bg-slate-50/80 p-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-600">ToDo状態</span>
              {todoMatch.status === 'completed' ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                  <CheckCircle2 className="h-3 w-3" />
                  完了済み
                </span>
              ) : todoMatch.status === 'incomplete' ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                  <Circle className="h-3 w-3" />
                  未完了
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-slate-200/80 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                  ToDo未登録
                </span>
              )}
            </div>
            {displayTodos.length > 0 ? (
              <div className="mt-1.5 space-y-1">
                {displayTodos.map((item) => {
                  const isFeatureChecked =
                    item.todo.completed ||
                    (feature.id
                      ? completedCheckKeys.has(
                          makeTodoFeatureCheckKey(
                            item.todo.id,
                            activeLayer.id,
                            feature.id
                          )
                        )
                      : false);
                  const isPrimary =
                    todoMatch.matchedVia === 'polygon' &&
                    primaryTodoIdSet.has(item.todo.id);
                  return (
                    <div
                      key={`${item.areaCode}:${item.todo.id}`}
                      className="flex items-center justify-between gap-2 text-[11px] text-slate-700"
                    >
                      {todoMatch.matchedVia === 'polygon' && canCheckFeature ? (
                        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={isFeatureChecked}
                            disabled={busy}
                            onChange={(e) =>
                              void handleToggleFeatureCheck(
                                item.todo.id,
                                e.target.checked
                              )
                            }
                            className="h-3.5 w-3.5 shrink-0 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                          />
                          <span className="truncate">
                            {item.areaName}: {item.todo.title}
                          </span>
                        </label>
                      ) : (
                        <span className="truncate">
                          {item.areaName}: {item.todo.title}
                        </span>
                      )}
                      <div className="flex shrink-0 items-center gap-1">
                        {isPrimary && displayTodos.length > 1 && (
                          <span className="rounded bg-blue-50 px-1 py-0.5 text-[9px] font-semibold text-blue-700">
                            優先
                          </span>
                        )}
                        <span
                          className={`text-[10px] font-medium ${
                            isFeatureChecked ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {isFeatureChecked ? '完了' : '未完了'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="mt-1 text-[10px] text-slate-500">
                {todoMatch.matchTitle
                  ? `一致するToDo（${todoMatch.matchTitle}）は未登録です`
                  : '一致または範囲内に含まれるToDoはありません'}
              </p>
            )}
            {errorMessage ? (
              <p className="mt-1 text-[10px] font-medium text-rose-600">
                {errorMessage}
              </p>
            ) : (
              <p className="mt-1.5 text-[10px] text-slate-400">
                {todoMatch.matchedVia === 'polygon' && canCheckFeature
                  ? 'チェックで範囲内ToDoと完了状態を連動できます'
                  : '完了状態の編集はエリアダイアログから行えます'}
              </p>
            )}
          </div>
        )}
        {entries.length === 0 ? (
          <p className="py-2 text-slate-400">属性データ（properties）はありません</p>
        ) : (
          <dl className="divide-y divide-slate-100">
            {entries.map(([key, val]) => (
              <div key={key} className="flex items-start justify-between gap-2 py-1.5">
                <dt className="shrink-0 font-medium text-slate-500">{key}</dt>
                <dd className="break-all text-right text-slate-800">
                  {val === null || val === undefined
                    ? '—'
                    : typeof val === 'object'
                    ? JSON.stringify(val)
                    : String(val)}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  );
}
