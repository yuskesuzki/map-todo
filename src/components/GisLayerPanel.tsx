import { useMemo, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  Database,
  Download,
  Eye,
  EyeOff,
  FileUp,
  HardDrive,
  Layers,
  ListTodo,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  createGisLayer,
  deleteGisLayer,
  getGisLayerExportFgbUrl,
  updateGisLayer,
} from '../api/client.ts';
import { getAreaUnitLabel } from '../shared/areas.ts';
import { PRESET_COLORS } from '../shared/colors.ts';
import {
  buildTodoIndexByTitle,
  EXTERNAL_GIS_STORAGE_THRESHOLD,
  GIS_UNREGISTERED_COLOR,
  isTownBlockGisLayer,
  parseGeoJsonToFeatures,
  resolveGisFeatureTodoMatch,
} from '../shared/gis.ts';
import type { GisLayer, GisStorageType, ProjectDetail } from '../shared/types.ts';
import { GisTodoGeneratorDialog } from './GisTodoGeneratorDialog.tsx';

interface GisLayerPanelProps {
  isOpen: boolean;
  project: ProjectDetail;
  onClose: () => void;
  onProjectUpdated: (updated: ProjectDetail) => void;
}

export function GisLayerPanel({
  isOpen,
  project,
  onClose,
  onProjectUpdated,
}: GisLayerPanelProps) {
  const projectId = project.id;
  const layers = project.gisLayers;
  const unitLabel = getAreaUnitLabel(project.mapType);
  const [todoTargetLayer, setTodoTargetLayer] = useState<GisLayer | null>(null);
  const [layerName, setLayerName] = useState('');
  const [layerColor, setLayerColor] = useState('#ef4444');
  const [layerOpacity, setLayerOpacity] = useState(0.75);
  const [storageMode, setStorageMode] = useState<'auto' | GisStorageType>('auto');
  const [pendingRawText, setPendingRawText] = useState<string | null>(null);
  const [pendingFileName, setPendingFileName] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [busyLayerId, setBusyLayerId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const parsedPreview = useMemo(() => {
    if (!pendingRawText) return null;
    return parseGeoJsonToFeatures(pendingRawText);
  }, [pendingRawText]);

  const todoIndex = useMemo(
    () => buildTodoIndexByTitle(project.records),
    [project.records]
  );

  if (!isOpen) {
    return null;
  }

  const readFile = async (file: File) => {
    setError(null);
    try {
      const text = await file.text();
      const parsed = parseGeoJsonToFeatures(text);
      if (!parsed.ok) {
        setError(parsed.error);
        setPendingRawText(null);
        setPendingFileName(null);
        return;
      }
      setPendingRawText(text);
      setPendingFileName(file.name);
      if (!layerName.trim()) {
        setLayerName(file.name.replace(/\.(geo)?json$/i, '') || 'GISレイヤー');
      }
    } catch {
      setError('ファイルの読み込みに失敗しました');
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void readFile(file);
    }
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void readFile(file);
    }
  };

  const handleImport = async () => {
    if (!parsedPreview || !parsedPreview.ok) {
      setError('有効なGeoJSONファイルを選択してください');
      return;
    }
    const trimmedName = layerName.trim() || pendingFileName || 'GISレイヤー';
    setSubmitting(true);
    setError(null);
    try {
      const updated = await createGisLayer(projectId, {
        name: trimmedName,
        color: layerColor,
        opacity: layerOpacity,
        visible: true,
        showLabels: false,
        labelProperty: parsedPreview.detectedLabelProperty,
        ...(storageMode !== 'auto' ? { storageType: storageMode } : {}),
        features: parsedPreview.features,
      });
      onProjectUpdated(updated);
      setPendingRawText(null);
      setPendingFileName(null);
      setLayerName('');
      setStorageMode('auto');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'レイヤーの追加に失敗しました');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleVisible = async (layer: GisLayer) => {
    setBusyLayerId(layer.id);
    setError(null);
    try {
      const updated = await updateGisLayer(projectId, layer.id, {
        visible: !layer.visible,
      });
      onProjectUpdated(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'レイヤー更新に失敗しました');
    } finally {
      setBusyLayerId(null);
    }
  };

  const handleUpdateLayer = async (
    layerId: string,
    patch: Parameters<typeof updateGisLayer>[2]
  ) => {
    setBusyLayerId(layerId);
    setError(null);
    try {
      const updated = await updateGisLayer(projectId, layerId, patch);
      onProjectUpdated(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'レイヤー更新に失敗しました');
    } finally {
      setBusyLayerId(null);
    }
  };

  const handleDeleteLayer = async (layerId: string) => {
    setBusyLayerId(layerId);
    setError(null);
    try {
      const updated = await deleteGisLayer(projectId, layerId);
      onProjectUpdated(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'レイヤー削除に失敗しました');
    } finally {
      setBusyLayerId(null);
    }
  };

  const getLayerPropertyKeys = (layer: GisLayer): string[] => {
    const keys = new Set<string>();
    for (const f of layer.features) {
      for (const k of Object.keys(f.properties ?? {})) {
        keys.add(k);
      }
    }
    return Array.from(keys);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[1px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="gis-panel-title"
    >
      <div
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white">
              <Layers className="h-4 w-4" />
            </div>
            <div>
              <h2 id="gis-panel-title" className="text-base font-bold text-slate-900">
                GISレイヤー管理（GeoJSONオーバーレイ）
              </h2>
              <p className="text-xs text-slate-500">
                GeoJSON（WGS84 緯度経度）を取り込み、白地図および市区町村マップに重ねて表示します
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            aria-label="閉じる"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
              {error}
            </div>
          )}

          {/* Import GeoJSON */}
          <section className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <h3 className="text-xs font-bold text-slate-800">新規GeoJSONレイヤー取込</h3>

            <label
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingFile(true);
              }}
              onDragLeave={() => setIsDraggingFile(false)}
              onDrop={handleDrop}
              className={`flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed px-4 py-5 text-center transition-colors ${
                isDraggingFile
                  ? 'border-slate-900 bg-slate-900/5'
                  : 'border-slate-300 bg-white hover:border-slate-400'
              }`}
            >
              <FileUp className="h-6 w-6 text-slate-400" />
              <span className="text-xs font-semibold text-slate-700">
                {pendingFileName
                  ? `選択中: ${pendingFileName}`
                  : 'クリックしてファイルを選択、またはここにGeoJSONをドロップ'}
              </span>
              <span className="text-[11px] text-slate-400">
                対応形式: .geojson / .json（Point, LineString, Polygon, Multi*）
              </span>
              <input
                type="file"
                accept=".geojson,.json,application/geo+json,application/json"
                onChange={handleFileChange}
                className="sr-only"
              />
            </label>

            {parsedPreview && parsedPreview.ok && (
              <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-emerald-700">
                    地物 {parsedPreview.features.length} 件を読み込みました
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setPendingRawText(null);
                      setPendingFileName(null);
                    }}
                    className="text-slate-400 hover:text-slate-600"
                  >
                    取消
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="gis-layer-name"
                      className="mb-1 block text-[11px] font-semibold text-slate-600"
                    >
                      レイヤー名
                    </label>
                    <input
                      id="gis-layer-name"
                      type="text"
                      maxLength={100}
                      value={layerName}
                      onChange={(e) => setLayerName(e.target.value)}
                      placeholder="例：主要駅・路線・調査エリア"
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <span className="mb-1 block text-[11px] font-semibold text-slate-600">
                      表示色・透過度 ({Math.round(layerOpacity * 100)}%)
                    </span>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={layerColor}
                        onChange={(e) => setLayerColor(e.target.value)}
                        aria-label="レイヤー色"
                        className="h-7 w-8 cursor-pointer rounded border border-slate-200 bg-white p-0.5"
                      />
                      <div className="flex gap-1">
                        {PRESET_COLORS.slice(0, 5).map((preset) => (
                          <button
                            key={preset.value}
                            type="button"
                            onClick={() => setLayerColor(preset.value)}
                            aria-label={preset.label}
                            className={`h-5 w-5 rounded-full border ${
                              layerColor.toLowerCase() === preset.value.toLowerCase()
                                ? 'border-slate-900 ring-2 ring-slate-900/20'
                                : 'border-black/15'
                            }`}
                            style={{ backgroundColor: preset.value }}
                          />
                        ))}
                      </div>
                      <input
                        type="range"
                        min={0.1}
                        max={1}
                        step={0.05}
                        value={layerOpacity}
                        onChange={(e) => setLayerOpacity(Number(e.target.value))}
                        aria-label="レイヤー透過度"
                        className="min-w-[60px] flex-1 accent-slate-900"
                      />
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <label className="flex items-center gap-2 text-[11px] font-semibold text-slate-600">
                    <span>保存方式</span>
                    <select
                      value={storageMode}
                      onChange={(e) =>
                        setStorageMode(e.target.value as 'auto' | GisStorageType)
                      }
                      aria-label="保存方式"
                      className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-800 focus:border-slate-500 focus:outline-none"
                    >
                      <option value="auto">
                        自動（{EXTERNAL_GIS_STORAGE_THRESHOLD}件以上で FlatGeobuf 外部ファイル）
                      </option>
                      <option value="sqlite">SQLite テーブル（個別編集向き）</option>
                      <option value="flatgeobuf">FlatGeobuf 外部ファイル（大規模データ向き）</option>
                    </select>
                  </label>

                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleImport()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    <Layers className="h-3.5 w-3.5" />
                    {submitting ? '取り込み中...' : 'レイヤーを追加'}
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* Existing layers */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-slate-800">
                登録済みレイヤー ({layers.length})
              </h3>
            </div>

            {layers.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 px-4 py-8 text-center text-xs text-slate-400">
                まだGISレイヤーはありません。上のフォームからGeoJSONファイルを取り込んでください。
              </div>
            ) : (
              <div className="space-y-2">
                {layers.map((layer) => {
                  const busy = busyLayerId === layer.id;
                  const propKeys = getLayerPropertyKeys(layer);
                  const statusCounts = layer.todoSyncEnabled
                    ? layer.features.reduce(
                        (acc, feat) => {
                          const { status } = resolveGisFeatureTodoMatch(
                            feat,
                            layer,
                            todoIndex
                          );
                          acc[status] += 1;
                          return acc;
                        },
                        { completed: 0, incomplete: 0, unregistered: 0 }
                      )
                    : null;

                  return (
                    <div
                      key={layer.id}
                      className="rounded-xl border border-slate-200 bg-white p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleToggleVisible(layer)}
                            title={layer.visible ? '非表示にする' : '表示する'}
                            className={`rounded-lg border p-1.5 transition-colors ${
                              layer.visible
                                ? 'border-slate-300 bg-slate-900 text-white'
                                : 'border-slate-200 bg-white text-slate-400 hover:text-slate-600'
                            }`}
                          >
                            {layer.visible ? (
                              <Eye className="h-3.5 w-3.5" />
                            ) : (
                              <EyeOff className="h-3.5 w-3.5" />
                            )}
                          </button>

                          <input
                            type="color"
                            value={layer.color}
                            disabled={busy}
                            onChange={(e) =>
                              void handleUpdateLayer(layer.id, { color: e.target.value })
                            }
                            aria-label={`${layer.name}の色`}
                            className="h-6 w-7 cursor-pointer rounded border border-slate-200 bg-white p-0.5"
                          />

                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-bold text-slate-900">
                                {layer.name}
                              </span>
                              {isTownBlockGisLayer(layer) && (
                                <span className="inline-flex shrink-0 items-center rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700">
                                  街区地図用
                                </span>
                              )}
                              <span
                                className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                  layer.storageType === 'flatgeobuf'
                                    ? 'bg-indigo-50 text-indigo-700'
                                    : 'bg-slate-100 text-slate-600'
                                }`}
                              >
                                {layer.storageType === 'flatgeobuf' ? (
                                  <>
                                    <HardDrive className="h-2.5 w-2.5" />
                                    FlatGeobuf
                                  </>
                                ) : (
                                  <>
                                    <Database className="h-2.5 w-2.5" />
                                    SQLite
                                  </>
                                )}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-400">
                              地物 {layer.featureCount ?? layer.features.length} 件
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void handleUpdateLayer(layer.id, {
                                storageType:
                                  layer.storageType === 'flatgeobuf'
                                    ? 'sqlite'
                                    : 'flatgeobuf',
                              })
                            }
                            title={
                              layer.storageType === 'flatgeobuf'
                                ? 'SQLiteテーブルへ変換'
                                : 'FlatGeobuf外部ファイルへ変換'
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                          >
                            {layer.storageType === 'flatgeobuf'
                              ? 'SQLiteへ変換'
                              : 'FGBへ変換'}
                          </button>
                          <a
                            href={getGisLayerExportFgbUrl(projectId, layer.id)}
                            download={`${layer.id}.fgb`}
                            title="FlatGeobuf (.fgb) 形式でダウンロード"
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                          >
                            <Download className="h-3 w-3" />
                            .fgb
                          </a>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setTodoTargetLayer(layer)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                          >
                            <ListTodo className="h-3.5 w-3.5" />
                            {unitLabel}ToDoを作成
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDeleteLayer(layer.id)}
                            title="レイヤーを削除"
                            className="rounded-lg border border-rose-200 bg-white p-1.5 text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="mt-2.5 flex flex-wrap items-center gap-4 border-t border-slate-100 pt-2.5 text-[11px] text-slate-600">
                        <label className="flex items-center gap-2">
                          <span>透過度 {Math.round(layer.opacity * 100)}%</span>
                          <input
                            type="range"
                            min={0.1}
                            max={1}
                            step={0.05}
                            disabled={busy}
                            value={layer.opacity}
                            onChange={(e) =>
                              void handleUpdateLayer(layer.id, {
                                opacity: Number(e.target.value),
                              })
                            }
                            className="w-24 accent-slate-900"
                          />
                        </label>

                        <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-700">
                          <input
                            type="checkbox"
                            disabled={busy}
                            checked={layer.showLabels}
                            onChange={(e) =>
                              void handleUpdateLayer(layer.id, {
                                showLabels: e.target.checked,
                              })
                            }
                            className="h-3.5 w-3.5 rounded border-slate-300 accent-slate-900"
                          />
                          <Tag className="h-3 w-3" />
                          ラベル表示
                        </label>

                        {layer.showLabels && propKeys.length > 0 && (
                          <select
                            disabled={busy}
                            value={layer.labelProperty}
                            onChange={(e) =>
                              void handleUpdateLayer(layer.id, {
                                labelProperty: e.target.value,
                              })
                            }
                            aria-label="ラベル表示項目"
                            className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-700"
                          >
                            {propKeys.map((k) => (
                              <option key={k} value={k}>
                                {k}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>

                      <div className="mt-2 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-2 text-[11px] text-slate-600">
                        <div className="flex flex-wrap items-center gap-3">
                          <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-700">
                            <input
                              type="checkbox"
                              disabled={busy}
                              checked={layer.todoSyncEnabled}
                              onChange={(e) =>
                                void handleUpdateLayer(layer.id, {
                                  todoSyncEnabled: e.target.checked,
                                })
                              }
                              className="h-3.5 w-3.5 rounded border-slate-300 accent-slate-900"
                            />
                            ToDo状態連動
                          </label>

                          {layer.todoSyncEnabled && (
                            <>
                              <label className="inline-flex items-center gap-1.5">
                                <span>完了色</span>
                                <input
                                  type="color"
                                  value={layer.completedColor}
                                  disabled={busy}
                                  onChange={(e) =>
                                    void handleUpdateLayer(layer.id, {
                                      completedColor: e.target.value,
                                    })
                                  }
                                  aria-label={`${layer.name}の完了色`}
                                  className="h-5 w-6 cursor-pointer rounded border border-slate-200 bg-white p-0.5"
                                />
                              </label>

                              {propKeys.length > 0 && (
                                <label className="inline-flex items-center gap-1.5">
                                  <span>照合項目</span>
                                  <select
                                    disabled={busy}
                                    value={layer.todoMatchProperty || layer.labelProperty}
                                    onChange={(e) =>
                                      void handleUpdateLayer(layer.id, {
                                        todoMatchProperty: e.target.value,
                                      })
                                    }
                                    aria-label="ToDo照合項目"
                                    className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-700"
                                  >
                                    {propKeys.map((k) => (
                                      <option key={k} value={k}>
                                        {k}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              )}
                            </>
                          )}
                        </div>

                        {statusCounts && (
                          <div className="flex flex-wrap items-center gap-2.5 text-[10px] text-slate-600">
                            <span className="inline-flex items-center gap-1">
                              <span
                                className="h-2 w-2 rounded-full border border-black/15"
                                style={{ backgroundColor: layer.completedColor }}
                              />
                              完了 {statusCounts.completed}件
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <span
                                className="h-2 w-2 rounded-full border border-black/15"
                                style={{ backgroundColor: layer.color }}
                              />
                              未完了 {statusCounts.incomplete}件
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <span
                                className="h-2 w-2 rounded-full border border-black/15"
                                style={{ backgroundColor: GIS_UNREGISTERED_COLOR }}
                              />
                              未登録 {statusCounts.unregistered}件
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>

      <GisTodoGeneratorDialog
        layer={todoTargetLayer}
        project={project}
        onClose={() => setTodoTargetLayer(null)}
        onProjectUpdated={onProjectUpdated}
      />
    </div>
  );
}
