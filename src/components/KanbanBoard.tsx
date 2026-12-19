import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Columns3,
  FileText,
  GripVertical,
  MapPin,
  MessageSquare,
  Pencil,
  Plus,
  Search,
  Target,
  Trash2,
  X,
} from 'lucide-react';
import {
  bulkDeleteProjectTodos,
  moveKanbanTodo,
  saveAreaRecord,
} from '../api/client.ts';
import { JAPAN_MUNICIPALITIES_BY_PREF } from '../data/japanMunicipalities.ts';
import {
  doesSubAreaPathMatchFilter,
  formatAreaBreadcrumb,
  formatFullAreaPath,
  getAreasForMapType,
  getAreaUnitLabel,
  getSubAreaSegments,
  normalizeSubAreaPath,
} from '../shared/areas.ts';
import { getLocalDateTimeInputValue } from '../shared/datetime.ts';
import { buildTodoFeatureCheckSet } from '../shared/gis.ts';
import { resolveKanbanColumnId } from '../shared/kanban.ts';
import type {
  GisGeometry,
  ProjectDetail,
  SubTodoInput,
  TodoGeometrySource,
  TodoItem,
  UserSnapshot,
} from '../shared/types.ts';
import { KanbanReportDialog } from './KanbanReportDialog.tsx';
import { TargetDateBadge } from './TargetDateBadge.tsx';
import { TodoContainedFeaturesChecklist } from './TodoContainedFeaturesChecklist.tsx';
import { TodoSubTodosChecklist } from './TodoSubTodosChecklist.tsx';
import { TodoEditDialog } from './TodoEditDialog.tsx';
import { findTodoGisFeature, type TodoLocationTarget } from './TodoLocationDialog.tsx';
import { UserBadge } from './UserBadge.tsx';

interface InlineMemoEditorProps {
  initialValue: string;
  saving: boolean;
  onCommit: (nextMemo: string) => Promise<void> | void;
  onCancel: () => void;
}

function InlineMemoEditor({
  initialValue,
  saving,
  onCommit,
  onCancel,
}: InlineMemoEditorProps) {
  const [draft, setDraft] = useState(initialValue);
  const cancelBlurRef = useRef(false);

  return (
    <div
      className="mt-2 space-y-1.5 rounded-lg border border-slate-200 bg-slate-50/80 p-2"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <textarea
        rows={3}
        maxLength={1000}
        value={draft}
        autoFocus
        disabled={saving}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (cancelBlurRef.current) {
            cancelBlurRef.current = false;
            return;
          }
          void onCommit(draft);
        }}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            cancelBlurRef.current = true;
            onCancel();
          }
        }}
        placeholder="コメント（メモ）を入力..."
        className="w-full resize-y rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none"
      />
      <div className="flex items-center justify-between text-[10px] text-slate-400">
        <span>{saving ? '保存中...' : 'フォーカスを外すと自動保存'}</span>
        <span>Escでキャンセル</span>
      </div>
    </div>
  );
}

interface KanbanBoardProps {
  project: ProjectDetail;
  activeUserSnapshot: UserSnapshot | null;
  onProjectUpdated: (updated: ProjectDetail) => void;
  onOpenArea: (areaCode: string) => void;
  onOpenColumnsDialog: () => void;
  onOpenTodoLocation?: (target: TodoLocationTarget) => void;
}

interface KanbanCardItem {
  todo: TodoItem;
  areaCode: string;
  areaName: string;
  areaColor: string | null;
  isTarget: boolean;
  targetDate: string | null;
}

