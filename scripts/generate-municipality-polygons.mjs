import fs from 'node:fs';
import path from 'node:path';

const SOURCE_BASE_URL =
  'https://raw.githubusercontent.com/smartnews-smri/japan-topography/main/data/municipality/topojson/s0010';
const OUT_DIR = path.resolve(process.cwd(), 'src/data/municipalities');
const MUNICIPALITIES_LIST_OUT = path.resolve(
  process.cwd(),
  'src/data/japanMunicipalities.ts'
);

const VIEWBOX_WIDTH = 800;
const VIEWBOX_HEIGHT = 600;
const PADDING = 24;

const ISLAND_SPLIT_CONFIG = {
  '13': {
    mainlandLabel: '本土（23区・多摩）',
    islandsLabel: '島しょ部（伊豆・小笠原）',
    islandCodes: new Set([
      '13361',
      '13362',
      '13363',
      '13364',
      '13381',
      '13382',
      '13401',
      '13402',
      '13421',
    ]),
  },
  '46': {
    mainlandLabel: '本土（薩摩・大隅）',
    islandsLabel: '離島（種子・屋久・トカラ・奄美）',
    islandCodes: new Set([
      '46213',
      '46222',
      '46303',
      '46304',
      '46501',
      '46502',
      '46505',
      '46523',
      '46524',
      '46525',
      '46527',
      '46529',
      '46530',
      '46531',
      '46532',
      '46533',
      '46534',
      '46535',
    ]),
  },
  '47': {
    mainlandLabel: '沖縄本島周辺',
    islandsLabel: '離島（先島・大東）',
    islandCodes: new Set([
      '47207',
      '47214',
      '47357',
      '47358',
      '47375',
      '47381',
      '47382',
    ]),
  },
};

function decodeArc(arc, transform) {
  let x = 0;
  let y = 0;
  const coords = [];
  for (const [dx, dy] of arc) {
    x += dx;
    y += dy;
    const lon = transform ? x * transform.scale[0] + transform.translate[0] : x;
    const lat = transform ? y * transform.scale[1] + transform.translate[1] : y;
    coords.push([lon, lat]);
  }
  return coords;
}

function decodeRing(arcIndices, decodedArcs) {
  const ring = [];
  for (const idx of arcIndices) {
    const arc = idx >= 0 ? decodedArcs[idx] : [...decodedArcs[~idx]].reverse();
    for (let i = 0; i < arc.length; i++) {
      if (i === 0 && ring.length > 0) {
        continue;
      }
      ring.push(arc[i]);
    }
  }
  return ring;
}

function extractRings(geometry, decodedArcs) {
  if (geometry.type === 'Polygon') {
    return [geometry.arcs.map((ring) => decodeRing(ring, decodedArcs))];
  }
  if (geometry.type === 'MultiPolygon') {
    return geometry.arcs.map((poly) =>
      poly.map((ring) => decodeRing(ring, decodedArcs))
    );
  }
  return [];
}

