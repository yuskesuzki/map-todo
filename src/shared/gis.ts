import {
  JAPAN_MAP_MAINLAND_PROJECTION,
  JAPAN_MAP_OKINAWA_PROJECTION,
} from '../data/japanMapData.ts';
import type { MunicipalityProjection } from '../data/municipalities/loader.ts';
import { resolveKanbanColumnId } from './kanban.ts';
import type {
  AreaRecord,
  GisBBox,
  GisFeature,
  GisGeometryType,
  GisLayer,
  KanbanColumn,
  TodoItem,
} from './types.ts';

export const EXTERNAL_GIS_STORAGE_THRESHOLD = 500;

export type LonLat = [number, number];
export type PointProjector = (lonLat: LonLat) => [number, number];

function collectCoordsIntoBBox(
  coords: unknown,
  acc: { minLng: number; minLat: number; maxLng: number; maxLat: number; found: boolean }
): void {
  if (!Array.isArray(coords)) return;
  if (
    coords.length >= 2 &&
    typeof coords[0] === 'number' &&
    typeof coords[1] === 'number' &&
    Number.isFinite(coords[0]) &&
    Number.isFinite(coords[1])
  ) {
    const lng = coords[0];
    const lat = coords[1];
    if (!acc.found) {
      acc.minLng = lng;
      acc.maxLng = lng;
      acc.minLat = lat;
      acc.maxLat = lat;
      acc.found = true;
    } else {
      if (lng < acc.minLng) acc.minLng = lng;
      if (lng > acc.maxLng) acc.maxLng = lng;
      if (lat < acc.minLat) acc.minLat = lat;
      if (lat > acc.maxLat) acc.maxLat = lat;
    }
    return;
  }
  for (const item of coords) {
    collectCoordsIntoBBox(item, acc);
  }
}

export function computeGeometryBBox(
  geometry: GisFeature['geometry']
): GisBBox | null {
  const acc = {
    minLng: 0,
    minLat: 0,
    maxLng: 0,
    maxLat: 0,
    found: false,
  };
  collectCoordsIntoBBox(geometry.coordinates, acc);
  return acc.found ? [acc.minLng, acc.minLat, acc.maxLng, acc.maxLat] : null;
}

export function computeFeaturesBBox(
  features: readonly GisFeature[]
): GisBBox | null {
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  let found = false;

  for (const feature of features) {
    const b = computeGeometryBBox(feature.geometry);
    if (!b) continue;
    found = true;
    if (b[0] < minLng) minLng = b[0];
    if (b[1] < minLat) minLat = b[1];
    if (b[2] > maxLng) maxLng = b[2];
    if (b[3] > maxLat) maxLat = b[3];
  }

  return found ? [minLng, minLat, maxLng, maxLat] : null;
}

export function bboxesIntersect(a: GisBBox, b: GisBBox): boolean {
  return a[2] >= b[0] && a[0] <= b[2] && a[3] >= b[1] && a[1] <= b[3];
}

const VALID_GEOMETRY_TYPES = new Set<GisGeometryType>([
  'Point',
  'MultiPoint',
  'LineString',
  'MultiLineString',
  'Polygon',
  'MultiPolygon',
]);

