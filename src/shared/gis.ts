import {
  JAPAN_MAP_MAINLAND_PROJECTION,
  JAPAN_MAP_OKINAWA_PROJECTION,
  JAPAN_MAP_PREFECTURES,
} from '../data/japanMapData.ts';
import type { MunicipalityProjection } from '../data/municipalities/loader.ts';
import { WORLD_MAP_COUNTRIES } from '../data/worldMapData.ts';
import { resolveKanbanColumnId } from './kanban.ts';
import type {
  AreaRecord,
  GisBBox,
  GisFeature,
  GisGeometry,
  GisGeometryType,
  GisLayer,
  KanbanColumn,
  TodoFeatureCheck,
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

export interface MercatorProjectionParams {
  minX: number;
  minY: number;
  scale: number;
  offsetX: number;
  offsetY: number;
}

export interface SvgAffineTransform {
  translateX: number;
  translateY: number;
  scale: number;
}

/**
 * 同一のメルカトル式（x = offsetX + (lon - minX) * scale, y = offsetY + (-mercatorYDeg(lat) - minY) * scale）
 * を持つ2つの投影パラメータ間で、source 上の SVG 座標を target 上の SVG 座標に変換する
 * 相似変換 `translate(translateX, translateY) scale(scale)` を計算する。
 */
export function computeMercatorToMercatorTransform(
  source: MercatorProjectionParams,
  target: MercatorProjectionParams
): SvgAffineTransform {
  const scale = target.scale / source.scale;
  const translateX =
    target.offsetX -
    scale * source.offsetX +
    (source.minX - target.minX) * target.scale;
  const translateY =
    target.offsetY -
    scale * source.offsetY +
    (source.minY - target.minY) * target.scale;
  return { translateX, translateY, scale };
}

/**
 * 指定された経度・緯度 BBox を width x height (余白 padding) の SVG 領域に収める
 * MunicipalityProjection 互換のメルカトル投影パラメータを生成する。
 */
export function buildMercatorProjectionForBBox(
  bbox: [number, number, number, number],
  width: number,
  height: number,
  padding = 48
): MunicipalityProjection {
  const [minLng, minLat, maxLng, maxLat] = bbox;
  const minY = -mercatorYDeg(maxLat);
  const maxY = -mercatorYDeg(minLat);
  const rawSpanLng = Math.max(0, maxLng - minLng);
  const rawSpanY = Math.max(0, maxY - minY);
  const spanLng = Math.max(1e-5, rawSpanLng);
  const spanY = Math.max(1e-5, rawSpanY);
  const availW = Math.max(1, width - padding * 2);
  const availH = Math.max(1, height - padding * 2);
  const scale = Math.min(availW / spanLng, availH / spanY);
  const offsetX = (width - rawSpanLng * scale) / 2;
  const offsetY = (height - rawSpanY * scale) / 2;
  return {
    minX: minLng,
    minY,
    scale,
    offsetX,
    offsetY,
  };
}

export interface SvgBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface ClippedLabelPlacement {
  x: number;
  y: number;
  visibleArea: number;
}

/**
 * SVG の viewBox 文字列 ("x y w h") を矩形範囲に変換する。
 */
export function parseSvgViewBox(viewBox: string): SvgBounds {
  const parts = viewBox
    .trim()
    .split(/[\s,]+/)
    .filter((s) => s.length > 0)
    .map(Number);
  if (parts.length < 4 || parts.slice(0, 4).some((n) => !Number.isFinite(n))) {
    return { minX: 0, minY: 0, maxX: 800, maxY: 600 };
  }
  const [x, y, w, h] = parts;
  if (w <= 0 || h <= 0) {
    return { minX: 0, minY: 0, maxX: 800, maxY: 600 };
  }
  return { minX: x, minY: y, maxX: x + w, maxY: y + h };
}

/**
 * 基準の SVG viewBox 文字列に対して、zoom 倍率と SVG 座標単位の pan オフセットを適用した
 * viewBox 文字列 ("vx vy vw vh") を返す。
 */
export function computeZoomedViewBox(
  baseViewBox: string,
  zoom: number,
  pan: { x: number; y: number }
): string {
  const bounds = parseSvgViewBox(baseViewBox);
  const baseWidth = bounds.maxX - bounds.minX;
  const baseHeight = bounds.maxY - bounds.minY;
  const safeZoom = Number.isFinite(zoom) && zoom > 1 ? zoom : 1;
  const vw = baseWidth / safeZoom;
  const vh = baseHeight / safeZoom;
  const centerX = bounds.minX + baseWidth / 2 - pan.x;
  const centerY = bounds.minY + baseHeight / 2 - pan.y;
  const vx = centerX - vw / 2;
  const vy = centerY - vh / 2;
  return `${vx} ${vy} ${vw} ${vh}`;
}

function computeRingAreaAndCentroid(
  ring: readonly [number, number][]
): { area: number; cx: number; cy: number } {
  const n = ring.length;
  if (n === 0) return { area: 0, cx: 0, cy: 0 };
  let area2 = 0;
  let cxAcc = 0;
  let cyAcc = 0;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[(i + 1) % n];
    const cross = xi * yj - xj * yi;
    area2 += cross;
    cxAcc += (xi + xj) * cross;
    cyAcc += (yi + yj) * cross;
    sumX += xi;
    sumY += yi;
  }
  if (Math.abs(area2) < 1e-9) {
    return { area: 0, cx: sumX / n, cy: sumY / n };
  }
  return {
    area: Math.abs(area2) / 2,
    cx: cxAcc / (3 * area2),
    cy: cyAcc / (3 * area2),
  };
}

