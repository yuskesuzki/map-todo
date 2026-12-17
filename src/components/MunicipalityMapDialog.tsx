import { memo, useEffect, useMemo, useState, type CSSProperties, type FormEvent } from 'react';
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
  createGisLayer,
  fetchLoaTownBlocks,
  upsertGisLayerFeature,
} from '../api/client.ts';
import {
  JAPAN_MAP_MAINLAND_PROJECTION,
  JAPAN_MAP_PREFECTURES,
  type PrefectureMapShape,
} from '../data/japanMapData.ts';
import {
  loadPrefectureMunicipalityMap,
  type MunicipalityPolygon,
  type PrefectureMunicipalityMapData,
} from '../data/municipalities/loader.ts';
import {
  doesTodoMatchMunicipality,
  doesTodoMatchTown,
  normalizeSubAreaPath,
} from '../shared/areas.ts';
import { blendHexWithWhite, getContrastingTextColor } from '../shared/colors.ts';
import { getLocalDateTimeInputValue } from '../shared/datetime.ts';
import {
  bboxesIntersect,
  buildMercatorProjectionForBBox,
  buildMunicipalityGeoJsonGeometry,
  buildTodoFeatureCheckSet,
  computeFeaturesBBox,
  computeGeometryBBox,
  computeMercatorToMercatorTransform,
  computeVisibleLabelPointForSvgPaths,
  computeZoomCappedScale,
  computeZoomedViewBox,
  doesTransformedSvgPathsIntersectBounds,
  filterOutTownBlockLayers,
  findTownBlockLayersForMunicipality,
  parseSvgViewBox,
  projectFeatureToSvg,
  projectMunicipalityPoint,
  resolveKanbanColorForMatchedTodos,
  shouldShowGisFeatureForKanbanFilter,
  type SvgAffineTransform,
} from '../shared/gis.ts';
import { PREFECTURE_BY_CODE } from '../shared/prefectures.ts';
import {
  DEFAULT_KANBAN_COLUMNS,
  resolveKanbanColumnId,
} from '../shared/kanban.ts';
import type {
  AreaInfo,
  AreaRecord,
  GisFeature,
  GisLayer,
  KanbanColumn,
  MasterUser,
  ProjectDetail,
  TodoFeatureCheck,
  TodoItem,
  UpsertAreaRecordInput,
  UserSnapshot,
} from '../shared/types.ts';
import {
  GisOverlayLayer,
  type GisFeatureSelection,
} from './GisOverlayLayer.tsx';
import { TodoContainedFeaturesChecklist } from './TodoContainedFeaturesChecklist.tsx';
import { TodoGeometryOverlayLayer } from './TodoGeometryOverlayLayer.tsx';
import { TodoSubTodosChecklist } from './TodoSubTodosChecklist.tsx';
import { UserBadge } from './UserBadge.tsx';
import { useMapViewport } from './useMapViewport.ts';

interface MunicipalityMapDialogProps {
  projectId?: string;
  area: AreaInfo | null;
  record?: AreaRecord;
  allRecords?: Record<string, AreaRecord>;
  accentColor: string;
  gisLayers?: GisLayer[];
  kanbanColumns?: readonly KanbanColumn[];
  todoFeatureChecks?: readonly TodoFeatureCheck[];
  showTodoGeometries?: boolean;
  selectedKanbanColumnIds?: ReadonlySet<string>;
  selectedGisFeatureKey?: string | null;
  onSelectGisFeature?: (selection: GisFeatureSelection) => void;
  onOpenGisPanel?: () => void;
  onProjectUpdated?: (updated: ProjectDetail) => void;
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
  projectId,
  area,
  record,
  allRecords,
  accentColor,
  gisLayers = [],
  kanbanColumns,
  todoFeatureChecks,
  showTodoGeometries = true,
  selectedKanbanColumnIds,
  selectedGisFeatureKey,
  onSelectGisFeature,
  onOpenGisPanel,
  onProjectUpdated,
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

  // 町丁目（街区）マップ用 state
  const [townViewMuni, setTownViewMuni] = useState<MunicipalityPolygon | null>(null);
  const [townActiveLayerId, setTownActiveLayerId] = useState<string | null>(null);
  const [townFeatures, setTownFeatures] = useState<GisFeature[]>([]);
  const [townLoading, setTownLoading] = useState(false);
  const [townError, setTownError] = useState<string | null>(null);
  const [hoveredTownFeature, setHoveredTownFeature] = useState<GisFeature | null>(null);
  const [showTownLabels, setShowTownLabels] = useState(true);
  const [selectedTownFeature, setSelectedTownFeature] = useState<GisFeature | null>(null);
  const [townTodoColumnId, setTownTodoColumnId] = useState<string>('');
  const [townTodoMemo, setTownTodoMemo] = useState<string>('');
  const [townActionBusy, setTownActionBusy] = useState(false);
  const [townNotice, setTownNotice] = useState<string | null>(null);
  const [activeViewId, setActiveViewId] = useState<'mainland' | 'islands' | 'all'>('mainland');

