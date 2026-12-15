import fs from 'node:fs';
import path from 'node:path';
import { normalizeGeometry } from '../src/shared/gis.ts';
import type { GisFeature } from '../src/shared/types.ts';

const LOA_BASE = 'https://uedayou.net/loa/';
const HAS_PART_KEY = 'http://purl.org/dc/terms/hasPart';
const LABEL_KEY = 'http://www.w3.org/2000/01/rdf-schema#label';
const NOTATION_KEY = 'http://imi.go.jp/ns/core/rdf#表記';

export type LoaFetchFn = (url: string) => Promise<Response>;

export interface LoaTownBlockResult {
  prefName: string;
  muniName: string;
  features: GisFeature[];
  source: 'cache' | 'loa';
}

function sanitizeKey(value: string): string {
  return value.replace(/[\\/:*?"<>|\s]+/g, '_');
}

function getLoaCacheFilePath(
  dataDir: string,
  prefName: string,
  muniName: string
): string {
  const cacheDir = path.join(path.resolve(dataDir), 'loa-cache');
  return path.join(
    cacheDir,
    `${sanitizeKey(prefName)}_${sanitizeKey(muniName)}.json`
  );
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const runners = Array.from(
    { length: Math.min(limit, Math.max(1, items.length)) },
    async () => {
      while (nextIndex < items.length) {
        const current = nextIndex++;
        results[current] = await worker(items[current], current);
      }
    }
  );
  await Promise.all(runners);
  return results;
}

function extractUriPathName(uri: string): string {
  const decoded = decodeURIComponent(uri);
  if (decoded.startsWith(LOA_BASE)) {
    return decoded.slice(LOA_BASE.length);
  }
  const idx = decoded.lastIndexOf('/');
  return idx >= 0 ? decoded.slice(idx + 1) : decoded;
}

function toLoaEndpointUrl(uriOrName: string, ext: '.json' | '.geojson'): string {
  const pathName = extractUriPathName(uriOrName);
  return `${LOA_BASE}${encodeURIComponent(pathName)}${ext}`;
}

async function fetchLoaJson(
  url: string,
  fetcher: LoaFetchFn
): Promise<Record<string, Record<string, Array<{ type: string; value: string }>>> | null> {
  try {
    const res = await fetcher(url);
    if (!res.ok) return null;
    const data = (await res.json()) as unknown;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    return data as Record<
      string,
      Record<string, Array<{ type: string; value: string }>>
    >;
  } catch {
    return null;
  }
}

function extractHasPartUris(
  rdfJson: Record<string, Record<string, Array<{ type: string; value: string }>>>
): string[] {
  const root = Object.values(rdfJson)[0];
  if (!root) return [];
  const parts = root[HAS_PART_KEY];
  if (!Array.isArray(parts)) return [];
  return parts
    .map((p) => (typeof p?.value === 'string' ? p.value : ''))
    .filter((v) => v.length > 0);
}

function extractLabel(
  rdfJson: Record<string, Record<string, Array<{ type: string; value: string }>>>,
  fallbackFullName: string,
  prefixToStrip: string
): string {
  const root = Object.values(rdfJson)[0];
  const notation = root?.[NOTATION_KEY]?.[0]?.value;
  const label = root?.[LABEL_KEY]?.[0]?.value;
  const raw = notation || label || fallbackFullName;
  if (prefixToStrip && raw.startsWith(prefixToStrip)) {
    const stripped = raw.slice(prefixToStrip.length).trim();
    if (stripped) return stripped;
  }
  return raw;
}

export async function fetchMunicipalityTownBlocks(
  dataDir: string,
  prefName: string,
  muniName: string,
  options: { fetcher?: LoaFetchFn; forceRefresh?: boolean } = {}
): Promise<LoaTownBlockResult> {
  const trimmedPref = prefName.trim();
  const trimmedMuni = muniName.trim();
  const cachePath = getLoaCacheFilePath(dataDir, trimmedPref, trimmedMuni);

  if (!options.forceRefresh && fs.existsSync(cachePath)) {
    try {
      const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as {
        features?: GisFeature[];
      };
      if (Array.isArray(cached.features)) {
        return {
          prefName: trimmedPref,
          muniName: trimmedMuni,
          features: cached.features,
          source: 'cache',
        };
      }
    } catch {
      // Fall through to re-fetch if cache is corrupted
    }
  }

  const fetcher: LoaFetchFn =
    options.fetcher ?? ((url) => fetch(url, { headers: { Accept: 'application/json' } }));

  const muniFull = `${trimmedPref}${trimmedMuni}`;
  const muniRdf = await fetchLoaJson(toLoaEndpointUrl(muniFull, '.json'), fetcher);
  if (!muniRdf) {
    throw new Error('住所LODから市区町村データを取得できませんでした');
  }

  const townLevelUris = extractHasPartUris(muniRdf);
  if (townLevelUris.length === 0) {
    return {
      prefName: trimmedPref,
      muniName: trimmedMuni,
      features: [],
      source: 'loa',
    };
  }

  // Expand town -> chome if chome sub-parts exist (avoid descending into street numbers/banchi)
  const targetEntries: Array<{ uri: string; name: string }> = [];
  const townJsons = await mapWithConcurrency(townLevelUris, 8, async (uri) => ({
    uri,
    rdf: await fetchLoaJson(toLoaEndpointUrl(uri, '.json'), fetcher),
  }));

  for (const { uri, rdf } of townJsons) {
    const uriPath = extractUriPathName(uri);
    const parentName = rdf
      ? extractLabel(rdf, uriPath, muniFull)
      : uriPath.startsWith(muniFull)
      ? uriPath.slice(muniFull.length)
      : uriPath;

    const childUris = rdf ? extractHasPartUris(rdf) : [];
    const chomeUris = childUris.filter((c) => {
      const name = extractUriPathName(c);
      return name.includes('丁目');
    });

    if (chomeUris.length > 0) {
      for (const chomeUri of chomeUris) {
        const chomePath = extractUriPathName(chomeUri);
        const chomeName = chomePath.startsWith(muniFull)
          ? chomePath.slice(muniFull.length)
          : chomePath;
        targetEntries.push({ uri: chomeUri, name: chomeName });
      }
    } else {
      targetEntries.push({ uri, name: parentName });
    }
  }

  const geoResults = await mapWithConcurrency(
    targetEntries,
    8,
    async (entry, idx): Promise<GisFeature | null> => {
      try {
        const res = await fetcher(toLoaEndpointUrl(entry.uri, '.geojson'));
        if (!res.ok) return null;
        const geo = (await res.json()) as {
          type?: unknown;
          geometry?: unknown;
          properties?: Record<string, unknown>;
        };
        const normalizedGeom = normalizeGeometry(geo?.geometry);
        if (
          !normalizedGeom ||
          (normalizedGeom.type !== 'Polygon' &&
            normalizedGeom.type !== 'MultiPolygon')
        ) {
          return null;
        }
        return {
          id: `loa-${idx + 1}`,
          geometry: normalizedGeom,
          properties: {
            ...(geo.properties ?? {}),
            name: entry.name,
            prefName: trimmedPref,
            muniName: trimmedMuni,
            loaUri: entry.uri,
          },
        };
      } catch {
        return null;
      }
    }
  );

  const features = geoResults.filter((f): f is GisFeature => f !== null);

  // Cache result on disk
  fs.mkdirSync(path.dirname(cachePath), { recursive: true });
  const tmpPath = `${cachePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(
    tmpPath,
    JSON.stringify({
      prefName: trimmedPref,
      muniName: trimmedMuni,
      cachedAt: new Date().toISOString(),
      features,
    })
  );
  fs.renameSync(tmpPath, cachePath);

  return {
    prefName: trimmedPref,
    muniName: trimmedMuni,
    features,
    source: 'loa',
  };
}
