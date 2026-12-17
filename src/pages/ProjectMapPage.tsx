import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  CheckCircle2,
  Circle,
  Clock,
  Columns3,
  Globe,
  Layers,
  Map as MapIcon,
  Search,
  Settings,
  Target,
  Trophy,
  Users,
} from 'lucide-react';
import {
  clearAreaRecord,
  fetchProject,
  fetchUsers,
  saveAreaRecord,
} from '../api/client.ts';
import { AreaDialog } from '../components/AreaDialog.tsx';
import { AreaTooltip } from '../components/AreaTooltip.tsx';
import { GisFeaturePopup } from '../components/GisFeaturePopup.tsx';
import { GisLayerPanel } from '../components/GisLayerPanel.tsx';
import type { GisFeatureSelection } from '../components/GisOverlayLayer.tsx';
import { JapanMap } from '../components/JapanMap.tsx';
import { KanbanBoard } from '../components/KanbanBoard.tsx';
import { KanbanColumnsDialog } from '../components/KanbanColumnsDialog.tsx';
import { MunicipalityMapDialog } from '../components/MunicipalityMapDialog.tsx';
import { ProjectSettingsDialog } from '../components/ProjectSettingsDialog.tsx';
import { TargetDateBadge } from '../components/TargetDateBadge.tsx';
import {
  TodoLocationDialog,
  type TodoLocationTarget,
} from '../components/TodoLocationDialog.tsx';
import { UserBadge } from '../components/UserBadge.tsx';
import {
  getAreaByCode,
  getAreasForMapType,
  getAreaUnitLabel,
} from '../shared/areas.ts';
import { formatDialogDateTime } from '../shared/datetime.ts';
import type {
  MasterUser,
  ProjectDetail,
  UpsertAreaRecordInput,
  UserSnapshot,
} from '../shared/types.ts';

const WorldMap = lazy(() =>
  import('../components/WorldMap.tsx').then((m) => ({ default: m.WorldMap }))
);

type FilterMode = 'all' | 'unchecked' | 'completed';