  const [selectedMuni, setSelectedMuni] = useState<MunicipalityPolygon | null>(null);
  const [editCompleted, setEditCompleted] = useState(false);
  const [editComment, setEditComment] = useState('');
  const [showAddMuniTodo, setShowAddMuniTodo] = useState(false);
  const [newMuniTodoTitle, setNewMuniTodoTitle] = useState('');
  const [newMuniTodoMemo, setNewMuniTodoMemo] = useState('');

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
  } = useMapViewport({
    minZoom: 1,
    maxZoom: 24,
    zoomStep: 0.7,
    wheelStep: 0.35,
    viewBoxWidth: 800,
    viewBoxHeight: 600,
  });

  const townViewport = useMapViewport({
    minZoom: 1,
    maxZoom: 24,
    zoomStep: 0.7,
    wheelStep: 0.35,
    viewBoxWidth: 800,
    viewBoxHeight: 560,
  });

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
    setTownViewMuni(null);
    setTownActiveLayerId(null);
    setTownFeatures([]);
    setSelectedTownFeature(null);
    setHoveredTownFeature(null);
    handleResetView();
    townViewport.handleResetView();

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
      if (event.key !== 'Escape' || isSubmitting || townActionBusy) {
        return;
      }
      if (selectedTownFeature) {
        setSelectedTownFeature(null);
      } else if (selectedMuni) {
        setSelectedMuni(null);
      } else if (townViewMuni) {
        setTownViewMuni(null);
        setTownActiveLayerId(null);
        setTownFeatures([]);
        setHoveredTownFeature(null);
      } else {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [area, isSubmitting, townActionBusy, selectedTownFeature, selectedMuni, townViewMuni, onClose]);

  const todos = useMemo(() => record?.todos ?? [], [record]);

  const todoByTitle = useMemo(() => {
    const map = new Map<string, TodoItem>();
    for (const todo of todos) {
      map.set(todo.title.trim(), todo);
    }
    return map;
  }, [todos]);

  const todoById = useMemo(() => {
    const map = new Map<string, TodoItem>();
    for (const todo of todos) {
      map.set(todo.id, todo);
    }
    return map;
  }, [todos]);

  const effectiveColumns = useMemo(
    () =>
      kanbanColumns && kanbanColumns.length > 0
        ? kanbanColumns
        : DEFAULT_KANBAN_COLUMNS,
    [kanbanColumns]
  );

  const completedCheckKeys = useMemo(
    () => buildTodoFeatureCheckSet(todoFeatureChecks),
    [todoFeatureChecks]
  );

  const nonTownGisLayers = useMemo(
    () => filterOutTownBlockLayers(gisLayers),
    [gisLayers]
  );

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

  const townLayersByMuniName = useMemo(() => {
    const map = new Map<string, GisLayer[]>();
    if (!area || !activeView) return map;
    for (const muni of activeView.municipalities) {
      const matched = findTownBlockLayersForMunicipality(
        gisLayers,
        area.name,
        muni.name
      );
      if (matched.length > 0) {
        map.set(muni.name, matched);
      }
    }
    return map;
  }, [area, activeView, gisLayers]);

  const todosByMuniName = useMemo(() => {
    const map = new Map<string, TodoItem[]>();
    if (!activeView) return map;
    for (const muni of activeView.municipalities) {
      const matched = todos.filter((t) => doesTodoMatchMunicipality(t, muni.name));
      if (matched.length > 0) {
        map.set(muni.name, matched);
      }
    }
    return map;
  }, [activeView, todos]);

  const surroundingPrefShapes = useMemo(() => {
    if (!area) return [];
    const codeNum = Number(area.code);
    // 沖縄県(47)は本土とは別投影 (JAPAN_MAP_OKINAWA_PROJECTION) で周囲に隣接陸地がないため除外
    if (!Number.isFinite(codeNum) || codeNum === 47) return [];
    return JAPAN_MAP_PREFECTURES.filter(
      (pref) => pref.code !== codeNum && pref.code !== 47
    );
  }, [area]);

  const prefBgTransform = useMemo(() => {
    if (!activeView?.projection || surroundingPrefShapes.length === 0) {
      return null;
    }
    return computeMercatorToMercatorTransform(
      JAPAN_MAP_MAINLAND_PROJECTION,
      activeView.projection
    );
  }, [activeView, surroundingPrefShapes]);

  const townProjection = useMemo(() => {
    const bbox = computeFeaturesBBox(townFeatures);
    if (!bbox) return null;
    const [minLng, minLat, maxLng, maxLat] = bbox;
    const padLng = Math.max(0.001, (maxLng - minLng) * 0.15);
    const padLat = Math.max(0.001, (maxLat - minLat) * 0.15);
    const paddedBBox: [number, number, number, number] = [
      minLng - padLng,
      minLat - padLat,
      maxLng + padLng,
      maxLat + padLat,
    ];
    const width = 800;
    const height = 560;
    const projection = buildMercatorProjectionForBBox(bbox, width, height, 56);
    const projector = (pt: [number, number]): [number, number] =>
      projectMunicipalityPoint(pt, projection);
    return {
      viewBox: `0 0 ${width} ${height}`,
      width,
      height,
      projection,
      projector,
      paddedBBox,
    };
  }, [townFeatures]);

  const townPrefBgTransform = useMemo(() => {
    if (!townProjection || surroundingPrefShapes.length === 0) {
      return null;
    }
    return computeMercatorToMercatorTransform(
      JAPAN_MAP_MAINLAND_PROJECTION,
      townProjection.projection
    );
  }, [townProjection, surroundingPrefShapes]);

  const townMuniBgTransform = useMemo(() => {
    if (!townProjection || !activeView?.projection) {
      return null;
    }
    return computeMercatorToMercatorTransform(
      activeView.projection,
      townProjection.projection
    );
  }, [townProjection, activeView]);

  const visibleSurroundingPrefShapes = useMemo(() => {
    if (!activeView || !prefBgTransform || surroundingPrefShapes.length === 0) {
      return [];
    }
    const bounds = parseSvgViewBox(activeView.viewBox);
    return surroundingPrefShapes.filter((pref) =>
      doesTransformedSvgPathsIntersectBounds(pref.paths, prefBgTransform, bounds, 220)
    );
  }, [activeView, prefBgTransform, surroundingPrefShapes]);

  const townVisibleSurroundingPrefShapes = useMemo(() => {
    if (
      !townProjection ||
      !townPrefBgTransform ||
      surroundingPrefShapes.length === 0
    ) {
      return [];
    }
    const bounds = {
      minX: 0,
      minY: 0,
      maxX: townProjection.width,
      maxY: townProjection.height,
    };
    return surroundingPrefShapes.filter((pref) =>
      doesTransformedSvgPathsIntersectBounds(
        pref.paths,
        townPrefBgTransform,
        bounds,
        260
      )
    );
  }, [townProjection, townPrefBgTransform, surroundingPrefShapes]);

  const townVisibleSurroundingMunis = useMemo(() => {
    if (
      !townProjection ||
      !townMuniBgTransform ||
      !activeView ||
      !townViewMuni
    ) {
      return [];
    }
    const bounds = {
      minX: 0,
      minY: 0,
      maxX: townProjection.width,
      maxY: townProjection.height,
    };
    return activeView.municipalities.filter(
      (m) =>
        m.code !== townViewMuni.code &&
        doesTransformedSvgPathsIntersectBounds(
          m.paths,
          townMuniBgTransform,
          bounds,
          260
        )
    );
  }, [townProjection, townMuniBgTransform, activeView, townViewMuni]);

  const townProjectedFeatures = useMemo(() => {
    if (!townProjection) return [];
    return townFeatures
      .map((feat) => ({
        feat,
        svgGeom: projectFeatureToSvg(feat, townProjection.projector),
      }))
      .filter(
        (item): item is { feat: GisFeature; svgGeom: NonNullable<ReturnType<typeof projectFeatureToSvg>> } =>
          item.svgGeom !== null
      );
  }, [townFeatures, townProjection]);

  const surroundingPrefLabels = useMemo(() => {
    if (
      !activeView ||
      !prefBgTransform ||
      visibleSurroundingPrefShapes.length === 0
    ) {
      return [];
    }
    const bounds = parseSvgViewBox(activeView.viewBox);
    const items: Array<{ code: number; name: string; x: number; y: number }> = [];
    for (const pref of visibleSurroundingPrefShapes) {
      const name = PREFECTURE_BY_CODE[pref.code]?.name;
      if (!name) continue;
      const placement = computeVisibleLabelPointForSvgPaths(
        pref.paths,
        prefBgTransform,
        bounds,
        { edgeMargin: 32, minVisibleArea: 1200 }
      );
      if (placement) {
        items.push({ code: pref.code, name, x: placement.x, y: placement.y });
      }
    }
    return items;
  }, [activeView, prefBgTransform, visibleSurroundingPrefShapes]);

  const townSurroundingPrefLabels = useMemo(() => {
    if (
      !townProjection ||
      !townPrefBgTransform ||
      townVisibleSurroundingPrefShapes.length === 0
    ) {
      return [];
    }
    const bounds = {
      minX: 0,
      minY: 0,
      maxX: townProjection.width,
      maxY: townProjection.height,
    };
    const items: Array<{ code: number; name: string; x: number; y: number }> = [];
    for (const pref of townVisibleSurroundingPrefShapes) {
      const name = PREFECTURE_BY_CODE[pref.code]?.name;
      if (!name) continue;
      const placement = computeVisibleLabelPointForSvgPaths(
        pref.paths,
        townPrefBgTransform,
        bounds,
        { edgeMargin: 32, minVisibleArea: 2000 }
      );
      if (placement) {
        items.push({ code: pref.code, name, x: placement.x, y: placement.y });
      }
    }
    return items;
  }, [townProjection, townPrefBgTransform, townVisibleSurroundingPrefShapes]);

  const townSurroundingMuniLabels = useMemo(() => {
    if (
      !townProjection ||
      !townMuniBgTransform ||
      townVisibleSurroundingMunis.length === 0
    ) {
      return [];
    }
    const bounds = {
      minX: 0,
      minY: 0,
      maxX: townProjection.width,
      maxY: townProjection.height,
    };
    const items: Array<{ code: string; name: string; x: number; y: number }> = [];
    for (const muni of townVisibleSurroundingMunis) {
      const preferredX =
        muni.labelX * townMuniBgTransform.scale +
        townMuniBgTransform.translateX;
      const preferredY =
        muni.labelY * townMuniBgTransform.scale +
        townMuniBgTransform.translateY;
      const placement = computeVisibleLabelPointForSvgPaths(
        muni.paths,
        townMuniBgTransform,
        bounds,
        {
          preferredPoint: [preferredX, preferredY],
          edgeMargin: 28,
          minVisibleArea: 800,
        }
      );
      if (placement) {
        items.push({
          code: muni.code,
          name: muni.name,
          x: placement.x,
          y: placement.y,
        });
      }
    }
    return items;
  }, [townProjection, townMuniBgTransform, townVisibleSurroundingMunis]);

  const townOverlayGisLayers = useMemo(() => {
    if (!townProjection) return [];
    const { paddedBBox } = townProjection;
    return nonTownGisLayers
      .map((layer) => ({
        ...layer,
        features: layer.features.filter((f) => {
          const fBox = computeGeometryBBox(f.geometry);
          return fBox !== null && bboxesIntersect(fBox, paddedBBox);
        }),
      }))
      .filter((layer) => layer.features.length > 0);
  }, [nonTownGisLayers, townProjection]);

  if (!area) {
    return null;
  }

  const findTownTodo = (
    feature: GisFeature,
    muniName: string
  ): TodoItem | undefined => {
    const linkedTodoId =
      typeof feature.properties?.todoId === 'string'
        ? feature.properties.todoId.trim()
        : '';
    if (linkedTodoId) {
      const byId = todoById.get(linkedTodoId);
      if (byId) return byId;
    }
    const rawName = String(feature.properties?.name ?? '').trim();
    if (!rawName) return undefined;
    const byMatch = todos.find((t) => doesTodoMatchTown(t, muniName, rawName));
    if (byMatch) return byMatch;
    const fullTitle = rawName.startsWith(muniName)
      ? rawName
      : `${muniName}${rawName}`;
    return todoByTitle.get(fullTitle) ?? todoByTitle.get(rawName);
  };

  const openMunicipalitySubDialog = (muni: MunicipalityPolygon) => {
    const matchedTodos = todosByMuniName.get(muni.name) ?? [];
    const existingTodo = matchedTodos[0];
    setSelectedMuni(muni);
    setHoveredMuni(null);
    setTooltipPos(null);
    setShowAddMuniTodo(false);
    setNewMuniTodoTitle(muni.name);
    setNewMuniTodoMemo('');
    if (existingTodo) {
      setEditCompleted(existingTodo.completed);
      setEditComment(existingTodo.memo ?? '');
    } else {
      setEditCompleted(false);
      setEditComment('');
    }
  };

  const openTownMapFromLayers = (
    muni: MunicipalityPolygon,
    layers: GisLayer[]
  ) => {
    setSelectedMuni(null);
    setSelectedTownFeature(null);
    setHoveredMuni(null);
    setHoveredTownFeature(null);
    setTooltipPos(null);
    setTownViewMuni(muni);
    setTownActiveLayerId(layers[0]?.id ?? null);
    setTownFeatures(layers.flatMap((l) => l.features));
    setTownError(null);
    setTownNotice(null);
    setTownLoading(false);
    townViewport.handleResetView();
  };

  const handleOpenTownMap = async (muni: MunicipalityPolygon) => {
    setSelectedMuni(null);
    setSelectedTownFeature(null);
    setHoveredMuni(null);
    setHoveredTownFeature(null);
    setTooltipPos(null);
    setTownViewMuni(muni);
    const existingLayers = townLayersByMuniName.get(muni.name) ?? [];
    setTownActiveLayerId(existingLayers[0]?.id ?? null);
    setTownFeatures([]);
    setTownError(null);
    setTownNotice(null);
    setTownLoading(true);
    townViewport.handleResetView();
    try {
      const res = await fetchLoaTownBlocks(area.name, muni.name);
      setTownFeatures(res.features);
      if (res.features.length === 0) {
        setTownError('この市区町村の町丁目ポリゴンが見つかりませんでした');
      }
    } catch (err) {
      setTownError(
        err instanceof Error ? err.message : '町丁目データの取得に失敗しました'
      );
    } finally {
      setTownLoading(false);
    }
  };

  const handleOpenTownFeatureDialog = (feature: GisFeature) => {
    if (!townViewMuni) return;
    const matched = findTownTodo(feature, townViewMuni.name);
    if (matched) {
      setTownTodoColumnId(
        resolveKanbanColumnId(
          effectiveColumns,
          matched.completed,
          matched.kanbanColumnId
        )
      );
      setTownTodoMemo(matched.memo ?? '');
    } else {
      const defaultCol =
        effectiveColumns.find((c) => !c.isDone) ?? effectiveColumns[0];
      setTownTodoColumnId(defaultCol?.id ?? 'todo');
      setTownTodoMemo(`${area.name}${townViewMuni.name}（住所LOD）`);
    }
    setHoveredTownFeature(null);
    setTooltipPos(null);
    setSelectedTownFeature(feature);
  };

  const handleSaveTownFeatureTodo = async (event: FormEvent) => {
    event.preventDefault();
    if (!townViewMuni || !selectedTownFeature || townActionBusy) return;

    const rawName = String(selectedTownFeature.properties?.name ?? '').trim();
    if (!rawName) return;
    const todoTitle = rawName.startsWith(townViewMuni.name)
      ? rawName
      : `${townViewMuni.name}${rawName}`;

    const targetCol =
      effectiveColumns.find((c) => c.id === townTodoColumnId) ??
      effectiveColumns[0];
    const nextCompleted = targetCol ? targetCol.isDone : false;
    const nextColumnId = targetCol?.id ?? 'todo';
    const trimmedMemo = townTodoMemo.trim().slice(0, 1000);
    const existingTodo = findTownTodo(selectedTownFeature, townViewMuni.name);

    setTownActionBusy(true);
    setTownNotice(null);
    setTownError(null);
    try {
      let nextTodos: TodoItem[];
      let createdTodoId: string | null = null;

      if (existingTodo) {
        nextTodos = todos.map((t) =>
          t.id === existingTodo.id
            ? {
                ...t,
                completed: nextCompleted,
                memo: trimmedMemo,
                completedBy: nextCompleted
                  ? t.completedBy ?? activeUserSnapshot
                  : null,
                kanbanColumnId: nextColumnId,
              }
            : t
        );
      } else {
        createdTodoId =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `town-${Date.now()}`;
        nextTodos = [
          ...todos,
          {
            id: createdTodoId,
            title: todoTitle,
            completed: nextCompleted,
            memo: trimmedMemo,
            subAreaPath: normalizeSubAreaPath(
              `${townViewMuni.name}/${rawName}`,
              area.name,
              area.shortName
            ),
            completedBy: nextCompleted ? activeUserSnapshot : null,
            kanbanColumnId: nextColumnId,
            kanbanOrder: todos.length,
            geometry: selectedTownFeature.geometry,
            geometrySource: 'town',
          },
        ];
      }

      await onSaveArea(area.code, {
        updatedAt: record?.updatedAt || getLocalDateTimeInputValue(),
        memo: record?.memo ?? '',
        color: record?.color ?? null,
        isTarget: record?.isTarget ?? false,
        targetDate: record?.targetDate ?? null,
        manualCompleted: record?.manualCompleted ?? false,
        updatedBy: record?.updatedBy ?? activeUserSnapshot,
        todos: nextTodos.map((t) => ({
          id: t.id,
          title: t.title,
          completed: t.completed,
          memo: t.memo,
          subAreaPath: t.subAreaPath ?? '',
          targetDate: t.targetDate ?? null,
          completedBy: t.completed ? t.completedBy ?? null : null,
          kanbanColumnId: t.kanbanColumnId,
          kanbanOrder: t.kanbanOrder,
          ...(t.geometry !== undefined
            ? { geometry: t.geometry, geometrySource: t.geometrySource ?? null }
            : {}),
        })),
      });

      if (createdTodoId && projectId && townActiveLayerId) {
        const updatedFeature: GisFeature = {
          ...selectedTownFeature,
          properties: {
            ...selectedTownFeature.properties,
            todoId: createdTodoId,
          },
        };
        try {
          const updatedProj = await upsertGisLayerFeature(
            projectId,
            townActiveLayerId,
            updatedFeature
          );
          onProjectUpdated?.(updatedProj);
          setTownFeatures((prev) =>
            prev.map((f) => (f.id === updatedFeature.id ? updatedFeature : f))
          );
        } catch {
          // 個別地物への todoId 紐付け失敗は ToDo 保存成功を妨げない
        }
      }

      setTownNotice(
        existingTodo
          ? `「${existingTodo.title}」を更新しました`
          : `「${todoTitle}」をToDoに追加しました`
      );
      setSelectedTownFeature(null);
    } catch (err) {
      setTownError(
        err instanceof Error ? err.message : 'ToDoの保存に失敗しました'
      );
    } finally {
      setTownActionBusy(false);
    }
  };

  const handleImportTownGisLayer = async () => {
    if (!projectId || !townViewMuni || townFeatures.length === 0 || townActionBusy) {
      return;
    }
    setTownActionBusy(true);
    setTownNotice(null);
    try {
      const updated = await createGisLayer(projectId, {
        name: `${area.name}${townViewMuni.name}（町丁目）`,
        color: effectiveColor,
        opacity: 0.65,
        visible: true,
        showLabels: true,
        labelProperty: 'name',
        todoSyncEnabled: true,
        todoMatchProperty: 'name',
        features: townFeatures,
      });
      const createdLayer = updated.gisLayers[updated.gisLayers.length - 1];
      if (createdLayer) {
        setTownActiveLayerId(createdLayer.id);
      }
      onProjectUpdated?.(updated);
      setTownNotice('街区GISレイヤーとして取り込みました');
    } catch (err) {
      setTownError(
        err instanceof Error ? err.message : 'GISレイヤーの取り込みに失敗しました'
      );
    } finally {
      setTownActionBusy(false);
    }
  };

  const effectiveColor = record?.color ?? accentColor;
  const doneCount = todos.filter((t) => t.completed).length;

  const handleClickMunicipalityCode = (muniCode: string) => {
    const muni = activeView?.municipalities.find((m) => m.code === muniCode);
    if (!muni) {
      return;
    }
    const matchedTownLayers = townLayersByMuniName.get(muni.name) ?? [];
    if (matchedTownLayers.length > 0) {
      openTownMapFromLayers(muni, matchedTownLayers);
      return;
    }
    openMunicipalitySubDialog(muni);
  };

  const selectedMuniTodos = selectedMuni
    ? todosByMuniName.get(selectedMuni.name) ?? []
    : [];
  const selectedTodo = selectedMuniTodos.length === 1 ? selectedMuniTodos[0] : undefined;

  const serializeMuniTodosForSave = (list: TodoItem[]) =>
    list.map((t) => ({
      id: t.id,
      title: t.title,
      completed: t.completed,
      memo: t.memo,
      subAreaPath: t.subAreaPath ?? '',
      targetDate: t.targetDate ?? null,
      completedBy: t.completed ? t.completedBy ?? null : null,
      kanbanColumnId: t.kanbanColumnId,
      kanbanOrder: t.kanbanOrder,
      ...(t.geometry !== undefined
        ? { geometry: t.geometry, geometrySource: t.geometrySource ?? null }
        : {}),
    }));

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
            subAreaPath: t.subAreaPath || selectedMuni.name,
            completedBy: editCompleted ? activeUserSnapshot : null,
            kanbanColumnId: resolveKanbanColumnId(
              effectiveColumns,
              editCompleted,
              t.kanbanColumnId
            ),
          }
        : t
    );

    await onSaveArea(area.code, {
      updatedAt: getLocalDateTimeInputValue(),
      memo: record?.memo ?? '',
      color: record?.color ?? null,
      isTarget: record?.isTarget ?? false,
      targetDate: record?.targetDate ?? null,
      manualCompleted: false,
      updatedBy: activeUserSnapshot,
      todos: serializeMuniTodosForSave(nextTodos),
    });
    setSelectedMuni(null);
  };

  const handleToggleMuniTodoItem = async (todoId: string) => {
    const nextTodos = todos.map((t) => {
      if (t.id !== todoId) return t;
      const nextCompleted = !t.completed;
      return {
        ...t,
        completed: nextCompleted,
        completedBy: nextCompleted ? activeUserSnapshot : null,
        kanbanColumnId: resolveKanbanColumnId(
          effectiveColumns,
          nextCompleted,
          t.kanbanColumnId
        ),
      };
    });

    await onSaveArea(area.code, {
      updatedAt: getLocalDateTimeInputValue(),
      memo: record?.memo ?? '',
      color: record?.color ?? null,
      isTarget: record?.isTarget ?? false,
      targetDate: record?.targetDate ?? null,
      manualCompleted: false,
      updatedBy: activeUserSnapshot,
      todos: serializeMuniTodosForSave(nextTodos),
    });
  };

  const handleAddMunicipalityTodo = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedMuni) return;
    const trimmedTitle = newMuniTodoTitle.trim().slice(0, 200);
    if (!trimmedTitle) return;

    const firstCol = effectiveColumns[0];
    const nextCompleted = firstCol ? firstCol.isDone : false;
    const muniGeometry = activeView?.projection
      ? buildMunicipalityGeoJsonGeometry(selectedMuni.paths, activeView.projection)
      : null;
    const nextTodos: TodoItem[] = [
      ...todos,
      {
        id:
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `muni-${Date.now()}`,
        title: trimmedTitle,
        completed: nextCompleted,
        memo: newMuniTodoMemo.trim().slice(0, 1000),
        subAreaPath: normalizeSubAreaPath(
          selectedMuni.name,
          area.name,
          area.shortName
        ),
        completedBy: nextCompleted ? activeUserSnapshot : null,
        kanbanColumnId: firstCol?.id ?? 'todo',
        kanbanOrder: todos.length,
        ...(muniGeometry
          ? { geometry: muniGeometry, geometrySource: 'municipality' as const }
          : {}),
      },
    ];

    await onSaveArea(area.code, {
      updatedAt: getLocalDateTimeInputValue(),
      memo: record?.memo ?? '',
      color: record?.color ?? null,
      isTarget: record?.isTarget ?? false,
      targetDate: record?.targetDate ?? null,
      manualCompleted: false,
      updatedBy: activeUserSnapshot,
      todos: serializeMuniTodosForSave(nextTodos),
    });
    setShowAddMuniTodo(false);
    setSelectedMuni(null);
  };

  const hoveredTodos = hoveredMuni ? todosByMuniName.get(hoveredMuni.name) ?? [] : [];
  const hoveredTodo = hoveredTodos.length === 1 ? hoveredTodos[0] : undefined;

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
          {townViewMuni ? (
            <div className="flex h-full flex-col">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setTownViewMuni(null);
                      setTownActiveLayerId(null);
                      setTownFeatures([]);
                      setSelectedTownFeature(null);
                      setHoveredTownFeature(null);
                      setTownError(null);
                      setTownNotice(null);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    市区町村マップへ戻る
                  </button>
                  <span className="text-sm font-bold text-slate-900">
                    {area.name} {townViewMuni.name} 街区（町丁目）マップ
                  </span>
                  {townFeatures.length > 0 && (
                    <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                      {townFeatures.length} 区域
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={townActionBusy}
                    onClick={() => openMunicipalitySubDialog(townViewMuni)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    <Settings className="h-3.5 w-3.5" />
                    {townViewMuni.name}のToDo編集
                  </button>
                  {projectId && townFeatures.length > 0 && (
                    townActiveLayerId ? (
                      <span className="inline-flex items-center gap-1 rounded-lg bg-sky-50 px-2.5 py-1.5 text-xs font-semibold text-sky-700">
                        <Layers className="h-3.5 w-3.5" />
                        GIS取込済み
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={townActionBusy}
                        onClick={() => void handleImportTownGisLayer()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                      >
                        <Layers className="h-3.5 w-3.5" />
                        GISレイヤーとして取り込む
                      </button>
                    )
                  )}
                </div>
              </div>

              {townError && (
                <div className="mx-4 mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                  {townError}
                </div>
              )}
              {townNotice && (
                <div className="mx-4 mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700">
                  {townNotice}
                </div>
              )}

              <div className="relative flex-1 overflow-hidden">
                {/* Town Map Zoom Controls */}
                {!townLoading && townProjection && townFeatures.length > 0 && (
                  <div className="absolute top-3 right-3 z-20 flex items-center gap-1 rounded-xl border border-slate-200 bg-white/90 p-1 shadow-sm backdrop-blur-sm">
                    <button
                      type="button"
                      onClick={() => setShowTownLabels((prev) => !prev)}
                      title="町丁目名ラベル表示切替"
                      className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition-colors ${
                        showTownLabels
                          ? 'bg-slate-900 text-white'
                          : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <Tag className="h-3.5 w-3.5" />
                      ラベル
                    </button>
                    <div className="mx-0.5 h-4 w-px bg-slate-200" />
                    <button
                      type="button"
                      onClick={townViewport.handleZoomIn}
                      disabled={townViewport.zoom >= townViewport.maxZoom}
                      title="拡大"
                      className="rounded-lg p-1.5 text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-35"
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={townViewport.handleZoomOut}
                      disabled={townViewport.zoom <= townViewport.minZoom}
                      title="縮小"
                      className="rounded-lg p-1.5 text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-35"
                    >
                      <Minus className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={townViewport.handleResetView}
                      disabled={
                        townViewport.zoom === townViewport.minZoom &&
                        townViewport.pan.x === 0 &&
                        townViewport.pan.y === 0
                      }
                      title="リセット"
                      className="rounded-lg p-1.5 text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-35"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                    <span className="px-1.5 text-[11px] font-medium text-slate-500">
                      {Math.round(townViewport.zoom * 100)}%
                    </span>
                  </div>
                )}

                {townLoading ? (
                  <div className="flex h-full items-center justify-center text-sm text-slate-500">
                    住所LODから町丁目ポリゴンを取得中...
                  </div>
                ) : townProjection && townFeatures.length > 0 ? (
                  <div
                    className={`flex h-full w-full select-none items-center justify-center overflow-hidden p-4 ${
                      townViewport.isDragging ? 'cursor-grabbing' : 'cursor-grab'
                    }`}
                    onWheel={townViewport.handleWheel}
                    onPointerDown={townViewport.handlePointerDown}
                    onPointerMove={townViewport.handlePointerMove}
                    onPointerUp={() => townViewport.endDrag()}
                    onPointerLeave={() => {
                      townViewport.endDrag();
                      setHoveredTownFeature(null);
                      setTooltipPos(null);
                    }}
                  >
                    <div className="flex h-full w-full items-center justify-center">
                      <svg
                        viewBox={computeZoomedViewBox(
                          townProjection.viewBox,
                          townViewport.zoom,
                          townViewport.pan
                        )}
                        className="h-full max-h-full w-full max-w-full select-none"
                        style={
                          {
                            '--map-font-scale': computeZoomCappedScale(
                              townViewport.zoom,
                              1.6
                            ),
                          } as CSSProperties
                        }
                      >
                        {townPrefBgTransform &&
                          townVisibleSurroundingPrefShapes.length > 0 && (
                            <SurroundingPrefBackground
                              shapes={townVisibleSurroundingPrefShapes}
                              transform={townPrefBgTransform}
                              fillOpacity={0.5}
                              keyPrefix="town-bg-pref"
                            />
                          )}

                        {townMuniBgTransform && activeView && (
                          <TownMuniBackground
                            neutralPaths={activeView.neutralPaths}
                            municipalities={townVisibleSurroundingMunis}
                            transform={townMuniBgTransform}
                          />
                        )}

                        {townProjectedFeatures.map(({ feat, svgGeom }) => {
                          const matchedTodo = findTownTodo(
                            feat,
                            townViewMuni.name
                          );
                          const isHovered = hoveredTownFeature?.id === feat.id;

                          let fill = isHovered ? '#dbeafe' : '#f1f5f9';
                          let fillOpacity = 1;
                          if (matchedTodo) {
                            const matchesFilter =
                              shouldShowGisFeatureForKanbanFilter(
                                { todoSyncEnabled: true },
                                [matchedTodo],
                                effectiveColumns,
                                selectedKanbanColumnIds
                              );
                            if (matchesFilter) {
                              const kanbanColor =
                                resolveKanbanColorForMatchedTodos(
                                  [matchedTodo],
                                  effectiveColumns
                                );
                              fill =
                                kanbanColor ??
                                (matchedTodo.completed
                                  ? effectiveColor
                                  : '#fef3c7');
                              fillOpacity = isHovered ? 0.85 : 0.72;
                            } else {
                              fill = '#f8fafc';
                              fillOpacity = 0.45;
                            }
                          } else if (
                            selectedKanbanColumnIds &&
                            selectedKanbanColumnIds.size > 0
                          ) {
                            fill = '#f8fafc';
                            fillOpacity = 0.45;
                          }

                          return (
                            <g
                              key={feat.id}
                              className="cursor-pointer transition-colors"
                              onClick={() =>
                                townViewport.wrapClick((featureId) => {
                                  const found = townFeatures.find(
                                    (f) => f.id === featureId
                                  );
                                  if (found) {
                                    handleOpenTownFeatureDialog(found);
                                  }
                                }, feat.id)
                              }
                              onMouseEnter={(e) => {
                                setHoveredTownFeature(feat);
                                setTooltipPos({ x: e.clientX, y: e.clientY });
                              }}
                              onMouseMove={(e) => {
                                setHoveredTownFeature(feat);
                                setTooltipPos({ x: e.clientX, y: e.clientY });
                              }}
                              onMouseLeave={() => {
                                setHoveredTownFeature(null);
                                setTooltipPos(null);
                              }}
                            >
                              {svgGeom.polygonPaths.map((d, idx) => (
                                <path
                                  key={`${feat.id}-${idx}`}
                                  d={d}
                                  fill={fill}
                                  fillOpacity={fillOpacity}
                                  stroke={
                                    isHovered
                                      ? '#0f172a'
                                      : matchedTodo
                                      ? '#334155'
                                      : '#64748b'
                                  }
                                  strokeWidth={isHovered ? 1.8 : 0.8}
                                  fillRule="evenodd"
                                  vectorEffect="non-scaling-stroke"
                                />
                              ))}
                            </g>
                          );
                        })}

                        {showTownLabels && (
                          <SurroundingLabelLayer
                            labels={townSurroundingPrefLabels}
                            baseFontSize={11.5}
                            fontWeight={700}
                            fill="#475569"
                            fillOpacity={0.85}
                            keyPrefix="town-bg-pref-label"
                          />
                        )}

                        {showTownLabels && (
                          <SurroundingLabelLayer
                            labels={townSurroundingMuniLabels}
                            baseFontSize={10}
                            fontWeight={600}
                            fill="#64748b"
                            keyPrefix="town-bg-muni-label"
                          />
                        )}

                        {showTownLabels &&
                          townProjectedFeatures.map(({ feat, svgGeom }) => {
                            const label = String(feat.properties?.name ?? '').trim();
                            if (!svgGeom.labelPoint || !label) return null;
                            const [lx, ly] = svgGeom.labelPoint;
                            return (
                              <text
                                key={`town-label-${feat.id}`}
                                x={lx}
                                y={ly}
                                textAnchor="middle"
                                dominantBaseline="central"
                                fontSize={8.5}
                                fontWeight={600}
                                fill="#0f172a"
                                stroke="#ffffff"
                                strokeLinejoin="round"
                                paintOrder="stroke"
                                className="pointer-events-none select-none"
                                style={{
                                  fontSize: 'calc(8.5px * var(--map-font-scale, 1))',
                                  strokeWidth: 'calc(2.38px * var(--map-font-scale, 1))',
                                }}
                              >
                                {label}
                              </text>
                            );
                          })}

                        <TodoGeometryOverlayLayer
                          records={
                            allRecords ??
                            (record ? { [record.areaCode]: record } : {})
                          }
                          kanbanColumns={kanbanColumns}
                          selectedKanbanColumnIds={selectedKanbanColumnIds}
                          viewLevel="town"
                          restrictAreaCode={area.code}
                          projector={townProjection.projector}
                          zoom={townViewport.zoom}
                          visible={showTodoGeometries}
                          baseStrokeWidth={1.4}
                          basePointRadius={4.5}
                        />

                        {townOverlayGisLayers.length > 0 && (
                          <GisOverlayLayer
                            layers={townOverlayGisLayers}
                            projector={townProjection.projector}
                            records={
                              allRecords ??
                              (record ? { [record.areaCode]: record } : {})
                            }
                            kanbanColumns={kanbanColumns}
                            todoFeatureChecks={todoFeatureChecks}
                            selectedKanbanColumnIds={selectedKanbanColumnIds}
                            restrictAreaCode={area.code}
                            zoom={townViewport.zoom}
                            baseStrokeWidth={1.6}
                            basePointRadius={5}
                            baseFontSize={9}
                            selectedFeatureKey={selectedGisFeatureKey}
                            onSelectFeature={onSelectGisFeature}
                          />
                        )}
                      </svg>
                    </div>
                  </div>
                ) : null}

                {hoveredTownFeature && !selectedTownFeature && (
                  <div
                    className="pointer-events-none fixed z-50 max-w-xs rounded-lg border border-slate-200 bg-white/95 px-3 py-2 text-xs shadow-lg backdrop-blur-sm"
                    style={
                      tooltipPos
                        ? { left: tooltipPos.x + 14, top: tooltipPos.y + 14 }
                        : { left: 16, bottom: 16 }
                    }
                  >
                    {(() => {
                      const rawName = String(
                        hoveredTownFeature.properties?.name ?? ''
                      );
                      const matched = findTownTodo(
                        hoveredTownFeature,
                        townViewMuni.name
                      );
                      const matchedCol = matched
                        ? effectiveColumns.find(
                            (c) =>
                              c.id ===
                              resolveKanbanColumnId(
                                effectiveColumns,
                                matched.completed,
                                matched.kanbanColumnId
                              )
                          )
                        : null;
                      return (
                        <>
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-slate-900">
                              {rawName}
                            </span>
                            {matched && matchedCol ? (
                              <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                                <span
                                  className="h-2 w-2 rounded-full"
                                  style={{ backgroundColor: matchedCol.color }}
                                />
                                {matchedCol.name}
                              </span>
                            ) : (
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                                ToDo未登録（クリックで追加）
                              </span>
                            )}
                          </div>
                          {matched?.memo.trim() && (
                            <p className="mt-1 whitespace-pre-wrap break-words text-slate-600">
                              {matched.memo}
                            </p>
                          )}
                        </>
                      );
                    })()}
                  </div>
                )}
              </div>
            </div>
          ) : null}

          {/* Mainland / Islands View Switcher */}
          {!townViewMuni && mapData?.views && mapData.views.length > 0 && (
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
          {!townViewMuni && (
            <>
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
              <div className="flex h-full w-full items-center justify-center">
                <svg
                  viewBox={computeZoomedViewBox(activeView.viewBox, zoom, pan)}
                  className="h-full w-full"
                  aria-label={`${area.name} 市区町村ポリゴンマップ`}
                  style={
                    {
                      '--map-font-scale': computeZoomCappedScale(zoom, 1.6),
                    } as CSSProperties
                  }
                >
                  {prefBgTransform &&
                    visibleSurroundingPrefShapes.length > 0 && (
                      <SurroundingPrefBackground
                        shapes={visibleSurroundingPrefShapes}
                        transform={prefBgTransform}
                        fillOpacity={0.65}
                        keyPrefix="bg-pref"
                      />
                    )}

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
                    const muniTodos = todosByMuniName.get(muni.name) ?? [];
                    const totalMuniTodos = muniTodos.length;
                    const doneMuniTodos = muniTodos.filter((t) => t.completed).length;
                    const isRegistered = totalMuniTodos > 0;
                    const isDone = isRegistered && doneMuniTodos === totalMuniTodos;
                    const isPartial =
                      isRegistered && doneMuniTodos > 0 && doneMuniTodos < totalMuniTodos;
                    const isHovered = hoveredMuni?.code === muni.code;

                    const fill = isDone
                      ? effectiveColor
                      : isPartial
                      ? blendHexWithWhite(
                          effectiveColor,
                          0.3 + (doneMuniTodos / totalMuniTodos) * 0.5
                        )
                      : isHovered
                      ? '#e2e8f0'
                      : isRegistered
                      ? '#ffffff'
                      : '#f1f5f9';

                    const hasTownLayers = townLayersByMuniName.has(muni.name);
                    const stroke = isHovered
                      ? '#0f172a'
                      : hasTownLayers
                      ? '#2563eb'
                      : isRegistered
                      ? '#334155'
                      : '#94a3b8';

                    const baseStrokeWidth = isHovered
                      ? 1.8
                      : hasTownLayers
                      ? 1.4
                      : isRegistered
                      ? 1.0
                      : 0.7;

                    return (
                      <g
                        key={muni.code}
                        data-muni-code={muni.code}
                        fill={fill}
                        fillOpacity={isDone && isHovered ? 0.84 : 1}
                        stroke={stroke}
                        strokeWidth={baseStrokeWidth}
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

                  {showLabels && (
                    <SurroundingLabelLayer
                      labels={surroundingPrefLabels}
                      baseFontSize={12}
                      fontWeight={600}
                      fill="#64748b"
                      keyPrefix="bg-pref-label"
                    />
                  )}

                  {showLabels &&
                    activeView.municipalities.map((muni) => {
                      const muniTodos = todosByMuniName.get(muni.name) ?? [];
                      const totalMuniTodos = muniTodos.length;
                      const doneMuniTodos = muniTodos.filter((t) => t.completed).length;
                      const isRegistered = totalMuniTodos > 0;
                      const isDone = isRegistered && doneMuniTodos === totalMuniTodos;
                      const isPartial =
                        isRegistered &&
                        doneMuniTodos > 0 &&
                        doneMuniTodos < totalMuniTodos;
                      const labelFill = isDone
                        ? effectiveColor
                        : isPartial
                        ? blendHexWithWhite(
                            effectiveColor,
                            0.3 + (doneMuniTodos / totalMuniTodos) * 0.5
                          )
                        : '#ffffff';
                      const textColor =
                        isDone || isPartial
                          ? getContrastingTextColor(labelFill)
                          : isRegistered
                          ? '#0f172a'
                          : '#475569';
                      const haloColor =
                        (isDone || isPartial) && textColor === '#ffffff'
                          ? '#0f172a'
                          : '#ffffff';

                      return (
                        <text
                          key={`label-${muni.code}`}
                          x={muni.labelX}
                          y={muni.labelY}
                          textAnchor="middle"
                          dominantBaseline="central"
                          fontSize={9}
                          fontWeight={isRegistered ? 700 : 500}
                          fill={textColor}
                          stroke={haloColor}
                          strokeLinejoin="round"
                          paintOrder="stroke"
                          className="pointer-events-none select-none"
                          style={{
                            fontSize: 'calc(9px * var(--map-font-scale, 1))',
                            strokeWidth: 'calc(2.52px * var(--map-font-scale, 1))',
                          }}
                        >
                          {muni.name}
                        </text>
                      );
                    })}

                  {activeView.projection && (
                    <TodoGeometryOverlayLayer
                      records={allRecords ?? (record ? { [record.areaCode]: record } : {})}
                      kanbanColumns={kanbanColumns}
                      selectedKanbanColumnIds={selectedKanbanColumnIds}
                      viewLevel="municipality"
                      restrictAreaCode={area.code}
                      projector={(pt) => projectMunicipalityPoint(pt, activeView.projection!)}
                      zoom={zoom}
                      visible={showTodoGeometries}
                      baseStrokeWidth={1.2}
                      basePointRadius={4}
                    />
                  )}

                  {nonTownGisLayers.length > 0 && activeView.projection && (
                    <GisOverlayLayer
                      layers={nonTownGisLayers}
                      projector={(pt) => projectMunicipalityPoint(pt, activeView.projection!)}
                      records={allRecords ?? (record ? { [record.areaCode]: record } : {})}
                      kanbanColumns={kanbanColumns}
                      todoFeatureChecks={todoFeatureChecks}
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
            </>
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
              {townLayersByMuniName.has(hoveredMuni.name) && (
                <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                  街区地図あり（クリックで開く）
                </span>
              )}
              {hoveredTodos.length > 1 ? (
                <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                  進捗 {hoveredTodos.filter((t) => t.completed).length}/{hoveredTodos.length}
                </span>
              ) : hoveredTodo ? (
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
            {hoveredTodos.length > 1 && (
              <ul className="mt-1.5 space-y-0.5 border-t border-slate-100 pt-1 text-[11px] text-slate-700">
                {hoveredTodos.slice(0, 5).map((t) => (
                  <li key={t.id} className="flex items-center gap-1.5 truncate">
                    <span
                      className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${
                        t.completed ? 'bg-emerald-500' : 'bg-amber-400'
                      }`}
                    />
                    <span className={t.completed ? 'line-through text-slate-400' : ''}>
                      {t.title}
                    </span>
                  </li>
                ))}
                {hoveredTodos.length > 5 && (
                  <li className="text-[10px] text-slate-400">
                    他 {hoveredTodos.length - 5} 件...
                  </li>
                )}
              </ul>
            )}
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

              {selectedTodo && !showAddMuniTodo ? (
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

                  <TodoContainedFeaturesChecklist
                    projectId={projectId}
                    todo={selectedTodo}
                    gisLayers={nonTownGisLayers}
                    completedCheckKeys={completedCheckKeys}
                    activeUserSnapshot={activeUserSnapshot}
                    onProjectUpdated={onProjectUpdated}
                    compact
                  />

                  <TodoSubTodosChecklist
                    projectId={projectId}
                    todo={selectedTodo}
                    activeUserSnapshot={activeUserSnapshot}
                    onProjectUpdated={onProjectUpdated}
                    compact
                    allowQuickAdd
                  />

                  <div className="mt-4 flex flex-wrap justify-between gap-2 pt-1">
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => void handleOpenTownMap(selectedMuni)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                      >
                        <MapPin className="h-3.5 w-3.5" />
                        町丁目マップ
                      </button>
                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => {
                          setNewMuniTodoTitle('');
                          setNewMuniTodoMemo('');
                          setShowAddMuniTodo(true);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        別ToDo追加
                      </button>
                    </div>
                    <div className="flex gap-2">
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
                  </div>
                </form>
              ) : selectedMuniTodos.length >= 2 && !showAddMuniTodo ? (
                <div className="mt-4 space-y-4">
                  <div className="flex items-center justify-between text-xs text-slate-600">
                    <span>
                      関連ToDo: <strong>{selectedMuniTodos.length}</strong> 件（完了{' '}
                      {selectedMuniTodos.filter((t) => t.completed).length} 件）
                    </span>
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => {
                        setNewMuniTodoTitle('');
                        setNewMuniTodoMemo('');
                        setShowAddMuniTodo(true);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      ToDoを追加
                    </button>
                  </div>
                  <ul className="max-h-60 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
                    {selectedMuniTodos.map((t) => (
                      <li
                        key={t.id}
                        className="px-3 py-2 hover:bg-slate-50"
                      >
                        <label className="flex min-w-0 cursor-pointer items-start gap-2">
                          <input
                            type="checkbox"
                            checked={t.completed}
                            disabled={isSubmitting}
                            onChange={() => void handleToggleMuniTodoItem(t.id)}
                            className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 accent-slate-900"
                          />
                          <div className="min-w-0 flex-1">
                            <div
                              className={`text-sm font-medium ${
                                t.completed
                                  ? 'text-slate-400 line-through'
                                  : 'text-slate-900'
                              }`}
                            >
                              {t.title}
                            </div>
                            {t.subAreaPath && (
                              <div className="text-[11px] text-indigo-600">
                                {t.subAreaPath.split('/').join(' / ')}
                              </div>
                            )}
                            {t.memo.trim() && (
                              <div className="mt-0.5 text-xs text-slate-500">
                                {t.memo}
                              </div>
                            )}
                          </div>
                        </label>
                        <div className="pl-6">
                          <TodoContainedFeaturesChecklist
                            projectId={projectId}
                            todo={t}
                            gisLayers={nonTownGisLayers}
                            completedCheckKeys={completedCheckKeys}
                            activeUserSnapshot={activeUserSnapshot}
                            onProjectUpdated={onProjectUpdated}
                            compact
                          />
                          <TodoSubTodosChecklist
                            projectId={projectId}
                            todo={t}
                            activeUserSnapshot={activeUserSnapshot}
                            onProjectUpdated={onProjectUpdated}
                            compact
                            allowQuickAdd
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                  <div className="flex flex-wrap justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => void handleOpenTownMap(selectedMuni)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100"
                    >
                      <MapPin className="h-3.5 w-3.5" />
                      町丁目マップを開く
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedMuni(null)}
                      className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                    >
                      閉じる
                    </button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleAddMunicipalityTodo} className="mt-4 space-y-4">
                  <div className="rounded-xl border border-indigo-100 bg-indigo-50/70 px-3 py-2 text-xs text-indigo-900">
                    サブエリア <span className="font-semibold">{area.name} / {selectedMuni.name}</span> に紐づけて ToDo を登録します。
                  </div>
                  <div>
                    <label
                      htmlFor="muni-new-todo-title"
                      className="mb-1.5 block text-xs font-semibold text-slate-700"
                    >
                      ToDoタイトル <span className="text-rose-500">*</span>
                    </label>
                    <input
                      id="muni-new-todo-title"
                      type="text"
                      required
                      maxLength={200}
                      value={newMuniTodoTitle}
                      onChange={(e) => setNewMuniTodoTitle(e.target.value)}
                      placeholder={`${selectedMuni.name} の確認事項など`}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="muni-new-todo-memo"
                      className="mb-1.5 block text-xs font-semibold text-slate-700"
                    >
                      メモ・コメント（任意）
                    </label>
                    <textarea
                      id="muni-new-todo-memo"
                      rows={2}
                      maxLength={1000}
                      value={newMuniTodoMemo}
                      onChange={(e) => setNewMuniTodoMemo(e.target.value)}
                      placeholder="メモを入力..."
                      className="w-full resize-y rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-wrap justify-between gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void handleOpenTownMap(selectedMuni)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100"
                    >
                      <MapPin className="h-3.5 w-3.5" />
                      町丁目マップを開く
                    </button>
                    <div className="flex flex-wrap justify-end gap-2">
                      {onOpenAreaSettings && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedMuni(null);
                            onOpenAreaSettings(area.code);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          <Settings className="h-3.5 w-3.5" />
                          一括設定
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => {
                          if (showAddMuniTodo && selectedMuniTodos.length > 0) {
                            setShowAddMuniTodo(false);
                          } else {
                            setSelectedMuni(null);
                          }
                        }}
                        className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        {showAddMuniTodo && selectedMuniTodos.length > 0 ? '戻る' : 'キャンセル'}
                      </button>
                      <button
                        type="submit"
                        disabled={isSubmitting || !newMuniTodoTitle.trim()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        {isSubmitting ? '登録中...' : 'ToDoを追加'}
                      </button>
                    </div>
                  </div>
                </form>
              )}
            </div>
          </div>
        )}

        {/* Town Block Feature Click Sub-Dialog */}
        {selectedTownFeature && townViewMuni && (
          <div
            className="absolute inset-0 z-40 flex items-center justify-center bg-slate-900/35 p-4"
            onClick={() => {
              if (!townActionBusy) {
                setSelectedTownFeature(null);
              }
            }}
          >
            <div
              className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              {(() => {
                const rawName = String(
                  selectedTownFeature.properties?.name ?? ''
                ).trim();
                const fullTitle = rawName.startsWith(townViewMuni.name)
                  ? rawName
                  : `${townViewMuni.name}${rawName}`;
                const existingTodo = findTownTodo(
                  selectedTownFeature,
                  townViewMuni.name
                );

                return (
                  <>
                    <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-3">
                      <div>
                        <h3 className="text-base font-bold text-slate-900">
                          {fullTitle}
                        </h3>
                        <p className="text-xs text-slate-400">
                          {area.name} {townViewMuni.name} ／{' '}
                          {existingTodo ? '登録済みToDoを編集' : '新規ToDoを追加'}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={townActionBusy}
                        onClick={() => setSelectedTownFeature(null)}
                        className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                        aria-label="閉じる"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>

                    <form
                      onSubmit={(e) => void handleSaveTownFeatureTodo(e)}
                      className="mt-4 space-y-4"
                    >
                      <div>
                        <label
                          htmlFor="town-todo-column"
                          className="mb-1.5 block text-xs font-semibold text-slate-700"
                        >
                          ステータス（カンバン列）
                        </label>
                        <select
                          id="town-todo-column"
                          value={townTodoColumnId}
                          onChange={(e) => setTownTodoColumnId(e.target.value)}
                          disabled={townActionBusy}
                          className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                        >
                          {effectiveColumns.map((col) => (
                            <option key={col.id} value={col.id}>
                              {col.name}
                              {col.isDone ? '（完了）' : ''}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor="town-todo-memo"
                          className="mb-1.5 block text-xs font-semibold text-slate-700"
                        >
                          メモ・コメント
                        </label>
                        <textarea
                          id="town-todo-memo"
                          rows={3}
                          maxLength={1000}
                          value={townTodoMemo}
                          onChange={(e) => setTownTodoMemo(e.target.value)}
                          disabled={townActionBusy}
                          placeholder="メモを入力..."
                          className="w-full resize-y rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-100"
                        />
                      </div>

                      {existingTodo && (
                        <>
                          <TodoContainedFeaturesChecklist
                            projectId={projectId}
                            todo={existingTodo}
                            gisLayers={nonTownGisLayers}
                            completedCheckKeys={completedCheckKeys}
                            activeUserSnapshot={activeUserSnapshot}
                            onProjectUpdated={onProjectUpdated}
                            compact
                          />
                          <TodoSubTodosChecklist
                            projectId={projectId}
                            todo={existingTodo}
                            activeUserSnapshot={activeUserSnapshot}
                            onProjectUpdated={onProjectUpdated}
                            compact
                            allowQuickAdd
                          />
                        </>
                      )}

                      <div className="flex justify-end gap-2 pt-1">
                        <button
                          type="button"
                          disabled={townActionBusy}
                          onClick={() => setSelectedTownFeature(null)}
                          className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                        >
                          キャンセル
                        </button>
                        <button
                          type="submit"
                          disabled={townActionBusy}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                        >
                          <Check className="h-3.5 w-3.5" />
                          {townActionBusy
                            ? '保存中...'
                            : existingTodo
                            ? '更新する'
                            : 'ToDoに追加'}
                        </button>
                      </div>
                    </form>
                  </>
                );
              })()}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const SurroundingPrefBackground = memo(function SurroundingPrefBackground({
  shapes,
  transform,
  fillOpacity,
  keyPrefix,
}: {
  shapes: readonly PrefectureMapShape[];
  transform: SvgAffineTransform;
  fillOpacity: number;
  keyPrefix: string;
}) {
  return (
    <g
      aria-hidden="true"
      className="pointer-events-none"
      transform={`translate(${transform.translateX}, ${transform.translateY}) scale(${transform.scale})`}
    >
      {shapes.flatMap((pref) =>
        pref.paths.map((d, idx) => (
          <path
            key={`${keyPrefix}-${pref.code}-${idx}`}
            d={d}
            fill="#e2e8f0"
            fillOpacity={fillOpacity}
            stroke="#cbd5e1"
            strokeWidth={0.7}
            vectorEffect="non-scaling-stroke"
          />
        ))
      )}
    </g>
  );
});

const TownMuniBackground = memo(function TownMuniBackground({
  neutralPaths,
  municipalities,
  transform,
}: {
  neutralPaths: readonly string[];
  municipalities: readonly MunicipalityPolygon[];
  transform: SvgAffineTransform;
}) {
  return (
    <g
      aria-hidden="true"
      className="pointer-events-none"
      transform={`translate(${transform.translateX}, ${transform.translateY}) scale(${transform.scale})`}
    >
      {neutralPaths.map((d, idx) => (
        <path
          key={`town-bg-neutral-${idx}`}
          d={d}
          fill="#e2e8f0"
          fillOpacity={0.55}
          stroke="#cbd5e1"
          strokeWidth={0.6}
          vectorEffect="non-scaling-stroke"
        />
      ))}
      {municipalities.map((m) => (
        <g
          key={`town-bg-muni-${m.code}`}
          fill="#e2e8f0"
          fillOpacity={0.6}
          stroke="#94a3b8"
          strokeWidth={0.8}
          strokeLinejoin="round"
        >
          {m.paths.map((d, idx) => (
            <path
              key={`town-bg-muni-${m.code}-${idx}`}
              d={d}
              fillRule="evenodd"
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </g>
      ))}
    </g>
  );
});

const SurroundingLabelLayer = memo(function SurroundingLabelLayer({
  labels,
  baseFontSize,
  fontWeight,
  fill,
  fillOpacity,
  keyPrefix,
}: {
  labels: ReadonlyArray<{ code: string | number; name: string; x: number; y: number }>;
  baseFontSize: number;
  fontWeight: number;
  fill: string;
  fillOpacity?: number;
  keyPrefix: string;
}) {
  const haloWidth = (baseFontSize * 0.28).toFixed(3);
  return (
    <>
      {labels.map((lbl) => (
        <text
          key={`${keyPrefix}-${lbl.code}`}
          x={lbl.x}
          y={lbl.y}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={baseFontSize}
          fontWeight={fontWeight}
          fill={fill}
          fillOpacity={fillOpacity}
          stroke="#ffffff"
          strokeLinejoin="round"
          paintOrder="stroke"
          className="pointer-events-none select-none"
          style={{
            fontSize: `calc(${baseFontSize}px * var(--map-font-scale, 1))`,
            strokeWidth: `calc(${haloWidth}px * var(--map-font-scale, 1))`,
          }}
        >
          {lbl.name}
        </text>
      ))}
    </>
  );
});
