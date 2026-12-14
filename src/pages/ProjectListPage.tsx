import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  Copy,
  FolderOpen,
  Globe,
  Map as MapIcon,
  Plus,
  Target,
  Trash2,
  Users,
} from 'lucide-react';
import { deleteProject, fetchProjects, fetchUsers } from '../api/client.ts';
import { UserMasterDialog } from '../components/UserMasterDialog.tsx';
import { getAreaUnitLabel } from '../shared/areas.ts';
import { formatProjectTimestamp } from '../shared/datetime.ts';
import type { MasterUser, ProjectSummary } from '../shared/types.ts';

export function ProjectListPage() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [users, setUsers] = useState<MasterUser[]>([]);
  const [userMasterOpen, setUserMasterOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProjectSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadProjects = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [list, userList] = await Promise.all([fetchProjects(), fetchUsers()]);
      setProjects(list);
      setUsers(userList);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'プロジェクト一覧の取得に失敗しました');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  useEffect(() => {
    const refreshSilently = async () => {
      if (deleteTarget || userMasterOpen || deleting) {
        return;
      }
      try {
        const [list, userList] = await Promise.all([fetchProjects(), fetchUsers()]);
        setProjects(list);
        setUsers(userList);
      } catch {
        // Ignore transient background refresh errors
      }
    };
    const handleFocus = () => {
      void refreshSilently();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refreshSilently();
      }
    };
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [deleteTarget, userMasterOpen, deleting]);

  const handleConfirmDelete = async () => {
    if (!deleteTarget) {
      return;
    }
    setDeleting(true);
    try {
      await deleteProject(deleteTarget.id);
      setProjects((prev) => prev.filter((item) => item.id !== deleteTarget.id));
      setDeleteTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'プロジェクトの削除に失敗しました');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-5 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-white">
              <MapIcon className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-slate-900">
                白地図ToDo・作業記録マップ
              </h1>
              <p className="text-xs text-slate-500">
                日本地図・世界地図の進捗とToDoをプロジェクト別SQLiteで管理
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setUserMasterOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-700 shadow-xs transition-colors hover:bg-slate-50"
            >
              <Users className="h-4 w-4 text-slate-600" />
              利用者マスタ
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-700">
                {users.length}
              </span>
            </button>

            <Link
              to="/projects/new"
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-slate-800"
            >
              <Plus className="h-4 w-4" />
              新規プロジェクト作成
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        {error && (
          <div className="mb-6 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {error}
          </div>
        )}

        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-800">
            プロジェクト一覧・管理
          </h2>
          <span className="text-xs text-slate-500">
            全 {projects.length} 件
          </span>
        </div>

        {loading ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
            読み込み中...
          </div>
        ) : projects.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-16 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-500">
              <MapIcon className="h-6 w-6" />
            </div>
            <h3 className="mt-4 text-base font-bold text-slate-900">
              プロジェクトがまだありません
            </h3>
            <p className="mt-1.5 text-sm text-slate-500">
              「新規プロジェクト作成」から日本地図または世界地図の白地図を作成してください。
            </p>
            <div className="mt-6">
              <Link
                to="/projects/new"
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-slate-800"
              >
                <Plus className="h-4 w-4" />
                新規プロジェクト作成
              </Link>
            </div>
          </div>
        ) : (
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold text-slate-600">
                    <th className="px-5 py-3.5">プロジェクト名</th>
                    <th className="px-5 py-3.5">達成状況・目標</th>
                    <th className="px-5 py-3.5">最終更新日時</th>
                    <th className="px-5 py-3.5 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {projects.map((project) => {
                    const hasSpecificTargets = project.targetAreaCodes.length > 0;
                    const progressDone = hasSpecificTargets
                      ? project.targetCompletedCount
                      : project.completedCount;
                    const progressTotal = hasSpecificTargets
                      ? project.targetAreaCodes.length
                      : project.targetCount;
                    const targetPct = Math.min(
                      100,
                      Math.round((progressDone / Math.max(1, progressTotal)) * 100)
                    );
                    const allDone = project.completedCount === project.totalCount;
                    const unitLabel = getAreaUnitLabel(project.mapType);

                    return (
                      <tr
                        key={project.id}
                        className="transition-colors hover:bg-slate-50/70"
                      >
                        <td className="px-5 py-4 align-middle">
                          <Link
                            to={`/projects/${project.id}`}
                            className="group flex items-start gap-3"
                          >
                            <span
                              className="mt-1 h-3.5 w-3.5 shrink-0 rounded-full border border-slate-300"
                              style={{ backgroundColor: project.color }}
                            />
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-bold text-slate-900 group-hover:text-slate-700 group-hover:underline">
                                  {project.name}
                                </span>
                                <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                                  {project.mapType === 'world' ? (
                                    <Globe className="h-3 w-3" />
                                  ) : (
                                    <MapIcon className="h-3 w-3" />
                                  )}
                                  {project.mapType === 'world' ? '世界地図' : '日本地図'}
                                </span>
                              </div>
                              {project.description && (
                                <p className="mt-0.5 line-clamp-1 text-xs text-slate-500">
                                  {project.description}
                                </p>
                              )}
                            </div>
                          </Link>
                        </td>

                        <td className="px-5 py-4 align-middle">
                          <div className="flex flex-col gap-1.5">
                            <div className="flex flex-wrap items-center gap-2">
                              {allDone ? (
                                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  すべて完了（{project.completedCount}/{project.totalCount}）
                                </span>
                              ) : project.isTargetAchieved ? (
                                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  目標達成！（{progressDone}/目標{progressTotal}）
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                                  <Target className="h-3.5 w-3.5" />
                                  目標まであと {Math.max(0, progressTotal - progressDone)} 箇所
                                  （{progressDone}/目標{progressTotal}）
                                </span>
                              )}
                              <span className="text-xs text-slate-500">
                                全 {project.totalCount} {unitLabel}・未完了 {project.uncheckedCount}
                              </span>
                            </div>
                            <div className="h-1.5 w-48 overflow-hidden rounded-full bg-slate-100">
                              <div
                                className="h-full rounded-full transition-all"
                                style={{
                                  width: `${targetPct}%`,
                                  backgroundColor: project.color,
                                }}
                              />
                            </div>
                          </div>
                        </td>

                        <td className="px-5 py-4 align-middle whitespace-nowrap text-xs text-slate-600">
                          {formatProjectTimestamp(project.updatedAt)}
                        </td>

                        <td className="px-5 py-4 text-right align-middle whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            <Link
                              to={`/projects/${project.id}`}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100"
                            >
                              <FolderOpen className="h-3.5 w-3.5" />
                              白地図を開く
                            </Link>
                            <Link
                              to={`/projects/new?template=${encodeURIComponent(project.id)}`}
                              title="このプロジェクトのToDo・GISレイヤーを引き継いで新規作成"
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100"
                            >
                              <Copy className="h-3.5 w-3.5" />
                              引き継いで作成
                            </Link>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(project)}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-rose-600 transition-colors hover:bg-rose-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              削除
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </main>

      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[1px]"
          onClick={() => {
            if (!deleting) {
              setDeleteTarget(null);
            }
          }}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-bold text-slate-900">
              プロジェクトを削除しますか？
            </h3>
            <p className="mt-2 text-sm text-slate-600">
              「<span className="font-semibold text-slate-900">{deleteTarget.name}</span>
              」と、このプロジェクト専用のSQLiteデータベースファイルが完全に削除されます。この操作は取り消せません。
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                キャンセル
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
                className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {deleting ? '削除中...' : '削除する'}
              </button>
            </div>
          </div>
        </div>
      )}
      <UserMasterDialog
        isOpen={userMasterOpen}
        users={users}
        onClose={() => setUserMasterOpen(false)}
        onUsersChange={setUsers}
      />
    </div>
  );
}
