import { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Crosshair } from 'lucide-react';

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

interface OsmCoordinatePickerMapProps {
  lat: number;
  lng: number;
  onChange: (lat: number, lng: number) => void;
}

export function OsmCoordinatePickerMap({
  lat,
  lng,
  onChange,
}: OsmCoordinatePickerMapProps) {
  const [baseMap, setBaseMap] = useState<PickerBaseMapId>(() =>
    loadStoredBaseMapId()
  );
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const onChangeRef = useRef(onChange);
  const isProgrammaticMoveRef = useRef(false);
  const initialBaseMapRef = useRef(baseMap);
  const appliedBaseMapRef = useRef(baseMap);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const map = new maplibregl.Map({
      container,
      style: buildCoordinatePickerMapStyle(initialBaseMapRef.current),
      center: [lng, lat],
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

    map.on('moveend', () => {
      if (isProgrammaticMoveRef.current) {
        isProgrammaticMoveRef.current = false;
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
    <div className="relative h-80 w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
      <div ref={containerRef} className="h-full w-full" />
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <Crosshair className="h-6 w-6 text-rose-600 drop-shadow-[0_1px_2px_rgba(255,255,255,0.9)]" />
      </div>
      <div className="pointer-events-none absolute left-2 top-2 rounded-md bg-white/90 px-2 py-0.5 text-[10px] font-medium text-slate-600 shadow-xs">
        地図を動かして中心の十字を合わせてください
      </div>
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