function parseSvgPathOuterRing(d: string): [number, number][] | null {
  const segments = d.split(/(?=[Mm])/).filter((s) => s.trim().length > 0);
  let bestRing: [number, number][] | null = null;
  let bestArea = -1;

  for (const seg of segments) {
    const coords: [number, number][] = [];
    const regex = /(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(seg)) !== null) {
      const x = Number(match[1]);
      const y = Number(match[2]);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        coords.push([x, y]);
      }
    }
    if (coords.length > 1) {
      const first = coords[0];
      const last = coords[coords.length - 1];
      if (first[0] === last[0] && first[1] === last[1]) {
        coords.pop();
      }
    }
    if (coords.length < 3) continue;
    const { area } = computeRingAreaAndCentroid(coords);
    if (area > bestArea) {
      bestArea = area;
      bestRing = coords;
    }
  }

  return bestRing;
}

function clipRingToEdge(
  ring: readonly [number, number][],
  inside: (p: [number, number]) => boolean,
  intersect: (a: [number, number], b: [number, number]) => [number, number]
): [number, number][] {
  if (ring.length === 0) return [];
  const out: [number, number][] = [];
  let prev = ring[ring.length - 1];
  for (const curr of ring) {
    const currIn = inside(curr);
    const prevIn = inside(prev);
    if (currIn) {
      if (!prevIn) {
        out.push(intersect(prev, curr));
      }
      out.push(curr);
    } else if (prevIn) {
      out.push(intersect(prev, curr));
    }
    prev = curr;
  }
  return out;
}

function clipRingToRect(
  ring: readonly [number, number][],
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): [number, number][] {
  let clipped = clipRingToEdge(
    ring,
    (p) => p[0] >= minX,
    (a, b) => {
      if (b[0] === a[0]) return [minX, a[1]];
      const t = (minX - a[0]) / (b[0] - a[0]);
      return [minX, a[1] + (b[1] - a[1]) * t];
    }
  );
  clipped = clipRingToEdge(
    clipped,
    (p) => p[0] <= maxX,
    (a, b) => {
      if (b[0] === a[0]) return [maxX, a[1]];
      const t = (maxX - a[0]) / (b[0] - a[0]);
      return [maxX, a[1] + (b[1] - a[1]) * t];
    }
  );
  clipped = clipRingToEdge(
    clipped,
    (p) => p[1] >= minY,
    (a, b) => {
      if (b[1] === a[1]) return [a[0], minY];
      const t = (minY - a[1]) / (b[1] - a[1]);
      return [a[0] + (b[0] - a[0]) * t, minY];
    }
  );
  clipped = clipRingToEdge(
    clipped,
    (p) => p[1] <= maxY,
    (a, b) => {
      if (b[1] === a[1]) return [a[0], maxY];
      const t = (maxY - a[1]) / (b[1] - a[1]);
      return [a[0] + (b[0] - a[0]) * t, maxY];
    }
  );
  return clipped;
}

function isPointInRing(
  px: number,
  py: number,
  ring: readonly [number, number][]
): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect =
      yi > py !== yj > py &&
      px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function findInteriorScanlinePoint(
  ring: readonly [number, number][]
): [number, number] {
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [, y] of ring) {
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  let bestSpan = -1;
  let bestPoint: [number, number] = ring[0];
  for (let step = 1; step <= 7; step++) {
    const y = minY + ((maxY - minY) * step) / 8;
    const xs: number[] = [];
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y)) {
        xs.push(xi + ((y - yi) * (xj - xi)) / (yj - yi));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const span = xs[k + 1] - xs[k];
      if (span > bestSpan) {
        bestSpan = span;
        bestPoint = [(xs[k] + xs[k + 1]) / 2, y];
      }
    }
  }
  return bestPoint;
}

/**
 * 背景ポリゴン群（SVG パス文字列配列）を transform で変換し、bounds 内側余白でクリップした上で
 * 可視面積が最大のポリゴン内部にラベル表示位置を算出する。
 */
