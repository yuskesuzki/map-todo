import fs from 'node:fs';
import path from 'node:path';

const SOURCE_URL =
  'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson';
const OUT_COUNTRIES_FILE = path.resolve(process.cwd(), 'src/shared/worldCountries.ts');
const OUT_MAP_DATA_FILE = path.resolve(process.cwd(), 'src/data/worldMapData.ts');

const SOV_MAP = {
  US1: 'USA',
  GB1: 'GBR',
  NZ1: 'NZL',
  NL1: 'NLD',
  KA1: 'KAZ',
  IS1: 'ISR',
  FR1: 'FRA',
  FI1: 'FIN',
  DN1: 'DNK',
  CU1: 'CUB',
  CH1: 'CHN',
  AU1: 'AUS',
};

const KEEP_SEPARATE = new Set([
  'USA',
  'GBR',
  'NZL',
  'NLD',
  'KAZ',
  'ISR',
  'PSX',
  'FRA',
  'FIN',
  'DNK',
  'CUB',
  'CHN',
  'AUS',
  'TWN',
  'KOS',
  'VAT',
]);

const NAME_OVERRIDES = {
  TWN: '台湾',
  PSX: 'パレスチナ',
  KOS: 'コソボ',
};

const CONTINENT_TO_REGION = {
  Asia: 'アジア',
  Europe: 'ヨーロッパ',
  Africa: 'アフリカ',
  'North America': '北米・中米',
  'South America': '南米',
  Oceania: 'オセアニア',
};

const REGION_ORDER = [
  'アジア',
  'ヨーロッパ',
  '北米・中米',
  '南米',
  'アフリカ',
  'オセアニア',
  'その他',
];

// Natural Earth I polynomial projection into viewBox="0 0 1200 600"
const A0 = 0.8707;
const A1 = -0.131979;
const A2 = -0.013791;
const A3 = 0.003971;
const A4 = -0.001529;
const B0 = 1.007226;
const B1 = 0.015085;
const B2 = -0.044475;
const B3 = 0.028874;
const B4 = -0.005916;

function project([lon, lat]) {
  const phi = (lat * Math.PI) / 180;
  const lam = (lon * Math.PI) / 180;
  const phi2 = phi * phi;
  const phi4 = phi2 * phi2;
  const x = lam * (A0 + phi2 * (A1 + phi2 * (A2 + phi4 * (A3 + phi2 * A4))));
  const y = phi * (B0 + phi2 * (B1 + phi2 * (B2 + phi4 * (B3 + phi2 * B4))));
  return [(x / 2.74) * 580 + 600, 300 - (y / 1.43) * 285];
}

function rdp(pts, eps) {
  if (pts.length <= 2) {
    return pts;
  }
  let dmax = 0;
  let idx = 0;
  const [x1, y1] = pts[0];
  const [x2, y2] = pts[pts.length - 1];
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;

  for (let i = 1; i < pts.length - 1; i++) {
    let d;
    if (len2 === 0) {
      d = Math.hypot(pts[i][0] - x1, pts[i][1] - y1);
    } else {
      const t = Math.max(0, Math.min(1, ((pts[i][0] - x1) * dx + (pts[i][1] - y1) * dy) / len2));
      d = Math.hypot(pts[i][0] - (x1 + t * dx), pts[i][1] - (y1 + t * dy));
    }
    if (d > dmax) {
      dmax = d;
      idx = i;
    }
  }

  if (dmax > eps) {
    const r1 = rdp(pts.slice(0, idx + 1), eps);
    const r2 = rdp(pts.slice(idx), eps);
    return r1.slice(0, -1).concat(r2);
  }
  return [pts[0], pts[pts.length - 1]];
}

function getBbox(pts) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const w = maxX - minX;
  const h = maxY - minY;
  return {
    minX,
    maxX,
    minY,
    maxY,
    w,
    h,
    area: w * h,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
  };
}

