import { useEffect, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  AlertTriangle,
  Building2,
  Calendar,
  Check,
  ListTodo,
  Palette,
  Plus,
  RotateCcw,
  Search,
  Target,
  Trash2,
} from 'lucide-react';
import { JAPAN_MUNICIPALITIES_BY_PREF } from '../data/japanMunicipalities.ts';
import { getAreasForMapType, getAreaUnitLabel } from '../shared/areas.ts';
import { PRESET_COLORS } from '../shared/colors.ts';
import { formatCountdownLabel, getDaysUntilTargetDate } from '../shared/datetime.ts';
import type { AreaSettingInput, MapType } from '../shared/types.ts';

export interface AreaDraftTodo {
  id: string;
  title: string;
  memo: string;
  completed?: boolean;
  subAreaPath?: string;
  targetDate?: string | null;
}

export interface AreaDraftSetting {
  color: string | null;
  isTarget: boolean;
  targetDate: string | null;
  todos: AreaDraftTodo[];
}

export function isAreaSettingConfigured(setting?: AreaDraftSetting): boolean {
  return Boolean(
    setting &&
      (setting.color !== null ||
        setting.isTarget ||
        setting.targetDate !== null ||
        setting.todos.length > 0)
  );
}

interface AreaSettingsEditorProps {
  mapType: MapType;
  baseColor: string;
  value: Record<string, AreaDraftSetting>;
  onChange: (next: Record<string, AreaDraftSetting>) => void;
  initialSelectedAreaCode?: string | null;
}

