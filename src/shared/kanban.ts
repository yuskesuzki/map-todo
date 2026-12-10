import type { KanbanColumn } from './types.ts';

export const DEFAULT_KANBAN_COLUMNS: readonly KanbanColumn[] = [
  { id: 'todo', name: '未着手', color: '#64748b', isDone: false, sortOrder: 0 },
  { id: 'in_progress', name: '進行中', color: '#3b82f6', isDone: false, sortOrder: 1 },
  { id: 'done', name: '完了', color: '#10b981', isDone: true, sortOrder: 2 },
];

export const KANBAN_COLUMN_COLORS: readonly string[] = [
  '#64748b', // slate
  '#3b82f6', // blue
  '#8b5cf6', // violet
  '#ec4899', // pink
  '#f59e0b', // amber
  '#10b981', // emerald
  '#ef4444', // red
  '#06b6d4', // cyan
];

/**
 * 完了状態(completed)に応じたデフォルトのカンバン列IDを解決する。
 * 既存の列が有効かつcompletedと整合している場合はそのまま保持する。
 */
export function resolveKanbanColumnId(
  columns: readonly KanbanColumn[],
  completed: boolean,
  preferredColumnId?: string | null
): string {
  const colMap = new Map(columns.map((c) => [c.id, c]));
  if (preferredColumnId && colMap.has(preferredColumnId)) {
    const preferred = colMap.get(preferredColumnId)!;
    if (preferred.isDone === completed) {
      return preferred.id;
    }
  }
  if (completed) {
    const doneCol = columns.find((c) => c.isDone);
    if (doneCol) return doneCol.id;
  } else {
    const openCol = columns.find((c) => !c.isDone);
    if (openCol) return openCol.id;
  }
  return columns[0]?.id ?? 'todo';
}
