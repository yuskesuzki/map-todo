import { useState, type FormEvent } from 'react';
import { Plus } from 'lucide-react';
import { addTodoSubTodo, updateTodoSubTodo } from '../api/client.ts';
import type {
  ProjectDetail,
  SubTodoItem,
  TodoItem,
  UserSnapshot,
} from '../shared/types.ts';

interface TodoSubTodosChecklistProps {
  projectId?: string;
  todo: Pick<TodoItem, 'id' | 'subTodos'>;
  activeUserSnapshot?: UserSnapshot | null;
  onProjectUpdated?: (updated: ProjectDetail) => void;
  compact?: boolean;
  allowQuickAdd?: boolean;
}

export function TodoSubTodosChecklist({
  projectId,
  todo,
  activeUserSnapshot,
  onProjectUpdated,
  compact = false,
  allowQuickAdd = false,
}: TodoSubTodosChecklistProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [addingOpen, setAddingOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [addingBusy, setAddingBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const subTodos = todo.subTodos ?? [];
  const canMutate = Boolean(projectId && onProjectUpdated);

  if (subTodos.length === 0 && (!allowQuickAdd || !canMutate)) {
    return null;
  }

  const doneCount = subTodos.filter((s) => s.completed).length;

  const handleToggle = async (sub: SubTodoItem, nextCompleted: boolean) => {
    if (!projectId || !onProjectUpdated || busyId || addingBusy) return;
    setBusyId(sub.id);
    setErrorMsg(null);
    try {
      const updated = await updateTodoSubTodo(projectId, todo.id, sub.id, {
        completed: nextCompleted,
        actor: activeUserSnapshot ?? null,
      });
      onProjectUpdated(updated);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : '子ToDoの更新に失敗しました'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleQuickAdd = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = newTitle.trim();
    if (!trimmed || !projectId || !onProjectUpdated || addingBusy) return;
    setAddingBusy(true);
    setErrorMsg(null);
    try {
      const updated = await addTodoSubTodo(projectId, todo.id, {
        title: trimmed,
        actor: activeUserSnapshot ?? null,
      });
      setNewTitle('');
      setAddingOpen(false);
      onProjectUpdated(updated);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : '子ToDoの追加に失敗しました'
      );
    } finally {
      setAddingBusy(false);
    }
  };

  if (subTodos.length === 0 && allowQuickAdd && canMutate) {
    return (
      <div
        className="mt-1.5"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {addingOpen ? (
          <form onSubmit={handleQuickAdd} className="flex items-center gap-1">
            <input
              type="text"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="子ToDoを入力..."
              maxLength={100}
              autoFocus
              disabled={addingBusy}
              className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] text-slate-800 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={addingBusy || !newTitle.trim()}
              className="shrink-0 rounded bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-slate-700 disabled:opacity-40"
            >
              追加
            </button>
            <button
              type="button"
              onClick={() => {
                setAddingOpen(false);
                setNewTitle('');
                setErrorMsg(null);
              }}
              className="shrink-0 rounded px-1.5 py-0.5 text-[10px] text-slate-500 hover:bg-slate-100"
            >
              ×
            </button>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setAddingOpen(true)}
            className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-medium text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
          >
            <Plus className="h-3 w-3" />
            子ToDoを追加
          </button>
        )}
        {errorMsg && (
          <p className="mt-1 text-[10px] text-rose-600">{errorMsg}</p>
        )}
      </div>
    );
  }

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
        <span>子ToDo</span>
        <div className="flex items-center gap-1.5">
          <span
            className={
              doneCount === subTodos.length
                ? 'text-emerald-700'
                : 'text-slate-600'
            }
          >
            {doneCount}/{subTodos.length}
          </span>
          {allowQuickAdd && canMutate && !addingOpen && (
            <button
              type="button"
              onClick={() => setAddingOpen(true)}
              title="子ToDoを追加"
              className="inline-flex items-center rounded p-0.5 text-slate-400 hover:bg-white hover:text-slate-700"
            >
              <Plus className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      <ul
        className={`space-y-0.5 overflow-y-auto ${
          compact ? 'max-h-28' : 'max-h-40'
        }`}
      >
        {subTodos.map((sub) => {
          const isBusy = busyId === sub.id;
          return (
            <li key={sub.id}>
              <label
                className={`flex items-center gap-1.5 rounded px-1 py-0.5 text-[11px] ${
                  canMutate
                    ? 'cursor-pointer hover:bg-white'
                    : 'cursor-default opacity-80'
                }`}
              >
                <input
                  type="checkbox"
                  checked={sub.completed}
                  disabled={!canMutate || Boolean(busyId) || addingBusy}
                  onChange={(e) => void handleToggle(sub, e.target.checked)}
                  className="h-3.5 w-3.5 shrink-0 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span
                  className={`min-w-0 flex-1 truncate ${
                    sub.completed
                      ? 'text-slate-400 line-through'
                      : 'text-slate-700'
                  }`}
                  title={sub.title}
                >
                  {sub.title}
                </span>
                {isBusy && (
                  <span className="shrink-0 text-[10px] text-slate-400">
                    ...
                  </span>
                )}
              </label>
            </li>
          );
        })}
      </ul>

      {addingOpen && allowQuickAdd && canMutate && (
        <form onSubmit={handleQuickAdd} className="mt-1.5 flex items-center gap-1">
          <input
            type="text"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="子ToDoを入力..."
            maxLength={100}
            autoFocus
            disabled={addingBusy}
            className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] text-slate-800 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={addingBusy || !newTitle.trim()}
            className="shrink-0 rounded bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-slate-700 disabled:opacity-40"
          >
            追加
          </button>
          <button
            type="button"
            onClick={() => {
              setAddingOpen(false);
              setNewTitle('');
              setErrorMsg(null);
            }}
            className="shrink-0 rounded px-1.5 py-0.5 text-[10px] text-slate-500 hover:bg-white"
          >
            ×
          </button>
        </form>
      )}

      {errorMsg && (
        <p className="mt-1 px-0.5 text-[10px] text-rose-600">{errorMsg}</p>
      )}
    </div>
  );
}
