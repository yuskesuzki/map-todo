import { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Crosshair } from 'lucide-react';
import {
  computeGeometryBBox,
  getGeometryRepresentativeLonLat,
} from '../shared/gis.ts';
import type { GisFeature, GisGeometry } from '../shared/types.ts';

if (
  typeof window !== 'undefined' &&
  typeof maplibregl.setWorkerUrl === 'function' &&
  typeof maplibreWorkerUrl === 'string' &&
  maplibreWorkerUrl
) {
  maplibregl.setWorkerUrl(maplibreWorkerUrl);
}

export type PickerBaseMapId =
  | 'osm'
  | 'gsi_std'
  | 'gsi_pale'
  | 'gsi_seamlessphoto';

export interface PickerBaseMapOption {
  id: PickerBaseMapId;
  label: string;
  tileUrl: string;
  maxzoom: number;
  attribution: string;
}

export const DEFAULT_PICKER_BASE_MAP: PickerBaseMapId = 'osm';
export const PICKER_BASE_MAP_STORAGE_KEY =
  'map-todo:coordinate-picker-base-map';

const GSI_ATTRIBUTION =
  '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener noreferrer">国土地理院</a>';

export const PICKER_BASE_MAP_OPTIONS: readonly PickerBaseMapOption[] = [
  {
    id: 'osm',
    label: 'OSM',
    tileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    maxzoom: 19,
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
  },
  {
    id: 'gsi_std',
    label: '地理院(標準)',
    tileUrl: 'https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png',
    maxzoom: 18,
    attribution: GSI_ATTRIBUTION,
  },
  {
    id: 'gsi_pale',
    label: '地理院(淡色)',
    tileUrl: 'https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png',
    maxzoom: 18,
    attribution: GSI_ATTRIBUTION,
  },
  {
    id: 'gsi_seamlessphoto',
    label: '地理院(写真)',
    tileUrl:
      'https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg',
    maxzoom: 18,
    attribution: GSI_ATTRIBUTION,
  },
];

export function resolvePickerBaseMapId(
  raw: string | null | undefined
): PickerBaseMapId {
  const found = PICKER_BASE_MAP_OPTIONS.find((opt) => opt.id === raw);
  return found ? found.id : DEFAULT_PICKER_BASE_MAP;
}

export function buildCoordinatePickerMapStyle(
  baseMap: PickerBaseMapId
): maplibregl.StyleSpecification {
  const option =
    PICKER_BASE_MAP_OPTIONS.find((opt) => opt.id === baseMap) ??
    PICKER_BASE_MAP_OPTIONS[0];
  return {
    version: 8,
    sources: {
      basemap: {
        type: 'raster',
        tiles: [option.tileUrl],
        tileSize: 256,
        maxzoom: option.maxzoom,
        attribution: option.attribution,
      },
    },
    layers: [
      {
        id: 'basemap-tiles',
        type: 'raster',
        source: 'basemap',
        minzoom: 0,
        maxzoom: 22,
      },
    ],
  };
}

function loadStoredBaseMapId(): PickerBaseMapId {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return DEFAULT_PICKER_BASE_MAP;
    }
    return resolvePickerBaseMapId(
      window.localStorage.getItem(PICKER_BASE_MAP_STORAGE_KEY)
    );
  } catch {
    return DEFAULT_PICKER_BASE_MAP;
  }
}

function saveStoredBaseMapId(baseMap: PickerBaseMapId): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.setItem(PICKER_BASE_MAP_STORAGE_KEY, baseMap);
  } catch {
    // localStorage が利用できない環境では保存をスキップ
  }
}

const OVERLAY_SOURCE_ID = 'todo-overlay-geometry';
const OVERLAY_FILL_LAYER_ID = 'todo-overlay-fill';
const OVERLAY_LINE_LAYER_ID = 'todo-overlay-line';
const OVERLAY_POINT_LAYER_ID = 'todo-overlay-point';

