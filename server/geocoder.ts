import { normalize } from '@geolonia/normalize-japanese-addresses';

export interface ServerGeocodeResult {
  lat: number;
  lng: number;
  pref?: string;
  city?: string;
  town?: string;
  addr?: string;
  level: number;
  formattedAddress: string;
}

export type GeocodeAddressFn = (address: string) => Promise<ServerGeocodeResult>;

export async function geocodeJapaneseAddress(
  address: string
): Promise<ServerGeocodeResult> {
  const trimmed = address.trim();
  if (!trimmed) {
    throw new Error('住所を入力してください');
  }

  const res = await normalize(trimmed);
  const lat = Number(res.point?.lat);
  const lng = Number(res.point?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new Error(
      `指定された住所「${trimmed}」から位置情報を特定できませんでした`
    );
  }

  const addrPart = res.addr ?? res.other;
  const formattedAddress = [res.pref, res.city, res.town, addrPart]
    .filter((p): p is string => Boolean(p && p.trim()))
    .join('');

  return {
    lat,
    lng,
    pref: res.pref,
    city: res.city,
    town: res.town,
    addr: addrPart,
    level: Number(res.point?.level ?? res.level ?? 0),
    formattedAddress,
  };
}