export function mercatorYDeg(latDeg: number): number {
  const clamped = Math.max(-85.05, Math.min(85.05, latDeg));
  const rad = (clamped * Math.PI) / 180;
  return (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

// Natural Earth I polynomial projection into viewBox="0 0 1200 600"
const NE_A0 = 0.8707;
const NE_A1 = -0.131979;
const NE_A2 = -0.013791;
const NE_A3 = 0.003971;
const NE_A4 = -0.001529;
const NE_B0 = 1.007226;
const NE_B1 = 0.015085;
const NE_B2 = -0.044475;
const NE_B3 = 0.028874;
const NE_B4 = -0.005916;

export function projectWorldPoint([lon, lat]: LonLat): [number, number] {
  const phi = (lat * Math.PI) / 180;
  const lam = (lon * Math.PI) / 180;
  const phi2 = phi * phi;
  const phi4 = phi2 * phi2;
  const x = lam * (NE_A0 + phi2 * (NE_A1 + phi2 * (NE_A2 + phi4 * (NE_A3 + phi2 * NE_A4))));
  const y = phi * (NE_B0 + phi2 * (NE_B1 + phi2 * (NE_B2 + phi4 * (NE_B3 + phi2 * NE_B4))));
  return [(x / 2.74) * 580 + 600, 300 - (y / 1.43) * 285];
}

function isOkinawaArea(lon: number, lat: number): boolean {
  return lat < 28.0 && lon < 132.0;
}

export function projectJapanPoint([lon, lat]: LonLat): [number, number] {
  const proj = isOkinawaArea(lon, lat)
    ? JAPAN_MAP_OKINAWA_PROJECTION
    : JAPAN_MAP_MAINLAND_PROJECTION;
  const my = -mercatorYDeg(lat);
  return [
    proj.offsetX + (lon - proj.minX) * proj.scale,
    proj.offsetY + (my - proj.minY) * proj.scale,
  ];
}

export function projectMunicipalityPoint(
  [lon, lat]: LonLat,
  projection: MunicipalityProjection
): [number, number] {
  const my = -mercatorYDeg(lat);
  return [
    projection.offsetX + (lon - projection.minX) * projection.scale,
    projection.offsetY + (my - projection.minY) * projection.scale,
  ];
}

function normalizePosition(raw: unknown): LonLat | null {
  if (!Array.isArray(raw) || raw.length < 2) {
    return null;
  }
  const lon = Number(raw[0]);
  const lat = Number(raw[1]);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
    return null;
  }
  if (lon < -180 || lon > 180 || lat < -90 || lat > 90) {
    return null;
  }
  return [lon, lat];
}

function normalizePosArray(raw: unknown): LonLat[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const result: LonLat[] = [];
  for (const item of raw) {
    const pos = normalizePosition(item);
    if (!pos) return null;
    result.push(pos);
  }
  return result;
}

function normalizePosArray2(raw: unknown): LonLat[][] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const result: LonLat[][] = [];
  for (const item of raw) {
    const arr = normalizePosArray(item);
    if (!arr) return null;
    result.push(arr);
  }
  return result;
}

function normalizePosArray3(raw: unknown): LonLat[][][] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const result: LonLat[][][] = [];
  for (const item of raw) {
    const arr = normalizePosArray2(item);
    if (!arr) return null;
    result.push(arr);
  }
  return result;
}

export function normalizeGeometry(
  raw: unknown
): { type: GisGeometryType; coordinates: unknown } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as { type?: unknown; coordinates?: unknown };
  if (typeof obj.type !== 'string' || !VALID_GEOMETRY_TYPES.has(obj.type as GisGeometryType)) {
    return null;
  }
  const type = obj.type as GisGeometryType;
  let normalizedCoords: unknown = null;
  if (type === 'Point') {
    normalizedCoords = normalizePosition(obj.coordinates);
  } else if (type === 'MultiPoint' || type === 'LineString') {
    normalizedCoords = normalizePosArray(obj.coordinates);
  } else if (type === 'MultiLineString' || type === 'Polygon') {
    normalizedCoords = normalizePosArray2(obj.coordinates);
  } else if (type === 'MultiPolygon') {
    normalizedCoords = normalizePosArray3(obj.coordinates);
  }
  if (!normalizedCoords) {
    return null;
  }
  return { type, coordinates: normalizedCoords };
}

export function detectLabelProperty(features: GisFeature[]): string {
  const candidates = ['name', 'NAME', 'Name', 'title', 'label', 'N03_004', 'id'];
  for (const key of candidates) {
    if (features.some((f) => typeof f.properties[key] === 'string' && String(f.properties[key]).trim())) {
      return key;
    }
  }
  for (const feature of features) {
    for (const [key, val] of Object.entries(feature.properties)) {
      if (typeof val === 'string' && val.trim()) {
        return key;
      }
    }
  }
  return 'name';
}

