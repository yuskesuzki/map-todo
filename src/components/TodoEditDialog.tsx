import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Trash2, X } from 'lucide-react';
import { JAPAN_MUNICIPALITIES_BY_PREF } from '../data/japanMunicipalities.ts';
import { normalizeSubAreaPath } from '../shared/areas.ts';
import { formatTargetDate } from '../shared/datetime.ts';
import { resolveKanbanColumnId } from '../shared/kanban.ts';
import type { KanbanColumn, MapType, TodoItem } from '../shared/types.ts';

interface TodoEditDialogProps {
  open: boolean;
  todo: TodoItem | null;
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
  }) => Promise<void> | void;
  onDelete: () => Promise<void> | void;
}

export function TodoEditDialog({
  open,
  todo,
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
    setConfirmingDelete(false);
    setError(null);
    setSubmitting(false);
  }, [open, todo, columns]);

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
