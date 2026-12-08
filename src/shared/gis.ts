import type { MunicipalityProjection } from '../data/municipalities/loader.ts';
import type { GisFeature, GisGeometryType } from './types.ts';

export type LonLat = [number, number];
export type PointProjector = (lonLat: LonLat) => [number, number];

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

// Calibrated affine transforms into JapanMap's inner <g> coordinate space
const JAPAN_MAINLAND_TRANSFORM = {
  sx: 50.066916959979835,
  sy: 49.41406280448855,
  ox: -6377.283584825374,
  oy: 2543.716107418971,
};

const JAPAN_OKINAWA_TRANSFORM = {
  sx: 36.793477480010026,
  sy: 30.197024610537806,
  ox: -4471.165154344273,
  oy: 1070.4099271379398,
};

function isOkinawaArea(lon: number, lat: number): boolean {
  return lat < 28.0 && lon < 132.0;
}

export function projectJapanPoint([lon, lat]: LonLat): [number, number] {
  const my = -mercatorYDeg(lat);
  const t = isOkinawaArea(lon, lat)
    ? JAPAN_OKINAWA_TRANSFORM
    : JAPAN_MAINLAND_TRANSFORM;
  return [lon * t.sx + t.ox, my * t.sy + t.oy];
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
