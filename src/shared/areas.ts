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