export function computeVisibleLabelPointForSvgPaths(
  paths: readonly string[],
  transform: SvgAffineTransform,
  bounds: SvgBounds,
  options?: {
    preferredPoint?: [number, number];
    minVisibleArea?: number;
    edgeMargin?: number;
  }
): ClippedLabelPlacement | null {
  const edgeMargin = options?.edgeMargin ?? 28;
  const minVisibleArea = options?.minVisibleArea ?? 600;
  const marginX = Math.min(edgeMargin, (bounds.maxX - bounds.minX) * 0.25);
  const marginY = Math.min(edgeMargin, (bounds.maxY - bounds.minY) * 0.25);
  const clipMinX = bounds.minX + marginX;
  const clipMaxX = bounds.maxX - marginX;
  const clipMinY = bounds.minY + marginY;
  const clipMaxY = bounds.maxY - marginY;

  if (options?.preferredPoint) {
    const [px, py] = options.preferredPoint;
    if (
      Number.isFinite(px) &&
      Number.isFinite(py) &&
      px >= clipMinX &&
      px <= clipMaxX &&
      py >= clipMinY &&
      py <= clipMaxY
    ) {
      return { x: px, y: py, visibleArea: Math.max(minVisibleArea, 1) };
    }
  }

  let bestClipped: [number, number][] | null = null;
  let bestArea = 0;
  let bestCx = 0;
  let bestCy = 0;

  for (const d of paths) {
    const rawRing = parseSvgPathOuterRing(d);
    if (!rawRing) continue;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const ring: [number, number][] = rawRing.map(([rx, ry]) => {
      const tx = rx * transform.scale + transform.translateX;
      const ty = ry * transform.scale + transform.translateY;
      if (tx < minX) minX = tx;
      if (ty < minY) minY = ty;
      if (tx > maxX) maxX = tx;
      if (ty > maxY) maxY = ty;
      return [tx, ty];
    });

    if (
      maxX < clipMinX ||
      minX > clipMaxX ||
      maxY < clipMinY ||
      minY > clipMaxY
    ) {
      continue;
    }

    const clipped = clipRingToRect(ring, clipMinX, clipMinY, clipMaxX, clipMaxY);
    if (clipped.length < 3) continue;

    const { area, cx, cy } = computeRingAreaAndCentroid(clipped);
    if (area >= minVisibleArea && area > bestArea) {
      bestArea = area;
      bestClipped = clipped;
      bestCx = cx;
      bestCy = cy;
    }
  }

  if (!bestClipped) return null;

  if (isPointInRing(bestCx, bestCy, bestClipped)) {
    return { x: bestCx, y: bestCy, visibleArea: bestArea };
  }
  const [ix, iy] = findInteriorScanlinePoint(bestClipped);
  return { x: ix, y: iy, visibleArea: bestArea };
}

/**
 * SVG パス群を transform で変換した外接矩形が、bounds（+ 余白 margin）と交差するか判定する。
 * 画面外の背景ポリゴンを DOM から除外するカリングに使用する。
 */
