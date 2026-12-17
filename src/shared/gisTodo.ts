import { JAPAN_MAP_PREFECTURES } from '../data/japanMapData.ts';
import { getAreasForMapType } from './areas.ts';
import {
  projectJapanPoint,
  projectWorldPoint,
  type LonLat,
  type PointProjector,
} from './gis.ts';
import type {
  AreaRecord,
  AreaSettingInput,
  GisFeature,
  GisGeometry,
  GisLayer,
  MapType,
  TodoGeometrySource,
} from './types.ts';

type Ring = Array<[number, number]>;

interface AreaShape {
  code: string;
  rings: Ring[];
}

function parseNumberPairs(raw: string, tx: number, ty: number): Ring {
  const nums = raw.match(/-?\d+(?:\.\d+)?/g);
  if (!nums) return [];
  const ring: Ring = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    ring.push([Number(nums[i]) + tx, Number(nums[i + 1]) + ty]);
  }
  return ring;
}

function parseSvgPathRings(d: string, tx: number, ty: number): Ring[] {
  const rings: Ring[] = [];
  const subpaths = d.split(/[Zz]/);
  for (const sub of subpaths) {
    const trimmed = sub.trim();
    if (!trimmed) continue;
    const ring = parseNumberPairs(trimmed, tx, ty);
    if (ring.length >= 3) {
      rings.push(ring);
    }
  }
  return rings;
}

function parseTranslate(transform: string): [number, number] {
  const match = /translate\(([-\d.]+),\s*([-\d.]+)\)/.exec(transform);
  if (!match) return [0, 0];
  return [Number(match[1]), Number(match[2])];
}

let cachedJapanShapes: AreaShape[] | null = null;
let cachedWorldShapes: AreaShape[] | null = null;

function getJapanShapes(): AreaShape[] {
  if (cachedJapanShapes) return cachedJapanShapes;
  cachedJapanShapes = JAPAN_MAP_PREFECTURES.map((pref) => {
    const [tx, ty] = parseTranslate(pref.transform);
    const rings: Ring[] = [];
    for (const poly of pref.polygons) {
      const ring = parseNumberPairs(poly, tx, ty);
      if (ring.length >= 3) rings.push(ring);
    }
    for (const d of pref.paths) {
      rings.push(...parseSvgPathRings(d, tx, ty));
    }
    return { code: String(pref.code), rings };
  });
  return cachedJapanShapes;
}

async function getWorldShapes(): Promise<AreaShape[]> {
  if (cachedWorldShapes) return cachedWorldShapes;
  const { WORLD_MAP_COUNTRIES } = await import('../data/worldMapData.ts');
  cachedWorldShapes = WORLD_MAP_COUNTRIES.map((country) => {
    const rings: Ring[] = [];
    for (const d of country.paths) {
      rings.push(...parseSvgPathRings(d, 0, 0));
    }
    return { code: country.code, rings };
  });
  return cachedWorldShapes;
}

function pointInRing(px: number, py: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function findAreaCodeBySvgPoint(
  px: number,
  py: number,
  shapes: AreaShape[],
  maxFallbackDist = 14
): string | null {
  for (const shape of shapes) {
    for (const ring of shape.rings) {
      if (pointInRing(px, py, ring)) {
        return shape.code;
      }
    }
  }

  let bestCode: string | null = null;
  let bestDist2 = maxFallbackDist * maxFallbackDist;
  for (const shape of shapes) {
    for (const ring of shape.rings) {
      for (const [rx, ry] of ring) {
        const dx = px - rx;
        const dy = py - ry;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDist2) {
          bestDist2 = d2;
          bestCode = shape.code;
        }
      }
    }
  }
  return bestCode;
}

