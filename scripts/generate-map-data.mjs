import fs from 'node:fs';
import path from 'node:path';

const SOURCE_URL = 'https://raw.githubusercontent.com/geolonia/japanese-prefectures/master/map-full.svg';
const OUT_FILE = path.resolve(process.cwd(), 'src/data/japanMapData.ts');

async function main() {
  const res = await fetch(SOURCE_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch SVG (${res.status} ${res.statusText})`);
  }
  const svg = await res.text();

  const groupRegex = /<g\s+[^>]*data-code="(\d+)"[^>]*>([\s\S]*?)<\/g>/g;
  const shapes = [];

  for (const match of svg.matchAll(groupRegex)) {
    const openTag = match[0].slice(0, match[0].indexOf('>') + 1);
    const body = match[2];
    const code = Number(match[1]);
    const transformMatch = /transform="([^"]+)"/.exec(openTag);
    const transform = transformMatch ? transformMatch[1] : '';

    const polygons = [...body.matchAll(/<polygon[^>]*points="([^"]+)"[^>]*\/?>/g)].map((m) =>
      m[1].trim()
    );
    const paths = [...body.matchAll(/<path[^>]*d="([^"]+)"[^>]*\/?>/g)].map((m) =>
      m[1].trim()
    );

    shapes.push({ code, transform, polygons, paths });
  }

  shapes.sort((a, b) => a.code - b.code);

  if (shapes.length !== 47) {
    throw new Error(`Expected 47 prefectures, got ${shapes.length}`);
  }
  for (let i = 0; i < 47; i++) {
    if (shapes[i].code !== i + 1) {
      throw new Error(`Missing or out-of-order code at index ${i}: ${shapes[i].code}`);
    }
  }

  const content = `// Auto-generated from geolonia/japanese-prefectures (map-full.svg, GFDL).
// Do not include <title> elements so native SVG tooltips do not collide with custom hover tooltips.

export interface PrefectureMapShape {
  code: number;
  transform: string;
  polygons: string[];
  paths: string[];
}

export const JAPAN_MAP_PREFECTURES: readonly PrefectureMapShape[] = ${JSON.stringify(shapes, null, 2)} as const;
`;

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, content, 'utf8');
  console.log(`Generated ${OUT_FILE} with ${shapes.length} prefectures.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