export function doesTransformedSvgPathsIntersectBounds(
  paths: readonly string[],
  transform: SvgAffineTransform,
  bounds: SvgBounds,
  margin = 180
): boolean {
  const minBoundX = bounds.minX - margin;
  const minBoundY = bounds.minY - margin;
  const maxBoundX = bounds.maxX + margin;
  const maxBoundY = bounds.maxY + margin;

  for (const d of paths) {
    const rawRing = parseSvgPathOuterRing(d);
    if (!rawRing) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [rx, ry] of rawRing) {
      const tx = rx * transform.scale + transform.translateX;
      const ty = ry * transform.scale + transform.translateY;
      if (tx < minX) minX = tx;
      if (ty < minY) minY = ty;
      if (tx > maxX) maxX = tx;
      if (ty > maxY) maxY = ty;
    }
    if (
      maxX >= minBoundX &&
      minX <= maxBoundX &&
      maxY >= minBoundY &&
      minY <= maxBoundY
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 親コンテナの CSS scale(zoom) 拡大時に SVG ユーザー単位の線幅・文字サイズへ掛ける倍率を返す。
 * 見た目上の倍率は maxVisualScale を上限とし、zoom で割ることで頭打ちを実現する。
 */
export function computeZoomCappedScale(
  zoom: number,
  maxVisualScale: number
): number {
  const safeZoom = Number.isFinite(zoom) && zoom > 1 ? zoom : 1;
  const safeCap =
    Number.isFinite(maxVisualScale) && maxVisualScale >= 1 ? maxVisualScale : 1;
  const visualScale = Math.min(safeCap, Math.sqrt(safeZoom));
  return visualScale / safeZoom;
}

function computeZoomCappedSize(
  baseSize: number,
  zoom: number,
  maxVisualScale: number
): number {
  if (!Number.isFinite(baseSize) || baseSize <= 0) {
    return 0;
  }
  return baseSize * computeZoomCappedScale(zoom, maxVisualScale);
}

/**
 * 親コンテナの CSS scale(zoom) 拡大時でもポリゴン枠線が際限なく太くならないよう、
 * 見た目上の太さ上限を maxVisualScale 倍（既定 1.5 倍）に抑えた SVG strokeWidth を返す。
 */
export function computeZoomCappedStrokeWidth(
  baseWidth: number,
  zoom: number,
  maxVisualScale = 1.5
): number {
  return computeZoomCappedSize(baseWidth, zoom, maxVisualScale);
}

/**
 * 親コンテナの CSS scale(zoom) 拡大時でもラベル文字が際限なく大きくならないよう、
 * 見た目上のサイズ上限を maxVisualScale 倍（既定 1.6 倍）に抑えた SVG fontSize を返す。
 */
export function computeZoomCappedFontSize(
  baseFontSize: number,
  zoom: number,
  maxVisualScale = 1.6
): number {
  return computeZoomCappedSize(baseFontSize, zoom, maxVisualScale);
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
  allMatchedTodos?: GisMatchedTodo[];
  matchedVia?: 'direct' | 'polygon';
}

export interface GisTodoPolygonIndexEntry {
  areaCode: string;
  areaName: string;
  todo: TodoItem;
  bbox: GisBBox;
  area: number;
}

export function makeTodoFeatureCheckKey(
  todoId: string,
  layerId: string,
  featureId: string
): string {
  return `${todoId}::${layerId}::${featureId}`;
}

export function buildTodoFeatureCheckSet(
  checks?: readonly TodoFeatureCheck[]
): Set<string> {
  const set = new Set<string>();
  if (!checks) return set;
  for (const c of checks) {
    if (c.completed) {
      set.add(makeTodoFeatureCheckKey(c.todoId, c.layerId, c.featureId));
    }
  }
  return set;
}

export function buildPolygonTodoIndex(
  records: Record<string, AreaRecord>
): GisTodoPolygonIndexEntry[] {
  const entries: GisTodoPolygonIndexEntry[] = [];
  for (const record of Object.values(records)) {
    for (const todo of record.todos) {
      if (
        !todo.geometry ||
        (todo.geometry.type !== 'Polygon' &&
          todo.geometry.type !== 'MultiPolygon')
      ) {
        continue;
      }
      const bbox = todo.geometryBBox ?? computeGeometryBBox(todo.geometry);
      if (!bbox) continue;
      const area = computeGeometryApproxArea(todo.geometry);
      entries.push({
        areaCode: record.areaCode,
        areaName: record.areaName,
        todo,
        bbox,
        area,
      });
    }
  }
  entries.sort((a, b) => a.area - b.area);
  return entries;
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
  restrictAreaCode?: string,
  options?: {
    layerId?: string;
    polygonTodos?: readonly GisTodoPolygonIndexEntry[];
    completedCheckKeys?: ReadonlySet<string>;
  }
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

  if (matchedTodos.length > 0) {
    const allCompleted = matchedTodos.every((m) => m.todo.completed);
    return {
      status: allCompleted ? 'completed' : 'incomplete',
      matchTitle,
      matchedTodos,
      allMatchedTodos: matchedTodos,
      matchedVia: 'direct',
    };
  }

  if (options?.polygonTodos && options.polygonTodos.length > 0) {
    const overlappingEntries = options.polygonTodos.filter(
      (entry) =>
        entry.todo.geometry &&
        isGeometryContainedInPolygon(
          feature.geometry,
          entry.todo.geometry,
          entry.bbox
        )
    );
    const scopedEntries =
      restrictAreaCode &&
      overlappingEntries.some((e) => e.areaCode === restrictAreaCode)
        ? overlappingEntries.filter((e) => e.areaCode === restrictAreaCode)
        : overlappingEntries;

    if (scopedEntries.length > 0) {
      const minArea = scopedEntries[0].area;
      const minSource = scopedEntries[0].todo.geometrySource;
      const primaryEntries = scopedEntries.filter(
        (e) =>
          e.area <= Math.max(minArea * 1.05, 1e-12) &&
          (!minSource || !e.todo.geometrySource || e.todo.geometrySource === minSource)
      );
      const primaryMatches: GisMatchedTodo[] = primaryEntries.map((e) => ({
        areaCode: e.areaCode,
        areaName: e.areaName,
        todo: e.todo,
      }));
      const allPolygonMatches: GisMatchedTodo[] = scopedEntries.map((e) => ({
        areaCode: e.areaCode,
        areaName: e.areaName,
        todo: e.todo,
      }));
      const isItemCompleted = (m: GisMatchedTodo): boolean => {
        if (m.todo.completed) return true;
        if (options.layerId && options.completedCheckKeys && feature.id) {
          return options.completedCheckKeys.has(
            makeTodoFeatureCheckKey(m.todo.id, options.layerId, feature.id)
          );
        }
        return false;
      };
      const allCompleted = primaryMatches.every(isItemCompleted);
      return {
        status: allCompleted ? 'completed' : 'incomplete',
        matchTitle,
        matchedTodos: primaryMatches,
        allMatchedTodos: allPolygonMatches,
        matchedVia: 'polygon',
      };
    }
  }

  return { status: 'unregistered', matchTitle, matchedTodos: [] };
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
  if (status === 'completed') {
    const doneColumnColor = options?.kanbanColumns?.find((c) => c.isDone)?.color;
    return {
      color:
        doneColumnColor ||
        layer.completedColor ||
        DEFAULT_GIS_COMPLETED_COLOR,
      opacity: layer.opacity,
      fillOpacity: layer.opacity * 0.45,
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
        fillOpacity: layer.opacity * 0.4,
      };
    }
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

export interface TownBlockLayerScope {
  prefName: string;
  muniName: string;
}

export function getTownBlockLayerScope(
  layer: Pick<GisLayer, 'name' | 'features'>
): TownBlockLayerScope | null {
  if (layer.features.length === 0) {
    return null;
  }

  for (const feat of layer.features) {
    if (
      feat.geometry.type !== 'Polygon' &&
      feat.geometry.type !== 'MultiPolygon'
    ) {
      return null;
    }
  }

  const firstProps = layer.features[0]?.properties ?? {};
  const prefName =
    typeof firstProps.prefName === 'string'
      ? firstProps.prefName.trim()
      : typeof firstProps['都道府県'] === 'string'
      ? firstProps['都道府県'].trim()
      : '';
  const muniName =
    typeof firstProps.muniName === 'string'
      ? firstProps.muniName.trim()
      : typeof firstProps['市区町村'] === 'string'
      ? firstProps['市区町村'].trim()
      : '';

  if (!prefName || !muniName) {
    return null;
  }

  const hasLoaMarker =
    (typeof firstProps.loaUri === 'string' && firstProps.loaUri.trim().length > 0) ||
    firstProps.loaTownBlock === true ||
    layer.name.includes('町丁目') ||
    layer.name.includes('街区');

  if (!hasLoaMarker) {
    return null;
  }

  return { prefName, muniName };
}

export function isTownBlockGisLayer(
  layer: Pick<GisLayer, 'name' | 'features'>
): boolean {
  return getTownBlockLayerScope(layer) !== null;
}

export function findTownBlockLayersForMunicipality(
  layers: readonly GisLayer[],
  prefName: string,
  muniName: string
): GisLayer[] {
  const targetPref = prefName.trim();
  const targetMuni = muniName.trim();
  if (!targetPref || !targetMuni) return [];

  return layers.filter((layer) => {
    const scope = getTownBlockLayerScope(layer);
    return (
      scope !== null &&
      scope.prefName === targetPref &&
      scope.muniName === targetMuni
    );
  });
}

export function filterOutTownBlockLayers(layers: readonly GisLayer[]): GisLayer[] {
  return layers.filter((layer) => !isTownBlockGisLayer(layer));
}

function roundCoord5(val: number): number {
  return Math.round(val * 100000) / 100000;
}

export function unprojectMercatorPoint(
  [x, y]: readonly [number, number],
  projection: MercatorProjectionParams
): LonLat {
  const lon = projection.minX + (x - projection.offsetX) / projection.scale;
  const my = -(projection.minY + (y - projection.offsetY) / projection.scale);
  const latRad = 2 * Math.atan(Math.exp((my * Math.PI) / 180)) - Math.PI / 2;
  const lat = (latRad * 180) / Math.PI;
  return [
    roundCoord5(lon),
    roundCoord5(Math.max(-85.05, Math.min(85.05, lat))),
  ];
}

export function unprojectWorldPoint([sx, sy]: readonly [number, number]): LonLat {
  const x = ((sx - 600) / 580) * 2.74;
  const y = ((300 - sy) / 285) * 1.43;

  let phi = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, y / NE_B0));
  for (let i = 0; i < 12; i++) {
    const phi2 = phi * phi;
    const phi4 = phi2 * phi2;
    const f =
      phi *
        (NE_B0 +
          phi2 * (NE_B1 + phi2 * (NE_B2 + phi4 * (NE_B3 + phi2 * NE_B4)))) -
      y;
    const df =
      NE_B0 +
      3 * NE_B1 * phi2 +
      5 * NE_B2 * phi4 +
      9 * NE_B3 * phi4 * phi4 +
      11 * NE_B4 * phi4 * phi4 * phi2;
    if (Math.abs(df) < 1e-12) break;
    const delta = f / df;
    phi = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, phi - delta));
    if (Math.abs(delta) < 1e-11) break;
  }

  const phi2 = phi * phi;
  const phi4 = phi2 * phi2;
  const denom =
    NE_A0 + phi2 * (NE_A1 + phi2 * (NE_A2 + phi4 * (NE_A3 + phi2 * NE_A4)));
  const lam = denom !== 0 ? x / denom : 0;

  const lon = Math.max(-180, Math.min(180, (lam * 180) / Math.PI));
  const lat = Math.max(-90, Math.min(90, (phi * 180) / Math.PI));
  return [roundCoord5(lon), roundCoord5(lat)];
}