function createLocalTodoId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `todo-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function buildAreaSettingsPayload(
  drafts: Record<string, AreaDraftSetting>,
  initialCodes: Iterable<string> = []
): Record<string, AreaSettingInput> | undefined {
  const codes = new Set<string>([...initialCodes, ...Object.keys(drafts)]);
  if (codes.size === 0) {
    return undefined;
  }

  const payload: Record<string, AreaSettingInput> = {};
  for (const code of codes) {
    const draft = drafts[code];
    if (!draft) {
      payload[code] = { color: null, isTarget: false, targetDate: null, todos: [] };
      continue;
    }
    payload[code] = {
      color: draft.color,
      isTarget: draft.isTarget,
      targetDate: draft.targetDate,
      todos: draft.todos.map((todo) => ({
        id: todo.id,
        title: todo.title,
        memo: todo.memo,
        ...(todo.subAreaPath !== undefined ? { subAreaPath: todo.subAreaPath } : {}),
        ...(todo.targetDate !== undefined ? { targetDate: todo.targetDate } : {}),
      })),
    };
  }
  return payload;
}

export function AreaSettingsEditor({
  mapType,
  baseColor,
  value,
  onChange,
  initialSelectedAreaCode,
}: AreaSettingsEditorProps) {
  const allAreas = useMemo(() => getAreasForMapType(mapType), [mapType]);
  const unitLabel = getAreaUnitLabel(mapType);

  const [selectedAreaCode, setSelectedAreaCode] = useState<string>(() => {
    if (
      initialSelectedAreaCode &&
      allAreas.some((area) => area.code === initialSelectedAreaCode)
    ) {
      return initialSelectedAreaCode;
    }
    return allAreas[0]?.code ?? '';
  });

  const [areaSearch, setAreaSearch] = useState('');
  const [areaFilter, setAreaFilter] = useState<'all' | 'configured'>('all');
  const [newTodoTitle, setNewTodoTitle] = useState('');
  const [newTodoMemo, setNewTodoMemo] = useState('');
  const [todoSearch, setTodoSearch] = useState('');
  const [muniSearch, setMuniSearch] = useState('');
  const [showAllMunis, setShowAllMunis] = useState(false);

  useEffect(() => {
    if (
      initialSelectedAreaCode &&
      allAreas.some((area) => area.code === initialSelectedAreaCode)
    ) {
      setSelectedAreaCode(initialSelectedAreaCode);
    } else if (!allAreas.some((area) => area.code === selectedAreaCode)) {
      setSelectedAreaCode(allAreas[0]?.code ?? '');
    }
  }, [allAreas, initialSelectedAreaCode, selectedAreaCode]);

  const [pendingTargetDateConfirm, setPendingTargetDateConfirm] = useState<{
    nextTargetDate: string | null;
    count: number;
  } | null>(null);

  useEffect(() => {
    setNewTodoTitle('');
    setNewTodoMemo('');
    setTodoSearch('');
    setMuniSearch('');
    setShowAllMunis(false);
    setPendingTargetDateConfirm(null);
  }, [selectedAreaCode]);

  const configuredCount = useMemo(
    () => Object.values(value).filter((item) => isAreaSettingConfigured(item)).length,
    [value]
  );

  const targetAreaCount = useMemo(
    () => Object.values(value).filter((item) => item.isTarget).length,
    [value]
  );

  const targetDateCount = useMemo(
    () => Object.values(value).filter((item) => item.targetDate !== null).length,
    [value]
  );

  const customColorCount = useMemo(
    () => Object.values(value).filter((item) => item.color !== null).length,
    [value]
  );

  const todoAreaCount = useMemo(
    () => Object.values(value).filter((item) => item.todos.length > 0).length,
    [value]
  );

  const filteredAreas = useMemo(() => {
    const query = areaSearch.trim().toLowerCase();
    return allAreas.filter((area) => {
      const setting = value[area.code];
      const hasConfig = isAreaSettingConfigured(setting);
      if (areaFilter === 'configured' && !hasConfig) {
        return false;
      }
      if (
        query &&
        !area.name.toLowerCase().includes(query) &&
        !area.region.toLowerCase().includes(query)
      ) {
        return false;
      }
      return true;
    });
  }, [allAreas, value, areaFilter, areaSearch]);

  const selectedArea = useMemo(
    () => allAreas.find((area) => area.code === selectedAreaCode) ?? allAreas[0] ?? null,
    [allAreas, selectedAreaCode]
  );

  const currentSetting: AreaDraftSetting = selectedArea
    ? value[selectedArea.code] ?? {
        color: null,
        isTarget: false,
        targetDate: null,
        todos: [],
      }
    : { color: null, isTarget: false, targetDate: null, todos: [] };

  const updateSelectedAreaSetting = (
    updater: (prev: AreaDraftSetting) => AreaDraftSetting
  ) => {
    if (!selectedArea) {
      return;
    }
    const prev = value[selectedArea.code] ?? {
      color: null,
      isTarget: false,
      targetDate: null,
      todos: [],
    };
    const nextSetting = updater(prev);
    const nextMap = { ...value };
    if (!isAreaSettingConfigured(nextSetting)) {
      delete nextMap[selectedArea.code];
    } else {
      nextMap[selectedArea.code] = nextSetting;
    }
    onChange(nextMap);
  };

  const municipalities = useMemo(() => {
    if (!selectedArea || mapType !== 'japan') {
      return [];
    }
    return JAPAN_MUNICIPALITIES_BY_PREF[selectedArea.code] ?? [];
  }, [selectedArea, mapType]);

  const cityAndWardMunicipalities = useMemo(
    () =>
      municipalities.filter((name) => name.endsWith('市') || name.endsWith('区')),
    [municipalities]
  );

  const existingTodoTitles = useMemo(
    () => new Set(currentSetting.todos.map((t) => t.title.trim())),
    [currentSetting.todos]
  );

  const filteredMunicipalities = useMemo(() => {
    const query = muniSearch.trim();
    if (!query && !showAllMunis) {
      return [];
    }
    if (!query) {
      return municipalities;
    }
    return municipalities.filter((name) => name.includes(query));
  }, [municipalities, muniSearch, showAllMunis]);

  const visibleTodos = useMemo(() => {
    const query = todoSearch.trim().toLowerCase();
    if (!query) {
      return currentSetting.todos;
    }
    return currentSetting.todos.filter(
      (todo) =>
        todo.title.toLowerCase().includes(query) ||
        todo.memo.toLowerCase().includes(query) ||
        (todo.subAreaPath ?? '').toLowerCase().includes(query)
    );
  }, [currentSetting.todos, todoSearch]);

  const appendTodoTitles = (titles: readonly string[]) => {
    updateSelectedAreaSetting((prev) => {
      const seen = new Set(prev.todos.map((t) => t.title.trim()));
      const additions: AreaDraftTodo[] = [];
      for (const raw of titles) {
        const title = raw.trim();
        if (!title || seen.has(title)) {
          continue;
        }
        seen.add(title);
        additions.push({
          id: createLocalTodoId(),
          title,
          memo: '',
          subAreaPath: title,
        });
      }
      return additions.length > 0
        ? { ...prev, todos: [...prev.todos, ...additions] }
        : prev;
    });
  };

  const handleAddFreeTodo = () => {
    const trimmed = newTodoTitle.trim();
    if (!trimmed) {
      return;
    }
    updateSelectedAreaSetting((prev) => ({
      ...prev,
      todos: [
        ...prev.todos,
        {
          id: createLocalTodoId(),
          title: trimmed.slice(0, 200),
          memo: newTodoMemo.trim().slice(0, 1000),
        },
      ],
    }));
    setNewTodoTitle('');
    setNewTodoMemo('');
  };

  const handleTodoInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      handleAddFreeTodo();
    }
  };

  const handleDeleteTodo = (todoId: string) => {
    updateSelectedAreaSetting((prev) => ({
      ...prev,
      todos: prev.todos.filter((t) => t.id !== todoId),
    }));
  };

  const effectiveColor = currentSetting.color ?? baseColor;
  const hasCurrentConfig = isAreaSettingConfigured(currentSetting);
  const handleChangeAreaTargetDate = (nextDate: string | null) => {
    if (nextDate === currentSetting.targetDate) return;
    const configuredTodoCount = currentSetting.todos.filter((t) =>
      Boolean(t.targetDate)
    ).length;
    if (configuredTodoCount > 0) {
      setPendingTargetDateConfirm({
        nextTargetDate: nextDate,
        count: configuredTodoCount,
      });
      return;
    }
    updateSelectedAreaSetting((prev) => ({
      ...prev,
      targetDate: nextDate,
    }));
  };

  const confirmAreaTargetDateChange = () => {
    if (!pendingTargetDateConfirm) return;
    const { nextTargetDate } = pendingTargetDateConfirm;
    updateSelectedAreaSetting((prev) => ({
      ...prev,
      targetDate: nextTargetDate,
      todos: prev.todos.map((t) => ({
        ...t,
        targetDate: nextTargetDate,
      })),
    }));
    setPendingTargetDateConfirm(null);
  };

  const currentDiffDays = currentSetting.targetDate
    ? getDaysUntilTargetDate(currentSetting.targetDate)
    : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs text-slate-600">
        <div>
          {unitLabel}ごとに目標指定・達成目標日・塗りつぶし配色・ToDo項目を設定できます。
        </div>
        <div className="flex flex-wrap items-center gap-2 font-medium">
          <span className="rounded-md bg-white px-2 py-0.5 text-slate-700 ring-1 ring-slate-200">
            目標: {targetAreaCount}件
          </span>
          <span className="rounded-md bg-white px-2 py-0.5 text-slate-700 ring-1 ring-slate-200">
            目標日: {targetDateCount}件
          </span>
          <span className="rounded-md bg-white px-2 py-0.5 text-slate-700 ring-1 ring-slate-200">
            個別配色: {customColorCount}件
          </span>
          <span className="rounded-md bg-white px-2 py-0.5 text-slate-700 ring-1 ring-slate-200">
            ToDo設定: {todoAreaCount}件
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
        {/* Left: Area Selector */}
        <div className="flex max-h-[460px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white md:col-span-4">
          <div className="space-y-2 border-b border-slate-100 p-3">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={areaSearch}
                onChange={(e) => setAreaSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.preventDefault();
                }}
                placeholder={`${unitLabel}名・地域で検索...`}
                className="w-full rounded-lg border border-slate-200 py-1.5 pr-2.5 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1 text-[11px] font-medium">
              <button
                type="button"
                onClick={() => setAreaFilter('all')}
                className={`rounded-md py-1 transition-colors ${
                  areaFilter === 'all'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                すべて ({allAreas.length})
              </button>
              <button
                type="button"
                onClick={() => setAreaFilter('configured')}
                className={`rounded-md py-1 transition-colors ${
                  areaFilter === 'configured'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                設定済み ({configuredCount})
              </button>
            </div>
          </div>

          <div className="flex-1 divide-y divide-slate-100 overflow-y-auto">
            {filteredAreas.length === 0 ? (
              <div className="p-4 text-center text-xs text-slate-400">
                該当する{unitLabel}はありません
              </div>
            ) : (
              filteredAreas.map((area) => {
                const setting = value[area.code];
                const isSelected = selectedArea?.code === area.code;
                const dotColor = setting?.color ?? baseColor;
                const todoCount = setting?.todos.length ?? 0;
                const hasCustomColor = Boolean(setting?.color);

                return (
                  <button
                    key={area.code}
                    type="button"
                    onClick={() => setSelectedAreaCode(area.code)}
                    className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors ${
                      isSelected ? 'bg-slate-900/5' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full border border-black/15"
                        style={{ backgroundColor: dotColor }}
                      />
                      <div className="min-w-0">
                        <div
                          className={`truncate text-xs font-semibold ${
                            isSelected ? 'text-slate-900' : 'text-slate-800'
                          }`}
                        >
                          {area.name}
                        </div>
                        <div className="truncate text-[10px] text-slate-400">
                          {area.region}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {setting?.isTarget && (
                        <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700">
                          目標
                        </span>
                      )}
                      {setting?.targetDate && (
                        <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-700">
                          期日
                        </span>
                      )}
                      {hasCustomColor && (
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                          色
                        </span>
                      )}
                      {todoCount > 0 && (
                        <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
                          {todoCount}件
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right: Selected Area Settings */}
        {selectedArea && (
          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 md:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <span
                  className="h-3.5 w-3.5 rounded-full border border-slate-300"
                  style={{ backgroundColor: effectiveColor }}
                />
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    {selectedArea.name}
                  </h3>
                  <p className="text-[11px] text-slate-500">{selectedArea.region}</p>
                </div>
              </div>

              {hasCurrentConfig && (
                <button
                  type="button"
                  onClick={() =>
                    updateSelectedAreaSetting(() => ({
                      color: null,
                      isTarget: false,
                      targetDate: null,
                      todos: [],
                    }))
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-50"
                >
                  <RotateCcw className="h-3 w-3" />
                  この{unitLabel}の設定をクリア
                </button>
              )}
            </div>

            {/* Target & Goal Date */}
            <section className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
              <div className="mb-2.5 flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                  <Target className="h-3.5 w-3.5 text-slate-600" />
                  目標対象・達成目標日
                </div>
                {currentDiffDays !== null && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                      currentDiffDays < 0
                        ? 'bg-rose-50 text-rose-600 ring-1 ring-rose-200'
                        : currentDiffDays === 0
                        ? 'bg-amber-50 text-amber-700 ring-1 ring-amber-200'
                        : 'bg-sky-50 text-sky-700 ring-1 ring-sky-200'
                    }`}
                  >
                    {formatCountdownLabel(currentDiffDays)}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-800">
                  <input
                    type="checkbox"
                    checked={currentSetting.isTarget}
                    onChange={(e) =>
                      updateSelectedAreaSetting((prev) => ({
                        ...prev,
                        isTarget: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 rounded border-slate-300 accent-slate-900"
                  />
                  この{unitLabel}を達成目標に指定する
                </label>

                <div className="flex items-center gap-2">
                  <label
                    htmlFor="area-setting-target-date"
                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-600"
                  >
                    <Calendar className="h-3.5 w-3.5" />
                    目標日
                  </label>
                  <input
                    id="area-setting-target-date"
                    type="date"
                    value={currentSetting.targetDate ?? ''}
                    onChange={(e) =>
                      handleChangeAreaTargetDate(
                        e.target.value ? e.target.value : null
                      )
                    }
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900 focus:border-slate-500 focus:outline-none"
                  />
                  {currentSetting.targetDate && (
                    <button
                      type="button"
                      onClick={() => handleChangeAreaTargetDate(null)}
                      className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                    >
                      クリア
                    </button>
                  )}
                </div>
              </div>
            </section>

            {/* Color customization */}
            <section className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
              <div className="mb-2.5 flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                  <Palette className="h-3.5 w-3.5 text-slate-600" />
                  塗りつぶし配色
                </div>
                <span className="text-[11px] text-slate-500">
                  {currentSetting.color
                    ? `個別配色 (${currentSetting.color})`
                    : 'プロジェクトの基本色を使用'}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    updateSelectedAreaSetting((prev) => ({ ...prev, color: null }))
                  }
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-all ${
                    currentSetting.color === null
                      ? 'border-slate-900 bg-white ring-2 ring-slate-900/15'
                      : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                  }`}
                >
                  <span
                    className="h-3.5 w-3.5 rounded-full border border-black/10"
                    style={{ backgroundColor: baseColor }}
                  />
                  基本色
                </button>

                {PRESET_COLORS.map((preset) => {
                  const selected =
                    currentSetting.color !== null &&
                    currentSetting.color.toLowerCase() === preset.value.toLowerCase();
                  return (
                    <button
                      key={preset.value}
                      type="button"
                      onClick={() =>
                        updateSelectedAreaSetting((prev) => ({
                          ...prev,
                          color: preset.value,
                        }))
                      }
                      title={preset.label}
                      aria-label={`${preset.label}を選択`}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-all ${
                        selected
                          ? 'border-slate-900 bg-white text-slate-900 ring-2 ring-slate-900/20'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <span
                        className="h-3.5 w-3.5 rounded-full border border-black/10"
                        style={{ backgroundColor: preset.value }}
                      />
                      {preset.label}
                    </button>
                  );
                })}

                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:border-slate-300">
                  <input
                    type="color"
                    value={effectiveColor}
                    onChange={(e) =>
                      updateSelectedAreaSetting((prev) => ({
                        ...prev,
                        color: e.target.value,
                      }))
                    }
                    className="h-4 w-4 cursor-pointer border-0 bg-transparent p-0"
                    aria-label="カスタム色を選択"
                  />
                  カスタム
                </label>
              </div>
            </section>

            {/* ToDo List configuration */}
            <section className="rounded-xl border border-slate-200 bg-white p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                  <ListTodo className="h-3.5 w-3.5 text-slate-600" />
                  ToDoリスト設定
                </div>
                <span className="text-[11px] font-medium text-slate-500">
                  {currentSetting.todos.length > 0
                    ? `${currentSetting.todos.length} 件設定済み`
                    : '未設定（ワンクリック完了扱い）'}
                </span>
              </div>

              <p className="mt-1 text-[11px] text-slate-500">
                ここで設定したToDoをすべてチェックすると、この{unitLabel}が塗りつぶされます。
              </p>

              {/* Add free-text ToDo */}
              <div className="mt-3 space-y-2">
                <div className="flex gap-2">
                  <input
                    type="text"
                    maxLength={200}
                    value={newTodoTitle}
                    onChange={(e) => setNewTodoTitle(e.target.value)}
                    onKeyDown={handleTodoInputKeyDown}
                    placeholder="ToDo項目を入力（例：店舗訪問、資料回収）"
                    className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:ring-2 focus:ring-slate-200 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddFreeTodo}
                    disabled={!newTodoTitle.trim()}
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-slate-700 disabled:opacity-40"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    追加
                  </button>
                </div>
                <input
                  type="text"
                  maxLength={1000}
                  value={newTodoMemo}
                  onChange={(e) => setNewTodoMemo(e.target.value)}
                  onKeyDown={handleTodoInputKeyDown}
                  placeholder="初期メモ（任意：営業時間、注意点など）"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-slate-400 focus:bg-white focus:outline-none"
                />
              </div>

              {/* Japan Municipality Presets */}
              {mapType === 'japan' && municipalities.length > 0 && (
                <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700">
                      <Building2 className="h-3.5 w-3.5 text-slate-500" />
                      市区町村からToDoを追加（全{municipalities.length}件）
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAllMunis((v) => !v)}
                      className="text-[11px] font-medium text-slate-600 underline hover:text-slate-900"
                    >
                      {showAllMunis ? '一覧を閉じる' : '一覧から選ぶ'}
                    </button>
                  </div>

                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => appendTodoTitles(municipalities)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100"
                    >
                      <Plus className="h-3 w-3" />
                      全市区町村を一括追加 ({municipalities.length})
                    </button>
                    {cityAndWardMunicipalities.length > 0 &&
                      cityAndWardMunicipalities.length < municipalities.length && (
                        <button
                          type="button"
                          onClick={() => appendTodoTitles(cityAndWardMunicipalities)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100"
                        >
                          <Plus className="h-3 w-3" />
                          市・特別区のみ追加 ({cityAndWardMunicipalities.length})
                        </button>
                      )}
                  </div>

                  <div className="relative mt-2">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={muniSearch}
                      onChange={(e) => setMuniSearch(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.preventDefault();
                      }}
                      placeholder="市区町村名で検索して個別追加..."
                      className="w-full rounded-md border border-slate-300 bg-white py-1.5 pr-3 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none"
                    />
                  </div>

                  {(muniSearch.trim() || showAllMunis) && (
                    <div className="mt-2 max-h-32 overflow-y-auto rounded-md border border-slate-200 bg-white p-2">
                      {filteredMunicipalities.length === 0 ? (
                        <p className="py-2 text-center text-xs text-slate-400">
                          一致する市区町村がありません
                        </p>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {filteredMunicipalities.map((muniName) => {
                            const alreadyAdded = existingTodoTitles.has(muniName);
                            return (
                              <button
                                key={muniName}
                                type="button"
                                disabled={alreadyAdded}
                                onClick={() => appendTodoTitles([muniName])}
                                className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                                  alreadyAdded
                                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 hover:bg-slate-100'
                                }`}
                              >
                                {alreadyAdded ? (
                                  <Check className="h-3 w-3" />
                                ) : (
                                  <Plus className="h-3 w-3" />
                                )}
                                {muniName}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Configured ToDos list */}
              {currentSetting.todos.length > 0 && (
                <div className="mt-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-slate-600">
                      登録済みToDo（{currentSetting.todos.length}件）
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        updateSelectedAreaSetting((prev) => ({ ...prev, todos: [] }))
                      }
                      className="inline-flex items-center gap-1 rounded border border-rose-200 bg-white px-2 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-50"
                    >
                      <Trash2 className="h-3 w-3" />
                      全削除
                    </button>
                  </div>

                  {currentSetting.todos.length >= 8 && (
                    <div className="relative">
                      <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                      <input
                        type="text"
                        value={todoSearch}
                        onChange={(e) => setTodoSearch(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') e.preventDefault();
                        }}
                        placeholder="設定済みToDoを検索..."
                        className="w-full rounded-md border border-slate-200 py-1 pr-2 pl-7 text-xs text-slate-800 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none"
                      />
                    </div>
                  )}

                  <ul className="max-h-44 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
                    {visibleTodos.length === 0 ? (
                      <li className="px-3 py-3 text-center text-xs text-slate-400">
                        条件に一致するToDoはありません
                      </li>
                    ) : (
                      visibleTodos.map((todo) => (
                        <li
                          key={todo.id}
                          className="flex items-start justify-between gap-2 px-3 py-2 hover:bg-slate-50/80"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-medium text-slate-800">
                                {todo.title}
                              </span>
                              {todo.subAreaPath && (
                                <span className="shrink-0 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                                  {todo.subAreaPath.split('/').join(' / ')}
                                </span>
                              )}
                              {todo.completed && (
                                <span className="shrink-0 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                                  完了済
                                </span>
                              )}
                            </div>
                            {todo.memo.trim() && (
                              <p className="mt-0.5 truncate text-[11px] text-slate-500">
                                {todo.memo}
                              </p>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => handleDeleteTodo(todo.id)}
                            aria-label={`${todo.title}を削除`}
                            className="shrink-0 rounded p-1 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </li>
                      ))
                    )}
                  </ul>
                </div>
              )}
            </section>
          </div>
        )}
      </div>

      {pendingTargetDateConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
          onClick={() => setPendingTargetDateConfirm(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-600">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-bold text-slate-900">
                  {pendingTargetDateConfirm.nextTargetDate
                    ? 'ToDoの目標完了日も上書きされます'
                    : 'ToDoの目標完了日も消去されます'}
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                  このエリア内の {pendingTargetDateConfirm.count} 件の ToDo に個別の目標完了日が設定されています。
                  {pendingTargetDateConfirm.nextTargetDate
                    ? `エリア全体の目標日を設定すると、これらの ToDo の目標完了日も「${pendingTargetDateConfirm.nextTargetDate}」で上書きされます。`
                    : 'エリア全体の目標日をクリアすると、これらの ToDo に設定済みの目標完了日も消去されます。'}
                  よろしいですか？
                </p>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingTargetDateConfirm(null)}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-600 transition hover:bg-slate-50"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={confirmAreaTargetDateChange}
                className="rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-amber-700"
              >
                OK
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