export function ProjectMapPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const viewMode = searchParams.get('view') === 'kanban' ? 'kanban' : 'map';
  const setViewMode = (mode: 'map' | 'kanban') => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (mode === 'kanban') {
          next.set('view', 'kanban');
        } else {
          next.delete('view');
        }
        return next;
      },
      { replace: true }
    );
  };
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [users, setUsers] = useState<MasterUser[]>([]);
  const [activeUserId, setActiveUserId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedAreaCode, setSelectedAreaCode] = useState<string | null>(null);
  const [muniMapAreaCode, setMuniMapAreaCode] = useState<string | null>(null);
  const [dialogSubmitting, setDialogSubmitting] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const [hoveredAreaCode, setHoveredAreaCode] = useState<string | null>(null);
  const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number } | null>(null);
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [targetOnly, setTargetOnly] = useState(false);
  const [areaSearch, setAreaSearch] = useState('');
  const [userFilter, setUserFilter] = useState<string>('all');

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<'general' | 'areas'>('general');
  const [settingsInitialAreaCode, setSettingsInitialAreaCode] = useState<string | null>(null);
  const [gisPanelOpen, setGisPanelOpen] = useState(false);
  const [kanbanColumnsOpen, setKanbanColumnsOpen] = useState(false);
  const [todoLocationTarget, setTodoLocationTarget] =
    useState<TodoLocationTarget | null>(null);
  const [selectedGisFeature, setSelectedGisFeature] = useState<GisFeatureSelection | null>(null);
  const [selectedKanbanColumnIds, setSelectedKanbanColumnIds] = useState<Set<string>>(
    () => new Set()
  );
  const [showTodoGeometries, setShowTodoGeometries] = useState(true);

  const toggleKanbanColumnFilter = (columnId: string) => {
    setSelectedKanbanColumnIds((prev) => {
      const next = new Set(prev);
      if (next.has(columnId)) {
        next.delete(columnId);
      } else {
        next.add(columnId);
      }
      return next;
    });
  };

  const activeUserSnapshot = useMemo<UserSnapshot | null>(() => {
    if (!activeUserId) return null;
    const found = users.find((u) => u.id === activeUserId);
    return found
      ? { id: found.id, name: found.name, icon: found.icon, color: found.color }
      : null;
  }, [users, activeUserId]);

  const loadProject = useCallback(async () => {
    if (!id) {
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const [detail, userList] = await Promise.all([fetchProject(id), fetchUsers()]);
      setProject(detail);
      setUsers(userList);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'プロジェクトの読み込みに失敗しました');
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadProject();
  }, [loadProject]);

  useEffect(() => {
    if (!id) {
      return;
    }
    const refreshSilently = async () => {
      if (
        selectedAreaCode ||
        muniMapAreaCode ||
        settingsOpen ||
        gisPanelOpen ||
        kanbanColumnsOpen ||
        Boolean(todoLocationTarget) ||
        dialogSubmitting
      ) {
        return;
      }
      try {
        const [detail, userList] = await Promise.all([fetchProject(id), fetchUsers()]);
        setProject(detail);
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
  }, [
    id,
    selectedAreaCode,
    muniMapAreaCode,
    settingsOpen,
    gisPanelOpen,
    dialogSubmitting,
  ]);

  const handleHoverArea = useCallback(
    (code: string | null, clientX: number, clientY: number) => {
      setHoveredAreaCode(code);
      if (code === null) {
        setTooltipPos(null);
      } else {
        setTooltipPos({ x: clientX, y: clientY });
      }
    },
    []
  );

  const handleSelectArea = useCallback((code: string) => {
    setDialogError(null);
    setHoveredAreaCode(null);
    setTooltipPos(null);
    setSelectedAreaCode(code);
  }, []);

  const handleSaveRecord = async (areaCode: string, input: UpsertAreaRecordInput) => {
    if (!project) {
      return;
    }
    setDialogSubmitting(true);
    setDialogError(null);
    try {
      const updated = await saveAreaRecord(project.id, areaCode, input);
      setProject(updated);
      setSelectedAreaCode(null);
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : '保存に失敗しました');
    } finally {
      setDialogSubmitting(false);
    }
  };

  const handleSaveRecordFromMuniMap = async (
    areaCode: string,
    input: UpsertAreaRecordInput
  ) => {
    if (!project) {
      return;
    }
    setDialogSubmitting(true);
    setDialogError(null);
    try {
      const updated = await saveAreaRecord(project.id, areaCode, input);
      setProject(updated);
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : '保存に失敗しました');
    } finally {
      setDialogSubmitting(false);
    }
  };

  const handleResetRecord = async (areaCode: string) => {
    if (!project) {
      return;
    }
    setDialogSubmitting(true);
    setDialogError(null);
    try {
      const updated = await clearAreaRecord(project.id, areaCode);
      setProject(updated);
      setSelectedAreaCode(null);
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : '更新に失敗しました');
    } finally {
      setDialogSubmitting(false);
    }
  };

  const handleOpenProjectSettings = (
    tab: 'general' | 'areas' = 'general',
    areaCode: string | null = null
  ) => {
    setSettingsInitialTab(tab);
    setSettingsInitialAreaCode(areaCode);
    setSettingsOpen(true);
  };

  const allAreas = useMemo(
    () => (project ? getAreasForMapType(project.mapType) : []),
    [project]
  );

  const userFilterOptions = useMemo(() => {
    const options: Array<{
      key: string;
      user: UserSnapshot;
      label: string;
    }> = [];
    const seenKeys = new Set<string>();

    for (const u of users) {
      seenKeys.add(u.id);
      options.push({
        key: u.id,
        user: { id: u.id, name: u.name, icon: u.icon, color: u.color },
        label: `${u.icon} ${u.name}`,
      });
    }

    if (project) {
      const addSnapshotIfMissing = (snap?: UserSnapshot | null) => {
        if (!snap) return;
        const key = snap.id ?? `name:${snap.name}`;
        if (seenKeys.has(key)) return;
        seenKeys.add(key);
        options.push({
          key,
          user: snap,
          label:
            snap.id === 'ai-agent'
              ? `${snap.icon} ${snap.name}`
              : `${snap.icon} ${snap.name}（削除済）`,
        });
      };

      for (const record of Object.values(project.records)) {
        addSnapshotIfMissing(record.updatedBy);
        for (const todo of record.todos) {
          if (todo.completed) {
            addSnapshotIfMissing(todo.completedBy);
          }
        }
      }
    }

    return options;
  }, [users, project]);

  const selectedFilterOption = useMemo(
    () => userFilterOptions.find((opt) => opt.key === userFilter) ?? null,
    [userFilterOptions, userFilter]
  );

  const filteredAreas = useMemo(() => {
    if (!project) {
      return [];
    }
    const query = areaSearch.trim().toLowerCase();
    const matchesUserKey = (snap?: UserSnapshot | null) => {
      if (!snap) return false;
      const key = snap.id ?? `name:${snap.name}`;
      return key === userFilter;
    };

    const filtered = allAreas.filter((area) => {
      const record = project.records[area.code];
      const isCompleted = Boolean(record?.isCompleted);
      if (filterMode === 'unchecked' && isCompleted) {
        return false;
      }
      if (filterMode === 'completed' && !isCompleted) {
        return false;
      }
      if (targetOnly && !record?.isTarget) {
        return false;
      }
      if (userFilter === 'unassigned') {
        const hasAnyUser =
          Boolean(record?.updatedBy) ||
          Boolean(record?.todos.some((t) => t.completed && Boolean(t.completedBy)));
        if (hasAnyUser) {
          return false;
        }
      } else if (userFilter !== 'all') {
        const matched =
          matchesUserKey(record?.updatedBy) ||
          Boolean(record?.todos.some((t) => t.completed && matchesUserKey(t.completedBy)));
        if (!matched) {
          return false;
        }
      }
      if (
        query &&
        !area.name.toLowerCase().includes(query) &&
        !area.region.toLowerCase().includes(query)
      ) {
        return false;
      }
      return true;
    });

    if (!targetOnly) {
      return filtered;
    }

    return [...filtered].sort((a, b) => {
      const dateA = project.records[a.code]?.targetDate ?? null;
      const dateB = project.records[b.code]?.targetDate ?? null;
      if (dateA && dateB) {
        return dateA.localeCompare(dateB);
      }
      if (dateA) {
        return -1;
      }
      if (dateB) {
        return 1;
      }
      return 0;
    });
  }, [project, allAreas, filterMode, targetOnly, areaSearch, userFilter]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        読み込み中...
      </div>
    );
  }

  if (loadError || !project) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-50 px-4">
        <div className="rounded-2xl border border-rose-200 bg-white px-6 py-8 text-center shadow-sm">
          <p className="text-sm font-semibold text-rose-700">
            {loadError || 'プロジェクトが見つかりませんでした'}
          </p>
          <Link
            to="/"
            className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800"
          >
            <ArrowLeft className="h-4 w-4" />
            プロジェクト一覧に戻る
          </Link>
        </div>
      </div>
    );
  }

  const unitLabel = getAreaUnitLabel(project.mapType);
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
  const hoveredArea = hoveredAreaCode
    ? getAreaByCode(project.mapType, hoveredAreaCode) ?? null
    : null;
  const selectedArea = selectedAreaCode
    ? getAreaByCode(project.mapType, selectedAreaCode) ?? null
    : null;
  const muniMapArea =
    project.mapType === 'japan' && muniMapAreaCode
      ? getAreaByCode('japan', muniMapAreaCode) ?? null
      : null;

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
          <div className="flex flex-wrap items-center gap-4">
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              プロジェクト一覧に戻る
            </Link>

            <div className="flex items-center gap-2.5">
              <span
                className="h-3.5 w-3.5 rounded-full border border-slate-300"
                style={{ backgroundColor: project.color }}
              />
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-base font-bold text-slate-900 sm:text-lg">
                    {project.name}
                  </h1>
                  <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                    {project.mapType === 'world' ? (
                      <Globe className="h-3 w-3" />
                    ) : (
                      <MapIcon className="h-3 w-3" />
                    )}
                    {project.mapType === 'world' ? '世界地図' : '日本地図'}
                  </span>
                </div>
                {project.description && (
                  <p className="text-xs text-slate-500">{project.description}</p>
                )}
              </div>
            </div>
          </div>

          <div className="relative flex flex-wrap items-center gap-3">
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('map')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-semibold transition-colors ${
                  viewMode === 'map'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <MapIcon className="h-3.5 w-3.5" />
                地図
              </button>
              <button
                type="button"
                onClick={() => setViewMode('kanban')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-semibold transition-colors ${
                  viewMode === 'kanban'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Columns3 className="h-3.5 w-3.5" />
                カンバン
              </button>
            </div>

            {project.isTargetAchieved ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-700">
                <Trophy className="h-3.5 w-3.5" />
                目標達成！（{progressDone} / 目標 {progressTotal}）
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800">
                <Target className="h-3.5 w-3.5" />
                目標 {progressDone} / {progressTotal}
                （あと {Math.max(0, progressTotal - progressDone)}）
              </span>
            )}

            <button
              type="button"
              onClick={() => setGisPanelOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50"
            >
              <Layers className="h-3.5 w-3.5" />
              GISレイヤー
              {project.gisLayers.length > 0 && (
                <span className="rounded-full bg-slate-900 px-1.5 py-0.5 text-[10px] font-bold text-white">
                  {project.gisLayers.filter((l) => l.visible).length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => handleOpenProjectSettings('general')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50"
            >
              <Settings className="h-3.5 w-3.5" />
              プロジェクト設定
            </button>

            <div className="text-right">
              <div className="text-xs font-semibold text-slate-700">
                完了 {project.completedCount} / {project.totalCount}
                <span className="ml-2 text-slate-500">
                  （未完了 {project.uncheckedCount}）
                </span>
              </div>
              <div className="mt-1 h-2 w-44 overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full rounded-full transition-all"
                  style={{
                    width: `${targetPct}%`,
                    backgroundColor: project.color,
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      </header>

      {viewMode === 'kanban' ? (
        <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
          <KanbanBoard
            project={project}
            activeUserSnapshot={activeUserSnapshot}
            onProjectUpdated={(updated) => setProject(updated)}
            onOpenArea={(areaCode) => handleSelectArea(areaCode)}
            onOpenColumnsDialog={() => setKanbanColumnsOpen(true)}
            onOpenTodoLocation={setTodoLocationTarget}
          />
        </main>
      ) : (
        <main className="mx-auto grid max-w-7xl grid-cols-1 gap-6 px-4 py-6 sm:px-6 lg:grid-cols-12">
        <section className="space-y-3 lg:col-span-8 xl:col-span-9">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 shadow-2xs">
            <div className="flex flex-wrap items-center gap-2">
              {project.gisLayers.some((l) => l.todoSyncEnabled) && (
                <>
                  <span className="text-[11px] font-bold text-slate-600">
                    カンバン地物絞込:
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedKanbanColumnIds(new Set())}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                      selectedKanbanColumnIds.size === 0
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    すべて表示
                  </button>
                  {project.kanbanColumns.map((col) => {
                    const active = selectedKanbanColumnIds.has(col.id);
                    return (
                      <button
                        key={col.id}
                        type="button"
                        onClick={() => toggleKanbanColumnFilter(col.id)}
                        aria-pressed={active}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                          active
                            ? 'border-slate-900 bg-slate-900 text-white'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: col.color }}
                        />
                        {col.name}
                      </button>
                    );
                  })}
                </>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowTodoGeometries((prev) => !prev)}
              aria-pressed={showTodoGeometries}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                showTodoGeometries
                  ? 'border-indigo-300 bg-indigo-50 text-indigo-800'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              <MapIcon className="h-3.5 w-3.5" />
              ToDo範囲オーバーレイ: {showTodoGeometries ? 'ON' : 'OFF'}
            </button>
          </div>
          {project.mapType === 'world' ? (
            <Suspense
              fallback={
                <div className="flex h-full min-h-[480px] items-center justify-center rounded-2xl border border-slate-200 bg-white text-sm text-slate-500">
                  世界地図を読み込み中...
                </div>
              }
            >
              <WorldMap
                records={project.records}
                kanbanColumns={project.kanbanColumns}
                todoFeatureChecks={project.todoFeatureChecks}
                showTodoGeometries={showTodoGeometries}
                selectedKanbanColumnIds={selectedKanbanColumnIds}
                accentColor={project.color}
                highlightedAreaCode={hoveredAreaCode}
                gisLayers={project.gisLayers}
                selectedGisFeatureKey={
                  selectedGisFeature
                    ? `${selectedGisFeature.layer.id}:${selectedGisFeature.feature.id}`
                    : null
                }
                onSelectGisFeature={setSelectedGisFeature}
                onSelectArea={handleSelectArea}
                onHoverArea={handleHoverArea}
              />
            </Suspense>
          ) : (
            <JapanMap
              records={project.records}
              kanbanColumns={project.kanbanColumns}
              todoFeatureChecks={project.todoFeatureChecks}
              showTodoGeometries={showTodoGeometries}
              selectedKanbanColumnIds={selectedKanbanColumnIds}
              accentColor={project.color}
              highlightedAreaCode={hoveredAreaCode}
              gisLayers={project.gisLayers}
              selectedGisFeatureKey={
                selectedGisFeature
                  ? `${selectedGisFeature.layer.id}:${selectedGisFeature.feature.id}`
                  : null
              }
              onSelectGisFeature={setSelectedGisFeature}
              onSelectArea={handleSelectArea}
              onHoverArea={handleHoverArea}
            />
          )}
        </section>

        <aside className="flex max-h-[680px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-span-4 xl:col-span-3">
          <div className="border-b border-slate-100 px-4 py-3">
            <h2 className="text-sm font-bold text-slate-900">{unitLabel}リスト</h2>
            <div className="relative mt-2">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={areaSearch}
                onChange={(e) => setAreaSearch(e.target.value)}
                placeholder={`${unitLabel}名・地域で検索...`}
                className="w-full rounded-lg border border-slate-200 py-1.5 pr-3 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none"
              />
            </div>
            <div className="mt-2.5 grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1 text-xs font-medium">
              <button
                type="button"
                onClick={() => setFilterMode('all')}
                className={`rounded-md py-1 transition-colors ${
                  filterMode === 'all'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                すべて ({project.totalCount})
              </button>
              <button
                type="button"
                onClick={() => setFilterMode('unchecked')}
                className={`rounded-md py-1 transition-colors ${
                  filterMode === 'unchecked'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                未 ({project.uncheckedCount})
              </button>
              <button
                type="button"
                onClick={() => setFilterMode('completed')}
                className={`rounded-md py-1 transition-colors ${
                  filterMode === 'completed'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                済 ({project.completedCount})
              </button>
            </div>

            {project.targetAreaCodes.length > 0 && (
              <div className="mt-2">
                <button
                  type="button"
                  onClick={() => setTargetOnly((prev) => !prev)}
                  className={`inline-flex w-full items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                    targetOnly
                      ? 'border-amber-300 bg-amber-50 text-amber-800'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <Target className="h-3.5 w-3.5" />
                  目標対象のみ・目標日順 ({project.targetAreaCodes.length})
                </button>
              </div>
            )}

            <div className="mt-2 flex items-center gap-1.5">
              {selectedFilterOption ? (
                <UserBadge
                  user={selectedFilterOption.user}
                  size="xs"
                  showName={false}
                />
              ) : (
                <Users className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              )}
              <select
                value={userFilter}
                onChange={(e) => setUserFilter(e.target.value)}
                aria-label="利用者で絞り込み"
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-slate-400 focus:outline-none"
              >
                <option value="all">すべての利用者</option>
                <option value="unassigned">利用者未指定</option>
                {userFilterOptions.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex-1 divide-y divide-slate-100 overflow-y-auto">
            {filteredAreas.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                該当する{unitLabel}はありません
              </div>
            ) : (
              filteredAreas.map((area) => {
                const record = project.records[area.code];
                const isCompleted = Boolean(record?.isCompleted);
                const todos = record?.todos ?? [];
                const doneTodos = todos.filter((t) => t.completed).length;
                const isInProgress =
                  !isCompleted &&
                  todos.length > 0 &&
                  (doneTodos > 0 || Boolean(record?.updatedAt));
                const isHovered = hoveredAreaCode === area.code;
                const displayColor = record?.color ?? project.color;

                return (
                  <button
                    key={area.code}
                    type="button"
                    onClick={() => handleSelectArea(area.code)}
                    onMouseEnter={() => setHoveredAreaCode(area.code)}
                    onMouseLeave={() => setHoveredAreaCode(null)}
                    className={`flex w-full items-start gap-2.5 px-4 py-2.5 text-left transition-colors ${
                      isHovered ? 'bg-slate-100' : 'hover:bg-slate-50'
                    }`}
                  >
                    {isCompleted ? (
                      <CheckCircle2
                        className="mt-0.5 h-4 w-4 shrink-0"
                        style={{ color: displayColor }}
                      />
                    ) : isInProgress ? (
                      <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                    ) : (
                      <Circle className="mt-0.5 h-4 w-4 shrink-0 text-slate-300" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-slate-900">
                            {area.name}
                          </span>
                          {record?.isTarget && (
                            <span className="shrink-0 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700">
                              目標
                            </span>
                          )}
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-slate-400">
                          {record?.color && (
                            <span
                              className="inline-block h-2 w-2 rounded-full border border-black/15"
                              style={{ backgroundColor: record.color }}
                              title={`個別配色: ${record.color}`}
                            />
                          )}
                          {area.region}
                        </span>
                      </div>
                      {record?.targetDate && (
                        <div className="mt-1">
                          <TargetDateBadge
                            targetDate={record.targetDate}
                            isCompleted={isCompleted}
                          />
                        </div>
                      )}
                      {todos.length > 0 && (
                        <div className="mt-0.5">
                          <span
                            className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              isCompleted
                                ? 'bg-emerald-50 text-emerald-700'
                                : isInProgress
                                ? 'bg-amber-50 text-amber-700'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            ToDo {doneTodos} / {todos.length}
                          </span>
                        </div>
                      )}
                      {record && (record.updatedAt || record.memo.trim() || record.updatedBy) && (
                        <div className="mt-0.5 space-y-0.5 text-xs text-slate-500">
                          <div className="flex flex-wrap items-center gap-2">
                            {record.updatedAt && (
                              <span>{formatDialogDateTime(record.updatedAt)}</span>
                            )}
                            {record.updatedBy && (
                              <UserBadge user={record.updatedBy} size="xs" />
                            )}
                          </div>
                          {record.memo.trim() && (
                            <p className="truncate text-slate-700">{record.memo}</p>
                          )}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>
      </main>
      )}

      <AreaTooltip
        area={hoveredArea}
        record={hoveredAreaCode ? project.records[hoveredAreaCode] : undefined}
        position={tooltipPos}
        accentColor={project.color}
      />

      <AreaDialog
        projectId={project.id}
        mapType={project.mapType}
        area={selectedArea}
        record={selectedAreaCode ? project.records[selectedAreaCode] : undefined}
        gisLayers={project.gisLayers}
        todoFeatureChecks={project.todoFeatureChecks}
        kanbanColumns={project.kanbanColumns}
        accentColor={project.color}
        users={users}
        selectedUserId={activeUserId}
        onSelectUserId={setActiveUserId}
        onProjectUpdated={(updated) => setProject(updated)}
        isSubmitting={dialogSubmitting}
        errorMessage={dialogError}
        onClose={() => setSelectedAreaCode(null)}
        onSave={handleSaveRecord}
        onReset={handleResetRecord}
        onOpenAreaSettings={(code) => {
          setSelectedAreaCode(null);
          handleOpenProjectSettings('areas', code);
        }}
        onOpenMunicipalityMap={(code) => {
          setDialogError(null);
          setSelectedAreaCode(null);
          setMuniMapAreaCode(code);
        }}
        onOpenTodoLocation={setTodoLocationTarget}
      />

      <MunicipalityMapDialog
        projectId={project.id}
        area={muniMapArea}
        record={muniMapAreaCode ? project.records[muniMapAreaCode] : undefined}
        allRecords={project.records}
        accentColor={project.color}
        gisLayers={project.gisLayers}
        kanbanColumns={project.kanbanColumns}
        todoFeatureChecks={project.todoFeatureChecks}
        showTodoGeometries={showTodoGeometries}
        selectedKanbanColumnIds={selectedKanbanColumnIds}
        selectedGisFeatureKey={
          selectedGisFeature
            ? `${selectedGisFeature.layer.id}:${selectedGisFeature.feature.id}`
            : null
        }
        onSelectGisFeature={setSelectedGisFeature}
        onOpenGisPanel={() => setGisPanelOpen(true)}
        onProjectUpdated={(updated) => setProject(updated)}
        users={users}
        selectedUserId={activeUserId}
        onSelectUserId={setActiveUserId}
        isSubmitting={dialogSubmitting}
        errorMessage={dialogError}
        onBackToAreaDialog={() => {
          if (muniMapAreaCode) {
            setSelectedAreaCode(muniMapAreaCode);
          }
          setMuniMapAreaCode(null);
        }}
        onClose={() => setMuniMapAreaCode(null)}
        onSaveArea={handleSaveRecordFromMuniMap}
        onOpenAreaSettings={(code) => {
          setMuniMapAreaCode(null);
          handleOpenProjectSettings('areas', code);
        }}
      />

      <ProjectSettingsDialog
        project={project}
        isOpen={settingsOpen}
        initialTab={settingsInitialTab}
        initialAreaCode={settingsInitialAreaCode}
        onClose={() => setSettingsOpen(false)}
        onUpdated={(updated) => setProject(updated)}
      />

      <KanbanColumnsDialog
        project={project}
        isOpen={kanbanColumnsOpen}
        onClose={() => setKanbanColumnsOpen(false)}
        onUpdated={(updated) => setProject(updated)}
      />

      <GisLayerPanel
        isOpen={gisPanelOpen}
        project={project}
        onClose={() => setGisPanelOpen(false)}
        onProjectUpdated={(updated) => setProject(updated)}
      />

      <GisFeaturePopup
        projectId={project.id}
        selection={selectedGisFeature}
        records={project.records}
        kanbanColumns={project.kanbanColumns}
        todoFeatureChecks={project.todoFeatureChecks}
        allLayers={project.gisLayers}
        activeUserSnapshot={activeUserSnapshot}
        onProjectUpdated={(updated) => setProject(updated)}
        onClose={() => setSelectedGisFeature(null)}
      />

      <TodoLocationDialog
        project={project}
        target={todoLocationTarget}
        onClose={() => setTodoLocationTarget(null)}
        onProjectUpdated={(updated) => setProject(updated)}
      />
    </div>
  );
}