export function parseSvgPathRings(d: string): [number, number][][] {
  if (!d) return [];
  const segments = d.split(/(?=[Mm])/).filter((s) => s.trim().length > 0);
  const rings: [number, number][][] = [];
  for (const seg of segments) {
    const coords: [number, number][] = [];
    const regex = /(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(seg)) !== null) {
      const x = Number(match[1]);
      const y = Number(match[2]);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        coords.push([x, y]);
      }
    }
    if (coords.length > 1) {
      const first = coords[0];
      const last = coords[coords.length - 1];
      if (first[0] === last[0] && first[1] === last[1]) {
        coords.pop();
      }
    }
    if (coords.length >= 3) {
      rings.push(coords);
    }
  }
  return rings;
}

export function svgPathsToGeoJsonGeometry(
  paths: readonly string[],
  unproject: (pt: readonly [number, number]) => LonLat
): GisGeometry | null {
  const polygons: LonLat[][][] = [];
  for (const d of paths) {
    const rawRings = parseSvgPathRings(d);
    if (rawRings.length === 0) continue;
    const rings: LonLat[][] = [];
    for (const ring of rawRings) {
      const converted = ring.map((pt) => unproject(pt));
      if (converted.length < 3) continue;
      const first = converted[0];
      const last = converted[converted.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) {
        converted.push([first[0], first[1]]);
      }
      if (converted.length >= 4) {
        rings.push(converted);
      }
    }
    if (rings.length > 0) {
      polygons.push(rings);
    }
  }

  if (polygons.length === 0) return null;
  if (polygons.length === 1) {
    return {
      type: 'Polygon',
      coordinates: polygons[0],
    };
  }
  return {
    type: 'MultiPolygon',
    coordinates: polygons,
  };
}

