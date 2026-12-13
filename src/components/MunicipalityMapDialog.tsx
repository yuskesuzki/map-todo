import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Circle,
  Layers,
  MapPin,
  Minus,
  Plus,
  RotateCcw,
  Settings,
  Tag,
  X,
} from 'lucide-react';
import {
  loadPrefectureMunicipalityMap,
  type MunicipalityPolygon,
  type PrefectureMunicipalityMapData,
} from '../data/municipalities/loader.ts';
import { getContrastingTextColor } from '../shared/colors.ts';
import { getLocalDateTimeInputValue } from '../shared/datetime.ts';
import { projectMunicipalityPoint } from '../shared/gis.ts';
import type {
  AreaInfo,
  AreaRecord,
  GisLayer,
  KanbanColumn,
  MasterUser,
  TodoItem,
  UpsertAreaRecordInput,
  UserSnapshot,
} from '../shared/types.ts';
import {
  GisOverlayLayer,
  type GisFeatureSelection,
} from './GisOverlayLayer.tsx';
import { UserBadge } from './UserBadge.tsx';
import { useMapViewport } from './useMapViewport.ts';

interface MunicipalityMapDialogProps {
  area: AreaInfo | null;
  record?: AreaRecord;
  allRecords?: Record<string, AreaRecord>;
  accentColor: string;
  gisLayers?: GisLayer[];
  kanbanColumns?: readonly KanbanColumn[];
  selectedKanbanColumnIds?: ReadonlySet<string>;
  selectedGisFeatureKey?: string | null;
  onSelectGisFeature?: (selection: GisFeatureSelection) => void;
  onOpenGisPanel?: () => void;
  users: MasterUser[];
  selectedUserId: string | null;
  onSelectUserId: (userId: string | null) => void;
  isSubmitting: boolean;
  errorMessage: string | null;
  onBackToAreaDialog: () => void;
  onClose: () => void;
  onSaveArea: (areaCode: string, input: UpsertAreaRecordInput) => Promise<void>;
  onOpenAreaSettings?: (areaCode: string) => void;
}