function formatRing(pts) {
  const rounded = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`);
  const dedup = rounded.filter((s, i) => i === 0 || s !== rounded[i - 1]);
  if (dedup.length > 1 && dedup[dedup.length - 1] === dedup[0]) {
    dedup.pop();
  }
  if (dedup.length < 3) {
    return null;
  }
  return `M${dedup.join('L')}Z`;
}

function processPolygon(polyCoords) {
  const outerRaw = polyCoords[0].map(project);
  const outerBbox = getBbox(outerRaw);
  const outerSimp = rdp(outerRaw, 0.35);
  let outerCmd = formatRing(outerSimp);
  if (!outerCmd) {
    outerCmd = formatRing(outerRaw);
  }
  if (!outerCmd) {
    const { cx, cy } = outerBbox;
    const d = 0.5;
    outerCmd = `M${(cx - d).toFixed(1)},${cy.toFixed(1)}L${cx.toFixed(1)},${(cy - d).toFixed(1)}L${(cx + d).toFixed(1)},${cy.toFixed(1)}L${cx.toFixed(1)},${(cy + d).toFixed(1)}Z`;
  }

  const holeCmds = [];
  for (let i = 1; i < polyCoords.length; i++) {
    const holeRaw = polyCoords[i].map(project);
    const holeSimp = rdp(holeRaw, 0.35);
    const holeCmd = formatRing(holeSimp);
    if (holeCmd) {
      holeCmds.push(holeCmd);
    }
  }

  return {
    d: [outerCmd, ...holeCmds].join(''),
    bbox: outerBbox,
  };
}

async function main() {
  const res = await fetch(SOURCE_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch Natural Earth 50m GeoJSON (${res.status} ${res.statusText})`);
  }
  const geo = await res.json();

  const neutralPaths = [];
  const groups = new Map();

  for (const feature of geo.features) {
    const code = feature.properties.ADM0_A3;
    if (code === 'ATA' || code === 'KAS') {
      continue;
    }
    if (code === 'SAH') {
      const polys =
        feature.geometry.type === 'Polygon'
          ? [feature.geometry.coordinates]
          : feature.geometry.coordinates;
      for (const poly of polys) {
        neutralPaths.push(processPolygon(poly).d);
      }
      continue;
    }

    let target = code;
    if (code === 'SOL') {
      target = 'SOM';
    } else if (code === 'CYN') {
      target = 'CYP';
    } else if (feature.properties.ADM0_DIF !== 0 && !KEEP_SEPARATE.has(code)) {
      target = SOV_MAP[feature.properties.SOV_A3] || code;
    }

    if (!groups.has(target)) {
      groups.set(target, { main: null, features: [] });
    }
    const group = groups.get(target);
    if (code === target) {
      group.main = feature;
    }
    group.features.push(feature);
  }

  if (groups.size !== 197) {
    throw new Error(`Expected 197 countries, got ${groups.size}`);
  }

  const displayNames = new Intl.DisplayNames(['ja'], { type: 'region' });
  const countriesMeta = [];
  const mapShapes = [];

  for (const [code, group] of groups.entries()) {
    if (!group.main) {
      throw new Error(`Missing main feature for ${code}`);
    }
    const props = group.main.properties;
    const iso2 = props.ISO_A2 !== '-99' ? props.ISO_A2 : props.ISO_A2_EH;
    let jaName = NAME_OVERRIDES[code];
    if (!jaName && iso2 && iso2 !== '-99' && !iso2.includes('-')) {
      try {
        jaName = displayNames.of(iso2);
      } catch {
        // fallback below
      }
    }
    if (!jaName) {
      jaName = props.NAME_JA || props.NAME;
    }

    const region = CONTINENT_TO_REGION[props.CONTINENT] || 'その他';
    countriesMeta.push({
      code,
      name: jaName,
      shortName: jaName,
      region,
    });

    const processedPolys = [];
    for (const f of group.features) {
      const polys =
        f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
      for (const poly of polys) {
        processedPolys.push(processPolygon(poly));
      }
    }

    processedPolys.sort((a, b) => b.bbox.area - a.bbox.area);
    const mainPoly = processedPolys[0];
    const kept = processedPolys.filter(
      (p, idx) => idx === 0 || (p.bbox.w >= 0.6 && p.bbox.h >= 0.6)
    );

    const totalArea = kept.reduce((sum, p) => sum + p.bbox.area, 0);
    const isMicrostate = Math.max(mainPoly.bbox.w, mainPoly.bbox.h) < 4.5;

    mapShapes.push({
      code,
      paths: kept.map((p) => p.d),
      centerX: Number(mainPoly.bbox.cx.toFixed(1)),
      centerY: Number(mainPoly.bbox.cy.toFixed(1)),
      isMicrostate,
      _sortArea: totalArea,
    });
  }

  countriesMeta.sort((a, b) => {
    const rDiff = REGION_ORDER.indexOf(a.region) - REGION_ORDER.indexOf(b.region);
    if (rDiff !== 0) return rDiff;
    return a.name.localeCompare(b.name, 'ja');
  });

  mapShapes.sort((a, b) => b._sortArea - a._sortArea);
  const cleanShapes = mapShapes.map(({ _sortArea, ...rest }) => rest);

  const countriesContent = `// Auto-generated from Natural Earth 50m Admin 0 Countries (Public Domain).
import type { AreaInfo } from './types.ts';

export const WORLD_COUNTRIES: readonly AreaInfo[] = ${JSON.stringify(
    countriesMeta,
    null,
    2
  )} as const;

export const TOTAL_WORLD_COUNTRIES = WORLD_COUNTRIES.length;

export const WORLD_COUNTRY_BY_CODE: Record<string, AreaInfo> = Object.fromEntries(
  WORLD_COUNTRIES.map((country) => [country.code, country])
);
`;

  const mapDataContent = `// Auto-generated from Natural Earth 50m Admin 0 Countries (Public Domain).
// Projected with Natural Earth I polynomial into viewBox="0 0 1200 600".

export interface WorldCountryShape {
  code: string;
  paths: readonly string[];
  centerX: number;
  centerY: number;
  isMicrostate: boolean;
}

export const WORLD_MAP_NEUTRAL_PATHS: readonly string[] = ${JSON.stringify(
    neutralPaths
  )} as const;

export const WORLD_MAP_COUNTRIES: readonly WorldCountryShape[] = ${JSON.stringify(
    cleanShapes
  )} as const;
`;

  fs.mkdirSync(path.dirname(OUT_COUNTRIES_FILE), { recursive: true });
  fs.mkdirSync(path.dirname(OUT_MAP_DATA_FILE), { recursive: true });
  fs.writeFileSync(OUT_COUNTRIES_FILE, countriesContent, 'utf8');
  fs.writeFileSync(OUT_MAP_DATA_FILE, mapDataContent, 'utf8');

  console.log(
    `Generated ${OUT_COUNTRIES_FILE} (${countriesMeta.length} countries) and ${OUT_MAP_DATA_FILE} (${cleanShapes.length} shapes, ${neutralPaths.length} neutral paths).`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
