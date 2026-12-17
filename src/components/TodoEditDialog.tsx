import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, Layers, MapPin, Plus, Trash2, X } from 'lucide-react';
import { JAPAN_MUNICIPALITIES_BY_PREF } from '../data/japanMunicipalities.ts';
import { normalizeSubAreaPath } from '../shared/areas.ts';
import { formatTargetDate } from '../shared/datetime.ts';
import {
  buildTodoFeatureCheckSet,
  computeGeometryBBox,
  getFeatureLabel,
} from '../shared/gis.ts';
import { resolveKanbanColumnId } from '../shared/kanban.ts';
import type {
  GisGeometry,
  GisLayer,
  KanbanColumn,
  MapType,
  ProjectDetail,
  SubTodoInput,
  TodoFeatureCheck,
  TodoGeometrySource,
  TodoItem,
  UserSnapshot,
} from '../shared/types.ts';
import { TodoContainedFeaturesChecklist } from './TodoContainedFeaturesChecklist.tsx';

function formatGeometrySourceLabel(
  geom: GisGeometry | null | undefined,
  source: TodoGeometrySource | null | undefined
): string {
  if (!geom) return '未設定';
  const typeLabel =
    geom.type === 'Point' || geom.type === 'MultiPoint'
      ? 'ポイント'
      : geom.type === 'Polygon' || geom.type === 'MultiPolygon'
      ? 'ポリゴン'
      : 'ライン';
  const sourceMap: Record<TodoGeometrySource, string> = {
    prefecture: '都道府県',
    country: '国',
    municipality: '市区町村',
    town: '街区',
    point: '座標指定',
    gis_feature: 'GIS地物',
    custom: 'カスタム',
  };
  const srcLabel = source ? sourceMap[source] : '';
  return srcLabel ? `${srcLabel}（${typeLabel}）` : typeLabel;
}

interface TodoEditDialogProps {
  open: boolean;
  todo: TodoItem | null;
  projectId?: string;
  gisLayers?: readonly GisLayer[];
  todoFeatureChecks?: readonly TodoFeatureCheck[];
  activeUserSnapshot?: UserSnapshot | null;
  onProjectUpdated?: (updated: ProjectDetail) => void;
  areaName?: string;
  areaShortName?: string;
  areaCode?: string;
  mapType?: MapType;
  subAreaSuggestions?: readonly string[];
  areaTargetDate?: string | null;
  columns: readonly KanbanColumn[];
  onClose: () => void;
  onSave: (values: {
    title: string;
    memo: string;
    subAreaPath: string;
    targetDate: string | null;
    kanbanColumnId: string;
    geometry?: GisGeometry | null;
    geometrySource?: TodoGeometrySource | null;
    subTodos: SubTodoInput[];
  }) => Promise<void> | void;
  onDelete: () => Promise<void> | void;
}

