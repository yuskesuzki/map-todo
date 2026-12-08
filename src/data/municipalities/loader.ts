/// <reference types="vite/client" />

export interface MunicipalityPolygon {
  code: string;
  name: string;
  labelX: number;
  labelY: number;
  paths: string[];
}

export interface MunicipalityProjection {
  minX: number;
  minY: number;
  scale: number;
  offsetX: number;
  offsetY: number;
}

export interface MunicipalityMapView {
  id: 'mainland' | 'islands' | 'all';
  label: string;
  viewBox: string;
  projection?: MunicipalityProjection;
  neutralPaths: string[];
  municipalities: MunicipalityPolygon[];
}

export interface PrefectureMunicipalityMapData {
  prefCode: string;
  viewBox: string;
  projection?: MunicipalityProjection;
  neutralPaths: string[];
  municipalities: MunicipalityPolygon[];
  views?: MunicipalityMapView[];
}

const modules = import.meta.glob<{ default: PrefectureMunicipalityMapData }>('./*.json');

export async function loadPrefectureMunicipalityMap(
  prefCode: string
): Promise<PrefectureMunicipalityMapData> {
  const loader = modules[`./${prefCode}.json`];
  if (!loader) {
    throw new Error(`市区町村ポリゴンデータが見つかりません (code: ${prefCode})`);
  }
  const mod = await loader();
  return mod.default;
}