export function getFeatureRepresentativeLonLat(feature: GisFeature): LonLat | null {
  const { type, coordinates } = feature.geometry;
  if (type === 'Point') {
    return coordinates as LonLat;
  }
  if (type === 'MultiPoint') {
    const pts = coordinates as LonLat[];
    return pts[0] ?? null;
  }
  if (type === 'LineString') {
    const line = coordinates as LonLat[];
    if (line.length === 0) return null;
    return line[Math.floor(line.length / 2)];
  }
  if (type === 'MultiLineString') {
    const lines = coordinates as LonLat[][];
    const first = lines[0];
    if (!first || first.length === 0) return null;
    return first[Math.floor(first.length / 2)];
  }
  if (type === 'Polygon') {
    const ring = (coordinates as LonLat[][])[0];
    if (!ring || ring.length === 0) return null;
    let sx = 0;
    let sy = 0;
    for (const [lon, lat] of ring) {
      sx += lon;
      sy += lat;
    }
    return [sx / ring.length, sy / ring.length];
  }
  if (type === 'MultiPolygon') {
    const ring = (coordinates as LonLat[][][])[0]?.[0];
    if (!ring || ring.length === 0) return null;
    let sx = 0;
    let sy = 0;
    for (const [lon, lat] of ring) {
      sx += lon;
      sy += lat;
    }
    return [sx / ring.length, sy / ring.length];
  }
  return null;
}

const JAPAN_PREF_PROP_KEYS = [
  'prefecture',
  'pref',
  'pref_name',
  'prefCode',
  'pref_code',
  '都道府県',
  '都道府県名',
  'N03_001',
  'addr:province',
  'state',
];

const WORLD_COUNTRY_PROP_KEYS = [
  'country',
  'country_name',
  'countryCode',
  'country_code',
  '国',
  '国名',
  'iso',
  'ISO_A2',
  'ISO_A3',
];

export function detectAreaCodeFromProperties(
  feature: GisFeature,
  mapType: MapType
): string | null {
  const areas = getAreasForMapType(mapType);
  const propKeys =
    mapType === 'japan' ? JAPAN_PREF_PROP_KEYS : WORLD_COUNTRY_PROP_KEYS;
  const props = feature.properties ?? {};

  for (const key of propKeys) {
    const raw = props[key];
    if (raw === undefined || raw === null) continue;
    const text = String(raw).trim();
    if (!text) continue;

    if (mapType === 'japan') {
      const normalizedNum = /^\d{1,2}$/.test(text) ? String(Number(text)) : null;
      const found = areas.find(
        (a) =>
          a.code === normalizedNum ||
          a.name === text ||
          a.shortName === text ||
          text.startsWith(a.name)
      );
      if (found) return found.code;
    } else {
      const upper = text.toUpperCase();
      const found = areas.find(
        (a) =>
          a.code.toUpperCase() === upper ||
          a.name === text ||
          a.shortName === text
      );
      if (found) return found.code;
    }
  }
  return null;
}

export interface GisTodoDraftItem {
  featureId: string;
  areaCode: string | null;
  detectedBy: 'property' | 'coordinate' | 'none';
  feature: GisFeature;
}

export async function detectAreasForGisLayer(
  layer: GisLayer,
  mapType: MapType
): Promise<GisTodoDraftItem[]> {
  const shapes =
    mapType === 'japan' ? getJapanShapes() : await getWorldShapes();
  const projector: PointProjector =
    mapType === 'japan' ? projectJapanPoint : projectWorldPoint;

  return layer.features.map((feature) => {
    const byProp = detectAreaCodeFromProperties(feature, mapType);
    if (byProp) {
      return {
        featureId: feature.id,
        areaCode: byProp,
        detectedBy: 'property' as const,
        feature,
      };
    }

    const lonLat = getFeatureRepresentativeLonLat(feature);
    if (lonLat) {
      const [lon, lat] = lonLat;
      if (
        mapType === 'japan' &&
        lat >= 24.0 &&
        lat <= 27.9 &&
        lon >= 122.5 &&
        lon <= 131.5
      ) {
        return {
          featureId: feature.id,
          areaCode: '47',
          detectedBy: 'coordinate' as const,
          feature,
        };
      }
      const [px, py] = projector(lonLat);
      const byCoord = findAreaCodeBySvgPoint(px, py, shapes);
      if (byCoord) {
        return {
          featureId: feature.id,
          areaCode: byCoord,
          detectedBy: 'coordinate' as const,
          feature,
        };
      }
    }

    return {
      featureId: feature.id,
      areaCode: null,
      detectedBy: 'none' as const,
      feature,
    };
  });
}