export function buildPrefectureGeoJsonGeometry(prefCode: string): GisGeometry | null {
  const num = Number(prefCode);
  if (!Number.isInteger(num)) return null;
  const pref = JAPAN_MAP_PREFECTURES.find((p) => p.code === num);
  if (!pref) return null;
  const proj =
    num === 47 ? JAPAN_MAP_OKINAWA_PROJECTION : JAPAN_MAP_MAINLAND_PROJECTION;
  return svgPathsToGeoJsonGeometry(pref.paths, (pt) =>
    unprojectMercatorPoint(pt, proj)
  );
}

export function buildCountryGeoJsonGeometry(countryCode: string): GisGeometry | null {
  const code = countryCode.trim().toUpperCase();
  if (!code) return null;
  const country = WORLD_MAP_COUNTRIES.find((c) => c.code === code);
  if (!country) return null;
  return svgPathsToGeoJsonGeometry(country.paths, unprojectWorldPoint);
}

export function buildMunicipalityGeoJsonGeometry(
  paths: readonly string[],
  projection: MunicipalityProjection
): GisGeometry | null {
  return svgPathsToGeoJsonGeometry(paths, (pt) =>
    unprojectMercatorPoint(pt, projection)
  );
}

function isValidLonLat(coords: unknown): coords is LonLat {
  return (
    Array.isArray(coords) &&
    coords.length >= 2 &&
    typeof coords[0] === 'number' &&
    typeof coords[1] === 'number' &&
    Number.isFinite(coords[0]) &&
    Number.isFinite(coords[1])
  );
}

