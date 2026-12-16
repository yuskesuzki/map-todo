import { resolveKanbanColumnId } from './kanban.ts';
import type { KanbanColumn, ProjectDetail, TodoItem } from './types.ts';

export type KanbanReportBucket = 'done' | 'doing' | 'todo' | 'other';

export interface KanbanReportEntry {
  todo: TodoItem;
  areaCode: string;
  areaName: string;
  isTarget: boolean;
  targetDate: string | null;
  column: KanbanColumn;
  bucket: KanbanReportBucket;
}

export function classifyKanbanColumn(col: KanbanColumn): KanbanReportBucket {
  if (col.isDone) return 'done';
  const key = `${col.id} ${col.name}`.toLowerCase();
  if (
    key.includes('in_progress') ||
    key.includes('doing') ||
    key.includes('進行') ||
    key.includes('対応中') ||
    key.includes('作業中') ||
    key.includes('レビュー') ||
    key.includes('確認中')
  ) {
    return 'doing';
  }
  if (
    key.includes('todo') ||
    key.includes('未着手') ||
    key.includes('未対応') ||
    key.includes('予定') ||
    key.includes('backlog')
  ) {
    return 'todo';
  }
  return 'other';
}

function formatReportDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}/${m}/${d}`;
}

function isWithinLast7Days(iso: string | null | undefined, now: Date): boolean {
  if (!iso) return false;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return false;
  const diff = now.getTime() - ts;
  return diff >= 0 && diff <= 7 * 24 * 60 * 60 * 1000;
}

function formatTaskLines(entries: readonly KanbanReportEntry[]): string[] {
  if (entries.length === 0) {
    return ['- なし'];
  }
  return entries.map((e) => `- [${e.areaName}] ${e.todo.title}`);
}

export function generateKanbanMarkdownReport(
  project: ProjectDetail,
  now: Date = new Date()
): string {
  const columns = project.kanbanColumns;
  const colMap = new Map(columns.map((c) => [c.id, c]));

  const buckets: Record<KanbanReportBucket, KanbanReportEntry[]> = {
    done: [],
    doing: [],
    todo: [],
    other: [],
  };

  for (const record of Object.values(project.records)) {
    for (const todo of record.todos) {
      const colId = colMap.has(todo.kanbanColumnId)
        ? todo.kanbanColumnId
        : resolveKanbanColumnId(columns, todo.completed);
      const col = colMap.get(colId);
      if (!col) continue;
      const bucket = classifyKanbanColumn(col);
      buckets[bucket].push({
        todo,
        areaCode: record.areaCode,
        areaName: record.areaName,
        isTarget: record.isTarget,
        targetDate: todo.targetDate ?? record.targetDate,
        column: col,
        bucket,
      });
    }
  }

  for (const list of Object.values(buckets)) {
    list.sort((a, b) => {
      if (a.column.sortOrder !== b.column.sortOrder) {
        return a.column.sortOrder - b.column.sortOrder;
      }
      if (a.todo.kanbanOrder !== b.todo.kanbanOrder) {
        return a.todo.kanbanOrder - b.todo.kanbanOrder;
      }
      return a.areaCode.localeCompare(b.areaCode);
    });
  }

  const recentDone = buckets.done.filter((e) =>
    isWithinLast7Days(e.todo.completedAt, now)
  );
  const doneDiffCount = recentDone.length;
  const featuredDone = recentDone.length > 0 ? recentDone : buckets.done;

  const nextPriorityCandidates = [...buckets.doing, ...buckets.todo].sort((a, b) => {
    if (a.isTarget !== b.isTarget) return a.isTarget ? -1 : 1;
    if (a.targetDate && b.targetDate) {
      const cmp = a.targetDate.localeCompare(b.targetDate);
      if (cmp !== 0) return cmp;
    } else if (a.targetDate !== b.targetDate) {
      return a.targetDate ? -1 : 1;
    }
    if (a.todo.kanbanOrder !== b.todo.kanbanOrder) {
      return a.todo.kanbanOrder - b.todo.kanbanOrder;
    }
    return a.areaCode.localeCompare(b.areaCode);
  });
  const nextPlanned = nextPriorityCandidates.slice(0, 5);

  const lines: string[] = [
    `# ${project.name} タスク進捗レポート （${formatReportDate(now)}）`,
    '',
    '## 1. サマリー',
    '',
    `- **完了 (Done) :** ${buckets.done.length} 件 (先週比 +${doneDiffCount}件）`,
    `- **進行中 (Doing) :** ${buckets.doing.length} 件`,
    `- **未着手 (ToDo) :** ${buckets.todo.length} 件`,
    `- **保留・その他 :** ${buckets.other.length} 件`,
    '',
    '## 2. 今週の主な完了タスク (Done)',
    '',
    ...formatTaskLines(featuredDone),
    '',
    '## 3. 現在進行中のタスク (Doing)',
    '',
    ...formatTaskLines(buckets.doing),
    '',
    '## 4. 保留・その他',
    '',
    ...formatTaskLines(buckets.other),
    '',
    '## 5. 次回の予定',
    '',
    ...formatTaskLines(nextPlanned),
    '',
  ];

  return lines.join('\n');
}
