import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Layers,
  Loader2,
  MapPin,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  createGisLayer,
  deleteGisLayerFeature,
  saveAreaRecord,
  upsertGisLayerFeature,
} from '../api/client.ts';
import {
  formatGeocodedAddress,
  geocodeAddress,
  getGeocodeLevelLabel,
  type GeocodingResult,
} from '../api/geocoder.ts';
import {
  loadPrefectureMunicipalityMap,
  type MunicipalityProjection,
  type PrefectureMunicipalityMapData,
} from '../data/municipalities/loader.ts';
import { normalizeSubAreaPath } from '../shared/areas.ts';
import { PRESET_COLORS } from '../shared/colors.ts';
import { getLocalDateTimeInputValue } from '../shared/datetime.ts';
import {
  buildCountryGeoJsonGeometry,
  buildMunicipalityGeoJsonGeometry,
  buildPrefectureGeoJsonGeometry,
  buildTodoFeatureCheckSet,
  getContainedSyncFeaturesForTodo,
  getFeatureLabel,
} from '../shared/gis.ts';
import { PREFECTURES } from '../shared/prefectures.ts';
import { WORLD_COUNTRIES } from '../shared/worldCountries.ts';
import type {
  GisFeature,
  GisGeometry,
  GisLayer,
  ProjectDetail,
  TodoGeometrySource,
} from '../shared/types.ts';
import {
  OsmCoordinatePickerMap,
  type MapOverlayFeatureItem,
} from './OsmCoordinatePickerMap.tsx';

export interface TodoLocationTarget {
  todoId: string;
  todoTitle: string;
  areaCode: string;
  areaName: string;
}

interface TodoLocationDialogProps {
  project: ProjectDetail;
  target: TodoLocationTarget | null;
  onClose: () => void;
  onProjectUpdated: (updated: ProjectDetail) => void;
}

export function findTodoGisFeature(
  layers: readonly GisLayer[],
  todoId: string,
  todoTitle: string
): { layer: GisLayer; feature: GisFeature } | null {
  const expectedId = `todo-${todoId}`;
  const trimmedTitle = todoTitle.trim();

  for (const layer of layers) {
    for (const feature of layer.features) {
      if (
        feature.id === expectedId ||
        feature.properties?.todoId === todoId
      ) {
        return { layer, feature };
      }
    }
  }

  for (const layer of layers) {
    const matchKey =
      layer.todoMatchProperty.trim() || layer.labelProperty.trim() || 'name';
    for (const feature of layer.features) {
      if (!trimmedTitle) continue;
      const featureLabel = getFeatureLabel(feature, matchKey);
      const propName = String(feature.properties?.name ?? '').trim();
      if (featureLabel === trimmedTitle || propName === trimmedTitle) {
        return { layer, feature };
      }
    }
  }

  return null;
}