export function parseGeoJsonToFeatures(
  rawText: string
):
  | { ok: true; features: GisFeature[]; detectedLabelProperty: string }
  | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: 'JSONの解析に失敗しました（有効なGeoJSONファイルを選択してください）' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'GeoJSONオブジェクトの形式が不正です' };
  }

  const root = parsed as {
    type?: unknown;
    features?: unknown;
    geometries?: unknown;
    geometry?: unknown;
    properties?: unknown;
    id?: unknown;
  };

  const features: GisFeature[] = [];
  const pushFeature = (
    geomRaw: unknown,
    propsRaw: unknown,
    rawId: unknown
  ) => {
    if (!geomRaw || typeof geomRaw !== 'object') {
      return;
    }
    const gObj = geomRaw as { type?: unknown; geometries?: unknown };
    if (gObj.type === 'GeometryCollection' && Array.isArray(gObj.geometries)) {
      gObj.geometries.forEach((subGeom, idx) => {
        pushFeature(subGeom, propsRaw, rawId !== undefined ? `${rawId}-${idx}` : undefined);
      });
      return;
    }
    const normalized = normalizeGeometry(geomRaw);
    if (!normalized) {
      return;
    }
    const properties =
      propsRaw && typeof propsRaw === 'object' && !Array.isArray(propsRaw)
        ? (propsRaw as Record<string, unknown>)
        : {};
    const id =
      typeof rawId === 'string' || typeof rawId === 'number'
        ? String(rawId)
        : `feat-${features.length + 1}`;
    features.push({
      id,
      geometry: normalized,
      properties,
    });
  };

  if (root.type === 'FeatureCollection') {
    if (!Array.isArray(root.features)) {
      return { ok: false, error: 'FeatureCollectionのfeaturesが配列ではありません' };
    }
    for (const item of root.features) {
      if (item && typeof item === 'object') {
        const f = item as { geometry?: unknown; properties?: unknown; id?: unknown };
        pushFeature(f.geometry, f.properties, f.id);
      }
    }
  } else if (root.type === 'Feature') {
    pushFeature(root.geometry, root.properties, root.id);
  } else if (root.type === 'GeometryCollection' && Array.isArray(root.geometries)) {
    for (const geom of root.geometries) {
      pushFeature(geom, {}, undefined);
    }
  } else if (typeof root.type === 'string' && VALID_GEOMETRY_TYPES.has(root.type as GisGeometryType)) {
    pushFeature(root, {}, undefined);
  } else {
    return { ok: false, error: 'サポートされていないGeoJSONタイプです（FeatureCollection / Feature / Geometryに対応）' };
  }

  if (features.length === 0) {
    return { ok: false, error: '有効なジオメトリ（Point / LineString / Polygon）が見つかりませんでした' };
  }

  return {
    ok: true,
    features,
    detectedLabelProperty: detectLabelProperty(features),
  };
}

export interface ProjectedSvgGeometry {
  points: Array<[number, number]>;
  linePaths: string[];
  polygonPaths: string[];
  labelPoint: [number, number] | null;
}

function ringToPath(ring: LonLat[], projector: PointProjector, close: boolean): string {
  if (ring.length === 0) return '';
  const pts = ring.map((pos) => projector(pos));
  const cmds = pts.map(([x, y], idx) => `${idx === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`);
  return close ? `${cmds.join('')}Z` : cmds.join('');
}

function averagePoint(pts: Array<[number, number]>): [number, number] | null {
  if (pts.length === 0) return null;
  let sx = 0;
  let sy = 0;
  for (const [x, y] of pts) {
    sx += x;
    sy += y;
  }
  return [sx / pts.length, sy / pts.length];
}

