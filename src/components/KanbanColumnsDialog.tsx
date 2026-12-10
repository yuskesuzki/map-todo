import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Columns3,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { updateProject } from '../api/client.ts';
import { DEFAULT_KANBAN_COLUMNS, KANBAN_COLUMN_COLORS } from '../shared/kanban.ts';
import type { KanbanColumn, KanbanColumnInput, ProjectDetail } from '../shared/types.ts';

interface KanbanColumnsDialogProps {
  project: ProjectDetail;
  isOpen: boolean;
  onClose: () => void;
  onUpdated: (updated: ProjectDetail) => void;
}

interface DraftColumn {
  key: string;
  id?: string;
  name: string;
  color: string;
  isDone: boolean;
}

function toDraftColumns(columns: readonly KanbanColumn[]): DraftColumn[] {
  return columns.map((col, idx) => ({
    key: col.id || `col-${idx}`,
    id: col.id,
    name: col.name,
    color: col.color,
    isDone: col.isDone,
  }));
}

export function KanbanColumnsDialog({
  project,
  isOpen,
  onClose,
  onUpdated,
}: KanbanColumnsDialogProps) {
  const [columns, setColumns] = useState<DraftColumn[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setColumns(toDraftColumns(project.kanbanColumns));
    setError(null);
  }, [isOpen, project.kanbanColumns]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, submitting, onClose]);

  if (!isOpen) {
    return null;
  }

  const todoCountByColId = new Map<string, number>();
  for (const record of Object.values(project.records)) {
    for (const todo of record.todos) {
      todoCountByColId.set(
        todo.kanbanColumnId,
        (todoCountByColId.get(todo.kanbanColumnId) ?? 0) + 1
      );
    }
  }

  const handleAddColumn = () => {
    if (columns.length >= 20) {
      setError('カンバン列は最大20個までです');
      return;
    }
    const nextColor =
      KANBAN_COLUMN_COLORS[columns.length % KANBAN_COLUMN_COLORS.length];
    setColumns((prev) => [
      ...prev,
      {
        key: `new-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: '',
        color: nextColor,
        isDone: false,
      },
    ]);
    setError(null);
  };

  const handleMove = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= columns.length) {
      return;
    }
    setColumns((prev) => {
      const next = [...prev];
      const [removed] = next.splice(index, 1);
      next.splice(target, 0, removed);
      return next;
    });
  };

  const handleRemove = (index: number) => {
    if (columns.length <= 1) {
      setError('カンバン列は最低1つ必要です');
      return;
    }
    setColumns((prev) => prev.filter((_, i) => i !== index));
    setError(null);
  };

  const handleResetDefault = () => {
    setColumns(toDraftColumns(DEFAULT_KANBAN_COLUMNS));
    setError(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const payload: KanbanColumnInput[] = [];
    for (const col of columns) {
      const trimmed = col.name.trim();
      if (!trimmed) {
        setError('すべての列に名前を入力してください');
        return;
      }
      if (trimmed.length > 40) {
        setError('列名は40文字以内で入力してください');
        return;
      }
      payload.push({
        id: col.id,
        name: trimmed,
        color: col.color,
        isDone: col.isDone,
      });
    }

    setSubmitting(true);
    try {
      const updated = await updateProject(project.id, { kanbanColumns: payload });
      onUpdated(updated);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'カンバン列の保存に失敗しました'
      );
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
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
              <Columns3 className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                カンバン列のカスタマイズ
              </h2>
              <p className="text-xs text-slate-500">
                列の名前・数・色・完了扱いをプロジェクトごとに設定できます
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-1 flex-col overflow-hidden">
          <div className="flex-1 space-y-3 overflow-y-auto p-6">
            {error && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
                {error}
              </div>
            )}

            <div className="space-y-2.5">
              {columns.map((col, idx) => {
                const existingCount = col.id ? todoCountByColId.get(col.id) ?? 0 : 0;
                return (
                  <div
                    key={col.key}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-3"
                  >
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="w-5 text-center text-xs font-bold text-slate-400">
                        {idx + 1}
                      </span>

                      <input
                        type="text"
                        value={col.name}
                        onChange={(e) => {
                          const value = e.target.value;
                          setColumns((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, name: value } : item
                            )
                          );
                        }}
                        placeholder="列名（例: 進行中、確認待ち）"
                        maxLength={40}
                        className="min-w-[160px] flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-900 focus:border-slate-500 focus:outline-none"
                      />

                      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 select-none hover:bg-slate-50">
                        <input
                          type="checkbox"
                          checked={col.isDone}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setColumns((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, isDone: checked } : item
                              )
                            );
                          }}
                          className="h-3.5 w-3.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                        />
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                        完了扱い
                      </label>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleMove(idx, -1)}
                          disabled={idx === 0}
                          title="左（上）へ移動"
                          className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleMove(idx, 1)}
                          disabled={idx === columns.length - 1}
                          title="右（下）へ移動"
                          className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemove(idx)}
                          disabled={columns.length <= 1}
                          title="この列を削除"
                          className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-600 disabled:opacity-30"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 pl-7">
                      <div className="flex items-center gap-1.5">
                        {KANBAN_COLUMN_COLORS.map((c) => (
                          <button
                            key={c}
                            type="button"
                            onClick={() =>
                              setColumns((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, color: c } : item
                                )
                              )
                            }
                            className={`h-5 w-5 rounded-full border-2 transition-transform ${
                              col.color === c
                                ? 'scale-110 border-slate-900'
                                : 'border-transparent hover:scale-105'
                            }`}
                            style={{ backgroundColor: c }}
                            title={c}
                          />
                        ))}
                      </div>
                      {existingCount > 0 && (
                        <span className="text-[11px] text-slate-500">
                          現在のToDo: {existingCount}件
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <button
                type="button"
                onClick={handleAddColumn}
                disabled={columns.length >= 20}
                className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-slate-400 hover:bg-slate-50 disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" />
                列を追加
              </button>

              <button
                type="button"
                onClick={handleResetDefault}
                className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-700"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                デフォルト（3列）に戻す
              </button>
            </div>

            <p className="text-[11px] leading-relaxed text-slate-500">
              ※
              「完了扱い」にチェックが入った列へToDoを移動すると、地図上の進捗にも完了として反映されます。既存の列を削除した場合、その列にあったToDoは別の列へ自動的に移動します。
            </p>
          </div>

          <div className="flex items-center justify-end gap-2.5 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              キャンセル
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {submitting ? '保存中...' : '変更を保存'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