export function TodoLocationDialog({
  project,
  target,
  onClose,
  onProjectUpdated,
}: TodoLocationDialogProps) {
  const existingMatch = useMemo(() => {
    if (!target) return null;
    return findTodoGisFeature(project.gisLayers, target.todoId, target.todoTitle);
  }, [project.gisLayers, target]);

  const [address, setAddress] = useState('');
  const [geocoding, setGeocoding] = useState(false);
  const [geocodeError, setGeocodeError] = useState<string | null>(null);
  const [previewResult, setPreviewResult] = useState<GeocodingResult | null>(null);
  const [applySuggestedSubArea, setApplySuggestedSubArea] = useState(true);
  const [manualLat, setManualLat] = useState('');
  const [manualLng, setManualLng] = useState('');

  const [layerMode, setLayerMode] = useState<'existing' | 'new'>('existing');
  const [selectedLayerId, setSelectedLayerId] = useState('');
  const [newLayerName, setNewLayerName] = useState('ToDo位置情報');
  const [newLayerColor, setNewLayerColor] = useState('#ef4444');
  const [locationTab, setLocationTab] = useState<'point' | 'area' | 'gis_feature'>('point');
  const [alsoSaveToGisLayer, setAlsoSaveToGisLayer] = useState(false);
  const [pickLayerId, setPickLayerId] = useState('');
  const [pickFeatureId, setPickFeatureId] = useState('');

  const [selectedAreaCode, setSelectedAreaCode] = useState('');
  const [selectedMuniCode, setSelectedMuniCode] = useState('');
  const [areaMuniMap, setAreaMuniMap] =
    useState<PrefectureMunicipalityMapData | null>(null);
  const [areaMuniLoading, setAreaMuniLoading] = useState(false);
  const [applyMuniSubArea, setApplyMuniSubArea] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [showGeometryPreview, setShowGeometryPreview] = useState(true);

  const currentTodo = useMemo(() => {
    if (!target) return undefined;
    return project.records[target.areaCode]?.todos.find(
      (t) => t.id === target.todoId
    );
  }, [project.records, target]);

  const containedOverlayFeatures = useMemo<MapOverlayFeatureItem[]>(() => {
    if (!currentTodo?.geometry) return [];
    const checkSet = buildTodoFeatureCheckSet(project.todoFeatureChecks);
    const doneColor = project.kanbanColumns.find((c) => c.isDone)?.color;
    const contained = getContainedSyncFeaturesForTodo(
      currentTodo,
      project.gisLayers,
      checkSet
    );
    return contained.map((item) => ({
      feature: item.feature,
      completed: item.completed,
      color:
        item.completed || currentTodo.completed
          ? doneColor || item.layer.completedColor
          : item.layer.color,
    }));
  }, [
    currentTodo,
    project.gisLayers,
    project.todoFeatureChecks,
    project.kanbanColumns,
  ]);

  useEffect(() => {
    if (!target) {
      return;
    }

    const match = findTodoGisFeature(
      project.gisLayers,
      target.todoId,
      target.todoTitle
    );

    const existingAddr =
      typeof match?.feature.properties?.address === 'string'
        ? match.feature.properties.address
        : '';
    setAddress(existingAddr);
    setGeocodeError(null);
    setSaveError(null);
    setPreviewResult(null);
    setLocationTab('point');
    setAlsoSaveToGisLayer(Boolean(match));
    setSelectedAreaCode(target.areaCode);
    setSelectedMuniCode('');
    setApplyMuniSubArea(!currentTodo?.subAreaPath);

    if (
      currentTodo?.geometry?.type === 'Point' &&
      Array.isArray(currentTodo.geometry.coordinates)
    ) {
      const [lng, lat] = currentTodo.geometry.coordinates as [number, number];
      setManualLng(String(lng));
      setManualLat(String(lat));
    } else if (
      match?.feature.geometry.type === 'Point' &&
      Array.isArray(match.feature.geometry.coordinates)
    ) {
      const [lng, lat] = match.feature.geometry.coordinates as [number, number];
      setManualLng(String(lng));
      setManualLat(String(lat));
    } else {
      setManualLat('');
      setManualLng('');
    }

    if (project.gisLayers.length > 0) {
      setLayerMode('existing');
      setSelectedLayerId(match?.layer.id ?? project.gisLayers[0].id);
      setPickLayerId(project.gisLayers[0].id);
      setPickFeatureId(project.gisLayers[0].features[0]?.id ?? '');
    } else {
      setLayerMode('new');
      setSelectedLayerId('');
      setPickLayerId('');
      setPickFeatureId('');
    }
    setNewLayerName('ToDo位置情報');
    setNewLayerColor(PRESET_COLORS[0]?.value ?? '#ef4444');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.todoId]);

  useEffect(() => {
    if (!target) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting && !geocoding) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [target, submitting, geocoding, onClose]);

  useEffect(() => {
    if (!target || project.mapType !== 'japan' || !selectedAreaCode) {
      setAreaMuniMap(null);
      return;
    }
    let cancelled = false;
    setAreaMuniLoading(true);
    loadPrefectureMunicipalityMap(selectedAreaCode)
      .then((data) => {
        if (!cancelled) {
          setAreaMuniMap(data);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAreaMuniMap(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setAreaMuniLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [target, project.mapType, selectedAreaCode]);

  const areaMunicipalityOptions = useMemo(() => {
    if (project.mapType !== 'japan' || !areaMuniMap) return [];
    const seen = new Set<string>();
    const list: Array<{
      code: string;
      name: string;
      paths: string[];
      projection: MunicipalityProjection;
    }> = [];
    const pushMuni = (
      m: { code: string; name: string; paths: string[] },
      proj?: MunicipalityProjection
    ) => {
      if (!proj || seen.has(m.code)) return;
      seen.add(m.code);
      list.push({ code: m.code, name: m.name, paths: m.paths, projection: proj });
    };
    if (areaMuniMap.views && areaMuniMap.views.length > 0) {
      for (const view of areaMuniMap.views) {
        if (view.id === 'all') continue;
        const proj = view.projection ?? areaMuniMap.projection;
        for (const m of view.municipalities) {
          pushMuni(m, proj);
        }
      }
    } else if (areaMuniMap.projection) {
      for (const m of areaMuniMap.municipalities) {
        pushMuni(m, areaMuniMap.projection);
      }
    }
    return list;
  }, [project.mapType, areaMuniMap]);

  useEffect(() => {
    if (
      project.mapType !== 'japan' ||
      !currentTodo?.subAreaPath ||
      areaMunicipalityOptions.length === 0 ||
      selectedMuniCode
    ) {
      return;
    }
    const firstSeg = currentTodo.subAreaPath.split('/')[0]?.trim();
    if (!firstSeg) return;
    const matched = areaMunicipalityOptions.find((m) => m.name === firstSeg);
    if (matched) {
      setSelectedMuniCode(matched.code);
    }
  }, [
    project.mapType,
    currentTodo?.subAreaPath,
    areaMunicipalityOptions,
    selectedMuniCode,
  ]);

  const selectedAreaMunicipality = useMemo(
    () => areaMunicipalityOptions.find((m) => m.code === selectedMuniCode) ?? null,
    [areaMunicipalityOptions, selectedMuniCode]
  );

  const areaPreviewGeometry = useMemo<GisGeometry | null>(() => {
    if (!selectedAreaCode) return null;
    if (project.mapType === 'world') {
      return buildCountryGeoJsonGeometry(selectedAreaCode);
    }
    if (selectedAreaMunicipality) {
      return buildMunicipalityGeoJsonGeometry(
        selectedAreaMunicipality.paths,
        selectedAreaMunicipality.projection
      );
    }
    return buildPrefectureGeoJsonGeometry(selectedAreaCode);
  }, [project.mapType, selectedAreaCode, selectedAreaMunicipality]);

  const areaPreviewSource: TodoGeometrySource =
    project.mapType === 'world'
      ? 'country'
      : selectedAreaMunicipality
      ? 'municipality'
      : 'prefecture';

  const suggestedSubAreaPath = useMemo(() => {
    if (!previewResult || !target) return '';
    return normalizeSubAreaPath(
      [previewResult.city, previewResult.town].filter(Boolean).join('/'),
      target.areaName
    );
  }, [previewResult, target]);

  if (!target) {
    return null;
  }

  const handleGeocode = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    setGeocodeError(null);
    setSaveError(null);

    const trimmed = address.trim();
    if (!trimmed) {
      setGeocodeError('住所を入力してください');
      return;
    }

    setGeocoding(true);
    try {
      const res = await geocodeAddress(trimmed);
      setPreviewResult(res);
      setApplySuggestedSubArea(!currentTodo?.subAreaPath);
      setManualLat(String(res.lat));
      setManualLng(String(res.lng));
    } catch (err) {
      setGeocodeError(
        err instanceof Error ? err.message : '住所から位置情報を取得できませんでした'
      );
    } finally {
      setGeocoding(false);
    }
  };

  const parsedLat = Number(manualLat);
  const parsedLng = Number(manualLng);
  const hasValidCoords =
    manualLat.trim() !== '' &&
    manualLng.trim() !== '' &&
    Number.isFinite(parsedLat) &&
    Number.isFinite(parsedLng) &&
    parsedLat >= -90 &&
    parsedLat <= 90 &&
    parsedLng >= -180 &&
    parsedLng <= 180;

  const saveTodoGeometryDirect = async (
    baseProject: ProjectDetail,
    geometry: GisGeometry | null,
    geometrySource: TodoGeometrySource | null,
    nextSubAreaPath?: string
  ): Promise<ProjectDetail> => {
    const targetRecord = baseProject.records[target.areaCode];
    if (!targetRecord) return baseProject;
    return saveAreaRecord(baseProject.id, target.areaCode, {
      updatedAt: targetRecord.updatedAt || getLocalDateTimeInputValue(),
      memo: targetRecord.memo ?? '',
      color: targetRecord.color ?? null,
      isTarget: targetRecord.isTarget ?? false,
      targetDate: targetRecord.targetDate ?? null,
      manualCompleted: targetRecord.manualCompleted ?? false,
      updatedBy: targetRecord.updatedBy ?? null,
      todos: targetRecord.todos.map((t) => ({
        id: t.id,
        title: t.title,
        completed: t.completed,
        memo: t.memo,
        subAreaPath:
          t.id === target.todoId && nextSubAreaPath
            ? nextSubAreaPath
            : t.subAreaPath ?? '',
        targetDate: t.targetDate ?? null,
        completedBy: t.completed ? t.completedBy ?? null : null,
        kanbanColumnId: t.kanbanColumnId,
        kanbanOrder: t.kanbanOrder,
        ...(t.id === target.todoId
          ? { geometry, geometrySource }
          : t.geometry !== undefined
          ? { geometry: t.geometry, geometrySource: t.geometrySource ?? null }
          : {}),
      })),
    });
  };

  const selectablePickLayers = project.gisLayers.filter((l) => l.features.length > 0);
  const activePickLayer =
    selectablePickLayers.find((l) => l.id === pickLayerId) ??
    selectablePickLayers[0] ??
    null;
  const resolvedPickFeatureId =
    activePickLayer?.features.some((f) => f.id === pickFeatureId)
      ? pickFeatureId
      : activePickLayer?.features[0]?.id ?? '';
  const selectedPickFeature = activePickLayer?.features.find(
    (f) => f.id === resolvedPickFeatureId
  );

  const handleSave = async () => {
    setSaveError(null);

    if (locationTab === 'area') {
      if (!areaPreviewGeometry) {
        setSaveError('関連づけるエリアを選択してください');
        return;
      }
      setSubmitting(true);
      try {
        const nextSubArea =
          project.mapType === 'japan' &&
          selectedAreaMunicipality &&
          applyMuniSubArea
            ? selectedAreaMunicipality.name
            : undefined;
        const updated = await saveTodoGeometryDirect(
          project,
          areaPreviewGeometry,
          areaPreviewSource,
          nextSubArea
        );
        onProjectUpdated(updated);
        onClose();
      } catch (err) {
        setSaveError(
          err instanceof Error ? err.message : 'エリアジオメトリの保存に失敗しました'
        );
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (locationTab === 'gis_feature') {
      const pickedFeat = activePickLayer?.features.find(
        (f) => f.id === resolvedPickFeatureId
      );
      if (!pickedFeat) {
        setSaveError('取り込むGIS地物を選択してください');
        return;
      }
      setSubmitting(true);
      try {
        const updated = await saveTodoGeometryDirect(
          project,
          pickedFeat.geometry,
          'gis_feature'
        );
        onProjectUpdated(updated);
        onClose();
      } catch (err) {
        setSaveError(
          err instanceof Error ? err.message : 'ジオメトリの保存に失敗しました'
        );
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!hasValidCoords) {
      setSaveError('住所を検索して有効な緯度・経度を取得してください');
      return;
    }

    const formattedAddr = previewResult ? formatGeocodedAddress(previewResult) : '';
    const featureId =
      existingMatch &&
      layerMode === 'existing' &&
      existingMatch.layer.id === selectedLayerId
        ? existingMatch.feature.id
        : `todo-${target.todoId}`;

    const feature: GisFeature = {
      id: featureId,
      geometry: {
        type: 'Point',
        coordinates: [parsedLng, parsedLat],
      },
      properties: {
        ...(existingMatch?.feature.properties ?? {}),
        name: target.todoTitle,
        address: address.trim() || formattedAddr,
        ...(formattedAddr ? { geocodedAddress: formattedAddr } : {}),
        areaCode: target.areaCode,
        areaName: target.areaName,
        todoId: target.todoId,
      },
    };

    setSubmitting(true);
    try {
      let updated: ProjectDetail = project;
      if (alsoSaveToGisLayer) {
        if (layerMode === 'new') {
          const trimmedName = newLayerName.trim();
          if (!trimmedName) {
            setSaveError('新しいレイヤー名を入力してください');
            setSubmitting(false);
            return;
          }
          updated = await createGisLayer(project.id, {
            name: trimmedName,
            color: newLayerColor,
            opacity: 0.85,
            visible: true,
            showLabels: true,
            labelProperty: 'name',
            todoSyncEnabled: true,
            todoMatchProperty: 'name',
            features: [feature],
          });
        } else {
          if (!selectedLayerId) {
            setSaveError('追加先のGISレイヤーを選択してください');
            setSubmitting(false);
            return;
          }
          updated = await upsertGisLayerFeature(
            project.id,
            selectedLayerId,
            feature
          );
        }
      }

      updated = await saveTodoGeometryDirect(
        updated,
        { type: 'Point', coordinates: [parsedLng, parsedLat] },
        'point',
        applySuggestedSubArea && suggestedSubAreaPath ? suggestedSubAreaPath : undefined
      );

      onProjectUpdated(updated);
      onClose();
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : '位置情報の保存に失敗しました'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleClearDirectGeometry = async () => {
    setSubmitting(true);
    setSaveError(null);
    try {
      const updated = await saveTodoGeometryDirect(project, null, null);
      onProjectUpdated(updated);
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : 'ジオメトリの解除に失敗しました'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteLocation = async () => {
    if (!existingMatch) return;
    setSubmitting(true);
    setSaveError(null);
    try {
      const updated = await deleteGisLayerFeature(
        project.id,
        existingMatch.layer.id,
        existingMatch.feature.id
      );
      onProjectUpdated(updated);
      onClose();
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : '位置情報の削除に失敗しました'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
      onClick={() => {
        if (!submitting && !geocoding) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="todo-location-dialog-title"
    >
      <div
        className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-50 text-rose-600">
              <MapPin className="h-4 w-4" />
            </span>
            <div>
              <h2
                id="todo-location-dialog-title"
                className="text-base font-bold text-slate-900"
              >
                GISレイヤーに位置情報を追加
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                <span className="font-semibold text-slate-700">
                  {target.areaName}
                </span>{' '}
                / {target.todoTitle}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={submitting || geocoding}
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-6">
          {currentTodo?.geometry && (
            <div className="space-y-2 rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 text-xs text-indigo-900">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <MapPin className="h-4 w-4 shrink-0 text-indigo-600" />
                  <span>
                    ToDoジオメトリ設定済み（<strong>{currentTodo.geometry.type}</strong>
                    {currentTodo.geometrySource ? ` / ${currentTodo.geometrySource}` : ''}）
                    {containedOverlayFeatures.length > 0 && (
                      <span className="ml-1.5 rounded-full bg-indigo-100 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-800">
                        内包地物 {containedOverlayFeatures.length}件
                      </span>
                    )}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {currentTodo.geometry.type !== 'Point' && (
                    <button
                      type="button"
                      onClick={() => setShowGeometryPreview((prev) => !prev)}
                      className="rounded-md border border-indigo-200 bg-white px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100/60"
                    >
                      {showGeometryPreview ? '地図を隠す' : '地図で確認'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleClearDirectGeometry()}
                    disabled={submitting}
                    className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-white px-2 py-1 text-[11px] font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                  >
                    <Trash2 className="h-3 w-3" />
                    解除
                  </button>
                </div>
              </div>
              {currentTodo.geometry.type !== 'Point' && showGeometryPreview && (
                <OsmCoordinatePickerMap
                  overlayGeometry={currentTodo.geometry}
                  overlayFeatures={containedOverlayFeatures}
                  readOnly
                  heightClassName="h-56"
                />
              )}
            </div>
          )}

          {existingMatch && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-emerald-800">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                <span>
                  GISレイヤー「<strong>{existingMatch.layer.name}</strong>」にピン登録済み
                </span>
              </div>
              <button
                type="button"
                onClick={handleDeleteLocation}
                disabled={submitting}
                className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-white px-2 py-1 text-[11px] font-semibold text-red-600 hover:bg-red-50"
              >
                <Trash2 className="h-3 w-3" />
                削除
              </button>
            </div>
          )}

          <div className="flex gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-1">
            <button
              type="button"
              onClick={() => setLocationTab('point')}
              className={`flex-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                locationTab === 'point'
                  ? 'bg-slate-900 text-white shadow-2xs'
                  : 'text-slate-600 hover:bg-white'
              }`}
            >
              住所・地図からPoint
            </button>
            <button
              type="button"
              onClick={() => setLocationTab('area')}
              className={`flex-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                locationTab === 'area'
                  ? 'bg-slate-900 text-white shadow-2xs'
                  : 'text-slate-600 hover:bg-white'
              }`}
            >
              エリアから設定
            </button>
            <button
              type="button"
              onClick={() => setLocationTab('gis_feature')}
              disabled={selectablePickLayers.length === 0}
              className={`flex-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors disabled:opacity-40 ${
                locationTab === 'gis_feature'
                  ? 'bg-slate-900 text-white shadow-2xs'
                  : 'text-slate-600 hover:bg-white'
              }`}
            >
              GIS地物から設定
            </button>
          </div>

          {locationTab === 'area' ? (
            <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
              <div className="text-xs font-bold text-slate-700">
                都道府県・市区町村（または国）のポリゴンをToDoに関連づける
              </div>
              {project.mapType === 'japan' ? (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-slate-500">
                        都道府県
                      </label>
                      <select
                        value={selectedAreaCode}
                        onChange={(e) => {
                          setSelectedAreaCode(e.target.value);
                          setSelectedMuniCode('');
                        }}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                      >
                        {PREFECTURES.map((pref) => (
                          <option key={pref.code} value={pref.code}>
                            {pref.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-slate-500">
                        市区町村
                      </label>
                      <select
                        value={selectedMuniCode}
                        onChange={(e) => setSelectedMuniCode(e.target.value)}
                        disabled={areaMuniLoading}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 disabled:opacity-50"
                      >
                        <option value="">
                          {areaMuniLoading ? '読み込み中...' : '都道府県全体'}
                        </option>
                        {areaMunicipalityOptions.map((m) => (
                          <option key={m.code} value={m.code}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  {selectedAreaMunicipality && (
                    <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50/60 px-3 py-2 text-xs text-indigo-900">
                      <input
                        type="checkbox"
                        checked={applyMuniSubArea}
                        onChange={(e) => setApplyMuniSubArea(e.target.checked)}
                        className="h-3.5 w-3.5 shrink-0 rounded border-indigo-300 accent-indigo-600"
                      />
                      <span>
                        サブエリアに「<strong>{selectedAreaMunicipality.name}</strong>」を反映する
                      </span>
                    </label>
                  )}
                </div>
              ) : (
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-500">
                    国・地域
                  </label>
                  <select
                    value={selectedAreaCode}
                    onChange={(e) => setSelectedAreaCode(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                  >
                    {WORLD_COUNTRIES.map((country) => (
                      <option key={country.code} value={country.code}>
                        {country.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {areaPreviewGeometry && (
                <OsmCoordinatePickerMap
                  overlayGeometry={areaPreviewGeometry}
                  readOnly
                  heightClassName="h-56"
                />
              )}
            </div>
          ) : locationTab === 'gis_feature' ? (
            <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
              <div className="text-xs font-bold text-slate-700">
                既存GISレイヤーの地物（Polygon / Point など）をToDoへ取り込む
              </div>
              <div className="space-y-2">
                <select
                  value={activePickLayer?.id ?? ''}
                  onChange={(e) => {
                    setPickLayerId(e.target.value);
                    setPickFeatureId('');
                  }}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800"
                >
                  {selectablePickLayers.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}（{l.features.length}件）
                    </option>
                  ))}
                </select>
                <select
                  value={resolvedPickFeatureId}
                  onChange={(e) => setPickFeatureId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800"
                >
                  {activePickLayer?.features.map((f) => {
                    const label =
                      getFeatureLabel(f, activePickLayer.labelProperty) ||
                      getFeatureLabel(f, activePickLayer.todoMatchProperty) ||
                      String(f.properties?.name ?? '').trim() ||
                      f.id;
                    return (
                      <option key={f.id} value={f.id}>
                        {label} ({f.geometry.type})
                      </option>
                    );
                  })}
                </select>
              </div>
              {selectedPickFeature && (
                <OsmCoordinatePickerMap
                  overlayGeometry={selectedPickFeature.geometry}
                  readOnly
                  heightClassName="h-56"
                />
              )}
            </div>
          ) : (
            <>
          {/* 住所検索フォーム */}
          <form onSubmit={handleGeocode} className="space-y-2">
            <div className="flex items-center justify-between">
              <label
                htmlFor="todo-address-input"
                className="text-xs font-bold text-slate-700"
              >
                住所から位置情報を検索（Geolonia 正ジオコーダー）
              </label>
              <button
                type="button"
                onClick={() =>
                  setAddress(
                    project.mapType === 'japan'
                      ? `${target.areaName} ${target.todoTitle}`
                      : target.todoTitle
                  )
                }
                className="text-[11px] font-medium text-blue-600 hover:underline"
              >
                エリア名＋ToDo名を入力
              </button>
            </div>

            <div className="flex gap-2">
              <input
                id="todo-address-input"
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="例: 東京都港区芝公園4-2-8"
                className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none"
                autoFocus
              />
              <button
                type="submit"
                disabled={geocoding || !address.trim()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-50"
              >
                {geocoding ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                {geocoding ? '検索中...' : '座標を取得'}
              </button>
            </div>

            {project.mapType === 'world' && (
              <p className="text-[11px] text-amber-700">
                ※ Geolonia正ジオコーダーは日本の住所向けです。海外の場合は下の緯度・経度を直接入力できます。
              </p>
            )}

            {geocodeError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                {geocodeError}
              </div>
            )}
          </form>

          {/* 取得結果プレビュー & 座標 */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-700">
                取得結果・座標プレビュー
              </span>
              {previewResult && (
                <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-semibold text-blue-800">
                  {getGeocodeLevelLabel(previewResult.level)}
                </span>
              )}
            </div>

            {previewResult && (
              <div className="space-y-2">
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
                  <span className="text-slate-400">解析住所: </span>
                  <span className="font-semibold">
                    {formatGeocodedAddress(previewResult) || '（解析結果なし）'}
                  </span>
                </div>
                {suggestedSubAreaPath && (
                  <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-indigo-200 bg-indigo-50/60 px-3 py-2 text-xs text-indigo-900">
                    <input
                      type="checkbox"
                      checked={applySuggestedSubArea}
                      onChange={(e) => setApplySuggestedSubArea(e.target.checked)}
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded border-indigo-300 accent-indigo-600"
                    />
                    <span>
                      サブエリア（<strong>{target.areaName} / {suggestedSubAreaPath.split('/').join(' / ')}</strong>）を ToDo に反映する
                      {currentTodo?.subAreaPath && (
                        <span className="block text-[11px] text-indigo-700">
                          ※ 現在の設定「{currentTodo.subAreaPath}」を上書きします
                        </span>
                      )}
                    </span>
                  </label>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-500">
                  緯度 (Latitude)
                </label>
                <input
                  type="text"
                  value={manualLat}
                  onChange={(e) => setManualLat(e.target.value)}
                  placeholder="35.65858"
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-mono text-slate-800 focus:border-slate-400 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-500">
                  経度 (Longitude)
                </label>
                <input
                  type="text"
                  value={manualLng}
                  onChange={(e) => setManualLng(e.target.value)}
                  placeholder="139.74543"
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-mono text-slate-800 focus:border-slate-400 focus:outline-none"
                />
              </div>
            </div>

            {(() => {
              const parsedLat = Number(manualLat);
              const parsedLng = Number(manualLng);
              const hasValidCoords =
                manualLat.trim() !== '' &&
                manualLng.trim() !== '' &&
                Number.isFinite(parsedLat) &&
                Number.isFinite(parsedLng) &&
                parsedLat >= -90 &&
                parsedLat <= 90 &&
                parsedLng >= -180 &&
                parsedLng <= 180;
              if (!hasValidCoords) return null;
              return (
                <OsmCoordinatePickerMap
                  lat={parsedLat}
                  lng={parsedLng}
                  overlayGeometry={currentTodo?.geometry}
                  overlayFeatures={containedOverlayFeatures}
                  onChange={(nextLat, nextLng) => {
                    setManualLat(nextLat.toFixed(6));
                    setManualLng(nextLng.toFixed(6));
                  }}
                />
              );
            })()}
          </div>

          {/* 追加先GISレイヤー */}
          <div className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3.5">
            <label className="flex cursor-pointer items-center gap-2 text-xs font-bold text-slate-700">
              <input
                type="checkbox"
                checked={alsoSaveToGisLayer}
                onChange={(e) => setAlsoSaveToGisLayer(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 accent-slate-900"
              />
              <Layers className="h-3.5 w-3.5 text-slate-500" />
              GISレイヤーにもピンとして保存する
            </label>

            {alsoSaveToGisLayer && (
              <>

            <div className="flex gap-2">
              {project.gisLayers.length > 0 && (
                <button
                  type="button"
                  onClick={() => setLayerMode('existing')}
                  className={`flex-1 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                    layerMode === 'existing'
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  既存レイヤーに追加
                </button>
              )}
              <button
                type="button"
                onClick={() => setLayerMode('new')}
                className={`inline-flex flex-1 items-center justify-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                  layerMode === 'new'
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <Plus className="h-3.5 w-3.5" />
                新規レイヤーを作成
              </button>
            </div>

            {layerMode === 'existing' && project.gisLayers.length > 0 ? (
              <select
                value={selectedLayerId}
                onChange={(e) => setSelectedLayerId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 focus:border-slate-500 focus:outline-none"
              >
                {project.gisLayers.map((layer) => (
                  <option key={layer.id} value={layer.id}>
                    {layer.name}（{layer.features.length}件）
                  </option>
                ))}
              </select>
            ) : (
              <div className="space-y-2.5 pt-1">
                <input
                  type="text"
                  value={newLayerName}
                  onChange={(e) => setNewLayerName(e.target.value)}
                  placeholder="レイヤー名（例: ToDo位置情報）"
                  maxLength={100}
                  className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900 focus:border-slate-500 focus:outline-none"
                />
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-slate-500">色:</span>
                  {PRESET_COLORS.map((c) => (
                    <button
                      key={c.value}
                      type="button"
                      onClick={() => setNewLayerColor(c.value)}
                      title={c.label}
                      className={`h-5 w-5 rounded-full border-2 transition-transform ${
                        newLayerColor === c.value
                          ? 'scale-110 border-slate-900'
                          : 'border-transparent'
                      }`}
                      style={{ backgroundColor: c.value }}
                    />
                  ))}
                </div>
                <p className="text-[11px] text-slate-500">
                  ※ ToDo連動が自動で有効になり、ToDo完了時にピン色も連動します。
                </p>
              </div>
            )}
              </>
            )}
          </div>
            </>
          )}

          {saveError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-medium text-red-700">
              {saveError}
            </div>
          )}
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
            type="button"
            onClick={handleSave}
            disabled={
              submitting ||
              (locationTab === 'point'
                ? !hasValidCoords
                : locationTab === 'area'
                ? !areaPreviewGeometry
                : !resolvedPickFeatureId)
            }
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting
              ? '保存中...'
              : locationTab === 'area'
              ? 'このエリアを設定'
              : locationTab === 'gis_feature'
              ? 'この地物を設定'
              : '位置情報を保存'}
          </button>
        </div>
      </div>
    </div>
  );
}
