import fs from 'node:fs';
import path from 'node:path';

const SOURCE_URL = 'https://geolonia.github.io/japanese-addresses/api/ja.json';
const OUT_FILE = path.resolve(process.cwd(), 'src/data/japanMunicipalities.ts');

const PREFECTURES = [
  { code: 1, name: '北海道' },
  { code: 2, name: '青森県' },
  { code: 3, name: '岩手県' },
  { code: 4, name: '宮城県' },
  { code: 5, name: '秋田県' },
  { code: 6, name: '山形県' },
  { code: 7, name: '福島県' },
  { code: 8, name: '茨城県' },
  { code: 9, name: '栃木県' },
  { code: 10, name: '群馬県' },
  { code: 11, name: '埼玉県' },
  { code: 12, name: '千葉県' },
  { code: 13, name: '東京都' },
  { code: 14, name: '神奈川県' },
  { code: 15, name: '新潟県' },
  { code: 16, name: '富山県' },
  { code: 17, name: '石川県' },
  { code: 18, name: '福井県' },
  { code: 19, name: '山梨県' },
  { code: 20, name: '長野県' },
  { code: 21, name: '岐阜県' },
  { code: 22, name: '静岡県' },
  { code: 23, name: '愛知県' },
  { code: 24, name: '三重県' },
  { code: 25, name: '滋賀県' },
  { code: 26, name: '京都府' },
  { code: 27, name: '大阪府' },
  { code: 28, name: '兵庫県' },
  { code: 29, name: '奈良県' },
  { code: 30, name: '和歌山県' },
  { code: 31, name: '鳥取県' },
  { code: 32, name: '島根県' },
  { code: 33, name: '岡山県' },
  { code: 34, name: '広島県' },
  { code: 35, name: '山口県' },
  { code: 36, name: '徳島県' },
  { code: 37, name: '香川県' },
  { code: 38, name: '愛媛県' },
  { code: 39, name: '高知県' },
  { code: 40, name: '福岡県' },
  { code: 41, name: '佐賀県' },
  { code: 42, name: '長崎県' },
  { code: 43, name: '熊本県' },
  { code: 44, name: '大分県' },
  { code: 45, name: '宮崎県' },
  { code: 46, name: '鹿児島県' },
  { code: 47, name: '沖縄県' },
];

const DESIGNATED_CITIES = [
  '札幌市',
  '仙台市',
  'さいたま市',
  '千葉市',
  '横浜市',
  '川崎市',
  '相模原市',
  '新潟市',
  '静岡市',
  '浜松市',
  '名古屋市',
  '京都市',
  '大阪市',
  '堺市',
  '神戸市',
  '岡山市',
  '広島市',
  '北九州市',
  '福岡市',
  '熊本市',
];

function normalizeMunicipalityName(raw) {
  const designated = DESIGNATED_CITIES.find(
    (city) => raw.startsWith(city) && raw.length > city.length && raw.endsWith('区')
  );
  if (designated) {
    return designated;
  }
  if (!raw.endsWith('市') && !raw.endsWith('区')) {
    return raw.replace(/^.+?郡/, '');
  }
  return raw;
}

async function main() {
  const res = await fetch(SOURCE_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch municipalities (${res.status} ${res.statusText})`);
  }
  const data = await res.json();

  const byPref = {};
  let totalCount = 0;

  for (const pref of PREFECTURES) {
    const rawList = data[pref.name];
    if (!Array.isArray(rawList) || rawList.length === 0) {
      throw new Error(`Missing municipalities for ${pref.name} (${pref.code})`);
    }
    const seen = new Set();
    const list = [];
    for (const entry of rawList) {
      const normalized = normalizeMunicipalityName(entry);
      if (!normalized) {
        throw new Error(`Normalized empty name from ${entry} in ${pref.name}`);
      }
      if (!seen.has(normalized)) {
        seen.add(normalized);
        list.push(normalized);
      }
    }
    if (list.length === 0) {
      throw new Error(`Empty municipality list for ${pref.name}`);
    }
    byPref[String(pref.code)] = list;
    totalCount += list.length;
  }

  const content = `// Auto-generated from geolonia/japanese-addresses (api/ja.json).
// Ordinance-designated city wards are grouped at city level; Tokyo 23 special wards remain individual entries.

export const JAPAN_MUNICIPALITIES_BY_PREF: Record<string, readonly string[]> = ${JSON.stringify(
    byPref,
    null,
    2
  )} as const;
`;

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, content, 'utf8');
  console.log(
    `Generated ${OUT_FILE} with ${Object.keys(byPref).length} prefectures and ${totalCount} municipalities.`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
