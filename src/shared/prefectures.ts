export interface PrefectureInfo {
  code: number;
  name: string;
  shortName: string;
  region: string;
}

export const PREFECTURES: readonly PrefectureInfo[] = [
  { code: 1, name: '北海道', shortName: '北海道', region: '北海道・東北' },
  { code: 2, name: '青森県', shortName: '青森', region: '北海道・東北' },
  { code: 3, name: '岩手県', shortName: '岩手', region: '北海道・東北' },
  { code: 4, name: '宮城県', shortName: '宮城', region: '北海道・東北' },
  { code: 5, name: '秋田県', shortName: '秋田', region: '北海道・東北' },
  { code: 6, name: '山形県', shortName: '山形', region: '北海道・東北' },
  { code: 7, name: '福島県', shortName: '福島', region: '北海道・東北' },
  { code: 8, name: '茨城県', shortName: '茨城', region: '関東' },
  { code: 9, name: '栃木県', shortName: '栃木', region: '関東' },
  { code: 10, name: '群馬県', shortName: '群馬', region: '関東' },
  { code: 11, name: '埼玉県', shortName: '埼玉', region: '関東' },
  { code: 12, name: '千葉県', shortName: '千葉', region: '関東' },
  { code: 13, name: '東京都', shortName: '東京', region: '関東' },
  { code: 14, name: '神奈川県', shortName: '神奈川', region: '関東' },
  { code: 15, name: '新潟県', shortName: '新潟', region: '中部' },
  { code: 16, name: '富山県', shortName: '富山', region: '中部' },
  { code: 17, name: '石川県', shortName: '石川', region: '中部' },
  { code: 18, name: '福井県', shortName: '福井', region: '中部' },
  { code: 19, name: '山梨県', shortName: '山梨', region: '中部' },
  { code: 20, name: '長野県', shortName: '長野', region: '中部' },
  { code: 21, name: '岐阜県', shortName: '岐阜', region: '中部' },
  { code: 22, name: '静岡県', shortName: '静岡', region: '中部' },
  { code: 23, name: '愛知県', shortName: '愛知', region: '中部' },
  { code: 24, name: '三重県', shortName: '三重', region: '近畿' },
  { code: 25, name: '滋賀県', shortName: '滋賀', region: '近畿' },
  { code: 26, name: '京都府', shortName: '京都', region: '近畿' },
  { code: 27, name: '大阪府', shortName: '大阪', region: '近畿' },
  { code: 28, name: '兵庫県', shortName: '兵庫', region: '近畿' },
  { code: 29, name: '奈良県', shortName: '奈良', region: '近畿' },
  { code: 30, name: '和歌山県', shortName: '和歌山', region: '近畿' },
  { code: 31, name: '鳥取県', shortName: '鳥取', region: '中国' },
  { code: 32, name: '島根県', shortName: '島根', region: '中国' },
  { code: 33, name: '岡山県', shortName: '岡山', region: '中国' },
  { code: 34, name: '広島県', shortName: '広島', region: '中国' },
  { code: 35, name: '山口県', shortName: '山口', region: '中国' },
  { code: 36, name: '徳島県', shortName: '徳島', region: '四国' },
  { code: 37, name: '香川県', shortName: '香川', region: '四国' },
  { code: 38, name: '愛媛県', shortName: '愛媛', region: '四国' },
  { code: 39, name: '高知県', shortName: '高知', region: '四国' },
  { code: 40, name: '福岡県', shortName: '福岡', region: '九州・沖縄' },
  { code: 41, name: '佐賀県', shortName: '佐賀', region: '九州・沖縄' },
  { code: 42, name: '長崎県', shortName: '長崎', region: '九州・沖縄' },
  { code: 43, name: '熊本県', shortName: '熊本', region: '九州・沖縄' },
  { code: 44, name: '大分県', shortName: '大分', region: '九州・沖縄' },
  { code: 45, name: '宮崎県', shortName: '宮崎', region: '九州・沖縄' },
  { code: 46, name: '鹿児島県', shortName: '鹿児島', region: '九州・沖縄' },
  { code: 47, name: '沖縄県', shortName: '沖縄', region: '九州・沖縄' },
] as const;

export const TOTAL_PREFECTURES = PREFECTURES.length;

export const PREFECTURE_BY_CODE: Record<number, PrefectureInfo> = Object.fromEntries(
  PREFECTURES.map((pref) => [pref.code, pref])
);
