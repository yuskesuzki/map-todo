import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Calendar,
  CalendarClock,
  Check,
  CheckSquare,
  ListTodo,
  MapPin,
  MessageSquare,
  Pencil,
  RotateCcw,
  Search,
  Settings,
  Square,
  Target,
  X,
} from 'lucide-react';
import { formatAreaBreadcrumb, getSubAreaSegments } from '../shared/areas.ts';
import {
  getLocalDateTimeInputValue,
  toDateTimeInputValue,
} from '../shared/datetime.ts';
import { buildTodoFeatureCheckSet } from '../shared/gis.ts';
import { DEFAULT_KANBAN_COLUMNS, resolveKanbanColumnId } from '../shared/kanban.ts';
import type {
  AreaInfo,
  AreaRecord,
  GisLayer,
  KanbanColumn,
  MapType,
  MasterUser,
  ProjectDetail,
  TodoFeatureCheck,
  TodoItem,
  UpsertAreaRecordInput,
  UserSnapshot,
} from '../shared/types.ts';
import { TargetDateBadge } from './TargetDateBadge.tsx';
import { TodoContainedFeaturesChecklist } from './TodoContainedFeaturesChecklist.tsx';
import { TodoEditDialog } from './TodoEditDialog.tsx';
import { findTodoGisFeature, type TodoLocationTarget } from './TodoLocationDialog.tsx';
import { TodoSubTodosChecklist } from './TodoSubTodosChecklist.tsx';
import { UserBadge } from './UserBadge.tsx';

interface AreaDialogProps {
  projectId?: string;
  mapType: MapType;
  area: AreaInfo | null;
  record?: AreaRecord;
  gisLayers?: GisLayer[];
  todoFeatureChecks?: readonly TodoFeatureCheck[];
  kanbanColumns?: KanbanColumn[];
  accentColor: string;
  users: MasterUser[];
  selectedUserId: string | null;
  onSelectUserId: (userId: string | null) => void;
  onProjectUpdated?: (updated: ProjectDetail) => void;
  isSubmitting: boolean;
  errorMessage: string | null;
  onClose: () => void;
  onSave: (areaCode: string, input: UpsertAreaRecordInput) => Promise<void>;
  onReset: (areaCode: string) => Promise<void>;
  onOpenAreaSettings?: (areaCode: string) => void;
  onOpenMunicipalityMap?: (areaCode: string) => void;
  onOpenTodoLocation?: (target: TodoLocationTarget) => void;
}

