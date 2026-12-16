import { PREFECTURES, TOTAL_PREFECTURES } from './prefectures.ts';
import type { AreaInfo, MapType } from './types.ts';
import {
  TOTAL_WORLD_COUNTRIES,
  WORLD_COUNTRIES,
  WORLD_COUNTRY_BY_CODE,
} from './worldCountries.ts';

export const JAPAN_AREAS: readonly AreaInfo[] = PREFECTURES.map((pref) => ({
  code: String(pref.code),
  name: pref.name,
  shortName: pref.shortName,
  region: pref.region,
}));

export const JAPAN_AREA_BY_CODE: Record<string, AreaInfo> = Object.fromEntries(
  JAPAN_AREAS.map((area) => [area.code, area])
);

export function getAreasForMapType(mapType: MapType): readonly AreaInfo[] {
  return mapType === 'world' ? WORLD_COUNTRIES : JAPAN_AREAS;
}

export function getAreaByCode(mapType: MapType, code: string): AreaInfo | undefined {
  return mapType === 'world' ? WORLD_COUNTRY_BY_CODE[code] : JAPAN_AREA_BY_CODE[code];
}

export function getTotalCountForMapType(mapType: MapType): number {
  return mapType === 'world' ? TOTAL_WORLD_COUNTRIES : TOTAL_PREFECTURES;
}

export function getAreaUnitLabel(mapType: MapType): string {
  return mapType === 'world' ? '国・地域' : '都道府県';
}

/**
 * Resolves an area by code, full name, or short name (case-insensitive for world codes).
 */
export function resolveAreaByQuery(
  mapType: MapType,
  rawQuery: string
): AreaInfo | undefined {
  const query = rawQuery.trim();
  if (!query) {
    return undefined;
  }

  if (mapType === 'japan') {
    const normalizedCode = /^\d{1,2}$/.test(query) ? String(Number(query)) : query;
    const byCode = JAPAN_AREA_BY_CODE[normalizedCode];
    if (byCode) {
      return byCode;
    }
    return JAPAN_AREAS.find(
      (area) => area.name === query || area.shortName === query
    );
  }

  const upper = query.toUpperCase();
  const byCode = WORLD_COUNTRY_BY_CODE[upper];
  if (byCode) {
    return byCode;
  }
  const lower = query.toLowerCase();
  return WORLD_COUNTRIES.find(
    (area) =>
      area.name === query ||
      area.shortName === query ||
      area.name.toLowerCase() === lower ||
      area.shortName.toLowerCase() === lower
  );
}

/**
 * 仮想親子階層の相対サブエリアパス（例: "江別市/ゆめみの南町"）を正規化する。
 * フルパス形式（例: "北海道/江別市/ゆめみの南町"）が渡された場合は親エリア名を先頭から除去する。
 */
export function normalizeSubAreaPath(
  raw: string | null | undefined,
  parentAreaName?: string,
  parentShortName?: string
): string {
  if (!raw || typeof raw !== 'string') {
    return '';
  }
  const segments = raw
    .replace(/／/g, '/')
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (segments.length === 0) {
    return '';
  }

  if (
    parentAreaName &&
    (segments[0] === parentAreaName.trim() ||
      (parentShortName && segments[0] === parentShortName.trim()))
  ) {
    segments.shift();
  }

  return segments.join('/').slice(0, 200);
}

export function getSubAreaSegments(subAreaPath?: string | null): string[] {
  const normalized = normalizeSubAreaPath(subAreaPath);
  return normalized ? normalized.split('/') : [];
}

/**
 * フルパス形式（例: "北海道/江別市/ゆめみの南町"）を返す。
 */
export function formatFullAreaPath(
  areaName: string,
  subAreaPath?: string | null
): string {
  const normalized = normalizeSubAreaPath(subAreaPath, areaName);
  return normalized ? `${areaName}/${normalized}` : areaName;
}

/**
 * UI表示用のパンくず形式（例: "北海道 / 江別市 / ゆめみの南町"）を返す。
 */
export function formatAreaBreadcrumb(
  areaName: string,
  subAreaPath?: string | null
): string {
  const segments = getSubAreaSegments(normalizeSubAreaPath(subAreaPath, areaName));
  return segments.length > 0 ? `${areaName} / ${segments.join(' / ')}` : areaName;
}

/**
 * サブエリアフィルタに対して ToDo の subAreaPath が一致するか判定する。
 * 親階層（例: "江別市"）を指定した場合は配下（例: "江別市/ゆめみの南町"）も一致する。
 */
export function doesSubAreaPathMatchFilter(
  todoSubAreaPath: string | null | undefined,
  filterSubAreaPath: string
): boolean {
  const filterNorm = normalizeSubAreaPath(filterSubAreaPath);
  if (!filterNorm) {
    return true;
  }
  const todoNorm = normalizeSubAreaPath(todoSubAreaPath);
  if (!todoNorm) {
    return false;
  }
  return todoNorm === filterNorm || todoNorm.startsWith(`${filterNorm}/`);
}

/**
 * ToDo が指定した市区町村に属するか判定する（subAreaPath 優先＋タイトル一致の後方互換）。
 */
export function doesTodoMatchMunicipality(
  todo: { title: string; subAreaPath?: string | null },
  muniName: string
): boolean {
  const target = muniName.trim();
  if (!target) return false;
  const subNorm = normalizeSubAreaPath(todo.subAreaPath);
  if (subNorm) {
    if (subNorm === target || subNorm.startsWith(`${target}/`)) {
      return true;
    }
  }
  return todo.title.trim() === target;
}

/**
 * ToDo が指定した市区町村＋町丁目（街区）に属するか判定する。
 */
export function doesTodoMatchTown(
  todo: { title: string; subAreaPath?: string | null },
  muniName: string,
  townName: string
): boolean {
  const m = muniName.trim();
  const t = townName.trim();
  if (!t) return false;
  const subNorm = normalizeSubAreaPath(todo.subAreaPath);
  if (subNorm) {
    if (m && subNorm === `${m}/${t}`) {
      return true;
    }
    if (!m && subNorm === t) {
      return true;
    }
  }
  const title = todo.title.trim();
  const fullTitle = t.startsWith(m) ? t : `${m}${t}`;
  return title === fullTitle || title === t;
}

/**
 * GIS 地物のプロパティやジオコーディング情報から相対サブエリアパスを抽出する。
 */
export function extractSubAreaPathFromProperties(
  properties: Record<string, unknown> | undefined | null,
  parentAreaName?: string,
  parentShortName?: string
): string {
  if (!properties || typeof properties !== 'object') {
    return '';
  }

  const pickString = (keys: readonly string[]): string => {
    for (const key of keys) {
      const val = properties[key];
      if (typeof val === 'string' && val.trim()) {
        return val.trim();
      }
    }
    return '';
  };

  const explicit = pickString(['subAreaPath', 'sub_area_path', 'areaPath', 'area_path']);
  if (explicit) {
    return normalizeSubAreaPath(explicit, parentAreaName, parentShortName);
  }

  const city = pickString([
    'muniName',
    'municipality',
    'city',
    'N03_004',
    '市区町村',
    '市区町村名',
    'state',
    'province',
  ]);
  const town = pickString([
    'townName',
    'town',
    'oaza',
    '町丁目',
    '町字',
    'district',
  ]);

  const parts: string[] = [];
  if (city) parts.push(city);
  if (town) parts.push(town);
  if (parts.length === 0) return '';
  return normalizeSubAreaPath(parts.join('/'), parentAreaName, parentShortName);
}