export function projectFeatureToSvg(
  feature: GisFeature,
  projector: PointProjector
): ProjectedSvgGeometry {
  const { type, coordinates } = feature.geometry;
  const points: Array<[number, number]> = [];
  const linePaths: string[] = [];
  const polygonPaths: string[] = [];
  let labelPoint: [number, number] | null = null;

  if (type === 'Point') {
    const pt = projector(coordinates as LonLat);
    points.push(pt);
    labelPoint = pt;
  } else if (type === 'MultiPoint') {
    const list = (coordinates as LonLat[]).map((pos) => projector(pos));
    points.push(...list);
    labelPoint = list[0] ?? null;
  } else if (type === 'LineString') {
    const line = coordinates as LonLat[];
    const d = ringToPath(line, projector, false);
    if (d) linePaths.push(d);
    if (line.length > 0) {
      labelPoint = projector(line[Math.floor(line.length / 2)]);
    }
  } else if (type === 'MultiLineString') {
    const lines = coordinates as LonLat[][];
    for (const line of lines) {
      const d = ringToPath(line, projector, false);
      if (d) linePaths.push(d);
    }
    if (lines[0] && lines[0].length > 0) {
      labelPoint = projector(lines[0][Math.floor(lines[0].length / 2)]);
    }
  } else if (type === 'Polygon') {
    const rings = coordinates as LonLat[][];
    const subpaths = rings
      .map((ring) => ringToPath(ring, projector, true))
      .filter(Boolean);
    if (subpaths.length > 0) {
      polygonPaths.push(subpaths.join(''));
    }
    if (rings[0] && rings[0].length > 0) {
      labelPoint = averagePoint(rings[0].map((pos) => projector(pos)));
    }
  } else if (type === 'MultiPolygon') {
    const polys = coordinates as LonLat[][][];
    for (const poly of polys) {
      const subpaths = poly
        .map((ring) => ringToPath(ring, projector, true))
        .filter(Boolean);
      if (subpaths.length > 0) {
        polygonPaths.push(subpaths.join(''));
      }
    }
    if (polys[0]?.[0]?.length) {
      labelPoint = averagePoint(polys[0][0].map((pos) => projector(pos)));
    }
  }

  return { points, linePaths, polygonPaths, labelPoint };
}

export function getFeatureLabel(feature: GisFeature, labelProperty: string): string {
  if (!labelProperty) return '';
  const val = feature.properties[labelProperty];
  if (val === undefined || val === null) return '';
  return String(val).trim();
}

export const DEFAULT_GIS_COMPLETED_COLOR = '#22c55e';
export const GIS_UNREGISTERED_COLOR = '#94a3b8';

export type GisFeatureTodoStatus = 'completed' | 'incomplete' | 'unregistered';

export interface GisMatchedTodo {
  areaCode: string;
  areaName: string;
  todo: TodoItem;
}

export interface GisFeatureTodoMatch {
  status: GisFeatureTodoStatus;
  matchTitle: string;
  matchedTodos: GisMatchedTodo[];
}

export interface GisFeatureVisualStyle {
  color: string;
  opacity: number;
  fillOpacity: number;
}

export function buildTodoIndexByTitle(
  records: Record<string, AreaRecord>
): Map<string, GisMatchedTodo[]> {
  const index = new Map<string, GisMatchedTodo[]>();
  for (const record of Object.values(records)) {
    for (const todo of record.todos) {
      const key = todo.title.trim();
      if (!key) continue;
      let list = index.get(key);
      if (!list) {
        list = [];
        index.set(key, list);
      }
      list.push({
        areaCode: record.areaCode,
        areaName: record.areaName,
        todo,
      });
      const idKey = `__todoId:${todo.id}`;
      index.set(idKey, [
        {
          areaCode: record.areaCode,
          areaName: record.areaName,
          todo,
        },
      ]);
    }
  }
  return index;
}

export function resolveGisFeatureTodoMatch(
  feature: GisFeature,
  layer: Pick<GisLayer, 'todoMatchProperty' | 'labelProperty'>,
  todoIndex: Map<string, GisMatchedTodo[]>,
  restrictAreaCode?: string
): GisFeatureTodoMatch {
  const matchKey = layer.todoMatchProperty.trim() || layer.labelProperty.trim();
  const matchTitle = getFeatureLabel(feature, matchKey);
  const linkedTodoId =
    typeof feature.properties?.todoId === 'string'
      ? feature.properties.todoId.trim()
      : '';
  const idMatches = linkedTodoId ? todoIndex.get(`__todoId:${linkedTodoId}`) : undefined;
  const allMatches =
    idMatches && idMatches.length > 0
      ? idMatches
      : matchTitle
      ? todoIndex.get(matchTitle) ?? []
      : [];
  const matchedTodos =
    restrictAreaCode && allMatches.some((m) => m.areaCode === restrictAreaCode)
      ? allMatches.filter((m) => m.areaCode === restrictAreaCode)
      : allMatches;

  if (matchedTodos.length === 0) {
    return { status: 'unregistered', matchTitle, matchedTodos: [] };
  }
  const allCompleted = matchedTodos.every((m) => m.todo.completed);
  return {
    status: allCompleted ? 'completed' : 'incomplete',
    matchTitle,
    matchedTodos,
  };
}

