import fs from 'node:fs';
import path from 'node:path';
import { deserialize, serialize } from 'flatgeobuf/geojson';
import {
  bboxesIntersect,
  computeGeometryBBox,
  normalizeGeometry,
} from '../src/shared/gis.ts';
import type { GisBBox, GisFeature } from '../src/shared/types.ts';

const RESERVED_PROP_ID = '__mt_id';
const RESERVED_PROP_PROPS = '__mt_props';

export function getGisExternalRelativePath(
  projectId: string,
  layerId: string
): string {
  return path.posix.join('gis', projectId, `${layerId}.fgb`);
}

export function resolveGisExternalFilePath(
  dataDir: string,
  relativePath: string
): string {
  const baseDir = path.resolve(dataDir);
  const targetPath = path.resolve(baseDir, relativePath);
  if (!targetPath.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid external GIS file path');
  }
  return targetPath;
}

export function serializeFeaturesToFlatGeobuf(
  features: readonly GisFeature[],
  options: { includeInternalMetadata?: boolean } = {}
): Uint8Array {
  if (features.length === 0) {
    return new Uint8Array(0);
  }

  const includeInternalMetadata = options.includeInternalMetadata !== false;

  const geojsonFeatures = features.map((feature) => {
    const cleanProps: Record<string, string | number | boolean> = {};
    for (const [key, value] of Object.entries(feature.properties ?? {})) {
      if (key === RESERVED_PROP_ID || key === RESERVED_PROP_PROPS) {
        continue;
      }
      if (
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean'
      ) {
        cleanProps[key] = value;
      } else if (value !== null && value !== undefined) {
        cleanProps[key] = JSON.stringify(value);
      }
    }

    const properties = includeInternalMetadata
      ? {
          ...cleanProps,
          [RESERVED_PROP_ID]: feature.id,
          [RESERVED_PROP_PROPS]: JSON.stringify(feature.properties ?? {}),
        }
      : cleanProps;

    return {
      type: 'Feature' as const,
      geometry: {
        type: feature.geometry.type,
        coordinates: feature.geometry.coordinates,
      },
      properties,
    };
  });

  const collection = {
    type: 'FeatureCollection' as const,
    features: geojsonFeatures,
  };

  return serialize(collection as unknown as Parameters<typeof serialize>[0], 4326);
}

export function writeFlatGeobufFeatures(
  dataDir: string,
  relativePath: string,
  features: readonly GisFeature[]
): void {
  const absPath = resolveGisExternalFilePath(dataDir, relativePath);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  const bytes = serializeFeaturesToFlatGeobuf(features);
  const tmpPath = `${absPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, bytes);
  fs.renameSync(tmpPath, absPath);
}

function parseRawFeature(
  raw: {
    id?: unknown;
    geometry?: unknown;
    properties?: Record<string, unknown>;
  },
  fallbackIndex: number
): GisFeature | null {
  const normalizedGeom = normalizeGeometry(raw.geometry);
  if (!normalizedGeom) {
    return null;
  }

  const rawProps =
    raw.properties &&
    typeof raw.properties === 'object' &&
    !Array.isArray(raw.properties)
      ? raw.properties
      : {};

  let featureId =
    typeof rawProps[RESERVED_PROP_ID] === 'string' &&
    rawProps[RESERVED_PROP_ID].trim()
      ? rawProps[RESERVED_PROP_ID].trim()
      : typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim()
      : `feat-${fallbackIndex + 1}`;

  let properties: Record<string, unknown> = {};
  if (typeof rawProps[RESERVED_PROP_PROPS] === 'string') {
    try {
      const parsed = JSON.parse(rawProps[RESERVED_PROP_PROPS]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        properties = parsed as Record<string, unknown>;
      }
    } catch {
      properties = {};
    }
  } else {
    for (const [k, v] of Object.entries(rawProps)) {
      if (k === RESERVED_PROP_ID || k === RESERVED_PROP_PROPS) continue;
      properties[k] = v;
    }
  }

  return {
    id: featureId,
    geometry: normalizedGeom,
    properties,
  };
}

export async function readFlatGeobufFeatures(
  dataDir: string,
  relativePath: string,
  bbox?: GisBBox
): Promise<GisFeature[]> {
  const absPath = resolveGisExternalFilePath(dataDir, relativePath);
  if (!fs.existsSync(absPath)) {
    return [];
  }
  const stat = fs.statSync(absPath);
  if (stat.size === 0) {
    return [];
  }

  const bytes = new Uint8Array(fs.readFileSync(absPath));
  const results: GisFeature[] = [];

  if (bbox) {
    try {
      let idx = 0;
      for await (const raw of deserialize(bytes, {
        rect: {
          minX: bbox[0],
          minY: bbox[1],
          maxX: bbox[2],
          maxY: bbox[3],
        },
      })) {
        const parsed = parseRawFeature(
          raw as {
            id?: unknown;
            geometry?: unknown;
            properties?: Record<string, unknown>;
          },
          idx++
        );
        if (parsed) results.push(parsed);
      }
      return results;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('No index found')) {
        throw err;
      }
      results.length = 0;
    }
  }

  let idx = 0;
  for await (const raw of deserialize(bytes)) {
    const parsed = parseRawFeature(
      raw as {
        id?: unknown;
        geometry?: unknown;
        properties?: Record<string, unknown>;
      },
      idx++
    );
    if (!parsed) continue;
    if (bbox) {
      const fBox = computeGeometryBBox(parsed.geometry);
      if (!fBox || !bboxesIntersect(fBox, bbox)) {
        continue;
      }
    }
    results.push(parsed);
  }

  return results;
}

export function readFlatGeobufRawBytes(
  dataDir: string,
  relativePath: string
): Uint8Array | null {
  const absPath = resolveGisExternalFilePath(dataDir, relativePath);
  if (!fs.existsSync(absPath)) {
    return null;
  }
  return new Uint8Array(fs.readFileSync(absPath));
}

export function deleteFlatGeobufFile(
  dataDir: string,
  relativePath: string | null
): void {
  if (!relativePath) return;
  try {
    const absPath = resolveGisExternalFilePath(dataDir, relativePath);
    fs.rmSync(absPath, { force: true });
    const parentDir = path.dirname(absPath);
    if (fs.existsSync(parentDir)) {
      const entries = fs.readdirSync(parentDir);
      if (entries.length === 0) {
        fs.rmdirSync(parentDir);
      }
    }
  } catch {
    // 削除失敗は無視
  }
}

export function deleteProjectGisDir(dataDir: string, projectId: string): void {
  const gisProjectDir = path.resolve(dataDir, 'gis', projectId);
  const baseDir = path.resolve(dataDir);
  if (!gisProjectDir.startsWith(baseDir + path.sep)) {
    return;
  }
  fs.rmSync(gisProjectDir, { recursive: true, force: true });
}