export function MunicipalityMapDialog({
  area,
  record,
  allRecords,
  accentColor,
  gisLayers = [],
  kanbanColumns,
  selectedKanbanColumnIds,
  selectedGisFeatureKey,
  onSelectGisFeature,
  onOpenGisPanel,
  users,
  selectedUserId,
  onSelectUserId,
  isSubmitting,
  errorMessage,
  onBackToAreaDialog,
  onClose,
  onSaveArea,
  onOpenAreaSettings,
}: MunicipalityMapDialogProps) {
  const [mapData, setMapData] = useState<PrefectureMunicipalityMapData | null>(null);
  const [loadingMap, setLoadingMap] = useState(false);
  const [mapLoadError, setMapLoadError] = useState<string | null>(null);

  const [hoveredMuni, setHoveredMuni] = useState<MunicipalityPolygon | null>(null);
  const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number } | null>(null);
  const [showLabels, setShowLabels] = useState(true);
  const [activeViewId, setActiveViewId] = useState<'mainland' | 'islands' | 'all'>('mainland');

  const [selectedMuni, setSelectedMuni] = useState<MunicipalityPolygon | null>(null);
  const [editCompleted, setEditCompleted] = useState(false);
  const [editComment, setEditComment] = useState('');

  const {
    zoom,
    pan,
    isDragging,
    minZoom,
    maxZoom,
    handleZoomIn,
    handleZoomOut,
    handleResetView,
    handleWheel,
    handlePointerDown,
    handlePointerMove,
    endDrag,
    wrapClick,
  } = useMapViewport({ minZoom: 1, maxZoom: 24, zoomStep: 0.7, wheelStep: 0.35 });

  useEffect(() => {
    if (!area) {
      setMapData(null);
      setSelectedMuni(null);
      setHoveredMuni(null);
      setTooltipPos(null);
      return;
    }

    let cancelled = false;
    setLoadingMap(true);
    setMapLoadError(null);
    setSelectedMuni(null);
    setHoveredMuni(null);
    setTooltipPos(null);
    handleResetView();

    loadPrefectureMunicipalityMap(area.code)
      .then((data) => {
        if (!cancelled) {
          setMapData(data);
          setActiveViewId(data.views?.[0]?.id ?? 'all');
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setMapLoadError(
            err instanceof Error ? err.message : '市区町村ポリゴンの読み込みに失敗しました'
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingMap(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [area?.code, handleResetView]);

  useEffect(() => {
    if (!area) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isSubmitting) {
        return;
      }
      if (selectedMuni) {
        setSelectedMuni(null);
      } else {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [area, isSubmitting, selectedMuni, onClose]);

  const todos = useMemo(() => record?.todos ?? [], [record]);

  const todoByTitle = useMemo(() => {
    const map = new Map<string, TodoItem>();
    for (const todo of todos) {
      map.set(todo.title.trim(), todo);
    }
    return map;
  }, [todos]);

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

  const activeView = useMemo(() => {
    if (!mapData) {
      return null;
    }
    if (mapData.views && mapData.views.length > 0) {
      return mapData.views.find((v) => v.id === activeViewId) ?? mapData.views[0];
    }
    return {
      id: 'all' as const,
      label: '全体',
      viewBox: mapData.viewBox,
      projection: mapData.projection,
      neutralPaths: mapData.neutralPaths,
      municipalities: mapData.municipalities,
    };
  }, [mapData, activeViewId]);

  if (!area) {
    return null;
  }

  const effectiveColor = record?.color ?? accentColor;
  const doneCount = todos.filter((t) => t.completed).length;

  const handleClickMunicipalityCode = (muniCode: string) => {
    const muni = activeView?.municipalities.find((m) => m.code === muniCode);
    if (!muni) {
      return;
    }
    const existingTodo = todoByTitle.get(muni.name);
    setSelectedMuni(muni);
    setHoveredMuni(null);
    setTooltipPos(null);
    if (existingTodo) {
      setEditCompleted(existingTodo.completed);
      setEditComment(existingTodo.memo ?? '');
    } else {
      setEditCompleted(false);
      setEditComment('');
    }
  };

  const selectedTodo = selectedMuni ? todoByTitle.get(selectedMuni.name) : undefined;

  const handleSaveMunicipalityTodo = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedMuni || !selectedTodo) {
      return;
    }

    const nextTodos = todos.map((t) =>
      t.id === selectedTodo.id
        ? {
            ...t,
            completed: editCompleted,
            memo: editComment.trim().slice(0, 1000),
            completedBy: editCompleted ? activeUserSnapshot : null,
          }
        : t
    );

    await onSaveArea(area.code, {
      updatedAt: getLocalDateTimeInputValue(),
      memo: record?.memo ?? '',
      manualCompleted: false,
      updatedBy: activeUserSnapshot,
      todos: nextTodos.map((t) => ({
        id: t.id,
        title: t.title,
        completed: t.completed,
        memo: t.memo,
        completedBy: t.completed ? t.completedBy ?? null : null,
      })),
    });
    setSelectedMuni(null);
  };

  const hoveredTodo = hoveredMuni ? todoByTitle.get(hoveredMuni.name) : undefined;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px]"
      onClick={() => {
        if (!isSubmitting) {
          onClose();
        }
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="municipality-map-dialog-title"
    >
      <div
        className="relative flex h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onBackToAreaDialog}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              都道府県ダイアログへ戻る
            </button>

            <div className="flex items-center gap-2">
              <MapPin className="h-4 w-4 text-slate-600" />
              <h2
                id="municipality-map-dialog-title"
                className="text-base font-bold text-slate-900"
              >
                {area.name} 市区町村マップ
              </h2>
              {todos.length > 0 ? (
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
                  ToDo進捗 {doneCount} / {todos.length}
                </span>
              ) : (
                <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-700">
                  ToDo未設定
                </span>
              )}
            </div>
          </div>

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

        {errorMessage && (
          <div className="mx-5 mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
            {errorMessage}
          </div>
        )}

        {/* Map Canvas */}
        <div className="relative flex-1 overflow-hidden bg-sky-50/40">
          {/* Mainland / Islands View Switcher */}
          {mapData?.views && mapData.views.length > 0 && (
            <div className="absolute top-3 left-3 z-20 flex flex-wrap items-center gap-1 rounded-xl border border-slate-200 bg-white/95 p-1 shadow-sm backdrop-blur-sm">
              {mapData.views.map((view) => {
                const isActive = activeView?.id === view.id;
                return (
                  <button
                    key={view.id}
                    type="button"
                    onClick={() => {
                      setActiveViewId(view.id);
                      setHoveredMuni(null);
                      setTooltipPos(null);
                      handleResetView();
                    }}
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors ${
                      isActive
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    {view.label}
                  </button>
                );
              })}
            </div>
          )}

          {/* Zoom Controls */}
          <div className="absolute top-3 right-3 z-20 flex items-center gap-1 rounded-xl border border-slate-200 bg-white/90 p-1 shadow-sm backdrop-blur-sm">
            {onOpenGisPanel && (
              <>
                <button
                  type="button"
                  onClick={onOpenGisPanel}
                  title="GISレイヤー設定"
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100"
                >
                  <Layers className="h-3.5 w-3.5" />
                  GIS ({gisLayers.filter((l) => l.visible).length})
                </button>
                <div className="mx-0.5 h-4 w-px bg-slate-200" />
              </>
            )}
            <button
              type="button"
              onClick={() => setShowLabels((prev) => !prev)}
              title="市区町村名の表示切替"
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition-colors ${
                showLabels
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Tag className="h-3.5 w-3.5" />
              地名
            </button>
            <div className="mx-0.5 h-4 w-px bg-slate-200" />
            <button
              type="button"
              onClick={handleZoomIn}
              disabled={zoom >= maxZoom}
              title="拡大"
              aria-label="市区町村マップを拡大"
              className="rounded-lg p-1.5 text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-40"
            >
              <Plus className="h-4 w-4" />
            </button>
            <span className="min-w-[3.4rem] text-center text-xs font-medium text-slate-600">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={handleZoomOut}
              disabled={zoom <= minZoom}
              title="縮小"
              aria-label="市区町村マップを縮小"
              className="rounded-lg p-1.5 text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-40"
            >
              <Minus className="h-4 w-4" />
            </button>
            <div className="mx-0.5 h-4 w-px bg-slate-200" />
            <button
              type="button"
              onClick={handleResetView}
              title="表示をリセット"
              aria-label="表示をリセット"
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              リセット
            </button>
          </div>

          {/* Legend & Attribution */}
          <div className="pointer-events-none absolute bottom-3 left-3 z-20 flex flex-wrap items-center gap-3 rounded-lg border border-slate-200/80 bg-white/90 px-3 py-1.5 text-[11px] text-slate-600 backdrop-blur-sm">
            <span className="inline-flex items-center gap-1">
              <span
                className="inline-block h-2.5 w-2.5 rounded-xs border border-slate-500"
                style={{ backgroundColor: effectiveColor }}
              />
              完了
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-2.5 w-2.5 rounded-xs border border-slate-700 bg-white" />
              ToDo未完了
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-2.5 w-2.5 rounded-xs border border-slate-400 bg-slate-100" />
              ToDo未登録
            </span>
            <span className="text-slate-400">|</span>
            <span className="text-slate-500">
              出典: 国土数値情報（行政区域データ）
            </span>
          </div>

          {loadingMap ? (
            <div className="flex h-full items-center justify-center text-sm text-slate-500">
              市区町村ポリゴンを読み込み中...
            </div>
          ) : mapLoadError || !activeView ? (
            <div className="flex h-full items-center justify-center px-4 text-sm text-rose-600">
              {mapLoadError || 'ポリゴンデータを表示できませんでした'}
            </div>
          ) : (
            <div
              className={`flex h-full w-full select-none items-center justify-center overflow-hidden p-4 ${
                isDragging ? 'cursor-grabbing' : 'cursor-grab'
              }`}
              onWheel={handleWheel}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onPointerLeave={() => {
                endDrag();
                setHoveredMuni(null);
                setTooltipPos(null);
              }}
            >
              <div
                className="flex h-full w-full items-center justify-center transition-transform duration-75 ease-out"
                style={{
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                }}
              >
                <svg
                  viewBox={activeView.viewBox}
                  className="h-full w-full"
                  aria-label={`${area.name} 市区町村ポリゴンマップ`}
                >
                  {activeView.neutralPaths.map((d, idx) => (
                    <path
                      key={`neutral-${idx}`}
                      d={d}
                      fill="#e2e8f0"
                      stroke="#94a3b8"
                      strokeWidth={0.6}
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}

                  {activeView.municipalities.map((muni) => {
                    const todo = todoByTitle.get(muni.name);
                    const isRegistered = Boolean(todo);
                    const isDone = Boolean(todo?.completed);
                    const isHovered = hoveredMuni?.code === muni.code;

                    const fill = isDone
                      ? effectiveColor
                      : isHovered
                      ? '#e2e8f0'
                      : isRegistered
                      ? '#ffffff'
                      : '#f1f5f9';

                    const stroke = isHovered
                      ? '#0f172a'
                      : isRegistered
                      ? '#334155'
                      : '#94a3b8';

                    const strokeWidth = isHovered ? 1.8 : isRegistered ? 1.0 : 0.7;

                    return (
                      <g
                        key={muni.code}
                        data-muni-code={muni.code}
                        fill={fill}
                        fillOpacity={isDone && isHovered ? 0.84 : 1}
                        stroke={stroke}
                        strokeWidth={strokeWidth}
                        strokeLinejoin="round"
                        className="cursor-pointer transition-colors"
                        onClick={() => wrapClick(handleClickMunicipalityCode, muni.code)}
                        onMouseEnter={(e) => {
                          setHoveredMuni(muni);
                          setTooltipPos({ x: e.clientX, y: e.clientY });
                        }}
                        onMouseMove={(e) => {
                          setHoveredMuni(muni);
                          setTooltipPos({ x: e.clientX, y: e.clientY });
                        }}
                        onMouseLeave={() => {
                          setHoveredMuni(null);
                          setTooltipPos(null);
                        }}
                      >
                        {muni.paths.map((d, idx) => (
                          <path
                            key={`${muni.code}-${idx}`}
                            d={d}
                            fillRule="evenodd"
                            vectorEffect="non-scaling-stroke"
                          />
                        ))}
                      </g>
                    );
                  })}

                  {showLabels &&
                    activeView.municipalities.map((muni) => {
                      const todo = todoByTitle.get(muni.name);
                      const isDone = Boolean(todo?.completed);
                      const isRegistered = Boolean(todo);
                      const textColor = isDone
                        ? getContrastingTextColor(effectiveColor)
                        : isRegistered
                        ? '#0f172a'
                        : '#475569';
                      const haloColor =
                        isDone && textColor === '#ffffff' ? '#0f172a' : '#ffffff';
                      const fontSize = Math.max(2.2, 9 / Math.pow(zoom, 0.7));
                      const haloWidth = fontSize * 0.28;

                      return (
                        <text
                          key={`label-${muni.code}`}
                          x={muni.labelX}
                          y={muni.labelY}
                          textAnchor="middle"
                          dominantBaseline="central"
                          fontSize={fontSize}
                          fontWeight={isRegistered ? 700 : 500}
                          fill={textColor}
                          stroke={haloColor}
                          strokeWidth={haloWidth}
                          strokeLinejoin="round"
                          paintOrder="stroke"
                          className="pointer-events-none select-none"
                        >
                          {muni.name}
                        </text>
                      );
                    })}

                  {gisLayers.length > 0 && activeView.projection && (
                    <GisOverlayLayer
                      layers={gisLayers}
                      projector={(pt) => projectMunicipalityPoint(pt, activeView.projection!)}
                      records={allRecords ?? (record ? { [record.areaCode]: record } : {})}
                      kanbanColumns={kanbanColumns}
                      selectedKanbanColumnIds={selectedKanbanColumnIds}
                      restrictAreaCode={area.code}
                      zoom={zoom}
                      baseStrokeWidth={1.3}
                      basePointRadius={4.5}
                      baseFontSize={8.5}
                      selectedFeatureKey={selectedGisFeatureKey}
                      onSelectFeature={onSelectGisFeature}
                    />
                  )}
                </svg>
              </div>
            </div>
          )}
        </div>

        {/* Hover Tooltip */}
        {hoveredMuni && tooltipPos && !selectedMuni && (
          <div
            className="pointer-events-none fixed z-50 max-w-xs rounded-lg border border-slate-200 bg-white/95 px-3 py-2 text-xs shadow-lg backdrop-blur-sm"
            style={{
              left: tooltipPos.x + 14,
              top: tooltipPos.y + 14,
            }}
          >
            <div className="flex items-center gap-2">
              <span className="font-bold text-slate-900">{hoveredMuni.name}</span>
              {hoveredTodo ? (
                hoveredTodo.completed ? (
                  <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                    完了
                  </span>
                ) : (
                  <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700">
                    未完了
                  </span>
                )
              ) : (
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                  ToDo未登録
                </span>
              )}
            </div>
            {hoveredTodo?.completed && hoveredTodo.completedBy && (
              <div className="mt-1 flex items-center gap-1 text-[11px] text-slate-500">
                <span>マーク:</span>
                <UserBadge user={hoveredTodo.completedBy} size="xs" />
              </div>
            )}
            {hoveredTodo?.memo.trim() && (
              <p className="mt-1 whitespace-pre-wrap break-words text-slate-600">
                {hoveredTodo.memo}
              </p>
            )}
          </div>
        )}

        {/* Municipality Click Sub-Dialog */}
        {selectedMuni && (
          <div
            className="absolute inset-0 z-30 flex items-center justify-center bg-slate-900/35 p-4"
            onClick={() => {
              if (!isSubmitting) {
                setSelectedMuni(null);
              }
            }}
          >
            <div
              className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-3">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    {selectedMuni.name}
                  </h3>
                  <p className="text-xs text-slate-400">
                    自治体コード: {selectedMuni.code}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setSelectedMuni(null)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                  aria-label="閉じる"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {selectedTodo ? (
                <form onSubmit={handleSaveMunicipalityTodo} className="mt-4 space-y-4">
                  <div>
                    <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                      ToDo完了状態
                    </span>
                    <button
                      type="button"
                      onClick={() => setEditCompleted((prev) => !prev)}
                      className={`flex w-full items-center justify-between rounded-xl border px-3.5 py-2.5 text-sm font-semibold transition-all ${
                        editCompleted
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2">
                        {editCompleted ? (
                          <CheckCircle2
                            className="h-5 w-5"
                            style={{ color: effectiveColor }}
                          />
                        ) : (
                          <Circle className="h-5 w-5 text-slate-400" />
                        )}
                        {editCompleted ? '完了（ON）' : '未完了（OFF）'}
                      </span>
                      <span className="text-xs font-medium text-slate-500">
                        クリックで切替
                      </span>
                    </button>
                  </div>

                  <div>
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-700">
                        マークする利用者
                      </span>
                      {selectedTodo.completed && selectedTodo.completedBy && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                          現在:
                          <UserBadge user={selectedTodo.completedBy} size="xs" />
                        </span>
                      )}
                    </div>
                    {users.length === 0 ? (
                      <p className="text-[11px] text-slate-500">
                        利用者が未登録です（トップ画面の「利用者マスタ」から登録できます）
                      </p>
                    ) : (
                      <div className="flex max-h-20 flex-wrap gap-1.5 overflow-y-auto">
                        <button
                          type="button"
                          onClick={() => onSelectUserId(null)}
                          className={`rounded-lg border px-2 py-1 text-[11px] font-medium ${
                            selectedUserId === null
                              ? 'border-slate-900 bg-slate-50 text-slate-900 ring-1 ring-slate-900/20'
                              : 'border-slate-200 bg-white text-slate-600'
                          }`}
                        >
                          未指定
                        </button>
                        {users.map((user) => (
                          <button
                            key={user.id}
                            type="button"
                            onClick={() => onSelectUserId(user.id)}
                            className={`inline-flex items-center rounded-lg border px-2 py-1 text-[11px] font-medium ${
                              selectedUserId === user.id
                                ? 'border-slate-900 bg-slate-50 text-slate-900 ring-1 ring-slate-900/20'
                                : 'border-slate-200 bg-white text-slate-700'
                            }`}
                          >
                            <UserBadge user={user} size="xs" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="muni-comment"
                      className="mb-1.5 block text-xs font-semibold text-slate-700"
                    >
                      コメント・メモ
                    </label>
                    <textarea
                      id="muni-comment"
                      rows={3}
                      maxLength={1000}
                      value={editComment}
                      onChange={(e) => setEditComment(e.target.value)}
                      placeholder="この市区町村についてのコメントを残せます..."
                      className="w-full resize-y rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:ring-2 focus:ring-slate-200 focus:outline-none"
                    />
                  </div>

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => setSelectedMuni(null)}
                      className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      キャンセル
                    </button>
                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      <Check className="h-4 w-4" />
                      {isSubmitting ? '保存中...' : '保存'}
                    </button>
                  </div>
                </form>
              ) : (
                <div className="mt-4 space-y-4">
                  <p className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs leading-relaxed text-slate-600">
                    「{selectedMuni.name}」は{area.name}のToDoリストに登録されていないため、ここでは操作できません（読み取り専用）。
                  </p>
                  <div className="flex flex-wrap justify-end gap-2">
                    {onOpenAreaSettings && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedMuni(null);
                          onOpenAreaSettings(area.code);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <Settings className="h-3.5 w-3.5" />
                        プロジェクト設定でToDo追加
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setSelectedMuni(null)}
                      className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                    >
                      閉じる
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
