import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Copy,
  Globe,
  Map as MapIcon,
  SlidersHorizontal,
  Target,
} from 'lucide-react';
import { createProject, fetchProjects } from '../api/client.ts';
import {
  AreaSettingsEditor,
  buildAreaSettingsPayload,
  isAreaSettingConfigured,
  type AreaDraftSetting,
} from '../components/AreaSettingsEditor.tsx';
import { TargetAreaPicker } from '../components/TargetAreaPicker.tsx';
import { getAreaUnitLabel, getTotalCountForMapType } from '../shared/areas.ts';
import { DEFAULT_PROJECT_COLOR, PRESET_COLORS } from '../shared/colors.ts';
import type { MapType, ProjectSummary } from '../shared/types.ts';

const TARGET_PRESETS: Record<MapType, readonly number[]> = {
  japan: [10, 24, 47],
  world: [10, 30, 50, 100, 197],
};

export function ProjectCreatePage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const initialTemplateId = searchParams.get('template') ?? '';

  const [existingProjects, setExistingProjects] = useState<ProjectSummary[]>([]);
  const [sourceProjectId, setSourceProjectId] = useState(initialTemplateId);
  const [includeGisLayers, setIncludeGisLayers] = useState(true);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [mapType, setMapType] = useState<MapType>('japan');
  const [targetCount, setTargetCount] = useState<number>(47);
  const [targetMode, setTargetMode] = useState<'areas' | 'count'>('count');
  const [isCustomTarget, setIsCustomTarget] = useState(false);
  const [color, setColor] = useState(DEFAULT_PROJECT_COLOR);
  const [areaSettingsByMapType, setAreaSettingsByMapType] = useState<
    Record<MapType, Record<string, AreaDraftSetting>>
  >({ japan: {}, world: {} });
  const [showAreaSettings, setShowAreaSettings] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchProjects()
      .then((list) => {
        if (cancelled) return;
        setExistingProjects(list);
        if (initialTemplateId) {
          const matched = list.find((p) => p.id === initialTemplateId);
          if (matched) {
            setMapType(matched.mapType);
            setTargetCount(matched.targetCount);
            setColor(matched.color);
            setName((prev) => (prev.trim() ? prev : `${matched.name} のコピー`));
          }
        }
      })
      .catch(() => {
        // Ignore project list load error
      });
    return () => {
      cancelled = true;
    };
  }, [initialTemplateId]);

  const handleSelectSourceProject = (nextSourceId: string) => {
    setSourceProjectId(nextSourceId);
    if (!nextSourceId) return;
    const matched = existingProjects.find((p) => p.id === nextSourceId);
    if (!matched) return;
    setMapType(matched.mapType);
    setTargetCount(matched.targetCount);
    setColor(matched.color);
    if (!name.trim() || existingProjects.some((p) => `${p.name} のコピー` === name.trim())) {
      setName(`${matched.name} のコピー`);
    }
  };

  const totalCount = getTotalCountForMapType(mapType);
  const unitLabel = getAreaUnitLabel(mapType);
  const currentAreaSettings = areaSettingsByMapType[mapType];
  const configuredAreaCount = Object.values(currentAreaSettings).filter((item) =>
    isAreaSettingConfigured(item)
  ).length;
  const targetAreaCodes = Object.entries(currentAreaSettings)
    .filter(([, setting]) => setting.isTarget)
    .map(([code]) => code);

  const handleTargetAreaCodesChange = (nextCodes: string[]) => {
    const nextSet = new Set(nextCodes);
    setAreaSettingsByMapType((prevAll) => {
      const prev = prevAll[mapType];
      const next: Record<string, AreaDraftSetting> = {};
      const allCodes = new Set([...Object.keys(prev), ...nextCodes]);
      for (const code of allCodes) {
        const existing = prev[code] ?? {
          color: null,
          isTarget: false,
          targetDate: null,
          todos: [],
        };
        const updated: AreaDraftSetting = {
          ...existing,
          isTarget: nextSet.has(code),
        };
        if (isAreaSettingConfigured(updated)) {
          next[code] = updated;
        }
      }
      return { ...prevAll, [mapType]: next };
    });
  };

  const handleSelectMapType = (nextType: MapType) => {
    setMapType(nextType);
    const nextTotal = getTotalCountForMapType(nextType);
    if (!isCustomTarget) {
      setTargetCount(nextTotal);
    } else {
      setTargetCount((prev) => Math.min(nextTotal, Math.max(1, prev)));
    }
  };

  const handleTargetChange = (value: number) => {
    if (Number.isNaN(value)) {
      return;
    }
    const clamped = Math.min(totalCount, Math.max(1, Math.trunc(value)));
    setTargetCount(clamped);
    setIsCustomTarget(clamped !== totalCount);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError('プロジェクト名を入力してください');
      return;
    }
    if (targetMode === 'areas') {
      if (targetAreaCodes.length === 0) {
        setError(`目標にする${unitLabel}を1つ以上選択してください`);
        return;
      }
    } else if (!Number.isInteger(targetCount) || targetCount < 1 || targetCount > totalCount) {
      setError(`目標値は1から${totalCount}の整数で入力してください`);
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const areaSettings = buildAreaSettingsPayload(currentAreaSettings);
      const project = await createProject({
        name: trimmed,
        description: description.trim(),
        color,
        mapType,
        targetCount: targetMode === 'areas' ? targetAreaCodes.length : targetCount,
        targetAreaCodes: targetMode === 'areas' ? targetAreaCodes : undefined,
        areaSettings,
        ...(sourceProjectId
          ? {
              sourceProjectId,
              includeGisLayers,
            }
          : {}),
      });
      navigate(`/projects/${project.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'プロジェクトの作成に失敗しました');
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4 sm:px-6">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 transition-colors hover:text-slate-900"
          >
            <ArrowLeft className="h-4 w-4" />
            プロジェクト一覧に戻る
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
          <div className="flex items-center gap-3 border-b border-slate-100 pb-5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-white">
              <MapIcon className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-slate-900">
                新規プロジェクト作成
              </h1>
              <p className="text-xs text-slate-500">
                日本地図または世界地図の白地図と目標値を設定してSQLiteデータベースを作成します
              </p>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="mt-6 space-y-6">
            {error && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
                {error}
              </div>
            )}

            {/* Template source selection */}
            {existingProjects.length > 0 && (
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                <label
                  htmlFor="project-template-source"
                  className="mb-1.5 flex items-center gap-1.5 text-sm font-semibold text-slate-800"
                >
                  <Copy className="h-4 w-4 text-slate-600" />
                  既存プロジェクトから引き継ぐ（任意）
                </label>
                <select
                  id="project-template-source"
                  value={sourceProjectId}
                  onChange={(e) => handleSelectSourceProject(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-slate-500 focus:ring-2 focus:ring-slate-900/10"
                >
                  <option value="">引き継がない（白紙から作成）</option>
                  {existingProjects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}（{p.mapType === 'world' ? '世界地図' : '日本地図'}）
                    </option>
                  ))}
                </select>
                {sourceProjectId && (
                  <div className="mt-2.5 space-y-2 text-xs text-slate-600">
                    <p>
                      選択したプロジェクトのToDo項目（すべて未完了にリセット）と目標エリアを引き継いで作成します。
                    </p>
                    <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-slate-700">
                      <input
                        type="checkbox"
                        checked={includeGisLayers}
                        onChange={(e) => setIncludeGisLayers(e.target.checked)}
                        className="h-4 w-4 rounded border-slate-300 accent-slate-900"
                      />
                      GISレイヤー（地物データ）も引き継ぐ
                    </label>
                  </div>
                )}
              </div>
            )}

            {/* Map type selection */}
            <div>
              <span className="mb-2 block text-sm font-semibold text-slate-800">
                地図の種類 <span className="text-rose-500">*</span>
              </span>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={Boolean(sourceProjectId)}
                  onClick={() => handleSelectMapType('japan')}
                  className={`flex items-start gap-3 rounded-xl border p-4 text-left transition-all disabled:cursor-not-allowed disabled:opacity-60 ${
                    mapType === 'japan'
                      ? 'border-slate-900 bg-slate-900/5 ring-2 ring-slate-900/15'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div
                    className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                      mapType === 'japan'
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    <MapIcon className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-900">日本地図</div>
                    <p className="mt-0.5 text-xs text-slate-500">
                      47都道府県・市区町村ごとのToDo設定に対応
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={Boolean(sourceProjectId)}
                  onClick={() => handleSelectMapType('world')}
                  className={`flex items-start gap-3 rounded-xl border p-4 text-left transition-all disabled:cursor-not-allowed disabled:opacity-60 ${
                    mapType === 'world'
                      ? 'border-slate-900 bg-slate-900/5 ring-2 ring-slate-900/15'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div
                    className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                      mapType === 'world'
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    <Globe className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-900">世界地図</div>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {getTotalCountForMapType('world')}の国と地域・自由ToDoに対応
                    </p>
                  </div>
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="project-name"
                className="mb-1.5 block text-sm font-semibold text-slate-800"
              >
                プロジェクト名 <span className="text-rose-500">*</span>
              </label>
              <input
                id="project-name"
                type="text"
                required
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={
                  mapType === 'world'
                    ? '例：世界一周旅行、海外拠点展開、各国映画鑑賞'
                    : '例：全国営業所ヒアリング、道の駅制覇、市区町村巡り'
                }
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:ring-2 focus:ring-slate-200 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="project-description"
                className="mb-1.5 block text-sm font-semibold text-slate-800"
              >
                説明（任意）
              </label>
              <textarea
                id="project-description"
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="作業の目的やメモの書き方ルールなどがあれば記入できます"
                className="w-full resize-y rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:ring-2 focus:ring-slate-200 focus:outline-none"
              />
            </div>

            {/* Target setting */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-800">
                  <Target className="h-4 w-4 text-slate-600" />
                  目標設定
                </span>
                <span className="text-xs font-medium text-slate-500">
                  全体: {totalCount} {unitLabel}
                </span>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-1 rounded-lg bg-slate-200/70 p-1 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setTargetMode('areas')}
                  className={`rounded-md py-1.5 transition-colors ${
                    targetMode === 'areas'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  特定の{unitLabel}を指定 ({targetAreaCodes.length})
                </button>
                <button
                  type="button"
                  onClick={() => setTargetMode('count')}
                  className={`rounded-md py-1.5 transition-colors ${
                    targetMode === 'count'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  達成数のみを指定 ({targetCount})
                </button>
              </div>

              {targetMode === 'areas' ? (
                <div className="mt-3 space-y-2">
                  <p className="text-xs text-slate-600">
                    達成目標にする{unitLabel}を任意の個数選択してください。選択したすべてを完了すると目標達成になります。
                  </p>
                  <TargetAreaPicker
                    mapType={mapType}
                    selectedCodes={targetAreaCodes}
                    onChange={handleTargetAreaCodesChange}
                  />
                </div>
              ) : (
                <>
                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <div className="flex items-center gap-2">
                      <input
                        id="project-target-count"
                        type="number"
                        min={1}
                        max={totalCount}
                        value={targetCount}
                        onChange={(e) => handleTargetChange(Number(e.target.value))}
                        className="w-24 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-900 focus:border-slate-500 focus:ring-2 focus:ring-slate-200 focus:outline-none"
                      />
                      <span className="text-sm text-slate-600">
                        / {totalCount} 箇所
                      </span>
                    </div>

                    <input
                      type="range"
                      min={1}
                      max={totalCount}
                      value={targetCount}
                      onChange={(e) => handleTargetChange(Number(e.target.value))}
                      aria-label="目標達成数スライダー"
                      className="min-w-[140px] flex-1 accent-slate-900"
                    />
                  </div>

                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    {TARGET_PRESETS[mapType].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => handleTargetChange(preset)}
                        className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                          targetCount === preset
                            ? 'border-slate-900 bg-slate-900 text-white'
                            : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                        }`}
                      >
                        {preset === totalCount ? `全制覇 (${preset})` : `${preset}箇所`}
                      </button>
                    ))}
                  </div>

                  <p className="mt-2 text-xs text-slate-500">
                    全 {totalCount} {unitLabel}のうち、
                    <span className="font-semibold text-slate-800">{targetCount} 箇所</span>
                    を塗りつぶすと目標達成になります。
                  </p>
                </>
              )}
            </div>

            <div>
              <span className="mb-2 block text-sm font-semibold text-slate-800">
                基本の塗りつぶし色（任意）
              </span>
              <div className="flex flex-wrap items-center gap-3">
                {PRESET_COLORS.map((preset) => {
                  const selected = color.toLowerCase() === preset.value.toLowerCase();
                  return (
                    <button
                      key={preset.value}
                      type="button"
                      onClick={() => setColor(preset.value)}
                      aria-label={preset.label}
                      className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition-all ${
                        selected
                          ? 'border-slate-900 bg-slate-900/5 ring-2 ring-slate-900/15'
                          : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      <span
                        className="h-4 w-4 rounded-full border border-black/10"
                        style={{ backgroundColor: preset.value }}
                      />
                      {preset.label}
                    </button>
                  );
                })}

                <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-slate-300">
                  <input
                    type="color"
                    value={color}
                    onChange={(e) => setColor(e.target.value)}
                    className="h-5 w-5 cursor-pointer border-0 bg-transparent p-0"
                    aria-label="カスタム色を選択"
                  />
                  カスタム
                </label>
              </div>
            </div>

            {/* Area-level colors & ToDos (optional) */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/50">
              <button
                type="button"
                onClick={() => setShowAreaSettings((prev) => !prev)}
                className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-slate-50"
              >
                <div className="flex items-center gap-2.5">
                  <SlidersHorizontal className="h-4 w-4 text-slate-600" />
                  <div>
                    <div className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                      エリア別の配色・ToDo設定（任意）
                      {configuredAreaCount > 0 && (
                        <span className="rounded-full bg-slate-900 px-2 py-0.5 text-[11px] font-semibold text-white">
                          {configuredAreaCount}件設定済み
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-500">
                      {unitLabel}ごとの個別色やToDoリストを作成時に設定できます（作成後も設定画面から変更可能）
                    </p>
                  </div>
                </div>
                {showAreaSettings ? (
                  <ChevronUp className="h-4 w-4 shrink-0 text-slate-500" />
                ) : (
                  <ChevronDown className="h-4 w-4 shrink-0 text-slate-500" />
                )}
              </button>

              {showAreaSettings && (
                <div className="border-t border-slate-200 p-4">
                  <AreaSettingsEditor
                    mapType={mapType}
                    baseColor={color}
                    value={currentAreaSettings}
                    onChange={(next) =>
                      setAreaSettingsByMapType((prev) => ({
                        ...prev,
                        [mapType]: next,
                      }))
                    }
                  />
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 border-t border-slate-100 pt-5">
              <Link
                to="/"
                className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
              >
                キャンセル
              </Link>
              <button
                type="submit"
                disabled={submitting || !name.trim()}
                className="rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-slate-800 disabled:opacity-50"
              >
                {submitting ? '作成中...' : '作成して白地図を開く'}
              </button>
            </div>
          </form>
        </div>
      </main>
    </div>
  );
}