function isLonLatInRing(point: LonLat, ring: readonly LonLat[]): boolean {
  if (ring.length < 3) return false;
  const [px, py] = point;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect =
      yi > py !== yj > py &&
      px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function isLonLatInPolygonRings(
  point: LonLat,
  rings: readonly (readonly LonLat[])[]
): boolean {
  if (rings.length === 0) return false;
  if (!isLonLatInRing(point, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) {
    if (isLonLatInRing(point, rings[i])) {
      return false;
    }
  }
  return true;
}

function averageLonLatRing(ring: readonly LonLat[]): LonLat | null {
  if (ring.length === 0) return null;
  let sumLng = 0;
  let sumLat = 0;
  let count = 0;
  for (const pt of ring) {
    if (!isValidLonLat(pt)) continue;
    sumLng += pt[0];
    sumLat += pt[1];
    count += 1;
  }
  return count > 0 ? [sumLng / count, sumLat / count] : null;
}

export function getGeometryRepresentativeLonLat(
  geometry: GisGeometry
): LonLat | null {
  const { type, coordinates } = geometry;
  if (type === 'Point') {
    return isValidLonLat(coordinates) ? [coordinates[0], coordinates[1]] : null;
  }
  if (type === 'MultiPoint') {
    const pts = Array.isArray(coordinates) ? coordinates : [];
    const valid = pts.filter(isValidLonLat);
    return valid.length > 0 ? [valid[0][0], valid[0][1]] : null;
  }
  if (type === 'LineString') {
    const line = Array.isArray(coordinates) ? (coordinates as LonLat[]) : [];
    const valid = line.filter(isValidLonLat);
    if (valid.length === 0) return null;
    const mid = valid[Math.floor(valid.length / 2)];
    return [mid[0], mid[1]];
  }
  if (type === 'MultiLineString') {
    const lines = Array.isArray(coordinates) ? (coordinates as LonLat[][]) : [];
    for (const line of lines) {
      if (!Array.isArray(line)) continue;
      const valid = line.filter(isValidLonLat);
      if (valid.length > 0) {
        const mid = valid[Math.floor(valid.length / 2)];
        return [mid[0], mid[1]];
      }
    }
    return null;
  }
  if (type === 'Polygon') {
    const rings = Array.isArray(coordinates) ? (coordinates as LonLat[][]) : [];
    if (rings.length === 0 || !Array.isArray(rings[0])) return null;
    const avg = averageLonLatRing(rings[0]);
    if (avg && isLonLatInPolygonRings(avg, rings)) return avg;
    const bbox = computeGeometryBBox(geometry);
    if (bbox) {
      const center: LonLat = [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2];
      if (isLonLatInPolygonRings(center, rings)) return center;
    }
    const first = rings[0].find(isValidLonLat);
    return first ? [first[0], first[1]] : null;
  }
  if (type === 'MultiPolygon') {
    const polys = Array.isArray(coordinates) ? (coordinates as LonLat[][][]) : [];
    for (const rings of polys) {
      if (!Array.isArray(rings) || rings.length === 0 || !Array.isArray(rings[0])) {
        continue;
      }
      const avg = averageLonLatRing(rings[0]);
      if (avg && isLonLatInPolygonRings(avg, rings)) return avg;
      const first = rings[0].find(isValidLonLat);
      if (first) return [first[0], first[1]];
    }
    return null;
  }
  return null;
}

function ringShoelaceAbsArea(ring: readonly LonLat[]): number {
  if (ring.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    if (
      typeof x1 !== 'number' ||
      typeof y1 !== 'number' ||
      typeof x2 !== 'number' ||
      typeof y2 !== 'number'
    ) {
      continue;
    }
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

export function computeGeometryApproxArea(geometry: GisGeometry): number {
  const { type, coordinates } = geometry;
  if (type === 'Polygon') {
    const rings = Array.isArray(coordinates) ? (coordinates as LonLat[][]) : [];
    return rings[0] ? ringShoelaceAbsArea(rings[0]) : 0;
  }
  if (type === 'MultiPolygon') {
    const polys = Array.isArray(coordinates) ? (coordinates as LonLat[][][]) : [];
    let total = 0;
    for (const rings of polys) {
      if (Array.isArray(rings) && rings[0]) {
        total += ringShoelaceAbsArea(rings[0]);
      }
    }
    return total;
  }
  return 0;
}

function sampleRingOrLinePoints(
  points: readonly LonLat[],
  maxPoints: number,
  includeMidpoints = false
): LonLat[] {
  const valid = points.filter(isValidLonLat);
  if (valid.length === 0) return [];
  const expanded: LonLat[] = [];
  if (includeMidpoints && valid.length >= 2 && valid.length <= 200) {
    for (let i = 0; i < valid.length; i++) {
      expanded.push(valid[i]);
      if (i + 1 < valid.length) {
        expanded.push([
          (valid[i][0] + valid[i + 1][0]) / 2,
          (valid[i][1] + valid[i + 1][1]) / 2,
        ]);
      }
    }
  } else {
    expanded.push(...valid);
  }
  if (expanded.length <= maxPoints) return expanded;
  const step = Math.ceil(expanded.length / maxPoints);
  const sampled: LonLat[] = [];
  for (let i = 0; i < expanded.length; i += step) {
    sampled.push(expanded[i]);
  }
  return sampled;
}

function extractGeometrySampleLonLats(
  geometry: GisGeometry,
  maxTotal = 400
): LonLat[] {
  const { type, coordinates } = geometry;
  if (type === 'Point') {
    return isValidLonLat(coordinates) ? [[coordinates[0], coordinates[1]]] : [];
  }
  if (type === 'MultiPoint') {
    const pts = Array.isArray(coordinates) ? (coordinates as LonLat[]) : [];
    return sampleRingOrLinePoints(pts, maxTotal, false);
  }
  if (type === 'LineString') {
    const line = Array.isArray(coordinates) ? (coordinates as LonLat[]) : [];
    return sampleRingOrLinePoints(line, maxTotal, true);
  }
  if (type === 'MultiLineString') {
    const lines = Array.isArray(coordinates) ? (coordinates as LonLat[][]) : [];
    const perLine = Math.max(10, Math.floor(maxTotal / Math.max(1, lines.length)));
    const result: LonLat[] = [];
    for (const line of lines) {
      if (!Array.isArray(line)) continue;
      result.push(...sampleRingOrLinePoints(line, perLine, true));
      if (result.length >= maxTotal) break;
    }
    return result.slice(0, maxTotal);
  }
  if (type === 'Polygon') {
    const rings = Array.isArray(coordinates) ? (coordinates as LonLat[][]) : [];
    const outer = Array.isArray(rings[0]) ? rings[0] : [];
    return sampleRingOrLinePoints(outer, maxTotal, false);
  }
  if (type === 'MultiPolygon') {
    const polys = Array.isArray(coordinates) ? (coordinates as LonLat[][][]) : [];
    const perPoly = Math.max(10, Math.floor(maxTotal / Math.max(1, polys.length)));
    const result: LonLat[] = [];
    for (const rings of polys) {
      if (!Array.isArray(rings) || !Array.isArray(rings[0])) continue;
      result.push(...sampleRingOrLinePoints(rings[0], perPoly, false));
      if (result.length >= maxTotal) break;
    }
    return result.slice(0, maxTotal);
  }
  return [];
}

function isLonLatInPolygonGeometry(point: LonLat, polygon: GisGeometry): boolean {
  if (polygon.type === 'Polygon') {
    const rings = Array.isArray(polygon.coordinates)
      ? (polygon.coordinates as LonLat[][])
      : [];
    return isLonLatInPolygonRings(point, rings);
  }
  if (polygon.type === 'MultiPolygon') {
    const polys = Array.isArray(polygon.coordinates)
      ? (polygon.coordinates as LonLat[][][])
      : [];
    return polys.some(
      (rings) => Array.isArray(rings) && isLonLatInPolygonRings(point, rings)
    );
  }
  return false;
}

export function isGeometryContainedInPolygon(
  target: GisGeometry,
  polygon: GisGeometry,
  polygonBBox?: GisBBox | null
): boolean {
  if (polygon.type !== 'Polygon' && polygon.type !== 'MultiPolygon') {
    return false;
  }
  const polyBBox = polygonBBox ?? computeGeometryBBox(polygon);
  const targetBBox = computeGeometryBBox(target);
  if (polyBBox && targetBBox && !bboxesIntersect(polyBBox, targetBBox)) {
    return false;
  }

  const rep = getGeometryRepresentativeLonLat(target);
  if (rep && isLonLatInPolygonGeometry(rep, polygon)) {
    return true;
  }

  const samples = extractGeometrySampleLonLats(target);
  for (const pt of samples) {
    if (isLonLatInPolygonGeometry(pt, polygon)) {
      return true;
    }
  }

  if (target.type === 'Polygon' || target.type === 'MultiPolygon') {
    const polyRep = getGeometryRepresentativeLonLat(polygon);
    if (polyRep && isLonLatInPolygonGeometry(polyRep, target)) {
      return true;
    }
  }

  return false;
}

export interface TodoContainedGisFeature {
  layer: GisLayer;
  feature: GisFeature;
  label: string;
  checkKey: string;
  completed: boolean;
}

export function getContainedSyncFeaturesForTodo(
  todo: Pick<TodoItem, 'id' | 'geometry' | 'geometryBBox'>,
  layers: readonly GisLayer[],
  completedCheckKeys?: ReadonlySet<string>,
  options?: { syncOnly?: boolean; visibleOnly?: boolean }
): TodoContainedGisFeature[] {
  const geom = todo.geometry;
  if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) {
    return [];
  }
  const polyBBox = todo.geometryBBox ?? computeGeometryBBox(geom);
  if (!polyBBox) return [];

  const syncOnly = options?.syncOnly !== false;
  const visibleOnly = options?.visibleOnly !== false;
  const results: TodoContainedGisFeature[] = [];

  for (const layer of layers) {
    if (visibleOnly && !layer.visible) continue;
    if (syncOnly && !layer.todoSyncEnabled) continue;
    if (isTownBlockGisLayer(layer)) continue;

    for (const feature of layer.features) {
      if (!feature.id) continue;
      if (feature.properties?.todoId === todo.id) continue;
      if (!isGeometryContainedInPolygon(feature.geometry, geom, polyBBox)) {
        continue;
      }
      const label =
        getFeatureLabel(feature, layer.labelProperty) ||
        getFeatureLabel(feature, layer.todoMatchProperty) ||
        String(feature.properties?.name ?? '').trim() ||
        feature.id;
      const checkKey = makeTodoFeatureCheckKey(todo.id, layer.id, feature.id);
      results.push({
        layer,
        feature,
        label,
        checkKey,
        completed: completedCheckKeys ? completedCheckKeys.has(checkKey) : false,
      });
    }
  }

  return results;
}