export function TodoEditDialog({
  open,
  todo,
  projectId,
  gisLayers = [],
  todoFeatureChecks = [],
  activeUserSnapshot,
  onProjectUpdated,
  areaName,
  areaShortName,
  areaCode,
  mapType,
  subAreaSuggestions,
  areaTargetDate,
  columns,
  onClose,
  onSave,
  onDelete,
}: TodoEditDialogProps) {
  const [title, setTitle] = useState('');
  const [memo, setMemo] = useState('');
  const [subAreaPath, setSubAreaPath] = useState('');
  const [targetDate, setTargetDate] = useState('');
  const [kanbanColumnId, setKanbanColumnId] = useState('');
  const [draftGeometry, setDraftGeometry] = useState<GisGeometry | null | undefined>(
    undefined
  );
  const [draftGeometrySource, setDraftGeometrySource] = useState<
    TodoGeometrySource | null | undefined
  >(undefined);
  const [draftSubTodos, setDraftSubTodos] = useState<
    Array<{ id: string; title: string; completed: boolean }>
  >([]);
  const [newSubTodoTitle, setNewSubTodoTitle] = useState('');
  const [selectedGisLayerId, setSelectedGisLayerId] = useState('');
  const [selectedGisFeatureId, setSelectedGisFeatureId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !todo) return;
    setTitle(todo.title);
    setMemo(todo.memo ?? '');
    setSubAreaPath(todo.subAreaPath ?? '');
    setTargetDate(todo.targetDate ?? '');
    const colIdSet = new Set(columns.map((c) => c.id));
    const resolvedColId = colIdSet.has(todo.kanbanColumnId)
      ? todo.kanbanColumnId
      : resolveKanbanColumnId(columns, todo.completed);
    setKanbanColumnId(resolvedColId);
    setDraftGeometry(undefined);
    setDraftGeometrySource(undefined);
    setDraftSubTodos(
      (todo.subTodos ?? []).map((s) => ({
        id: s.id,
        title: s.title,
        completed: s.completed,
      }))
    );
    setNewSubTodoTitle('');
    setSelectedGisLayerId('');
    setSelectedGisFeatureId('');
    setConfirmingDelete(false);
    setError(null);
    setSubmitting(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, todo?.id]);

  useEffect(() => {
    if (!open || !todo) return;
    const colIdSet = new Set(columns.map((c) => c.id));
    const resolvedColId = colIdSet.has(todo.kanbanColumnId)
      ? todo.kanbanColumnId
      : resolveKanbanColumnId(columns, todo.completed);
    setKanbanColumnId(resolvedColId);
  }, [open, todo?.id, todo?.kanbanColumnId, todo?.completed, columns]);

  const completedCheckKeys = useMemo(
    () => buildTodoFeatureCheckSet(todoFeatureChecks),
    [todoFeatureChecks]
  );

  const selectableLayers = useMemo(
    () => gisLayers.filter((l) => l.features.length > 0),
    [gisLayers]
  );

  const activePickLayer = useMemo(
    () =>
      selectableLayers.find((l) => l.id === selectedGisLayerId) ??
      selectableLayers[0] ??
      null,
    [selectableLayers, selectedGisLayerId]
  );

  const resolvedPickFeatureId = useMemo(() => {
    if (!activePickLayer) return '';
    if (activePickLayer.features.some((f) => f.id === selectedGisFeatureId)) {
      return selectedGisFeatureId;
    }
    return activePickLayer.features[0]?.id ?? '';
  }, [activePickLayer, selectedGisFeatureId]);

  const suggestionList = useMemo(() => {
    const seen = new Set<string>();
    const result: string[] = [];
    const addCandidate = (raw: string) => {
      const norm = normalizeSubAreaPath(raw, areaName, areaShortName);
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        result.push(norm);
      }
    };
    if (subAreaSuggestions) {
      for (const s of subAreaSuggestions) {
        addCandidate(s);
      }
    }
    if (mapType === 'japan' && areaCode) {
      const munis = JAPAN_MUNICIPALITIES_BY_PREF[areaCode] ?? [];
      for (const m of munis) {
        addCandidate(m);
      }
    }
    return result;
  }, [subAreaSuggestions, mapType, areaCode, areaName, areaShortName]);

  if (!open || !todo) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError('タイトルを入力してください');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await onSave({
        title: trimmedTitle.slice(0, 200),
        memo: memo.trim().slice(0, 1000),
        subAreaPath: normalizeSubAreaPath(subAreaPath, areaName, areaShortName),
        targetDate: targetDate ? targetDate : null,
        kanbanColumnId,
        ...(draftGeometry !== undefined ? { geometry: draftGeometry } : {}),
        ...(draftGeometrySource !== undefined
          ? { geometrySource: draftGeometrySource }
          : {}),
        subTodos: draftSubTodos
          .map((s) => ({
            id: s.id,
            title: s.title.trim(),
            completed: s.completed,
          }))
          .filter((s) => s.title.length > 0),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ToDoの更新に失敗しました');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!confirmingDelete) {
      setConfirmingDelete(true);
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await onDelete();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ToDoの削除に失敗しました');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-base font-bold text-slate-900">ToDoを編集</h2>
            {areaName && (
              <span className="truncate rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                {areaName}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600 disabled:opacity-50"
            aria-label="閉じる"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
              {error}
            </div>
          )}

          <div>
            <label
              htmlFor="todo-edit-title"
              className="mb-1.5 block text-xs font-semibold text-slate-700"
            >
              タイトル <span className="text-rose-500">*</span>
            </label>
            <input
              id="todo-edit-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={200}
              required
              autoFocus
              disabled={submitting}
              placeholder="ToDoのタイトル"
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50"
            />
          </div>

          <div>
            <label
              htmlFor="todo-edit-sub-area"
              className="mb-1.5 block text-xs font-semibold text-slate-700"
            >
              サブエリア（市区町村・州・街区など / 区切り・任意）
            </label>
            <div className="flex items-center gap-2">
              <input
                id="todo-edit-sub-area"
                type="text"
                list="todo-edit-sub-area-list"
                value={subAreaPath}
                onChange={(e) => setSubAreaPath(e.target.value)}
                maxLength={200}
                disabled={submitting}
                placeholder={
                  mapType === 'world'
                    ? '例: California/San Francisco'
                    : '例: 千代田区/永田町'
                }
                className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50"
              />
              {subAreaPath && (
                <button
                  type="button"
                  onClick={() => setSubAreaPath('')}
                  disabled={submitting}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
                >
                  クリア
                </button>
              )}
            </div>
            <datalist id="todo-edit-sub-area-list">
              {suggestionList.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
            <p className="mt-1 text-[11px] text-slate-500">
              「/」区切りで階層を指定できます（{areaName ? `${areaName}/... 形式の入力も自動正規化` : '例: 市区町村/町丁目'}）
            </p>
          </div>

          <div>
            <label
              htmlFor="todo-edit-column"
              className="mb-1.5 block text-xs font-semibold text-slate-700"
            >
              ステータス（カンバン列）
            </label>
            <select
              id="todo-edit-column"
              value={kanbanColumnId}
              onChange={(e) => setKanbanColumnId(e.target.value)}
              disabled={submitting}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50"
            >
              {columns.map((col) => (
                <option key={col.id} value={col.id}>
                  {col.name}
                  {col.isDone ? '（完了）' : ''}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="todo-edit-target-date"
              className="mb-1.5 block text-xs font-semibold text-slate-700"
            >
              最終目標日（任意）
            </label>
            <div className="flex items-center gap-2">
              <input
                id="todo-edit-target-date"
                type="date"
                value={targetDate}
                onChange={(e) => setTargetDate(e.target.value)}
                disabled={submitting}
                className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50"
              />
              {targetDate && (
                <button
                  type="button"
                  onClick={() => setTargetDate('')}
                  disabled={submitting}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
                >
                  解除
                </button>
              )}
            </div>
            {!targetDate && areaTargetDate && (
              <p className="mt-1 text-[11px] text-slate-500">
                未設定時はエリアの目標日（{formatTargetDate(areaTargetDate)}）を継承します
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="todo-edit-memo"
              className="mb-1.5 block text-xs font-semibold text-slate-700"
            >
              メモ・コメント
            </label>
            <textarea
              id="todo-edit-memo"
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              maxLength={1000}
              rows={4}
              disabled={submitting}
              placeholder="メモやコメントを入力（任意）"
              className="w-full resize-y rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50"
            />
          </div>

          {(() => {
            const effectiveGeometry =
              draftGeometry !== undefined ? draftGeometry : todo.geometry ?? null;
            const effectiveSource =
              draftGeometry !== undefined
                ? draftGeometrySource ?? null
                : todo.geometrySource ?? null;
            const previewTodoForChecklist = {
              id: todo.id,
              geometry: effectiveGeometry,
              geometryBBox: effectiveGeometry
                ? computeGeometryBBox(effectiveGeometry)
                : null,
            };

            return (
              <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                    <MapPin className="h-3.5 w-3.5 text-slate-500" />
                    <span>ジオメトリ（範囲・位置）</span>
                    <span className="rounded bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 ring-1 ring-slate-200">
                      {formatGeometrySourceLabel(effectiveGeometry, effectiveSource)}
                    </span>
                  </div>
                  {effectiveGeometry && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => {
                        setDraftGeometry(null);
                        setDraftGeometrySource(null);
                      }}
                      className="rounded-lg border border-rose-200 bg-white px-2 py-1 text-[11px] font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                    >
                      解除
                    </button>
                  )}
                </div>

                {selectableLayers.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Layers className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <select
                      value={activePickLayer?.id ?? ''}
                      onChange={(e) => {
                        setSelectedGisLayerId(e.target.value);
                        setSelectedGisFeatureId('');
                      }}
                      disabled={submitting}
                      aria-label="取り込むGISレイヤー"
                      className="max-w-[140px] rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-700"
                    >
                      {selectableLayers.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={resolvedPickFeatureId}
                      onChange={(e) => setSelectedGisFeatureId(e.target.value)}
                      disabled={submitting || !activePickLayer}
                      aria-label="取り込むGIS地物"
                      className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-700"
                    >
                      {activePickLayer?.features.map((f) => {
                        const label =
                          getFeatureLabel(f, activePickLayer.labelProperty) ||
                          getFeatureLabel(f, activePickLayer.todoMatchProperty) ||
                          String(f.properties?.name ?? '').trim() ||
                          f.id;
                        return (
                          <option key={f.id} value={f.id}>
                            {label} ({f.geometry.type})
                          </option>
                        );
                      })}
                    </select>
                    <button
                      type="button"
                      disabled={submitting || !activePickLayer || !resolvedPickFeatureId}
                      onClick={() => {
                        const feat = activePickLayer?.features.find(
                          (f) => f.id === resolvedPickFeatureId
                        );
                        if (!feat) return;
                        setDraftGeometry(feat.geometry);
                        setDraftGeometrySource('gis_feature');
                      }}
                      className="shrink-0 rounded-lg bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-900 disabled:opacity-50"
                    >
                      地物を設定
                    </button>
                  </div>
                )}

                <TodoContainedFeaturesChecklist
                  projectId={projectId}
                  todo={previewTodoForChecklist}
                  gisLayers={gisLayers}
                  completedCheckKeys={completedCheckKeys}
                  activeUserSnapshot={activeUserSnapshot}
                  onProjectUpdated={onProjectUpdated}
                  compact={false}
                />
              </div>
            );
          })()}

          <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/60 p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-700">
                子ToDo（任意チェックリスト）
              </span>
              {draftSubTodos.length > 0 && (
                <span className="text-[11px] font-semibold text-slate-500">
                  {draftSubTodos.filter((s) => s.completed).length}/{draftSubTodos.length}
                </span>
              )}
            </div>

            {draftSubTodos.length > 0 && (
              <ul className="space-y-1.5">
                {draftSubTodos.map((sub, idx) => (
                  <li
                    key={sub.id}
                    className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2 py-1"
                  >
                    <input
                      type="checkbox"
                      checked={sub.completed}
                      onChange={(e) => {
                        const nextCompleted = e.target.checked;
                        const nextList = draftSubTodos.map((item) =>
                          item.id === sub.id
                            ? { ...item, completed: nextCompleted }
                            : item
                        );
                        setDraftSubTodos(nextList);
                        const allSubDone = nextList.every((s) => s.completed);
                        const anySubDone = nextList.some((s) => s.completed);
                        const doneCol = columns.find((c) => c.isDone);
                        const nonDoneCols = columns.filter((c) => !c.isDone);
                        const currentCol = columns.find(
                          (c) => c.id === kanbanColumnId
                        );
                        if (allSubDone && doneCol && !currentCol?.isDone) {
                          setKanbanColumnId(doneCol.id);
                        } else if (
                          !allSubDone &&
                          currentCol?.isDone &&
                          nonDoneCols.length > 0
                        ) {
                          setKanbanColumnId(
                            anySubDone && nonDoneCols.length > 1
                              ? nonDoneCols[1].id
                              : nonDoneCols[0].id
                          );
                        }
                      }}
                      className="h-3.5 w-3.5 shrink-0 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                    />
                    <input
                      type="text"
                      value={sub.title}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDraftSubTodos((prev) =>
                          prev.map((item) =>
                            item.id === sub.id ? { ...item, title: val } : item
                          )
                        );
                      }}
                      maxLength={100}
                      className={`min-w-0 flex-1 bg-transparent text-xs focus:outline-none ${
                        sub.completed
                          ? 'text-slate-400 line-through'
                          : 'text-slate-800'
                      }`}
                    />
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => {
                        if (idx === 0) return;
                        setDraftSubTodos((prev) => {
                          const next = [...prev];
                          [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                          return next;
                        });
                      }}
                      title="上へ"
                      className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30"
                    >
                      <ArrowUp className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === draftSubTodos.length - 1}
                      onClick={() => {
                        if (idx === draftSubTodos.length - 1) return;
                        setDraftSubTodos((prev) => {
                          const next = [...prev];
                          [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
                          return next;
                        });
                      }}
                      title="下へ"
                      className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30"
                    >
                      <ArrowDown className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDraftSubTodos((prev) =>
                          prev.filter((item) => item.id !== sub.id)
                        )
                      }
                      title="削除"
                      className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={newSubTodoTitle}
                onChange={(e) => setNewSubTodoTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    const trimmed = newSubTodoTitle.trim();
                    if (!trimmed) return;
                    const newItem = {
                      id: crypto.randomUUID(),
                      title: trimmed,
                      completed: false,
                    };
                    setDraftSubTodos((prev) => [...prev, newItem]);
                    setNewSubTodoTitle('');
                    const currentCol = columns.find((c) => c.id === kanbanColumnId);
                    const nonDoneCols = columns.filter((c) => !c.isDone);
                    if (currentCol?.isDone && nonDoneCols.length > 0) {
                      setKanbanColumnId(
                        draftSubTodos.some((s) => s.completed) &&
                          nonDoneCols.length > 1
                          ? nonDoneCols[1].id
                          : nonDoneCols[0].id
                      );
                    }
                  }
                }}
                placeholder="子ToDoを追加..."
                maxLength={100}
                className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none"
              />
              <button
                type="button"
                disabled={!newSubTodoTitle.trim()}
                onClick={() => {
                  const trimmed = newSubTodoTitle.trim();
                  if (!trimmed) return;
                  const newItem = {
                    id: crypto.randomUUID(),
                    title: trimmed,
                    completed: false,
                  };
                  setDraftSubTodos((prev) => [...prev, newItem]);
                  setNewSubTodoTitle('');
                  const currentCol = columns.find((c) => c.id === kanbanColumnId);
                  const nonDoneCols = columns.filter((c) => !c.isDone);
                  if (currentCol?.isDone && nonDoneCols.length > 0) {
                    setKanbanColumnId(
                      draftSubTodos.some((s) => s.completed) &&
                        nonDoneCols.length > 1
                        ? nonDoneCols[1].id
                        : nonDoneCols[0].id
                    );
                  }
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-900 disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" />
                追加
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleDelete}
                disabled={submitting}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition disabled:opacity-50 ${
                  confirmingDelete
                    ? 'bg-rose-600 text-white hover:bg-rose-700'
                    : 'border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100'
                }`}
              >
                <Trash2 className="h-3.5 w-3.5" />
                {confirmingDelete ? '本当に削除する' : '削除'}
              </button>
              {confirmingDelete && (
                <button
                  type="button"
                  onClick={() => setConfirmingDelete(false)}
                  disabled={submitting}
                  className="rounded-lg px-2 py-1.5 text-xs font-medium text-slate-500 hover:bg-slate-100"
                >
                  やめる
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={submitting}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
              >
                キャンセル
              </button>
              <button
                type="submit"
                disabled={submitting || !title.trim()}
                className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? '保存中...' : '保存'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
