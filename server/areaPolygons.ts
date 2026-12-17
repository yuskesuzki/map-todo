import fs from 'node:fs';
import path from 'node:path';
import type { PrefectureMunicipalityMapData } from '../src/data/municipalities/loader.ts';
import {
  buildCountryGeoJsonGeometry,
  buildMunicipalityGeoJsonGeometry,
  buildPrefectureGeoJsonGeometry,
} from '../src/shared/gis.ts';
import type {
  GisGeometry,
  MapType,
  TodoGeometrySource,
} from '../src/shared/types.ts';

const municipalityDataCache = new Map<string, PrefectureMunicipalityMapData | null>();

function getMunicipalitiesDir(): string {
  if (typeof import.meta.dirname === 'string') {
    return path.resolve(import.meta.dirname, '../src/data/municipalities');
  }
  return path.resolve(process.cwd(), 'src/data/municipalities');
}

function loadMunicipalityDataSync(
  prefCode: string
): PrefectureMunicipalityMapData | null {
  const num = Number(prefCode);
  if (!Number.isInteger(num) || num < 1 || num > 47) {
    return null;
  }
  const key = String(num);
  if (municipalityDataCache.has(key)) {
    return municipalityDataCache.get(key) ?? null;
  }

  const filePath = path.join(getMunicipalitiesDir(), `${key}.json`);
  if (!fs.existsSync(filePath)) {
    municipalityDataCache.set(key, null);
    return null;
  }

  try {
    const parsed = JSON.parse(
      fs.readFileSync(filePath, 'utf8')
    ) as PrefectureMunicipalityMapData;
    municipalityDataCache.set(key, parsed);
    return parsed;
  } catch {
    municipalityDataCache.set(key, null);
    return null;
  }
}

export function resolveMunicipalityTodoGeometry(
  prefCode: string,
  muniName: string
): GisGeometry | null {
  const targetName = muniName.trim();
  if (!targetName) return null;
  const data = loadMunicipalityDataSync(prefCode);
  if (!data) return null;

  const allView = data.views?.find((v) => v.id === 'all');
  const candidates =
    allView && allView.projection
      ? [{ municipalities: allView.municipalities, projection: allView.projection }]
      : data.projection
      ? [{ municipalities: data.municipalities, projection: data.projection }]
      : (data.views ?? [])
          .filter((v) => Boolean(v.projection))
          .map((v) => ({
            municipalities: v.municipalities,
            projection: v.projection!,
          }));

  for (const entry of candidates) {
    const muni = entry.municipalities.find((m) => m.name === targetName);
    if (muni) {
      return buildMunicipalityGeoJsonGeometry(muni.paths, entry.projection);
    }
  }
  return null;
}

export function resolveDefaultTodoGeometry(
  mapType: MapType,
  areaCode: string,
  subAreaPath?: string | null
): { geometry: GisGeometry; source: TodoGeometrySource } | null {
  if (mapType === 'japan') {
    const firstSegment =
      typeof subAreaPath === 'string'
        ? subAreaPath.split('/')[0]?.trim() ?? ''
        : '';
    if (firstSegment) {
      const muniGeom = resolveMunicipalityTodoGeometry(areaCode, firstSegment);
      if (muniGeom) {
        return { geometry: muniGeom, source: 'municipality' };
      }
    }
    const prefGeom = buildPrefectureGeoJsonGeometry(areaCode);
    return prefGeom ? { geometry: prefGeom, source: 'prefecture' } : null;
  }

  if (mapType === 'world') {
    const countryGeom = buildCountryGeoJsonGeometry(areaCode);
    return countryGeom ? { geometry: countryGeom, source: 'country' } : null;
  }

  return null;
}