export function buildMergedAreaSettingsForGisTodos(
  items: Array<{
    areaCode: string;
    title: string;
    memo: string;
    subAreaPath?: string;
    featureId?: string;
    geometry?: GisGeometry | null;
    geometrySource?: TodoGeometrySource | null;
  }>,
  existingRecords: Record<string, AreaRecord>
): {
  areaSettings: Record<string, AreaSettingInput>;
  addedCount: number;
  skippedCount: number;
  affectedAreaCount: number;
  featureTodoLinks: Array<{ featureId: string; todoId: string }>;
} {
  const grouped = new Map<
    string,
    Array<{
      title: string;
      memo: string;
      subAreaPath?: string;
      featureId?: string;
      geometry?: GisGeometry | null;
      geometrySource?: TodoGeometrySource | null;
    }>
  >();
  for (const item of items) {
    const trimmedTitle = item.title.trim().slice(0, 200);
    if (!item.areaCode || !trimmedTitle) continue;
    let list = grouped.get(item.areaCode);
    if (!list) {
      list = [];
      grouped.set(item.areaCode, list);
    }
    list.push({
      title: trimmedTitle,
      memo: item.memo.trim().slice(0, 1000),
      ...(item.subAreaPath ? { subAreaPath: item.subAreaPath } : {}),
      featureId: item.featureId,
      ...(item.geometry !== undefined ? { geometry: item.geometry } : {}),
      ...(item.geometrySource !== undefined
        ? { geometrySource: item.geometrySource }
        : {}),
    });
  }

  const areaSettings: Record<string, AreaSettingInput> = {};
  const featureTodoLinks: Array<{ featureId: string; todoId: string }> = [];
  let addedCount = 0;
  let skippedCount = 0;

  for (const [areaCode, additions] of grouped.entries()) {
    const existingTodos = existingRecords[areaCode]?.todos ?? [];
    const existingByTitle = new Map<string, string>();
    for (const t of existingTodos) {
      const key = t.title.trim();
      if (key && !existingByTitle.has(key)) {
        existingByTitle.set(key, t.id);
      }
    }
    const mergedTodos = existingTodos.map((t) => ({
      id: t.id,
      title: t.title,
      memo: t.memo,
      ...(t.subAreaPath !== undefined ? { subAreaPath: t.subAreaPath } : {}),
      ...(t.targetDate !== undefined ? { targetDate: t.targetDate } : {}),
    }));

    let addedForArea = 0;
    for (const add of additions) {
      const existingId = existingByTitle.get(add.title);
      if (existingId) {
        if (add.featureId) {
          featureTodoLinks.push({ featureId: add.featureId, todoId: existingId });
        }
        skippedCount++;
        continue;
      }
      const newTodoId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `gis-todo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      existingByTitle.set(add.title, newTodoId);
      if (add.featureId) {
        featureTodoLinks.push({ featureId: add.featureId, todoId: newTodoId });
      }
      mergedTodos.push({
        id: newTodoId,
        title: add.title,
        memo: add.memo,
        ...(add.subAreaPath ? { subAreaPath: add.subAreaPath } : {}),
        ...(add.geometry !== undefined ? { geometry: add.geometry } : {}),
        ...(add.geometrySource !== undefined
          ? { geometrySource: add.geometrySource }
          : {}),
      });
      addedCount++;
      addedForArea++;
    }

    if (addedForArea > 0) {
      areaSettings[areaCode] = { todos: mergedTodos };
    }
  }

  return {
    areaSettings,
    addedCount,
    skippedCount,
    affectedAreaCount: Object.keys(areaSettings).length,
    featureTodoLinks,
  };
}
