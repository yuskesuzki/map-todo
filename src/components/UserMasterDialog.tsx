import { useEffect, useState, type FormEvent } from 'react';
import { Check, Pencil, Plus, Trash2, Users, X } from 'lucide-react';
import { createUser, deleteUser, updateUser } from '../api/client.ts';
import type { MasterUser } from '../shared/types.ts';
import {
  DEFAULT_USER_COLOR,
  DEFAULT_USER_ICON,
  USER_COLOR_PRESETS,
  USER_ICON_PRESETS,
} from '../shared/users.ts';

interface UserMasterDialogProps {
  isOpen: boolean;
  users: MasterUser[];
  onClose: () => void;
  onUsersChange: (nextUsers: MasterUser[]) => void;
}

export function UserMasterDialog({
  isOpen,
  users,
  onClose,
  onUsersChange,
}: UserMasterDialogProps) {
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [icon, setIcon] = useState<string>(DEFAULT_USER_ICON);
  const [color, setColor] = useState<string>(DEFAULT_USER_COLOR);
  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const resetForm = () => {
    setEditingUserId(null);
    setName('');
    setIcon(DEFAULT_USER_ICON);
    setColor(DEFAULT_USER_COLOR);
    setError(null);
  };

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    resetForm();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting && !deletingId) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, submitting, deletingId, onClose]);

  if (!isOpen) {
    return null;
  }

  const handleStartEdit = (user: MasterUser) => {
    setEditingUserId(user.id);
    setName(user.name);
    setIcon(user.icon);
    setColor(user.color);
    setError(null);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError('利用者名を入力してください');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      if (editingUserId) {
        const updated = await updateUser(editingUserId, {
          name: trimmed,
          icon,
          color,
        });
        onUsersChange(users.map((u) => (u.id === updated.id ? updated : u)));
      } else {
        const created = await createUser({
          name: trimmed,
          icon,
          color,
        });
        onUsersChange([...users, created]);
      }
      resetForm();
    } catch (err) {
      setError(err instanceof Error ? err.message : '利用者の保存に失敗しました');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (user: MasterUser) => {
    setDeletingId(user.id);
    setError(null);
    try {
      await deleteUser(user.id);
      onUsersChange(users.filter((u) => u.id !== user.id));
      if (editingUserId === user.id) {
        resetForm();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '利用者の削除に失敗しました');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[1px]"
      onClick={() => {
        if (!submitting && !deletingId) {
          onClose();
        }
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="user-master-title"
    >
      <div
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white">
              <Users className="h-4 w-4" />
            </div>
            <div>
              <h2
                id="user-master-title"
                className="text-base font-bold text-slate-900"
              >
                利用者マスタ管理
              </h2>
              <p className="text-xs text-slate-500">
                ToDoリストやエリアをマークした人を区別するための利用者を登録・編集・削除します
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={submitting || Boolean(deletingId)}
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 disabled:opacity-50"
            aria-label="閉じる"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="grid flex-1 grid-cols-1 gap-6 overflow-y-auto p-6 md:grid-cols-12">
          {/* Left: Form */}
          <form
            onSubmit={handleSubmit}
            className="space-y-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 md:col-span-6"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">
                {editingUserId ? '利用者を編集' : '新規利用者を登録'}
              </h3>
              {editingUserId && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="text-xs font-medium text-slate-500 underline hover:text-slate-800"
                >
                  新規登録に戻す
                </button>
              )}
            </div>

            {error && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                {error}
              </div>
            )}

            {/* Preview */}
            <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5">
              <span
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 text-lg leading-none"
                style={{ backgroundColor: `${color}22`, borderColor: color }}
              >
                {icon}
              </span>
              <div className="min-w-0">
                <div className="text-[10px] font-medium text-slate-400">
                  表示プレビュー
                </div>
                <div className="truncate text-sm font-bold text-slate-900">
                  {name.trim() || '（利用者名）'}
                </div>
              </div>
            </div>

            <div>
              <label
                htmlFor="master-user-name"
                className="mb-1 block text-xs font-semibold text-slate-700"
              >
                利用者名 <span className="text-rose-500">*</span>
              </label>
              <input
                id="master-user-name"
                type="text"
                required
                maxLength={50}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例：田中 太郎"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:ring-2 focus:ring-slate-200 focus:outline-none"
              />
            </div>

            <div>
              <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                区別用アイコン
              </span>
              <div className="grid grid-cols-6 gap-1.5">
                {USER_ICON_PRESETS.map((presetIcon) => {
                  const selected = icon === presetIcon;
                  return (
                    <button
                      key={presetIcon}
                      type="button"
                      onClick={() => setIcon(presetIcon)}
                      className={`flex h-9 items-center justify-center rounded-lg border text-lg transition-all ${
                        selected
                          ? 'border-slate-900 bg-white ring-2 ring-slate-900/20'
                          : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      {presetIcon}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                アイコンカラー
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {USER_COLOR_PRESETS.map((presetColor) => {
                  const selected =
                    color.toLowerCase() === presetColor.toLowerCase();
                  return (
                    <button
                      key={presetColor}
                      type="button"
                      onClick={() => setColor(presetColor)}
                      aria-label={`カラー ${presetColor}`}
                      className={`h-6 w-6 rounded-full border transition-transform ${
                        selected
                          ? 'scale-110 border-slate-900 ring-2 ring-slate-900/25'
                          : 'border-black/15 hover:scale-105'
                      }`}
                      style={{ backgroundColor: presetColor }}
                    />
                  );
                })}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              {editingUserId && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={resetForm}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
                >
                  キャンセル
                </button>
              )}
              <button
                type="submit"
                disabled={submitting || !name.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-50"
              >
                {editingUserId ? (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    {submitting ? '更新中...' : '更新する'}
                  </>
                ) : (
                  <>
                    <Plus className="h-3.5 w-3.5" />
                    {submitting ? '登録中...' : '登録する'}
                  </>
                )}
              </button>
            </div>
          </form>

          {/* Right: Users List */}
          <div className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white md:col-span-6">
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <span className="text-xs font-bold text-slate-800">
                登録済み利用者一覧
              </span>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                {users.length} 名
              </span>
            </div>

            {users.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center px-4 py-12 text-center">
                <Users className="h-8 w-8 text-slate-300" />
                <p className="mt-2 text-xs font-medium text-slate-500">
                  まだ利用者が登録されていません
                </p>
                <p className="mt-1 text-[11px] text-slate-400">
                  左側のフォームから名前とアイコンを登録してください
                </p>
              </div>
            ) : (
              <ul className="max-h-[380px] flex-1 divide-y divide-slate-100 overflow-y-auto">
                {users.map((user) => {
                  const isEditing = editingUserId === user.id;
                  const isDeleting = deletingId === user.id;
                  return (
                    <li
                      key={user.id}
                      className={`flex items-center justify-between gap-3 px-4 py-2.5 ${
                        isEditing ? 'bg-slate-50' : 'hover:bg-slate-50/70'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-base leading-none"
                          style={{
                            backgroundColor: `${user.color}22`,
                            borderColor: user.color,
                          }}
                        >
                          {user.icon}
                        </span>
                        <span className="truncate text-sm font-semibold text-slate-900">
                          {user.name}
                        </span>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => handleStartEdit(user)}
                          title="編集"
                          aria-label={`${user.name}を編集`}
                          className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={isDeleting}
                          onClick={() => void handleDelete(user)}
                          title="削除"
                          aria-label={`${user.name}を削除`}
                          className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
