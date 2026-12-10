export interface GeocodingResult {
  lat: number;
  lng: number;
  pref?: string;
  city?: string;
  town?: string;
  addr?: string;
  level?: number;
}

type GetLatLngFn = (
  address: string,
  callback: (result: Partial<GeocodingResult>) => void,
  errorCallback?: (error: unknown) => void
) => void;

declare global {
  interface Window {
    getLatLng?: GetLatLngFn;
  }
}

const COMMUNITY_GEOCODER_URL = 'https://cdn.geolonia.com/community-geocoder.js';

let loaderPromise: Promise<GetLatLngFn> | null = null;

export function loadCommunityGeocoder(): Promise<GetLatLngFn> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('ジオコーダーはブラウザ環境でのみ利用できます'));
  }
  if (typeof window.getLatLng === 'function') {
    return Promise.resolve(window.getLatLng);
  }
  if (loaderPromise) {
    return loaderPromise;
  }

  loaderPromise = new Promise<GetLatLngFn>((resolve, reject) => {
    const existingScript = document.querySelector<HTMLScriptElement>(
      `script[src="${COMMUNITY_GEOCODER_URL}"]`
    );
    if (existingScript) {
      if (typeof window.getLatLng === 'function') {
        resolve(window.getLatLng);
        return;
      }
      existingScript.addEventListener('load', () => {
        if (typeof window.getLatLng === 'function') {
          resolve(window.getLatLng);
        } else {
          loaderPromise = null;
          reject(new Error('ジオコーダーの初期化に失敗しました'));
        }
      });
      existingScript.addEventListener('error', () => {
        loaderPromise = null;
        reject(new Error('Geolonia正ジオコーダーの読み込みに失敗しました'));
      });
      return;
    }

    const script = document.createElement('script');
    script.src = COMMUNITY_GEOCODER_URL;
    script.async = true;
    script.onload = () => {
      if (typeof window.getLatLng === 'function') {
        resolve(window.getLatLng);
      } else {
        loaderPromise = null;
        reject(new Error('ジオコーダーの初期化に失敗しました'));
      }
    };
    script.onerror = () => {
      loaderPromise = null;
      reject(new Error('Geolonia正ジオコーダーの読み込みに失敗しました'));
    };
    document.head.appendChild(script);
  });

  return loaderPromise;
}

export async function geocodeAddress(address: string): Promise<GeocodingResult> {
  const trimmed = address.trim();
  if (!trimmed) {
    throw new Error('住所を入力してください');
  }

  const getLatLng = await loadCommunityGeocoder();

  return new Promise<GeocodingResult>((resolve, reject) => {
    try {
      getLatLng(
        trimmed,
        (res) => {
          const lat = Number(res?.lat);
          const lng = Number(res?.lng);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
            reject(new Error('指定された住所から位置情報を特定できませんでした'));
            return;
          }
          resolve({
            lat,
            lng,
            pref: typeof res.pref === 'string' ? res.pref : undefined,
            city: typeof res.city === 'string' ? res.city : undefined,
            town: typeof res.town === 'string' ? res.town : undefined,
            addr: typeof res.addr === 'string' ? res.addr : undefined,
            level: typeof res.level === 'number' ? res.level : undefined,
          });
        },
        (err) => {
          const message =
            err instanceof Error
              ? err.message
              : typeof err === 'string'
              ? err
              : '住所の検索中にエラーが発生しました';
          reject(new Error(message));
        }
      );
    } catch (err) {
      reject(
        err instanceof Error ? err : new Error('ジオコーダーの呼び出しに失敗しました')
      );
    }
  });
}

export function formatGeocodedAddress(result: GeocodingResult): string {
  return [result.pref, result.city, result.town, result.addr]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join('');
}

export function getGeocodeLevelLabel(level?: number): string {
  switch (level) {
    case 3:
      return '町丁目・番地レベルで特定';
    case 2:
      return '市区町村レベルで特定';
    case 1:
      return '都道府県レベルで特定';
    default:
      return '座標を取得';
  }
}