export function AreaDialog({
  projectId,
  mapType,
  area,
  record,
  gisLayers = [],
  todoFeatureChecks = [],
  kanbanColumns,
  accentColor,
  users,
  selectedUserId,
  onSelectUserId,
  onProjectUpdated,
  isSubmitting,
  errorMessage,
  onClose,
  onSave,
  onReset,
  onOpenAreaSettings,
  onOpenMunicipalityMap,
  onOpenTodoLocation,
}: AreaDialogProps) {
  const [updatedAt, setUpdatedAt] = useState('');
  const [memo, setMemo] = useState('');
  const [isTarget, setIsTarget] = useState(false);
  const [targetDate, setTargetDate] = useState('');
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [editingMemoTodoIds, setEditingMemoTodoIds] = useState<Record<string, boolean>>({});
  const [todoSearch, setTodoSearch] = useState('');
  const [editingTodo, setEditingTodo] = useState<TodoItem | null>(null);
  const [showUncheckedOnly, setShowUncheckedOnly] = useState(false);
  const [pendingTargetDateConfirm, setPendingTargetDateConfirm] = useState<{
    nextTargetDate: string;
    count: number;
  } | null>(null);

  useEffect(() => {
    if (!area) {
      return;
    }
    setUpdatedAt(
      record?.updatedAt
        ? toDateTimeInputValue(record.updatedAt)
        : getLocalDateTimeInputValue()
    );
    setMemo(record?.memo ?? '');
    setIsTarget(record?.isTarget ?? false);
    setTargetDate(record?.targetDate ?? '');
    setTodos(record?.todos.map((t) => ({ ...t, memo: t.memo ?? '' })) ?? []);
    setEditingMemoTodoIds({});
    setTodoSearch('');
    setShowUncheckedOnly(false);
    setPendingTargetDateConfirm(null);
  }, [area, record]);

  useEffect(() => {
    if (!area) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isSubmitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [area, isSubmitting, onClose]);

  const areaSubAreaSuggestions = useMemo(() => {
    const set = new Set<string>();
    for (const todo of todos) {
      const segs = getSubAreaSegments(todo.subAreaPath);
      for (let i = 1; i <= segs.length; i++) {
        set.add(segs.slice(0, i).join('/'));
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'ja'));
  }, [todos]);

  const visibleTodos = useMemo(() => {
    const query = todoSearch.trim().toLowerCase();
    return todos.filter((todo) => {
      if (showUncheckedOnly && todo.completed) {
        return false;
      }
      if (
        query &&
        !todo.title.toLowerCase().includes(query) &&
        !todo.memo.toLowerCase().includes(query)
      ) {
        return false;
      }
      return true;
    });
  }, [todos, todoSearch, showUncheckedOnly]);

  const activeUserSnapshot: UserSnapshot | null = useMemo(() => {
    if (!selectedUserId) {
      return null;
    }
    const found = users.find((u) => u.id === selectedUserId);
    if (!found) {
      return null;
    }
    return {
      id: found.id,
      name: found.name,
      icon: found.icon,
      color: found.color,
    };
  }, [users, selectedUserId]);

  const completedCheckKeys = useMemo(
    () => buildTodoFeatureCheckSet(todoFeatureChecks),
    [todoFeatureChecks]
  );

  if (!area) {
    return null;
  }

  const effectiveColor = record?.color ?? accentColor;
  const doneCount = todos.filter((t) => t.completed).length;
  const isCompletedPreview =
    todos.length > 0 ? doneCount === todos.length : Boolean(record?.isCompleted);
  const isInProgress =
    !isCompletedPreview &&
    todos.length > 0 &&
    (doneCount > 0 || Boolean(record?.updatedAt));
  const progressPct =
    todos.length > 0 ? Math.round((doneCount / todos.length) * 100) : 0;

  const hasProgress = Boolean(
    record &&
      (record.updatedAt ||
        record.isCompleted ||
        record.memo.trim() ||
        record.todos.some((t) => t.completed || t.memo.trim()))
  );

  const effectiveColumns =
    kanbanColumns && kanbanColumns.length > 0 ? kanbanColumns : DEFAULT_KANBAN_COLUMNS;

  const handleToggleTodo = (todoId: string) => {
    setTodos((prev) =>
      prev.map((todo) => {
        if (todo.id !== todoId) {
          return todo;
        }
        const nextCompleted = !todo.completed;
        const nextColumnId = resolveKanbanColumnId(
          effectiveColumns,
          nextCompleted,
          todo.kanbanColumnId
        );
        return {
          ...todo,
          completed: nextCompleted,
          kanbanColumnId: nextColumnId,
          completedBy: nextCompleted ? activeUserSnapshot : null,
        };
      })
    );
  };

  const handleChangeTodoColumn = (todoId: string, nextColId: string) => {
    const col = effectiveColumns.find((c) => c.id === nextColId);
    if (!col) return;
    setTodos((prev) =>
      prev.map((todo) => {
        if (todo.id !== todoId) {
          return todo;
        }
        const nextCompleted = col.isDone;
        return {
          ...todo,
          kanbanColumnId: col.id,
          completed: nextCompleted,
          completedBy: nextCompleted
            ? todo.completedBy ?? activeUserSnapshot
            : null,
        };
      })
    );
  };

  const handleChangeTodoMemo = (todoId: string, nextMemo: string) => {
    setTodos((prev) =>
      prev.map((todo) =>
        todo.id === todoId ? { ...todo, memo: nextMemo.slice(0, 1000) } : todo
      )
    );
  };

  const toggleTodoMemoEditor = (todoId: string) => {
    setEditingMemoTodoIds((prev) => ({
      ...prev,
      [todoId]: !prev[todoId],
    }));
  };

  const saveWithCompletion = async (nextManualCompleted: boolean) => {
    if (!updatedAt) {
      return;
    }
    await onSave(area.code, {
      updatedAt,
      memo,
      isTarget,
      targetDate: targetDate ? targetDate : null,
      manualCompleted: todos.length === 0 ? nextManualCompleted : false,
      updatedBy: activeUserSnapshot,
      todos: todos.map((t) => ({
        id: t.id,
        title: t.title,
        completed: t.completed,
        memo: t.memo,
        subAreaPath: t.subAreaPath ?? '',
        targetDate: t.targetDate ?? null,
        completedBy: t.completed ? t.completedBy ?? null : null,
        kanbanColumnId: t.kanbanColumnId,
        kanbanOrder: t.kanbanOrder,
        ...(t.geometry !== undefined
          ? {
              geometry: t.geometry,
              geometrySource: t.geometrySource ?? null,
            }
          : {}),
        ...(t.subTodos !== undefined
          ? {
              subTodos: t.subTodos.map((s) => ({
                id: s.id,
                title: s.title,
                completed: s.completed,
              })),
            }
          : {}),
      })),
    });
  };

  const handleChangeAreaTargetDate = (nextDate: string) => {
    if (nextDate === targetDate) return;
    const configuredTodoCount = todos.filter((t) => Boolean(t.targetDate)).length;
    if (configuredTodoCount > 0) {
      setPendingTargetDateConfirm({
        nextTargetDate: nextDate,
        count: configuredTodoCount,
      });
      return;
    }
    setTargetDate(nextDate);
  };

  const confirmAreaTargetDateChange = () => {
    if (!pendingTargetDateConfirm) return;
    const { nextTargetDate } = pendingTargetDateConfirm;
    setTargetDate(nextTargetDate);
    setTodos((prev) =>
      prev.map((t) => ({
        ...t,
        targetDate: nextTargetDate ? nextTargetDate : null,
      }))
    );
    setPendingTargetDateConfirm(null);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    await saveWithCompletion(true);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[1px]"
      onClick={() => {
        if (!isSubmitting) {
          onClose();
        }
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="area-dialog-title"
    >
      <div
        className="flex max-h-[92vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between border-b border-slate-100 px-6 py-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <span
                className="inline-block h-3.5 w-3.5 rounded-full border border-slate-300"
                style={{
                  backgroundColor: isCompletedPreview ? effectiveColor : '#ffffff',
                }}
              />
              <h2
                id="area-dialog-title"
                className="text-lg font-bold text-slate-900"
              >
                {area.name}
              </h2>
              {isTarget && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-700">
                  <Target className="h-3 w-3" />
                  目標対象
                </span>
              )}
              {isCompletedPreview ? (
                <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
                  完了済み
                </span>
              ) : isInProgress ? (
                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">
                  進行中 ({doneCount}/{todos.length})
                </span>
              ) : todos.length > 0 ? (
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                  未着手 (0/{todos.length})
                </span>
              ) : (
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                  未完了
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-500">{area.region}</p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {mapType === 'japan' && onOpenMunicipalityMap && (
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => onOpenMunicipalityMap(area.code)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
              >
                <MapPin className="h-3.5 w-3.5" />
                市区町村マップ
              </button>
            )}
            {onOpenAreaSettings && (
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => onOpenAreaSettings(area.code)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50"
              >
                <Settings className="h-3.5 w-3.5" />
                配色・ToDo設定
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 disabled:opacity-50"
              aria-label="閉じる"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-1 flex-col overflow-hidden">
          <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
            {errorMessage && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                {errorMessage}
              </div>
            )}

            {/* ToDo List execution section (only shown when ToDos are configured) */}
            {todos.length > 0 && (
              <section className="rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-800">
                    <ListTodo className="h-4 w-4 text-slate-600" />
                    ToDoリスト
                  </div>
                  <span className="text-xs font-semibold text-slate-700">
                    {doneCount} / {todos.length} 件完了（{progressPct}%）
                  </span>
                </div>

                <p className="mt-1 text-[11px] text-slate-500">
                  すべての項目をチェックして保存すると、この
                  {mapType === 'world' ? '国・地域' : '都道府県'}が塗りつぶされます。
                </p>

                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${progressPct}%`,
                      backgroundColor: effectiveColor,
                    }}
                  />
                </div>

                <div className="mt-3 space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setTodos((prev) =>
                          prev.map((t) =>
                            t.completed
                              ? t
                              : {
                                  ...t,
                                  completed: true,
                                  completedBy: activeUserSnapshot,
                                }
                          )
                        )
                      }
                      className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <CheckSquare className="h-3 w-3" />
                      すべてチェック
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setTodos((prev) =>
                          prev.map((t) => ({
                            ...t,
                            completed: false,
                            completedBy: null,
                          }))
                        )
                      }
                      className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <Square className="h-3 w-3" />
                      すべて未チェック
                    </button>
                  </div>

                  {todos.length >= 8 && (
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                        <input
                          type="text"
                          value={todoSearch}
                          onChange={(e) => setTodoSearch(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') e.preventDefault();
                          }}
                          placeholder="ToDo内を検索..."
                          className="w-full rounded-md border border-slate-200 py-1 pr-2 pl-7 text-xs text-slate-800 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none"
                        />
                      </div>
                      <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-slate-600">
                        <input
                          type="checkbox"
                          checked={showUncheckedOnly}
                          onChange={(e) => setShowUncheckedOnly(e.target.checked)}
                          className="rounded border-slate-300"
                        />
                        未チェックのみ
                      </label>
                    </div>
                  )}

                  <ul className="max-h-56 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
                    {visibleTodos.length === 0 ? (
                      <li className="px-3 py-4 text-center text-xs text-slate-400">
                        条件に一致するToDoはありません
                      </li>
                    ) : (
                      visibleTodos.map((todo) => {
                        const isMemoEditing = Boolean(editingMemoTodoIds[todo.id]);
                        const hasMemo = todo.memo.trim().length > 0;
                        const hasLocation =
                          Boolean(todo.geometry) ||
                          Boolean(findTodoGisFeature(gisLayers, todo.id, todo.title));

                        return (
                          <li
                            key={todo.id}
                            className="px-3 py-2 hover:bg-slate-50/80"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                                <input
                                  type="checkbox"
                                  checked={todo.completed}
                                  onChange={() => handleToggleTodo(todo.id)}
                                  className="h-4 w-4 shrink-0 rounded border-slate-300 accent-slate-900"
                                />
                                <span
                                  className={`truncate text-sm ${
                                    todo.completed
                                      ? 'text-slate-400 line-through'
                                      : 'text-slate-800'
                                  }`}
                                >
                                  {todo.title}
                                </span>
                              </label>
                              {todo.subAreaPath && (
                                <span
                                  title={formatAreaBreadcrumb(area.name, todo.subAreaPath)}
                                  className="max-w-[150px] shrink-0 truncate rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700"
                                >
                                  {todo.subAreaPath.split('/').join(' / ')}
                                </span>
                              )}
                              {todo.targetDate && (
                                <TargetDateBadge
                                  targetDate={todo.targetDate}
                                  isCompleted={todo.completed}
                                />
                              )}
                              <select
                                value={todo.kanbanColumnId}
                                onChange={(e) =>
                                  handleChangeTodoColumn(todo.id, e.target.value)
                                }
                                aria-label={`${todo.title}のカンバン状態`}
                                className="max-w-[110px] shrink-0 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-medium text-slate-700 focus:border-slate-400 focus:bg-white focus:outline-none"
                              >
                                {effectiveColumns.map((col) => (
                                  <option key={col.id} value={col.id}>
                                    {col.name}
                                  </option>
                                ))}
                              </select>
                              {todo.completed && todo.completedBy && (
                                <UserBadge
                                  user={todo.completedBy}
                                  size="xs"
                                  className="max-w-[110px] shrink-0"
                                />
                              )}
                              {onOpenTodoLocation && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onOpenTodoLocation({
                                      todoId: todo.id,
                                      todoTitle: todo.title,
                                      areaCode: area.code,
                                      areaName: area.name,
                                    })
                                  }
                                  title={
                                    hasLocation
                                      ? 'GIS位置情報を編集（登録済み）'
                                      : 'GISレイヤーに位置情報を追加'
                                  }
                                  aria-label={`${todo.title}の位置情報を設定`}
                                  className={`shrink-0 rounded p-1 transition-colors ${
                                    hasLocation
                                      ? 'bg-rose-50 text-rose-600 hover:bg-rose-100'
                                      : 'text-slate-400 hover:bg-slate-100 hover:text-slate-600'
                                  }`}
                                >
                                  <MapPin className="h-3.5 w-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => toggleTodoMemoEditor(todo.id)}
                                title="項目メモを編集"
                                aria-label={`${todo.title}のメモを編集`}
                                className={`shrink-0 rounded p-1 transition-colors ${
                                  isMemoEditing || hasMemo
                                    ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                                    : 'text-slate-400 hover:bg-slate-100 hover:text-slate-600'
                                }`}
                              >
                                <MessageSquare className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingTodo(todo)}
                                title="ToDoを編集"
                                aria-label={`${todo.title}を編集`}
                                className="shrink-0 rounded p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                            </div>

                            <div className="pl-6">
                              <TodoContainedFeaturesChecklist
                                projectId={projectId}
                                todo={todo}
                                gisLayers={gisLayers}
                                completedCheckKeys={completedCheckKeys}
                                activeUserSnapshot={activeUserSnapshot}
                                onProjectUpdated={onProjectUpdated}
                                compact
                              />
                              <TodoSubTodosChecklist
                                projectId={projectId}
                                todo={todo}
                                activeUserSnapshot={activeUserSnapshot}
                                onProjectUpdated={onProjectUpdated}
                                compact
                                allowQuickAdd
                              />
                            </div>

                            {isMemoEditing ? (
                              <div className="mt-1.5 pl-6">
                                <textarea
                                  rows={2}
                                  maxLength={1000}
                                  value={todo.memo}
                                  onChange={(e) =>
                                    handleChangeTodoMemo(todo.id, e.target.value)
                                  }
                                  placeholder="この項目のメモを入力..."
                                  className="w-full resize-y rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none"
                                />
                              </div>
                            ) : (
                              hasMemo && (
                                <button
                                  type="button"
                                  onClick={() => toggleTodoMemoEditor(todo.id)}
                                  className="mt-1 block w-full pl-6 text-left text-xs whitespace-pre-wrap break-words text-slate-500 hover:text-slate-700"
                                >
                                  {todo.memo}
                                </button>
                              )
                            )}
                          </li>
                        );
                      })
                    )}
                  </ul>
                </div>
              </section>
            )}

            {/* Actor / User selector */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700">
                  更新者・マークする利用者
                </span>
                {record?.updatedBy && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                    前回:
                    <UserBadge user={record.updatedBy} size="xs" />
                  </span>
                )}
              </div>

              {users.length === 0 ? (
                <p className="text-xs text-slate-500">
                  利用者が未登録です（プロジェクト一覧画面の「利用者マスタ」から登録できます）
                </p>
              ) : (
                <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                  <button
                    type="button"
                    onClick={() => onSelectUserId(null)}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-all ${
                      selectedUserId === null
                        ? 'border-slate-900 bg-white text-slate-900 ring-2 ring-slate-900/15'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                    }`}
                  >
                    未指定
                  </button>
                  {users.map((user) => {
                    const selected = selectedUserId === user.id;
                    return (
                      <button
                        key={user.id}
                        type="button"
                        onClick={() => onSelectUserId(user.id)}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-all ${
                          selected
                            ? 'border-slate-900 bg-white text-slate-900 ring-2 ring-slate-900/15'
                            : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                        }`}
                      >
                        <UserBadge user={user} size="xs" />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Goal & Target Date */}
            <section className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                  <Target className="h-3.5 w-3.5 text-slate-600" />
                  目標・達成目標日
                </div>
                {targetDate && (
                  <TargetDateBadge
                    targetDate={targetDate}
                    isCompleted={isCompletedPreview}
                  />
                )}
              </div>

              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={isTarget}
                    onChange={(e) => setIsTarget(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 accent-slate-900"
                  />
                  目標対象に指定する
                </label>

                <div className="flex items-center gap-2">
                  <label
                    htmlFor="area-target-date"
                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-600"
                  >
                    <Calendar className="h-3.5 w-3.5" />
                    目標日
                  </label>
                  <input
                    id="area-target-date"
                    type="date"
                    value={targetDate}
                    onChange={(e) => handleChangeAreaTargetDate(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900 focus:border-slate-500 focus:outline-none"
                  />
                  {targetDate && (
                    <button
                      type="button"
                      onClick={() => handleChangeAreaTargetDate('')}
                      className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                    >
                      クリア
                    </button>
                  )}
                </div>
              </div>
            </section>

            {/* Updated at */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label
                  htmlFor="area-updated-at"
                  className="text-sm font-medium text-slate-700"
                >
                  更新日時
                </label>
                <button
                  type="button"
                  onClick={() => setUpdatedAt(getLocalDateTimeInputValue())}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
                >
                  <CalendarClock className="h-3.5 w-3.5" />
                  現在日時
                </button>
              </div>
              <input
                id="area-updated-at"
                type="datetime-local"
                required
                value={updatedAt}
                onChange={(event) => setUpdatedAt(event.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-500 focus:ring-2 focus:ring-slate-200 focus:outline-none"
              />
            </div>

            {/* Memo */}
            <div>
              <label
                htmlFor="area-memo"
                className="mb-1.5 block text-sm font-medium text-slate-700"
              >
                メモ
              </label>
              <textarea
                id="area-memo"
                rows={3}
                value={memo}
                onChange={(event) => setMemo(event.target.value)}
                placeholder="作業内容や気づいたことなどを記録できます..."
                className="w-full resize-y rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:ring-2 focus:ring-slate-200 focus:outline-none"
              />
            </div>
          </div>

          {/* Footer */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-white px-6 py-4">
            <div>
              {hasProgress && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => onReset(area.code)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3 py-2 text-sm font-medium text-rose-600 transition-colors hover:bg-rose-50 disabled:opacity-50"
                >
                  <RotateCcw className="h-4 w-4" />
                  記録をリセット
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={onClose}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
              >
                キャンセル
              </button>
              {todos.length === 0 && (
                <button
                  type="button"
                  disabled={isSubmitting || !updatedAt}
                  onClick={() => void saveWithCompletion(Boolean(record?.manualCompleted))}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50"
                >
                  {isSubmitting ? '保存中...' : 'メモを保存'}
                </button>
              )}
              <button
                type="submit"
                disabled={isSubmitting || !updatedAt}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white shadow-sm transition-colors hover:bg-slate-800 disabled:opacity-50"
              >
                <Check className="h-4 w-4" />
                {isSubmitting
                  ? '保存中...'
                  : todos.length === 0
                  ? '完了として保存'
                  : doneCount === todos.length
                  ? `保存（完了！ ${doneCount}/${todos.length}）`
                  : `保存（進捗 ${doneCount}/${todos.length}）`}
              </button>
            </div>
          </div>
        </form>
      </div>

      <TodoEditDialog
        open={Boolean(editingTodo)}
        todo={
          editingTodo
            ? todos.find((t) => t.id === editingTodo.id) ?? editingTodo
            : null
        }
        projectId={projectId}
        gisLayers={gisLayers}
        todoFeatureChecks={todoFeatureChecks}
        activeUserSnapshot={activeUserSnapshot}
        onProjectUpdated={onProjectUpdated}
        areaName={area.name}
        areaShortName={area.shortName}
        areaCode={area.code}
        mapType={mapType}
        subAreaSuggestions={areaSubAreaSuggestions}
        areaTargetDate={targetDate || null}
        columns={kanbanColumns ?? DEFAULT_KANBAN_COLUMNS}
        onClose={() => setEditingTodo(null)}
        onSave={(values) => {
          if (!editingTodo) return;
          const cols = kanbanColumns ?? DEFAULT_KANBAN_COLUMNS;
          const targetCol = cols.find(
            (c) => c.id === values.kanbanColumnId
          );
          const nextCompleted = targetCol
            ? targetCol.isDone
            : editingTodo.completed;
          setTodos((prev) =>
            prev.map((t) =>
              t.id === editingTodo.id
                ? {
                    ...t,
                    title: values.title,
                    memo: values.memo,
                    subAreaPath: values.subAreaPath || undefined,
                    targetDate: values.targetDate,
                    kanbanColumnId: values.kanbanColumnId,
                    completed: nextCompleted,
                    completedBy: nextCompleted
                      ? t.completedBy ?? activeUserSnapshot
                      : null,
                    ...(values.geometry !== undefined
                      ? {
                          geometry: values.geometry,
                          geometrySource: values.geometrySource ?? null,
                        }
                      : {}),
                    subTodos: values.subTodos.map((s, idx) => ({
                      id: s.id ?? crypto.randomUUID(),
                      title: s.title,
                      completed: Boolean(s.completed),
                      sortOrder: idx,
                    })),
                  }
                : t
            )
          );
        }}
        onDelete={() => {
          if (!editingTodo) return;
          setTodos((prev) => prev.filter((t) => t.id !== editingTodo.id));
        }}
      />

      {pendingTargetDateConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
          onClick={() => setPendingTargetDateConfirm(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-600">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-bold text-slate-900">
                  {pendingTargetDateConfirm.nextTargetDate
                    ? 'ToDoの目標完了日も上書きされます'
                    : 'ToDoの目標完了日も消去されます'}
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                  このエリア内の {pendingTargetDateConfirm.count} 件の ToDo に個別の目標完了日が設定されています。
                  {pendingTargetDateConfirm.nextTargetDate
                    ? `エリア全体の目標日を設定すると、これらの ToDo の目標完了日も「${pendingTargetDateConfirm.nextTargetDate}」で上書きされます。`
                    : 'エリア全体の目標日をクリアすると、これらの ToDo に設定済みの目標完了日も消去されます。'}
                  よろしいですか？
                </p>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingTargetDateConfirm(null)}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-600 transition hover:bg-slate-50"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={confirmAreaTargetDateChange}
                className="rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-amber-700"
              >
                OK
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