function mercatorYDeg(latDeg) {
  const rad = (latDeg * Math.PI) / 180;
  return (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

function buildMunicipalityName(props) {
  const n3 = props.N03_003 ? String(props.N03_003).trim() : '';
  const n4 = props.N03_004 ? String(props.N03_004).trim() : '';
  if (!n4 || n4 === '所属未定地') {
    return '';
  }
  if (n3 && n3.endsWith('市') && n4.endsWith('区')) {
    return `${n3}${n4}`;
  }
  return n4;
}

async function processPrefecture(prefNum) {
  const padded = String(prefNum).padStart(2, '0');
  const url = `${SOURCE_BASE_URL}/N03-21_${padded}_210101.json`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: ${res.status}`);
  }
  const topo = await res.json();
  const decodedArcs = topo.arcs.map((arc) => decodeArc(arc, topo.transform));

  const objKey = Object.keys(topo.objects)[0];
  const geometries = topo.objects[objKey].geometries;

  const buildViewData = (items) => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const item of items) {
      for (const poly of item.polygons) {
        for (const ring of poly) {
          for (const [x, y] of ring) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
    }

    const spanX = maxX - minX || 1;
    const spanY = maxY - minY || 1;
    const usableWidth = VIEWBOX_WIDTH - PADDING * 2;
    const usableHeight = VIEWBOX_HEIGHT - PADDING * 2;
    const scale = Math.min(usableWidth / spanX, usableHeight / spanY);
    const offsetX = PADDING + (usableWidth - spanX * scale) / 2;
    const offsetY = PADDING + (usableHeight - spanY * scale) / 2;

    const computeCentroid = (pts) => {
      if (!pts || pts.length === 0) {
        return { x: VIEWBOX_WIDTH / 2, y: VIEWBOX_HEIGHT / 2 };
      }
      let areaSum = 0;
      let cx = 0;
      let cy = 0;
      for (let i = 0; i < pts.length; i++) {
        const [x1, y1] = pts[i];
        const [x2, y2] = pts[(i + 1) % pts.length];
        const cross = x1 * y2 - x2 * y1;
        areaSum += cross;
        cx += (x1 + x2) * cross;
        cy += (y1 + y2) * cross;
      }
      if (Math.abs(areaSum) > 1e-6) {
        return { x: cx / (3 * areaSum), y: cy / (3 * areaSum) };
      }
      let sx = 0;
      let sy = 0;
      for (const [x, y] of pts) {
        sx += x;
        sy += y;
      }
      return { x: sx / pts.length, y: sy / pts.length };
    };

    const toPathData = (polygons) => {
      const paths = [];
      let bestRing = null;
      let bestAbsArea = -1;

      for (const poly of polygons) {
        const subpaths = [];
        for (let rIdx = 0; rIdx < poly.length; rIdx++) {
          const ring = poly[rIdx];
          if (ring.length < 3) continue;
          const pts = ring.map(([px, py]) => [
            offsetX + (px - minX) * scale,
            offsetY + (py - minY) * scale,
          ]);
          const formatted = pts.map(([sx, sy]) => `${sx.toFixed(1)},${sy.toFixed(1)}`);
          subpaths.push(`M${formatted[0]}L${formatted.slice(1).join('L')}Z`);

          if (rIdx === 0) {
            let area2 = 0;
            for (let i = 0; i < pts.length; i++) {
              const [x1, y1] = pts[i];
              const [x2, y2] = pts[(i + 1) % pts.length];
              area2 += x1 * y2 - x2 * y1;
            }
            const absArea = Math.abs(area2) * 0.5;
            if (absArea > bestAbsArea) {
              bestAbsArea = absArea;
              bestRing = pts;
            }
          }
        }
        if (subpaths.length > 0) {
          paths.push(subpaths.join(''));
        }
      }

      const centroid = computeCentroid(bestRing);
      return {
        paths,
        labelX: Number(centroid.x.toFixed(1)),
        labelY: Number(centroid.y.toFixed(1)),
      };
    };

    const neutralPaths = [];
    const municipalities = [];

    for (const item of items) {
      const { paths, labelX, labelY } = toPathData(item.polygons);
      if (paths.length === 0) continue;

      if (item.isNeutral) {
        neutralPaths.push(...paths);
      } else {
        municipalities.push({
          code: item.code,
          name: item.name,
          labelX,
          labelY,
          paths,
        });
      }
    }

    municipalities.sort((a, b) => a.code.localeCompare(b.code));
    return {
      viewBox: `0 0 ${VIEWBOX_WIDTH} ${VIEWBOX_HEIGHT}`,
      projection: { minX, minY, scale, offsetX, offsetY },
      neutralPaths,
      municipalities,
    };
  };

  const decodedItems = [];
  for (const geom of geometries) {
    const props = geom.properties || {};
    const code = props.N03_007 ? String(props.N03_007).trim() : '';
    const name = buildMunicipalityName(props);
    const polygons = extractRings(geom, decodedArcs);

    const projectedPolygons = polygons.map((poly) =>
      poly.map((ring) =>
        ring.map(([lon, lat]) => [lon, -mercatorYDeg(lat)])
      )
    );

    decodedItems.push({
      code,
      name,
      isNeutral: !code || !name,
      polygons: projectedPolygons,
    });
  }

  const allView = buildViewData(decodedItems);
  const splitConfig = ISLAND_SPLIT_CONFIG[String(prefNum)];

  let views;
  if (splitConfig) {
    const mainlandItems = decodedItems.filter(
      (item) => !item.isNeutral && !splitConfig.islandCodes.has(item.code)
    );
    const islandItems = decodedItems.filter(
      (item) => !item.isNeutral && splitConfig.islandCodes.has(item.code)
    );
    const mainlandView = buildViewData(mainlandItems);
    const islandsView = buildViewData(islandItems);

    views = [
      { id: 'mainland', label: splitConfig.mainlandLabel, ...mainlandView },
      { id: 'islands', label: splitConfig.islandsLabel, ...islandsView },
      { id: 'all', label: '全体', ...allView },
    ];
  }

  const prefData = {
    prefCode: String(prefNum),
    viewBox: allView.viewBox,
    projection: allView.projection,
    neutralPaths: allView.neutralPaths,
    municipalities: allView.municipalities,
    ...(views ? { views } : {}),
  };

  const outPath = path.join(OUT_DIR, `${prefNum}.json`);
  fs.writeFileSync(outPath, JSON.stringify(prefData), 'utf8');

  return allView.municipalities.map((m) => m.name);
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const byPref = {};
  let totalCount = 0;

  for (let prefNum = 1; prefNum <= 47; prefNum++) {
    const names = await processPrefecture(prefNum);
    const uniqueNames = [...new Set(names)];
    byPref[String(prefNum)] = uniqueNames;
    totalCount += uniqueNames.length;
    console.log(`Pref ${prefNum}: ${uniqueNames.length} municipalities`);
  }

  const listContent = `// Auto-generated from MLIT National Land Numerical Information (N03, via smartnews-smri/japan-topography).
// Ordinance-designated city wards are listed individually (e.g. 横浜市鶴見区) to match GIS polygons.

export const JAPAN_MUNICIPALITIES_BY_PREF: Record<string, readonly string[]> = ${JSON.stringify(
    byPref,
    null,
    2
  )} as const;
`;

  fs.writeFileSync(MUNICIPALITIES_LIST_OUT, listContent, 'utf8');
  console.log(`Done! Total municipalities: ${totalCount}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