export function KanbanBoard({
  project,
  activeUserSnapshot,
  onProjectUpdated,
  onOpenArea,
  onOpenColumnsDialog,
  onOpenTodoLocation,
}: KanbanBoardProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [areaFilter, setAreaFilter] = useState<string>('all');
  const [subAreaFilter, setSubAreaFilter] = useState<string>('all');
  const [targetOnly, setTargetOnly] = useState(false);

  const [draggedTodoId, setDraggedTodoId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    columnId: string;
    displayIndex: number;
  } | null>(null);
  const [moving, setMoving] = useState(false);
  const [boardError, setBoardError] = useState<string | null>(null);

  const [addingColumnId, setAddingColumnId] = useState<string | null>(null);
  const [newTodoAreaCode, setNewTodoAreaCode] = useState<string>('');
  const [newTodoTitle, setNewTodoTitle] = useState('');
  const [newTodoMemo, setNewTodoMemo] = useState('');
  const [newTodoSubAreaPath, setNewTodoSubAreaPath] = useState('');
  const [newTodoTargetDate, setNewTodoTargetDate] = useState('');
  const [addingSubmitting, setAddingSubmitting] = useState(false);

  const [editingItem, setEditingItem] = useState<KanbanCardItem | null>(null);
  const [editingMemoTodoId, setEditingMemoTodoId] = useState<string | null>(null);
  const [savingMemoTodoId, setSavingMemoTodoId] = useState<string | null>(null);

  const completedCheckKeys = useMemo(
    () => buildTodoFeatureCheckSet(project.todoFeatureChecks),
    [project.todoFeatureChecks]
  );

  const latestEditingTodo = useMemo(() => {
    if (!editingItem) return null;
    return (
      project.records[editingItem.areaCode]?.todos.find(
        (t) => t.id === editingItem.todo.id
      ) ?? editingItem.todo
    );
  }, [editingItem, project.records]);
  const [reportOpen, setReportOpen] = useState(false);
  const [deleteConfirmState, setDeleteConfirmState] = useState<
    | { mode: 'selected'; todoIds: string[] }
    | { mode: 'all'; count: number }
    | null
  >(null);
  const [deletingTodos, setDeletingTodos] = useState(false);

  // 複数選択・ラバーバンド選択
  const [selectedTodoIds, setSelectedTodoIds] = useState<Set<string>>(new Set());
  const [lastSelectedTodoId, setLastSelectedTodoId] = useState<string | null>(null);
  const [bulkTargetColumnId, setBulkTargetColumnId] = useState<string>('');
  const [selectionRect, setSelectionRect] = useState<{
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
  } | null>(null);
  const boardWrapperRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const suppressNextCardClickRef = useRef(false);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const updateScrollButtons = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    setCanScrollLeft(el.scrollLeft > 4);
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    updateScrollButtons();
    const el = scrollContainerRef.current;
    if (!el) return;

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => updateScrollButtons())
        : null;
    observer?.observe(el);
    window.addEventListener('resize', updateScrollButtons);

    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updateScrollButtons);
    };
  }, [updateScrollButtons, project.kanbanColumns.length]);

  const scrollBoard = (direction: 'left' | 'right') => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollBy({
      left: direction === 'left' ? -340 : 340,
      behavior: 'smooth',
    });
  };

  const allAreas = useMemo(
    () => getAreasForMapType(project.mapType),
    [project.mapType]
  );
  const areaUnitLabel = getAreaUnitLabel(project.mapType);

  const areasWithTodos = useMemo(() => {
    return allAreas.filter((area) => {
      const rec = project.records[area.code];
      return rec && rec.todos.length > 0;
    });
  }, [allAreas, project.records]);

  const columns = project.kanbanColumns;
  const colIdSet = useMemo(() => new Set(columns.map((c) => c.id)), [columns]);

  // 列ごとの全カード（ソート済み・フィルタ前）
  const allCardsByColumn = useMemo(() => {
    const map = new Map<string, KanbanCardItem[]>();
    for (const col of columns) {
      map.set(col.id, []);
    }

    for (const record of Object.values(project.records)) {
      for (const todo of record.todos) {
        const colId = colIdSet.has(todo.kanbanColumnId)
          ? todo.kanbanColumnId
          : resolveKanbanColumnId(columns, todo.completed);
        const list = map.get(colId);
        if (list) {
          list.push({
            todo,
            areaCode: record.areaCode,
            areaName: record.areaName,
            areaColor: record.color,
            isTarget: record.isTarget,
            targetDate: todo.targetDate ?? record.targetDate,
          });
        }
      }
    }

    for (const list of map.values()) {
      list.sort((a, b) => {
        if (a.todo.kanbanOrder !== b.todo.kanbanOrder) {
          return a.todo.kanbanOrder - b.todo.kanbanOrder;
        }
        return a.areaCode.localeCompare(b.areaCode);
      });
    }

    return map;
  }, [columns, colIdSet, project.records]);

  const areaByCode = useMemo(() => {
    const map = new Map<string, { name: string; shortName: string }>();
    for (const a of allAreas) {
      map.set(a.code, { name: a.name, shortName: a.shortName });
    }
    return map;
  }, [allAreas]);

  const collectSubAreaPrefixesForArea = useCallback(
    (code: string): string[] => {
      if (!code || code === 'all') return [];
      const rec = project.records[code];
      if (!rec) return [];
      const set = new Set<string>();
      for (const t of rec.todos) {
        const segs = getSubAreaSegments(t.subAreaPath);
        for (let i = 1; i <= segs.length; i++) {
          set.add(segs.slice(0, i).join('/'));
        }
      }
      return Array.from(set).sort((a, b) => a.localeCompare(b, 'ja'));
    },
    [project.records]
  );

  const availableSubAreaFilters = useMemo(
    () => (areaFilter === 'all' ? [] : collectSubAreaPrefixesForArea(areaFilter)),
    [areaFilter, collectSubAreaPrefixesForArea]
  );

  const newTodoSubAreaSuggestions = useMemo(() => {
    if (!newTodoAreaCode) return [];
    const seen = new Set<string>();
    const list: string[] = [];
    for (const s of collectSubAreaPrefixesForArea(newTodoAreaCode)) {
      if (!seen.has(s)) {
        seen.add(s);
        list.push(s);
      }
    }
    if (project.mapType === 'japan') {
      for (const m of JAPAN_MUNICIPALITIES_BY_PREF[newTodoAreaCode] ?? []) {
        if (!seen.has(m)) {
          seen.add(m);
          list.push(m);
        }
      }
    }
    return list;
  }, [newTodoAreaCode, project.mapType, collectSubAreaPrefixesForArea]);

  const editSubAreaSuggestions = useMemo(
    () =>
      editingItem
        ? collectSubAreaPrefixesForArea(editingItem.areaCode)
        : [],
    [editingItem, collectSubAreaPrefixesForArea]
  );

  const isFiltered =
    searchQuery.trim() !== '' ||
    areaFilter !== 'all' ||
    subAreaFilter !== 'all' ||
    targetOnly;

  const filteredCardsByColumn = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const map = new Map<string, KanbanCardItem[]>();

    for (const [colId, list] of allCardsByColumn.entries()) {
      const filtered = list.filter((item) => {
        if (areaFilter !== 'all' && item.areaCode !== areaFilter) {
          return false;
        }
        if (
          areaFilter !== 'all' &&
          subAreaFilter !== 'all' &&
          !doesSubAreaPathMatchFilter(item.todo.subAreaPath, subAreaFilter)
        ) {
          return false;
        }
        if (targetOnly && !item.isTarget) {
          return false;
        }
        if (query) {
          const fullPath = formatFullAreaPath(
            item.areaName,
            item.todo.subAreaPath
          );
          const hay =
            `${item.todo.title} ${item.todo.memo} ${item.areaName} ${item.todo.subAreaPath ?? ''} ${fullPath}`.toLowerCase();
          if (!hay.includes(query)) {
            return false;
          }
        }
        return true;
      });
      map.set(colId, filtered);
    }
    return map;
  }, [allCardsByColumn, areaFilter, subAreaFilter, targetOnly, searchQuery]);

  const totalTodoCount = useMemo(() => {
    let total = 0;
    for (const list of allCardsByColumn.values()) {
      total += list.length;
    }
    return total;
  }, [allCardsByColumn]);

  const orderedVisibleTodoIds = useMemo(() => {
    const ids: string[] = [];
    for (const col of columns) {
      const list = filteredCardsByColumn.get(col.id) ?? [];
      for (const item of list) {
        ids.push(item.todo.id);
      }
    }
    return ids;
  }, [columns, filteredCardsByColumn]);

  useEffect(() => {
    if (!bulkTargetColumnId && columns.length > 0) {
      setBulkTargetColumnId(columns[0].id);
    } else if (
      bulkTargetColumnId &&
      !columns.some((c) => c.id === bulkTargetColumnId) &&
      columns.length > 0
    ) {
      setBulkTargetColumnId(columns[0].id);
    }
  }, [columns, bulkTargetColumnId]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && selectedTodoIds.size > 0) {
        setSelectedTodoIds(new Set());
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedTodoIds.size]);

  const toggleTodoSelection = (todoId: string, shiftKey = false) => {
    if (shiftKey && lastSelectedTodoId && lastSelectedTodoId !== todoId) {
      const startIdx = orderedVisibleTodoIds.indexOf(lastSelectedTodoId);
      const endIdx = orderedVisibleTodoIds.indexOf(todoId);
      if (startIdx !== -1 && endIdx !== -1) {
        const [from, to] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        const rangeIds = orderedVisibleTodoIds.slice(from, to + 1);
        setSelectedTodoIds((prev) => {
          const next = new Set(prev);
          for (const id of rangeIds) next.add(id);
          return next;
        });
        setLastSelectedTodoId(todoId);
        return;
      }
    }

    setSelectedTodoIds((prev) => {
      const next = new Set(prev);
      if (next.has(todoId)) {
        next.delete(todoId);
      } else {
        next.add(todoId);
      }
      return next;
    });
    setLastSelectedTodoId(todoId);
  };

  const performBulkMove = async (todoIds: string[], targetColumnId: string) => {
    if (moving || todoIds.length === 0 || !targetColumnId) return;
    const idSet = new Set(todoIds);
    const orderedIds = orderedVisibleTodoIds.filter((id) => idSet.has(id));
    for (const id of todoIds) {
      if (!orderedIds.includes(id)) orderedIds.push(id);
    }

    setBoardError(null);
    setMoving(true);
    try {
      let latestProject: ProjectDetail | null = null;
      for (const id of orderedIds) {
        latestProject = await moveKanbanTodo(project.id, {
          todoId: id,
          targetColumnId,
          targetIndex: 999999,
          actor: activeUserSnapshot,
        });
      }
      if (latestProject) {
        onProjectUpdated(latestProject);
      }
      setSelectedTodoIds(new Set());
      setLastSelectedTodoId(null);
    } catch (err) {
      setBoardError(
        err instanceof Error ? err.message : 'ToDoの一括移動に失敗しました'
      );
    } finally {
      setMoving(false);
    }
  };

  const performMove = async (
    todoId: string,
    targetColumnId: string,
    rawTargetIndex: number
  ) => {
    if (moving) return;
    setBoardError(null);
    setMoving(true);
    try {
      const updated = await moveKanbanTodo(project.id, {
        todoId,
        targetColumnId,
        targetIndex: rawTargetIndex,
        actor: activeUserSnapshot,
      });
      onProjectUpdated(updated);
    } catch (err) {
      setBoardError(
        err instanceof Error ? err.message : 'ToDoの移動に失敗しました'
      );
    } finally {
      setMoving(false);
    }
  };

  const resolveActualTargetIndex = (
    todoId: string,
    targetColumnId: string,
    displayIndex: number
  ): number => {
    const allList = (allCardsByColumn.get(targetColumnId) ?? []).filter(
      (c) => c.todo.id !== todoId
    );
    if (!isFiltered) {
      return Math.max(0, Math.min(displayIndex, allList.length));
    }
    const visibleList = (filteredCardsByColumn.get(targetColumnId) ?? []).filter(
      (c) => c.todo.id !== todoId
    );
    if (displayIndex >= visibleList.length) {
      return allList.length;
    }
    const anchorTodoId = visibleList[Math.max(0, displayIndex)].todo.id;
    const actualIdx = allList.findIndex((c) => c.todo.id === anchorTodoId);
    return actualIdx >= 0 ? actualIdx : allList.length;
  };

  const handleDragStart = (e: DragEvent<HTMLDivElement>, todoId: string) => {
    setDraggedTodoId(todoId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', todoId);
  };

  const handleDragEnd = () => {
    setDraggedTodoId(null);
    setDropTarget(null);
  };

  const handleCardDragOver = (
    e: DragEvent<HTMLDivElement>,
    columnId: string,
    cardIndex: number
  ) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    const rect = e.currentTarget.getBoundingClientRect();
    const isAfter = e.clientY > rect.top + rect.height / 2;
    const displayIndex = isAfter ? cardIndex + 1 : cardIndex;
    setDropTarget((prev) =>
      prev?.columnId === columnId && prev.displayIndex === displayIndex
        ? prev
        : { columnId, displayIndex }
    );
  };

  const handleColumnDragOver = (
    e: DragEvent<HTMLDivElement>,
    columnId: string,
    visibleCount: number
  ) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDropTarget((prev) =>
      prev?.columnId === columnId && prev.displayIndex === visibleCount
        ? prev
        : { columnId, displayIndex: visibleCount }
    );
  };

  const handleDropOnColumn = async (
    e: DragEvent<HTMLDivElement>,
    columnId: string,
    visibleCount: number
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const todoId = draggedTodoId || e.dataTransfer.getData('text/plain');
    const displayIndex =
      dropTarget && dropTarget.columnId === columnId
        ? dropTarget.displayIndex
        : visibleCount;

    setDraggedTodoId(null);
    setDropTarget(null);

    if (!todoId) return;

    if (selectedTodoIds.has(todoId) && selectedTodoIds.size > 1) {
      await performBulkMove(Array.from(selectedTodoIds), columnId);
      return;
    }

    const actualIndex = resolveActualTargetIndex(todoId, columnId, displayIndex);
    await performMove(todoId, columnId, actualIndex);
  };

  const handleBoardMouseDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (
      target.closest(
        '[data-kanban-card="true"], button, input, textarea, select, a, label'
      )
    ) {
      return;
    }

    const startX = e.clientX;
    const startY = e.clientY;
    const additive = e.metaKey || e.ctrlKey || e.shiftKey;
    const baseSelection = additive ? new Set(selectedTodoIds) : new Set<string>();
    let active = false;

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!active && Math.hypot(dx, dy) < 6) return;
      active = true;

      const curX = moveEvent.clientX;
      const curY = moveEvent.clientY;
      setSelectionRect({ startX, startY, currentX: curX, currentY: curY });

      const left = Math.min(startX, curX);
      const right = Math.max(startX, curX);
      const top = Math.min(startY, curY);
      const bottom = Math.max(startY, curY);

      const next = new Set(baseSelection);
      for (const [todoId, el] of cardRefs.current.entries()) {
        const rect = el.getBoundingClientRect();
        const intersects =
          rect.left <= right &&
          rect.right >= left &&
          rect.top <= bottom &&
          rect.bottom >= top;
        if (intersects) {
          next.add(todoId);
        }
      }
      setSelectedTodoIds(next);
    };

    const handleMouseUp = () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      if (active) {
        suppressNextCardClickRef.current = true;
        setTimeout(() => {
          suppressNextCardClickRef.current = false;
        }, 0);
      } else if (!additive && selectedTodoIds.size > 0) {
        setSelectedTodoIds(new Set());
      }
      setSelectionRect(null);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  };

  const openAddForm = (columnId: string) => {
    setAddingColumnId(columnId);
    setNewTodoTitle('');
    setNewTodoMemo('');
    setNewTodoSubAreaPath(
      areaFilter !== 'all' && subAreaFilter !== 'all' ? subAreaFilter : ''
    );
    setNewTodoTargetDate('');
    if (!newTodoAreaCode) {
      const defaultArea =
        areaFilter !== 'all'
          ? areaFilter
          : areasWithTodos[0]?.code ?? allAreas[0]?.code ?? '';
      setNewTodoAreaCode(defaultArea);
    }
  };

  const handleAddTodoSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!addingColumnId || !newTodoAreaCode || !newTodoTitle.trim()) {
      return;
    }
    const targetCol = columns.find((c) => c.id === addingColumnId);
    if (!targetCol) return;

    const existingRecord = project.records[newTodoAreaCode];
    const existingTodos = existingRecord?.todos ?? [];

    setAddingSubmitting(true);
    setBoardError(null);
    try {
      const updated = await saveAreaRecord(project.id, newTodoAreaCode, {
        updatedAt: existingRecord?.updatedAt || getLocalDateTimeInputValue(),
        memo: existingRecord?.memo ?? '',
        color: existingRecord?.color ?? null,
        isTarget: existingRecord?.isTarget ?? false,
        targetDate: existingRecord?.targetDate ?? null,
        manualCompleted: existingRecord?.manualCompleted ?? false,
        updatedBy: existingRecord?.updatedBy ?? activeUserSnapshot,
        todos: [
          ...existingTodos.map((t) => ({
            id: t.id,
            title: t.title,
            completed: t.completed,
            memo: t.memo,
            subAreaPath: t.subAreaPath ?? '',
            targetDate: t.targetDate ?? null,
            completedBy: t.completedBy ?? null,
            kanbanColumnId: t.kanbanColumnId,
            kanbanOrder: t.kanbanOrder,
          })),
          {
            title: newTodoTitle.trim(),
            completed: targetCol.isDone,
            memo: newTodoMemo.trim(),
            subAreaPath: normalizeSubAreaPath(
              newTodoSubAreaPath,
              areaByCode.get(newTodoAreaCode)?.name,
              areaByCode.get(newTodoAreaCode)?.shortName
            ),
            targetDate: newTodoTargetDate ? newTodoTargetDate : null,
            completedBy: targetCol.isDone ? activeUserSnapshot : null,
            kanbanColumnId: targetCol.id,
          },
        ],
      });
      onProjectUpdated(updated);
      setAddingColumnId(null);
      setNewTodoTitle('');
      setNewTodoMemo('');
      setNewTodoSubAreaPath('');
      setNewTodoTargetDate('');
    } catch (err) {
      setBoardError(
        err instanceof Error ? err.message : 'ToDoの追加に失敗しました'
      );
    } finally {
      setAddingSubmitting(false);
    }
  };

  const handleEditTodoSave = async (values: {
    title: string;
    memo: string;
    subAreaPath: string;
    targetDate: string | null;
    kanbanColumnId: string;
    geometry?: GisGeometry | null;
    geometrySource?: TodoGeometrySource | null;
    subTodos: SubTodoInput[];
  }) => {
    if (!editingItem) return;
    const existingRecord = project.records[editingItem.areaCode];
    if (!existingRecord) return;
    const targetCol = columns.find((c) => c.id === values.kanbanColumnId);
    const nextCompleted = targetCol ? targetCol.isDone : editingItem.todo.completed;

    const updated = await saveAreaRecord(project.id, editingItem.areaCode, {
      updatedAt: existingRecord.updatedAt || getLocalDateTimeInputValue(),
      memo: existingRecord.memo ?? '',
      color: existingRecord.color ?? null,
      isTarget: existingRecord.isTarget ?? false,
      targetDate: existingRecord.targetDate ?? null,
      manualCompleted: existingRecord.manualCompleted ?? false,
      updatedBy: existingRecord.updatedBy ?? activeUserSnapshot,
      todos: existingRecord.todos.map((t) => {
        if (t.id !== editingItem.todo.id) {
          return {
            id: t.id,
            title: t.title,
            completed: t.completed,
            memo: t.memo,
            subAreaPath: t.subAreaPath ?? '',
            targetDate: t.targetDate ?? null,
            completedBy: t.completedBy ?? null,
            kanbanColumnId: t.kanbanColumnId,
            kanbanOrder: t.kanbanOrder,
          };
        }
        return {
          id: t.id,
          title: values.title,
          completed: nextCompleted,
          memo: values.memo,
          subAreaPath: values.subAreaPath,
          targetDate: values.targetDate,
          completedBy: nextCompleted
            ? t.completedBy ?? activeUserSnapshot
            : null,
          kanbanColumnId: values.kanbanColumnId,
          kanbanOrder: t.kanbanOrder,
          ...(values.geometry !== undefined
            ? {
                geometry: values.geometry,
                geometrySource: values.geometrySource ?? null,
              }
            : {}),
          subTodos: values.subTodos,
        };
      }),
    });
    onProjectUpdated(updated);
  };

  const handleStartMemoEdit = (item: KanbanCardItem) => {
    setBoardError(null);
    setEditingMemoTodoId(item.todo.id);
  };

  const handleCancelMemoEdit = () => {
    setEditingMemoTodoId(null);
  };

  const handleSaveMemoEdit = async (item: KanbanCardItem, nextMemo: string) => {
    if (savingMemoTodoId) return;
    const trimmedMemo = nextMemo.trim().slice(0, 1000);
    const currentMemo = (item.todo.memo ?? '').trim();
    if (trimmedMemo === currentMemo) {
      setEditingMemoTodoId(null);
      return;
    }
    const existingRecord = project.records[item.areaCode];
    if (!existingRecord) return;
    setSavingMemoTodoId(item.todo.id);
    setBoardError(null);
    try {
      const updated = await saveAreaRecord(project.id, item.areaCode, {
        updatedAt: existingRecord.updatedAt || getLocalDateTimeInputValue(),
        memo: existingRecord.memo ?? '',
        color: existingRecord.color ?? null,
        isTarget: existingRecord.isTarget ?? false,
        targetDate: existingRecord.targetDate ?? null,
        manualCompleted: existingRecord.manualCompleted ?? false,
        updatedBy: existingRecord.updatedBy ?? activeUserSnapshot,
        todos: existingRecord.todos.map((t) => ({
          id: t.id,
          title: t.title,
          completed: t.completed,
          memo: t.id === item.todo.id ? trimmedMemo : t.memo,
          subAreaPath: t.subAreaPath ?? '',
          targetDate: t.targetDate ?? null,
          completedBy: t.completed ? t.completedBy ?? null : null,
          kanbanColumnId: t.kanbanColumnId,
          kanbanOrder: t.kanbanOrder,
        })),
      });
      onProjectUpdated(updated);
      setEditingMemoTodoId(null);
    } catch (err) {
      setBoardError(
        err instanceof Error ? err.message : 'コメントの更新に失敗しました'
      );
    } finally {
      setSavingMemoTodoId(null);
    }
  };

  const handleEditTodoDelete = async () => {
    if (!editingItem) return;
    const existingRecord = project.records[editingItem.areaCode];
    if (!existingRecord) return;

    const updated = await saveAreaRecord(project.id, editingItem.areaCode, {
      updatedAt: existingRecord.updatedAt || getLocalDateTimeInputValue(),
      memo: existingRecord.memo ?? '',
      color: existingRecord.color ?? null,
      isTarget: existingRecord.isTarget ?? false,
      targetDate: existingRecord.targetDate ?? null,
      manualCompleted: existingRecord.manualCompleted ?? false,
      updatedBy: existingRecord.updatedBy ?? activeUserSnapshot,
      todos: existingRecord.todos
        .filter((t) => t.id !== editingItem.todo.id)
        .map((t) => ({
          id: t.id,
          title: t.title,
          completed: t.completed,
          memo: t.memo,
          subAreaPath: t.subAreaPath ?? '',
          targetDate: t.targetDate ?? null,
          completedBy: t.completedBy ?? null,
          kanbanColumnId: t.kanbanColumnId,
          kanbanOrder: t.kanbanOrder,
        })),
    });
    onProjectUpdated(updated);
  };

  const executeBulkDelete = async () => {
    if (!deleteConfirmState || deletingTodos) return;
    setDeletingTodos(true);
    setBoardError(null);
    try {
      const result = await bulkDeleteProjectTodos(
        project.id,
        deleteConfirmState.mode === 'all'
          ? { deleteAll: true }
          : { todoIds: deleteConfirmState.todoIds }
      );
      onProjectUpdated(result.project);
      if (deleteConfirmState.mode === 'all') {
        setSelectedTodoIds(new Set());
      } else {
        const removed = new Set(deleteConfirmState.todoIds);
        setSelectedTodoIds((prev) => {
          const next = new Set(prev);
          for (const id of removed) {
            next.delete(id);
          }
          return next;
        });
      }
      setDeleteConfirmState(null);
    } catch (err) {
      setBoardError(
        err instanceof Error ? err.message : 'ToDoの一括削除に失敗しました'
      );
    } finally {
      setDeletingTodos(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ToDo・メモ・エリアで検索"
              className="w-56 rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:bg-white focus:outline-none"
            />
          </div>

          <select
            value={areaFilter}
            onChange={(e) => {
              setAreaFilter(e.target.value);
              setSubAreaFilter('all');
            }}
            aria-label="エリアで絞り込み"
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-slate-400 focus:bg-white focus:outline-none"
          >
            <option value="all">すべての{areaUnitLabel}</option>
            {areasWithTodos.map((area) => (
              <option key={area.code} value={area.code}>
                {area.name}
              </option>
            ))}
          </select>

          {areaFilter !== 'all' && availableSubAreaFilters.length > 0 && (
            <select
              value={subAreaFilter}
              onChange={(e) => setSubAreaFilter(e.target.value)}
              aria-label="サブエリアで絞り込み"
              className="max-w-[200px] rounded-lg border border-indigo-200 bg-indigo-50/70 px-2.5 py-1.5 text-xs font-medium text-indigo-900 focus:border-indigo-400 focus:bg-white focus:outline-none"
            >
              <option value="all">すべてのサブエリア</option>
              {availableSubAreaFilters.map((sub) => (
                <option key={sub} value={sub}>
                  {sub.split('/').join(' / ')}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => setTargetOnly((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
              targetOnly
                ? 'border-amber-300 bg-amber-50 text-amber-800'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            <Target className="h-3.5 w-3.5" />
            目標{areaUnitLabel}のみ
          </button>

          <span className="text-xs text-slate-500">
            全 {totalTodoCount} 件のToDo（上にあるカードほど高優先度）
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {totalTodoCount > 0 && (
            <button
              type="button"
              onClick={() =>
                setDeleteConfirmState({ mode: 'all', count: totalTodoCount })
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 transition-colors hover:bg-rose-100"
            >
              <Trash2 className="h-3.5 w-3.5" />
              全ToDo削除
            </button>
          )}
          <button
            type="button"
            onClick={() => setReportOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50"
          >
            <FileText className="h-3.5 w-3.5" />
            レポート出力
          </button>
          <button
            type="button"
            onClick={onOpenColumnsDialog}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50"
          >
            <Columns3 className="h-3.5 w-3.5" />
            列をカスタマイズ
          </button>
          {columns[0] && (
            <button
              type="button"
              onClick={() => openAddForm(columns[0].id)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" />
              ToDoを追加
            </button>
          )}
        </div>
      </div>

      {boardError && (
        <div className="flex items-center justify-between rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-700">
          <span>{boardError}</span>
          <button
            type="button"
            onClick={() => setBoardError(null)}
            className="rounded p-0.5 hover:bg-red-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* カンバン列 */}
      {selectedTodoIds.size > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs">
          <div className="flex items-center gap-2 font-semibold text-blue-900">
            <span className="inline-flex items-center rounded-md bg-blue-600 px-2 py-0.5 text-[11px] font-bold text-white">
              {selectedTodoIds.size}件選択中
            </span>
            <span className="hidden sm:inline font-normal text-blue-700">
              ドラッグ＆ドロップまたは下の操作で別の列へ一括移動できます
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={bulkTargetColumnId}
              onChange={(e) => setBulkTargetColumnId(e.target.value)}
              disabled={moving}
              aria-label="一括移動先の列"
              className="rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 focus:border-blue-400 focus:outline-none"
            >
              {columns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={moving || !bulkTargetColumnId}
              onClick={() =>
                void performBulkMove(
                  Array.from(selectedTodoIds),
                  bulkTargetColumnId
                )
              }
              className="rounded-lg bg-blue-600 px-3 py-1 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:opacity-50"
            >
              {moving ? '移動中...' : '一括移動'}
            </button>
            <button
              type="button"
              disabled={moving}
              onClick={() =>
                setDeleteConfirmState({
                  mode: 'selected',
                  todoIds: Array.from(selectedTodoIds),
                })
              }
              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              選択を削除
            </button>
            <button
              type="button"
              disabled={moving}
              onClick={() => setSelectedTodoIds(new Set())}
              className="rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 transition hover:bg-slate-50"
            >
              選択解除 (Esc)
            </button>
          </div>
        </div>
      )}

      <div
        ref={boardWrapperRef}
        onMouseDown={handleBoardMouseDown}
        className="relative select-none"
      >
        {canScrollLeft && (
          <button
            type="button"
            onClick={() => scrollBoard('left')}
            title="左へスクロール"
            aria-label="カンバンを左へスクロール"
            className="absolute left-0 top-0 bottom-4 z-20 flex w-8 flex-col items-center justify-start gap-2 rounded-l-xl border border-slate-200/80 bg-white/85 pt-3 text-slate-600 shadow-sm backdrop-blur-xs transition hover:bg-white hover:text-slate-900"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
        )}
        {canScrollRight && (
          <button
            type="button"
            onClick={() => scrollBoard('right')}
            title="右へスクロール"
            aria-label="カンバンを右へスクロール"
            className="absolute right-0 top-0 bottom-4 z-20 flex w-8 flex-col items-center justify-start gap-2 rounded-r-xl border border-slate-200/80 bg-white/85 pt-3 text-slate-600 shadow-sm backdrop-blur-xs transition hover:bg-white hover:text-slate-900"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        )}
        <div
          ref={scrollContainerRef}
          onScroll={updateScrollButtons}
          className="flex gap-4 overflow-x-auto pb-4"
        >
        {columns.map((col) => {
          const allList = allCardsByColumn.get(col.id) ?? [];
          const visibleList = filteredCardsByColumn.get(col.id) ?? [];
          const isDropHere = dropTarget?.columnId === col.id;

          return (
            <div
              key={col.id}
              onDragOver={(e) => handleColumnDragOver(e, col.id, visibleList.length)}
              onDrop={(e) => void handleDropOnColumn(e, col.id, visibleList.length)}
              className={`flex min-h-[420px] w-80 shrink-0 flex-col rounded-2xl border bg-slate-100/80 transition-colors ${
                isDropHere ? 'border-blue-400 bg-blue-50/40' : 'border-slate-200'
              }`}
            >
              <div className="flex items-center justify-between border-b border-slate-200/80 px-3.5 py-3">
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="h-3 w-3 shrink-0 rounded-full"
                    style={{ backgroundColor: col.color }}
                  />
                  <h3 className="truncate text-sm font-bold text-slate-900">
                    {col.name}
                  </h3>
                  <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-bold text-slate-600 shadow-2xs">
                    {visibleList.length}
                    {isFiltered && allList.length !== visibleList.length
                      ? ` / ${allList.length}`
                      : ''}
                  </span>
                  {col.isDone && (
                    <span
                      title="この列のToDoは完了扱いになります"
                      className="inline-flex items-center gap-0.5 rounded-md bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800"
                    >
                      <CheckCircle2 className="h-3 w-3" />
                      完了
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => openAddForm(col.id)}
                  title={`${col.name} にToDoを追加`}
                  className="rounded-lg p-1 text-slate-500 transition-colors hover:bg-white hover:text-slate-800"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>

              {addingColumnId === col.id && (
                <form
                  onSubmit={handleAddTodoSubmit}
                  className="m-2.5 space-y-2 rounded-xl border border-slate-300 bg-white p-3 shadow-sm"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-slate-700">
                      「{col.name}」に追加
                    </span>
                    <button
                      type="button"
                      onClick={() => setAddingColumnId(null)}
                      className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <select
                    value={newTodoAreaCode}
                    onChange={(e) => setNewTodoAreaCode(e.target.value)}
                    required
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800 focus:border-slate-400 focus:bg-white focus:outline-none"
                  >
                    <option value="" disabled>
                      {areaUnitLabel}を選択
                    </option>
                    {allAreas.map((area) => (
                      <option key={area.code} value={area.code}>
                        {area.name}
                      </option>
                    ))}
                  </select>

                  <input
                    type="text"
                    value={newTodoTitle}
                    onChange={(e) => setNewTodoTitle(e.target.value)}
                    placeholder="ToDoタイトル"
                    maxLength={200}
                    required
                    autoFocus
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none"
                  />

                  <div>
                    <input
                      type="text"
                      list={`new-todo-subarea-list-${col.id}`}
                      value={newTodoSubAreaPath}
                      onChange={(e) => setNewTodoSubAreaPath(e.target.value)}
                      placeholder={
                        project.mapType === 'world'
                          ? 'サブエリア（例: California/San Francisco・任意）'
                          : 'サブエリア（例: 千代田区/永田町・任意）'
                      }
                      maxLength={200}
                      className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none"
                    />
                    <datalist id={`new-todo-subarea-list-${col.id}`}>
                      {newTodoSubAreaSuggestions.map((s) => (
                        <option key={s} value={s} />
                      ))}
                    </datalist>
                  </div>

                  <textarea
                    value={newTodoMemo}
                    onChange={(e) => setNewTodoMemo(e.target.value)}
                    placeholder="メモ（任意）"
                    rows={2}
                    maxLength={1000}
                    className="w-full resize-none rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none"
                  />

                  <div className="flex items-center gap-1.5">
                    <label
                      htmlFor={`new-todo-date-${col.id}`}
                      className="shrink-0 text-[11px] font-medium text-slate-600"
                    >
                      目標日:
                    </label>
                    <input
                      id={`new-todo-date-${col.id}`}
                      type="date"
                      value={newTodoTargetDate}
                      onChange={(e) => setNewTodoTargetDate(e.target.value)}
                      className="flex-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800 focus:border-slate-400 focus:outline-none"
                    />
                    {newTodoTargetDate && (
                      <button
                        type="button"
                        onClick={() => setNewTodoTargetDate('')}
                        className="rounded px-1.5 py-0.5 text-[11px] text-slate-500 hover:bg-slate-100"
                      >
                        解除
                      </button>
                    )}
                  </div>

                  <div className="flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setAddingColumnId(null)}
                      disabled={addingSubmitting}
                      className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                    >
                      キャンセル
                    </button>
                    <button
                      type="submit"
                      disabled={addingSubmitting || !newTodoTitle.trim()}
                      className="rounded-lg bg-slate-900 px-3 py-1 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      {addingSubmitting ? '追加中...' : '追加'}
                    </button>
                  </div>
                </form>
              )}

              <div className="flex-1 space-y-2 p-2.5">
                {visibleList.length === 0 ? (
                  <div
                    className={`flex h-24 items-center justify-center rounded-xl border border-dashed text-xs text-slate-400 ${
                      isDropHere
                        ? 'border-blue-400 bg-blue-50 text-blue-600'
                        : 'border-slate-300'
                    }`}
                  >
                    {isDropHere ? 'ここにドロップ' : 'ToDoはありません'}
                  </div>
                ) : (
                  visibleList.map((item, idx) => {
                    const isDragging = draggedTodoId === item.todo.id;
                    const isSelected = selectedTodoIds.has(item.todo.id);
                    const isBulkDragging =
                      draggedTodoId !== null &&
                      selectedTodoIds.has(draggedTodoId) &&
                      selectedTodoIds.size > 1 &&
                      isSelected;
                    const showDropBefore =
                      isDropHere && dropTarget?.displayIndex === idx;
                    const showDropAfter =
                      isDropHere &&
                      idx === visibleList.length - 1 &&
                      dropTarget?.displayIndex === visibleList.length;
                    const actualRank =
                      allList.findIndex((c) => c.todo.id === item.todo.id) + 1;

                    return (
                      <div key={item.todo.id}>
                        {showDropBefore && (
                          <div className="mb-2 h-1 rounded-full bg-blue-500" />
                        )}
                        <div
                          ref={(el) => {
                            if (el) {
                              cardRefs.current.set(item.todo.id, el);
                            } else {
                              cardRefs.current.delete(item.todo.id);
                            }
                          }}
                          data-kanban-card="true"
                          tabIndex={0}
                          draggable={!moving && editingMemoTodoId !== item.todo.id}
                          onClick={(e) => {
                            if (suppressNextCardClickRef.current) return;
                            const target = e.target as HTMLElement | null;
                            if (
                              target?.closest(
                                'button, select, input, textarea, a'
                              )
                            ) {
                              return;
                            }
                            if (e.metaKey || e.ctrlKey || e.shiftKey) {
                              e.preventDefault();
                              toggleTodoSelection(item.todo.id, e.shiftKey);
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                              const target = e.target as HTMLElement | null;
                              if (
                                target &&
                                (target.tagName === 'INPUT' ||
                                  target.tagName === 'TEXTAREA' ||
                                  target.tagName === 'SELECT')
                              ) {
                                return;
                              }
                              const nextIdx =
                                e.key === 'ArrowDown' ? idx + 1 : idx - 1;
                              const nextItem = visibleList[nextIdx];
                              if (nextItem) {
                                e.preventDefault();
                                cardRefs.current.get(nextItem.todo.id)?.focus();
                              }
                              return;
                            }
                            if (e.target !== e.currentTarget) return;
                            if (e.key === ' ') {
                              e.preventDefault();
                              toggleTodoSelection(item.todo.id, e.shiftKey);
                            } else if (e.key === 'Enter') {
                              e.preventDefault();
                              setEditingItem(item);
                            }
                          }}
                          onDragStart={(e) => handleDragStart(e, item.todo.id)}
                          onDragEnd={handleDragEnd}
                          onDragOver={(e) => handleCardDragOver(e, col.id, idx)}
                          className={`group rounded-xl border bg-white p-3 shadow-2xs transition-all focus:outline-none focus:ring-2 focus:ring-blue-400 ${
                            isDragging || isBulkDragging
                              ? 'scale-[0.98] border-blue-300 opacity-40'
                              : isSelected
                              ? 'border-blue-500 bg-blue-50/40 ring-2 ring-blue-200'
                              : 'border-slate-200 hover:border-slate-300 hover:shadow-xs'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-400">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleTodoSelection(item.todo.id, e.shiftKey);
                                }}
                                title={isSelected ? '選択解除' : '選択'}
                                aria-label={`${item.todo.title}を選択`}
                                aria-pressed={isSelected}
                                className={`flex h-4 w-4 items-center justify-center rounded border transition ${
                                  isSelected
                                    ? 'border-blue-600 bg-blue-600 text-white'
                                    : selectedTodoIds.size > 0
                                    ? 'border-slate-300 bg-white text-transparent hover:border-blue-400'
                                    : 'border-slate-300 bg-white text-transparent opacity-0 group-hover:opacity-100 hover:border-blue-400'
                                }`}
                              >
                                <Check className="h-3 w-3" />
                              </button>
                              <GripVertical className="h-3.5 w-3.5 cursor-grab text-slate-300 group-hover:text-slate-500" />
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                                #{actualRank}
                              </span>
                            </div>

                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={moving || actualRank <= 1}
                                onClick={() =>
                                  void performMove(
                                    item.todo.id,
                                    col.id,
                                    Math.max(0, actualRank - 2)
                                  )
                                }
                                title="優先度を上げる"
                                className="rounded p-0.5 text-slate-300 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-slate-100 hover:text-slate-700 disabled:pointer-events-none disabled:opacity-0"
                              >
                                <ArrowUp className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={moving || actualRank >= allList.length}
                                onClick={() =>
                                  void performMove(item.todo.id, col.id, actualRank)
                                }
                                title="優先度を下げる"
                                className="rounded p-0.5 text-slate-300 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-slate-100 hover:text-slate-700 disabled:pointer-events-none disabled:opacity-0"
                              >
                                <ArrowDown className="h-3.5 w-3.5" />
                              </button>

                              <select
                                value={col.id}
                                disabled={moving}
                                onChange={(e) => {
                                  const nextColId = e.target.value;
                                  const nextColLen =
                                    allCardsByColumn.get(nextColId)?.length ?? 0;
                                  void performMove(
                                    item.todo.id,
                                    nextColId,
                                    nextColLen
                                  );
                                }}
                                aria-label="状態を変更"
                                className="max-w-[110px] rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 focus:border-slate-400 focus:bg-white focus:outline-none"
                              >
                                {columns.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.name}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>

                          <p
                            className={`mt-1.5 text-sm font-semibold leading-snug ${
                              col.isDone
                                ? 'text-slate-400 line-through'
                                : 'text-slate-900'
                            }`}
                          >
                            {item.todo.title}
                          </p>

                          {editingMemoTodoId === item.todo.id ? (
                            <InlineMemoEditor
                              key={item.todo.id}
                              initialValue={item.todo.memo ?? ''}
                              saving={savingMemoTodoId === item.todo.id}
                              onCommit={(nextMemo) =>
                                void handleSaveMemoEdit(item, nextMemo)
                              }
                              onCancel={handleCancelMemoEdit}
                            />
                          ) : (
                            item.todo.memo && (
                              <p className="mt-1.5 flex items-start gap-1 text-xs text-slate-500 line-clamp-2">
                                <MessageSquare className="mt-0.5 h-3 w-3 shrink-0 text-slate-400" />
                                <span>{item.todo.memo}</span>
                              </p>
                            )
                          )}

                          <TodoContainedFeaturesChecklist
                            projectId={project.id}
                            todo={item.todo}
                            gisLayers={project.gisLayers}
                            completedCheckKeys={completedCheckKeys}
                            activeUserSnapshot={activeUserSnapshot}
                            onProjectUpdated={onProjectUpdated}
                            compact
                          />

                          <TodoSubTodosChecklist
                            projectId={project.id}
                            todo={item.todo}
                            activeUserSnapshot={activeUserSnapshot}
                            onProjectUpdated={onProjectUpdated}
                            compact
                            allowQuickAdd
                          />

                          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5 border-t border-slate-100 pt-2">
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => onOpenArea(item.areaCode)}
                                title={formatAreaBreadcrumb(
                                  item.areaName,
                                  item.todo.subAreaPath
                                )}
                                className="inline-flex max-w-[200px] items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700 transition-colors hover:bg-slate-200"
                              >
                                <span
                                  className="h-2 w-2 shrink-0 rounded-full"
                                  style={{
                                    backgroundColor:
                                      item.areaColor || project.color,
                                  }}
                                />
                                <span className="truncate">
                                  {formatAreaBreadcrumb(
                                    item.areaName,
                                    item.todo.subAreaPath
                                  )}
                                </span>
                              </button>

                              {onOpenTodoLocation && (() => {
                                const hasLocation =
                                  Boolean(item.todo.geometry) ||
                                  Boolean(
                                    findTodoGisFeature(
                                      project.gisLayers,
                                      item.todo.id,
                                      item.todo.title
                                    )
                                  );
                                return (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onOpenTodoLocation({
                                        todoId: item.todo.id,
                                        todoTitle: item.todo.title,
                                        areaCode: item.areaCode,
                                        areaName: item.areaName,
                                      })
                                    }
                                    title={
                                      item.todo.geometry?.type === 'Polygon' ||
                                      item.todo.geometry?.type === 'MultiPolygon'
                                        ? 'GISポリゴン・位置情報を編集'
                                        : hasLocation
                                        ? 'GIS位置情報を編集（登録済み）'
                                        : 'GISレイヤーに位置情報を追加'
                                    }
                                    aria-label={`${item.todo.title}の位置情報を設定`}
                                    className={`inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10px] font-semibold transition-colors ${
                                      hasLocation
                                        ? 'bg-rose-50 text-rose-600 hover:bg-rose-100'
                                        : 'bg-slate-50 text-slate-400 hover:bg-slate-100 hover:text-slate-600'
                                    }`}
                                  >
                                    <MapPin className="h-3 w-3" />
                                    {hasLocation && (
                                      <span>
                                        {item.todo.geometry?.type === 'Polygon' ||
                                        item.todo.geometry?.type === 'MultiPolygon'
                                          ? '範囲'
                                          : 'GIS'}
                                      </span>
                                    )}
                                  </button>
                                );
                              })()}

                              <button
                                type="button"
                                onClick={() => {
                                  if (editingMemoTodoId === item.todo.id) {
                                    handleCancelMemoEdit();
                                  } else {
                                    handleStartMemoEdit(item);
                                  }
                                }}
                                title="コメントを編集"
                                aria-label={`${item.todo.title}のコメントを編集`}
                                className={`inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10px] font-semibold transition-colors ${
                                  editingMemoTodoId === item.todo.id ||
                                  Boolean(item.todo.memo?.trim())
                                    ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                                    : 'bg-slate-50 text-slate-400 hover:bg-slate-100 hover:text-slate-700'
                                }`}
                              >
                                <MessageSquare className="h-3 w-3" />
                              </button>

                              <button
                                type="button"
                                onClick={() => setEditingItem(item)}
                                title="ToDoを編集"
                                aria-label={`${item.todo.title}を編集`}
                                className="inline-flex items-center gap-0.5 rounded-md bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
                              >
                                <Pencil className="h-3 w-3" />
                              </button>
                            </div>

                            <div className="flex items-center gap-1.5">
                              {item.targetDate && (
                                <TargetDateBadge
                                  targetDate={item.targetDate}
                                  isCompleted={col.isDone}
                                  showDate={false}
                                />
                              )}
                              {item.todo.completed && item.todo.completedBy && (
                                <UserBadge user={item.todo.completedBy} size="xs" />
                              )}
                            </div>
                          </div>
                        </div>
                        {showDropAfter && (
                          <div className="mt-2 h-1 rounded-full bg-blue-500" />
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          );
        })}
        </div>
      </div>

      <TodoEditDialog
        open={Boolean(editingItem)}
        todo={latestEditingTodo}
        projectId={project.id}
        gisLayers={project.gisLayers}
        todoFeatureChecks={project.todoFeatureChecks}
        activeUserSnapshot={activeUserSnapshot}
        onProjectUpdated={onProjectUpdated}
        areaName={editingItem?.areaName}
        areaShortName={
          editingItem
            ? areaByCode.get(editingItem.areaCode)?.shortName
            : undefined
        }
        areaCode={editingItem?.areaCode}
        mapType={project.mapType}
        subAreaSuggestions={editSubAreaSuggestions}
        areaTargetDate={
          editingItem
            ? project.records[editingItem.areaCode]?.targetDate ?? null
            : null
        }
        columns={columns}
        onClose={() => setEditingItem(null)}
        onSave={handleEditTodoSave}
        onDelete={handleEditTodoDelete}
      />

      {deleteConfirmState && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
          onClick={() => {
            if (!deletingTodos) setDeleteConfirmState(null);
          }}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-rose-100 text-rose-600">
                <Trash2 className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-bold text-slate-900">
                  {deleteConfirmState.mode === 'all'
                    ? 'プロジェクト内の全ToDoを削除しますか？'
                    : `選択した ${deleteConfirmState.todoIds.length} 件のToDoを削除しますか？`}
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                  {deleteConfirmState.mode === 'all'
                    ? `全 ${deleteConfirmState.count} 件のToDoを削除します。`
                    : `選択中の ${deleteConfirmState.todoIds.length} 件のToDoを削除します。`}
                  この操作は取り消せません。なお、エリアの色・目標日や GIS レイヤーの地物はそのまま残ります。
                </p>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={deletingTodos}
                onClick={() => setDeleteConfirmState(null)}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
              >
                キャンセル
              </button>
              <button
                type="button"
                disabled={deletingTodos}
                onClick={() => void executeBulkDelete()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-rose-700 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {deletingTodos ? '削除中...' : '削除する'}
              </button>
            </div>
          </div>
        </div>
      )}

      <KanbanReportDialog
        open={reportOpen}
        project={project}
        onClose={() => setReportOpen(false)}
      />

      {selectionRect && (
        <div
          className="pointer-events-none fixed z-50 rounded border border-blue-500 bg-blue-500/15"
          style={{
            left: Math.min(selectionRect.startX, selectionRect.currentX),
            top: Math.min(selectionRect.startY, selectionRect.currentY),
            width: Math.abs(selectionRect.currentX - selectionRect.startX),
            height: Math.abs(selectionRect.currentY - selectionRect.startY),
          }}
        />
      )}
    </div>
  );
}
