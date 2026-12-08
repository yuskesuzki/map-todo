import fs from 'node:fs';
import path from 'node:path';

const SOURCE_URL = 'https://raw.githubusercontent.com/dataofjapan/land/master/japan.topojson';
const OUT_FILE = path.resolve(process.cwd(), 'src/data/japanMapData.ts');

function mercatorYDeg(latDeg) {
  const clamped = Math.max(-85.05, Math.min(85.05, latDeg));
  const rad = (clamped * Math.PI) / 180;
  return (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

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

function stitchRing(arcIndices, decodedArcs) {
  const ring = [];
  for (const rawIdx of arcIndices) {
    const reversed = rawIdx < 0;
    const idx = reversed ? ~rawIdx : rawIdx;
    const arc = decodedArcs[idx];
    if (!arc) continue;
    const pts = reversed ? [...arc].reverse() : arc;
    for (let i = 0; i < pts.length; i++) {
      if (ring.length > 0 && i === 0) continue;
      ring.push(pts[i]);
    }
  }
  return ring;
}

function extractPolygons(geom, decodedArcs) {
  if (geom.type === 'Polygon') {
    return [geom.arcs.map((ringArcs) => stitchRing(ringArcs, decodedArcs))];
  }
  if (geom.type === 'MultiPolygon') {
    return geom.arcs.map((polyArcs) =>
      polyArcs.map((ringArcs) => stitchRing(ringArcs, decodedArcs))
    );
  }
  return [];
}

function rdp(pts, eps) {
  if (pts.length <= 2) return pts;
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

async function main() {
  const res = await fetch(SOURCE_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch TopoJSON (${res.status} ${res.statusText})`);
  }
  const topo = await res.json();
  const decodedArcs = topo.arcs.map((arc) => decodeArc(arc, topo.transform));
  const geometries = topo.objects.japan.geometries;

  let mMinX = Infinity, mMaxX = -Infinity, mMinY = Infinity, mMaxY = -Infinity;
  let oMinX = Infinity, oMaxX = -Infinity, oMinY = Infinity, oMaxY = -Infinity;

  const prefPolygons = new Map();

  for (const geom of geometries) {
    const code = Number(geom.properties.id);
    const polys = extractPolygons(geom, decodedArcs);
    prefPolygons.set(code, polys);

    for (const poly of polys) {
      for (const ring of poly) {
        for (const [lon, lat] of ring) {
          const my = -mercatorYDeg(lat);
          if (code === 47) {
            if (lon < oMinX) oMinX = lon;
            if (lon > oMaxX) oMaxX = lon;
            if (my < oMinY) oMinY = my;
            if (my > oMaxY) oMaxY = my;
          } else if (lat >= 29) {
            if (lon < mMinX) mMinX = lon;
            if (lon > mMaxX) mMaxX = lon;
            if (my < mMinY) mMinY = my;
            if (my > mMaxY) mMaxY = my;
          }
        }
      }
    }
  }

  const mSpanX = mMaxX - mMinX;
  const mSpanY = mMaxY - mMinY;
  const mScale = Math.min(936 / mSpanX, 948 / mSpanY);
  const mOffsetX = 32 + (936 - mSpanX * mScale) / 2;
  const mOffsetY = 26 + (948 - mSpanY * mScale) / 2;
  const mainlandProj = {
    minX: mMinX,
    minY: mMinY,
    scale: mScale,
    offsetX: mOffsetX,
    offsetY: mOffsetY,
  };

  // Okinawa inset inside rect(x=46, y=109, width=260, height=271), leaving room for badge
  const oSpanX = oMaxX - oMinX;
  const oSpanY = oMaxY - oMinY;
  const oScale = Math.min(236 / oSpanX, 200 / oSpanY);
  const oOffsetX = 58 + (236 - oSpanX * oScale) / 2;
  const oOffsetY = 162 + (200 - oSpanY * oScale) / 2;
  const okinawaProj = {
    minX: oMinX,
    minY: oMinY,
    scale: oScale,
    offsetX: oOffsetX,
    offsetY: oOffsetY,
  };

  const projectLonLat = ([lon, lat], code) => {
    const proj = code === 47 ? okinawaProj : mainlandProj;
    const my = -mercatorYDeg(lat);
    return [
      proj.offsetX + (lon - proj.minX) * proj.scale,
      proj.offsetY + (my - proj.minY) * proj.scale,
    ];
  };

  const shapes = [];
  for (let code = 1; code <= 47; code++) {
    const polys = prefPolygons.get(code) || [];
    const paths = [];
    for (const poly of polys) {
      // Skip distant Ogasawara islands (< 29 deg N) in Tokyo mainland map
      if (code === 13) {
        const outer = poly[0] || [];
        if (outer.length > 0 && outer[0][1] < 29) {
          continue;
        }
      }
      const subpaths = [];
      for (const ring of poly) {
        if (ring.length < 3) continue;
        const projected = ring.map((pt) => projectLonLat(pt, code));
        const simplified = rdp(projected, 0.55);
        if (simplified.length < 3) continue;
        const cmds = simplified.map(
          ([x, y], idx) => `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`
        );
        subpaths.push(`${cmds.join('')}Z`);
      }
      if (subpaths.length > 0) {
        paths.push(subpaths.join(''));
      }
    }
    shapes.push({
      code,
      transform: '',
      polygons: [],
      paths,
    });
  }

  const content = `// Auto-generated from dataofjapan/land (japan.topojson) with exact Mercator projection into viewBox="0 0 1000 1000".
// Do not include <title> elements so native SVG tooltips do not collide with custom hover tooltips.

export interface JapanMapProjection {
  minX: number;
  minY: number;
  scale: number;
  offsetX: number;
  offsetY: number;
}

export const JAPAN_MAP_MAINLAND_PROJECTION: JapanMapProjection = ${JSON.stringify(
    mainlandProj,
    null,
    2
  )};

export const JAPAN_MAP_OKINAWA_PROJECTION: JapanMapProjection = ${JSON.stringify(
    okinawaProj,
    null,
    2
  )};

export interface PrefectureMapShape {
  code: number;
  transform: string;
  polygons: string[];
  paths: string[];
}

export const JAPAN_MAP_PREFECTURES: readonly PrefectureMapShape[] = ${JSON.stringify(
    shapes,
    null,
    2
  )} as const;
`;

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, content, 'utf8');
  console.log(`Generated ${OUT_FILE} with ${shapes.length} prefectures.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