const FEATURES_SOURCE_ID = 'todo-overlay-features';
const FEATURES_FILL_LAYER_ID = 'todo-overlay-features-fill';
const FEATURES_LINE_LAYER_ID = 'todo-overlay-features-line';
const FEATURES_POINT_LAYER_ID = 'todo-overlay-features-point';

export interface MapOverlayFeatureItem {
  feature: GisFeature;
  color: string;
  completed?: boolean;
}

function buildOverlayFeatureCollection(
  geometry?: GisGeometry | null
): GeoJSON.FeatureCollection {
  if (!geometry) {
    return { type: 'FeatureCollection', features: [] };
  }
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {},
        geometry: geometry as unknown as GeoJSON.Geometry,
      },
    ],
  };
}

function buildOverlayFeaturesCollection(
  items?: readonly MapOverlayFeatureItem[]
): GeoJSON.FeatureCollection {
  if (!items || items.length === 0) {
    return { type: 'FeatureCollection', features: [] };
  }
  return {
    type: 'FeatureCollection',
    features: items.map((item) => ({
      type: 'Feature',
      properties: {
        color: item.color,
        completed: Boolean(item.completed),
      },
      geometry: item.feature.geometry as unknown as GeoJSON.Geometry,
    })),
  };
}

function syncOverlayToMap(
  map: maplibregl.Map,
  geometry?: GisGeometry | null,
  overlayFeatures?: readonly MapOverlayFeatureItem[]
): void {
  if (!map.isStyleLoaded()) {
    return;
  }
  const data = buildOverlayFeatureCollection(geometry);
  const existingSource = map.getSource(OVERLAY_SOURCE_ID) as
    | maplibregl.GeoJSONSource
    | undefined;
  if (existingSource) {
    existingSource.setData(data);
  } else {
    map.addSource(OVERLAY_SOURCE_ID, {
      type: 'geojson',
      data,
    });

    map.addLayer({
      id: OVERLAY_FILL_LAYER_ID,
      type: 'fill',
      source: OVERLAY_SOURCE_ID,
      filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]],
      paint: {
        'fill-color': '#4f46e5',
        'fill-opacity': 0.2,
      },
    });

    map.addLayer({
      id: OVERLAY_LINE_LAYER_ID,
      type: 'line',
      source: OVERLAY_SOURCE_ID,
      filter: [
        'in',
        ['geometry-type'],
        ['literal', ['Polygon', 'MultiPolygon', 'LineString', 'MultiLineString']],
      ],
      paint: {
        'line-color': '#4338ca',
        'line-width': 2.5,
        'line-opacity': 0.9,
      },
    });

    map.addLayer({
      id: OVERLAY_POINT_LAYER_ID,
      type: 'circle',
      source: OVERLAY_SOURCE_ID,
      filter: ['in', ['geometry-type'], ['literal', ['Point', 'MultiPoint']]],
      paint: {
        'circle-radius': 6,
        'circle-color': '#4f46e5',
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 2,
      },
    });
  }

  const featuresData = buildOverlayFeaturesCollection(overlayFeatures);
  const existingFeaturesSource = map.getSource(FEATURES_SOURCE_ID) as
    | maplibregl.GeoJSONSource
    | undefined;
  if (existingFeaturesSource) {
    existingFeaturesSource.setData(featuresData);
  } else {
    map.addSource(FEATURES_SOURCE_ID, {
      type: 'geojson',
      data: featuresData,
    });

    map.addLayer({
      id: FEATURES_FILL_LAYER_ID,
      type: 'fill',
      source: FEATURES_SOURCE_ID,
      filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]],
      paint: {
        'fill-color': ['coalesce', ['get', 'color'], '#ef4444'],
        'fill-opacity': 0.28,
      },
    });

    map.addLayer({
      id: FEATURES_LINE_LAYER_ID,
      type: 'line',
      source: FEATURES_SOURCE_ID,
      filter: [
        'in',
        ['geometry-type'],
        ['literal', ['Polygon', 'MultiPolygon', 'LineString', 'MultiLineString']],
      ],
      paint: {
        'line-color': ['coalesce', ['get', 'color'], '#ef4444'],
        'line-width': 2,
        'line-opacity': 0.9,
      },
    });

    map.addLayer({
      id: FEATURES_POINT_LAYER_ID,
      type: 'circle',
      source: FEATURES_SOURCE_ID,
      filter: ['in', ['geometry-type'], ['literal', ['Point', 'MultiPoint']]],
      paint: {
        'circle-radius': 6,
        'circle-color': ['coalesce', ['get', 'color'], '#ef4444'],
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 2,
      },
    });
  }
}