export function resolveKanbanColorForMatchedTodos(
  matchedTodos: readonly (TodoItem | GisMatchedTodo)[],
  kanbanColumns: readonly KanbanColumn[]
): string | null {
  if (matchedTodos.length === 0 || kanbanColumns.length === 0) {
    return null;
  }

  const todos = matchedTodos.map((item) => ('todo' in item ? item.todo : item));

  const colMap = new Map<string, KanbanColumn>();
  for (const col of kanbanColumns) {
    colMap.set(col.id, col);
  }

  const pickBestColumn = (items: readonly TodoItem[]): KanbanColumn | null => {
    let best: KanbanColumn | null = null;
    for (const todo of items) {
      const colId = colMap.has(todo.kanbanColumnId)
        ? todo.kanbanColumnId
        : resolveKanbanColumnId(kanbanColumns, todo.completed);
      const col = colMap.get(colId);
      if (!col) continue;
      if (!best || col.sortOrder < best.sortOrder) {
        best = col;
      }
    }
    return best;
  };

  const incompleteTodos = todos.filter((t) => {
    const colId = colMap.has(t.kanbanColumnId)
      ? t.kanbanColumnId
      : resolveKanbanColumnId(kanbanColumns, t.completed);
    const col = colMap.get(colId);
    return col ? !col.isDone : !t.completed;
  });

  const chosenCol =
    incompleteTodos.length > 0
      ? pickBestColumn(incompleteTodos)
      : pickBestColumn(todos);

  return chosenCol?.color || null;
}

export function resolveGisFeatureVisualStyle(
  layer: Pick<GisLayer, 'todoSyncEnabled' | 'color' | 'completedColor' | 'opacity'>,
  status: GisFeatureTodoStatus,
  options?: {
    matchedTodos?: readonly (TodoItem | GisMatchedTodo)[];
    kanbanColumns?: readonly KanbanColumn[];
  }
): GisFeatureVisualStyle {
  if (!layer.todoSyncEnabled) {
    return {
      color: layer.color,
      opacity: layer.opacity,
      fillOpacity: layer.opacity * 0.4,
    };
  }
  if (status !== 'unregistered' && options?.matchedTodos && options?.kanbanColumns) {
    const kanbanColor = resolveKanbanColorForMatchedTodos(
      options.matchedTodos,
      options.kanbanColumns
    );
    if (kanbanColor) {
      return {
        color: kanbanColor,
        opacity: layer.opacity,
        fillOpacity: status === 'completed' ? layer.opacity * 0.45 : layer.opacity * 0.4,
      };
    }
  }
  if (status === 'completed') {
    return {
      color: layer.completedColor || DEFAULT_GIS_COMPLETED_COLOR,
      opacity: layer.opacity,
      fillOpacity: layer.opacity * 0.45,
    };
  }
  if (status === 'incomplete') {
    return {
      color: layer.color,
      opacity: layer.opacity,
      fillOpacity: layer.opacity * 0.4,
    };
  }
  return {
    color: GIS_UNREGISTERED_COLOR,
    opacity: Math.max(0.25, layer.opacity * 0.55),
    fillOpacity: Math.max(0.1, layer.opacity * 0.2),
  };
}

export function shouldShowGisFeatureForKanbanFilter(
  layer: Pick<GisLayer, 'todoSyncEnabled'>,
  matchedTodos: readonly (TodoItem | GisMatchedTodo)[] | undefined,
  kanbanColumns: readonly KanbanColumn[] | undefined,
  selectedKanbanColumnIds: ReadonlySet<string> | undefined
): boolean {
  if (!selectedKanbanColumnIds || selectedKanbanColumnIds.size === 0) {
    return true;
  }
  if (!layer.todoSyncEnabled) {
    return true;
  }
  if (!matchedTodos || matchedTodos.length === 0) {
    return false;
  }

  const colIdSet =
    kanbanColumns && kanbanColumns.length > 0
      ? new Set(kanbanColumns.map((c) => c.id))
      : null;

  for (const item of matchedTodos) {
    const todo = 'todo' in item ? item.todo : item;
    const colId =
      colIdSet && !colIdSet.has(todo.kanbanColumnId)
        ? resolveKanbanColumnId(kanbanColumns!, todo.completed)
        : todo.kanbanColumnId;
    if (selectedKanbanColumnIds.has(colId)) {
      return true;
    }
  }
  return false;
}