function isValidCoordPair(lng: number, lat: number): boolean {
  return (
    Number.isFinite(lng) &&
    Number.isFinite(lat) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

function getInitialCenter(
  lat: number | undefined,
  lng: number | undefined,
  overlayGeometry?: GisGeometry | null
): [number, number] {
  if (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    isValidCoordPair(lng, lat)
  ) {
    return [lng, lat];
  }
  if (overlayGeometry) {
    const bbox = computeGeometryBBox(overlayGeometry);
    if (bbox) {
      const centerLng = (bbox[0] + bbox[2]) / 2;
      const centerLat = (bbox[1] + bbox[3]) / 2;
      if (isValidCoordPair(centerLng, centerLat)) {
        return [centerLng, centerLat];
      }
    }
    const rep = getGeometryRepresentativeLonLat(overlayGeometry);
    if (rep && isValidCoordPair(rep[0], rep[1])) {
      return rep;
    }
  }
  return [139.7671, 35.6812];
}

function fitMapToGeometry(
  map: maplibregl.Map,
  geometry?: GisGeometry | null
): void {
  if (!geometry) return;
  const bbox = computeGeometryBBox(geometry);
  if (!bbox) return;
  const minLng = Math.max(-180, Math.min(180, bbox[0]));
  const minLat = Math.max(-85, Math.min(85, bbox[1]));
  const maxLng = Math.max(-180, Math.min(180, bbox[2]));
  const maxLat = Math.max(-85, Math.min(85, bbox[3]));
  if (
    !isValidCoordPair(minLng, minLat) ||
    !isValidCoordPair(maxLng, maxLat)
  ) {
    return;
  }
  if (Math.abs(maxLng - minLng) < 1e-6 && Math.abs(maxLat - minLat) < 1e-6) {
    map.jumpTo({ center: [minLng, minLat], zoom: 15 });
    return;
  }
  map.fitBounds(
    [
      [minLng, minLat],
      [maxLng, maxLat],
    ],
    { padding: 36, maxZoom: 16, duration: 0 }
  );
}

interface OsmCoordinatePickerMapProps {
  lat?: number;
  lng?: number;
  onChange?: (lat: number, lng: number) => void;
  overlayGeometry?: GisGeometry | null;
  overlayFeatures?: readonly MapOverlayFeatureItem[];
  readOnly?: boolean;
  heightClassName?: string;
}

export function OsmCoordinatePickerMap({
  lat,
  lng,
  onChange,
  overlayGeometry,
  overlayFeatures,
  readOnly = false,
  heightClassName = 'h-80',
}: OsmCoordinatePickerMapProps) {
  const [baseMap, setBaseMap] = useState<PickerBaseMapId>(() =>
    loadStoredBaseMapId()
  );
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const onChangeRef = useRef(onChange);
  const readOnlyRef = useRef(readOnly);
  const overlayGeometryRef = useRef(overlayGeometry);
  const overlayFeaturesRef = useRef(overlayFeatures);
  const isProgrammaticMoveRef = useRef(false);
  const initialBaseMapRef = useRef(baseMap);
  const appliedBaseMapRef = useRef(baseMap);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    readOnlyRef.current = readOnly;
  }, [readOnly]);

  useEffect(() => {
    overlayGeometryRef.current = overlayGeometry;
  }, [overlayGeometry]);

  useEffect(() => {
    overlayFeaturesRef.current = overlayFeatures;
  }, [overlayFeatures]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const initialCenter = getInitialCenter(lat, lng, overlayGeometry);
    const map = new maplibregl.Map({
      container,
      style: buildCoordinatePickerMapStyle(initialBaseMapRef.current),
      center: initialCenter,
      zoom: 16,
      attributionControl: false,
    });

    map.addControl(
      new maplibregl.AttributionControl({ compact: true }),
      'bottom-right'
    );
    map.addControl(
      new maplibregl.NavigationControl({ showCompass: false }),
      'top-right'
    );

    const handleStyleReady = () => {
      syncOverlayToMap(
        map,
        overlayGeometryRef.current,
        overlayFeaturesRef.current
      );
    };
    map.on('load', () => {
      handleStyleReady();
      if (
        (typeof lat !== 'number' || typeof lng !== 'number') &&
        overlayGeometryRef.current
      ) {
        isProgrammaticMoveRef.current = true;
        fitMapToGeometry(map, overlayGeometryRef.current);
      }
    });
    map.on('styledata', handleStyleReady);

    map.on('moveend', () => {
      if (isProgrammaticMoveRef.current) {
        isProgrammaticMoveRef.current = false;
        return;
      }
      if (readOnlyRef.current || !onChangeRef.current) {
        return;
      }
      const center = map.getCenter();
      onChangeRef.current(center.lat, center.lng);
    });

    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
    };
    // 初期化はマウント時のみ行う
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || appliedBaseMapRef.current === baseMap) return;
    appliedBaseMapRef.current = baseMap;
    map.setStyle(buildCoordinatePickerMapStyle(baseMap));
  }, [baseMap]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    syncOverlayToMap(map, overlayGeometry, overlayFeatures);
    if (
      (typeof lat !== 'number' || typeof lng !== 'number') &&
      overlayGeometry
    ) {
      isProgrammaticMoveRef.current = true;
      fitMapToGeometry(map, overlayGeometry);
    }
  }, [overlayGeometry, overlayFeatures, lat, lng]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (
      typeof lat !== 'number' ||
      typeof lng !== 'number' ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lng)
    ) {
      return;
    }

    const current = map.getCenter();
    const diffLat = Math.abs(current.lat - lat);
    const diffLng = Math.abs(current.lng - lng);
    if (diffLat < 1e-6 && diffLng < 1e-6) {
      return;
    }

    isProgrammaticMoveRef.current = true;
    map.jumpTo({ center: [lng, lat] });
  }, [lat, lng]);

  const handleSelectBaseMap = (nextBaseMap: PickerBaseMapId) => {
    setBaseMap(nextBaseMap);
    saveStoredBaseMapId(nextBaseMap);
  };

  return (
    <div
      className={`relative ${heightClassName} w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-100`}
    >
      <div ref={containerRef} className="h-full w-full" />
      {!readOnly && (
        <>
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <Crosshair className="h-6 w-6 text-rose-600 drop-shadow-[0_1px_2px_rgba(255,255,255,0.9)]" />
          </div>
          <div className="pointer-events-none absolute left-2 top-2 rounded-md bg-white/90 px-2 py-0.5 text-[10px] font-medium text-slate-600 shadow-xs">
            地図を動かして中心の十字を合わせてください
          </div>
        </>
      )}
      <div className="absolute bottom-2 left-2 z-10">
        <select
          aria-label="背景地図の切り替え"
          value={baseMap}
          onChange={(e) =>
            handleSelectBaseMap(resolvePickerBaseMapId(e.target.value))
          }
          className="cursor-pointer rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1 text-[11px] font-medium text-slate-700 shadow-sm backdrop-blur-xs outline-none transition-colors hover:bg-white focus:border-slate-400"
        >
          {PICKER_BASE_MAP_OPTIONS.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
