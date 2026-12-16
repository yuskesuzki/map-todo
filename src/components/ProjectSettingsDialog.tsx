import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Check, MapPin, Settings, SlidersHorizontal, Target, X } from 'lucide-react';
import { updateProject } from '../api/client.ts';
import { getAreaUnitLabel } from '../shared/areas.ts';
import { PRESET_COLORS } from '../shared/colors.ts';
import type { MapType, ProjectDetail } from '../shared/types.ts';
import {
  AreaSettingsEditor,
  buildAreaSettingsPayload,
  isAreaSettingConfigured,
  type AreaDraftSetting,
} from './AreaSettingsEditor.tsx';
import { TargetAreaPicker } from './TargetAreaPicker.tsx';

const TARGET_PRESETS: Record<MapType, readonly number[]> = {
  japan: [10, 24, 47],
  world: [10, 30, 50, 100, 197],
};

interface ProjectSettingsDialogProps {
  project: ProjectDetail;
  isOpen: boolean;
  initialTab?: 'general' | 'areas';
  initialAreaCode?: string | null;
  onClose: () => void;
  onUpdated: (updated: ProjectDetail) => void;
}

function extractInitialAreaSettings(
  project: ProjectDetail
): Record<string, AreaDraftSetting> {
  const result: Record<string, AreaDraftSetting> = {};
  for (const [code, record] of Object.entries(project.records)) {
    if (
      record.color !== null ||
      record.isTarget ||
      record.targetDate !== null ||
      record.todos.length > 0
    ) {
      result[code] = {
        color: record.color,
        isTarget: record.isTarget,
        targetDate: record.targetDate,
        todos: record.todos.map((todo) => ({
          id: todo.id,
          title: todo.title,
          memo: todo.memo ?? '',
          completed: todo.completed,
          subAreaPath: todo.subAreaPath,
          targetDate: todo.targetDate ?? null,
        })),
      };
    }
  }
  return result;
}

export function ProjectSettingsDialog({
  project,
  isOpen,
  initialTab = 'general',
  initialAreaCode = null,
  onClose,
  onUpdated,
}: ProjectSettingsDialogProps) {
  const [activeTab, setActiveTab] = useState<'general' | 'areas'>(initialTab);
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [color, setColor] = useState(project.color);
  const [targetCount, setTargetCount] = useState(project.targetCount);
  const [targetMode, setTargetMode] = useState<'areas' | 'count'>(
    project.targetAreaCodes.length > 0 ? 'areas' : 'count'
  );
  const [areaSettings, setAreaSettings] = useState<Record<string, AreaDraftSetting>>({});
  const [initialConfiguredCodes, setInitialConfiguredCodes] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const extracted = extractInitialAreaSettings(project);
    setActiveTab(initialTab);
    setName(project.name);
    setDescription(project.description);
    setColor(project.color);
    setTargetCount(project.targetCount);
    setTargetMode(project.targetAreaCodes.length > 0 ? 'areas' : 'count');
    setAreaSettings(extracted);
    setInitialConfiguredCodes(Object.keys(extracted));
    setError(null);
  }, [isOpen, project, initialTab]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, submitting, onClose]);

  const configuredAreaCount = useMemo(
    () =>
      Object.values(areaSettings).filter((item) => isAreaSettingConfigured(item)).length,
    [areaSettings]
  );

  const targetAreaCodes = useMemo(
    () =>
      Object.entries(areaSettings)
        .filter(([, setting]) => setting.isTarget)
        .map(([code]) => code),
    [areaSettings]
  );

  const handleAreaSettingsChange = (next: Record<string, AreaDraftSetting>) => {
    setAreaSettings(next);
    const hasTargets = Object.values(next).some((item) => item.isTarget);
    if (hasTargets) {
      setTargetMode('areas');
    }
  };

  const handleTargetAreaCodesChange = (nextCodes: string[]) => {
    const nextSet = new Set(nextCodes);
    setAreaSettings((prev) => {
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
      return next;
    });
  };

  if (!isOpen) {
    return null;
  }

  const unitLabel = getAreaUnitLabel(project.mapType);

  const handleTargetChange = (value: number) => {
    if (Number.isNaN(value)) {
      return;
    }
    setTargetCount(Math.min(project.totalCount, Math.max(1, Math.trunc(value))));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setActiveTab('general');
      setError('プロジェクト名を入力してください');
      return;
    }
    if (targetMode === 'areas') {
      if (targetAreaCodes.length === 0) {
        setActiveTab('general');
        setError(`目標にする${unitLabel}を1つ以上選択してください`);
        return;
      }
    } else if (
      !Number.isInteger(targetCount) ||
      targetCount < 1 ||
      targetCount > project.totalCount
    ) {
      setActiveTab('general');
      setError(`目標値は1から${project.totalCount}の整数で入力してください`);
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const areaSettingsPayload = buildAreaSettingsPayload(
        areaSettings,
        initialConfiguredCodes
      );
      const updated = await updateProject(project.id, {
        name: trimmedName,
        description: description.trim(),
        color,
        targetCount:
          targetMode === 'areas' ? targetAreaCodes.length : targetCount,
        targetAreaCodes: targetMode === 'areas' ? targetAreaCodes : [],
        areaSettings: areaSettingsPayload,
      });
      onUpdated(updated);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'プロジェクト設定の更新に失敗しました');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[1px]"
      onClick={() => {
        if (!submitting) {
          onClose();
        }
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="project-settings-title"
    >
      <div
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white">
              <Settings className="h-4 w-4" />
            </div>
            <div>
              <h2
                id="project-settings-title"
                className="text-base font-bold text-slate-900"
              >
                プロジェクト設定
              </h2>
              <p className="text-xs text-slate-500">
                基本情報・目標値および{unitLabel}ごとの配色・ToDoリストを管理します
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 disabled:opacity-50"
            aria-label="閉じる"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="border-b border-slate-200 bg-slate-50/60 px-6 pt-2.5">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('general')}
              className={`inline-flex items-center gap-1.5 rounded-t-xl border-b-2 px-3.5 py-2 text-xs font-semibold transition-colors ${
                activeTab === 'general'
                  ? 'border-slate-900 bg-white text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              基本設定
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('areas')}
              className={`inline-flex items-center gap-1.5 rounded-t-xl border-b-2 px-3.5 py-2 text-xs font-semibold transition-colors ${
                activeTab === 'areas'
                  ? 'border-slate-900 bg-white text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <MapPin className="h-3.5 w-3.5" />
              エリア別の配色・ToDo設定
              <span className="rounded-full bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                {configuredAreaCount}
              </span>
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-1 flex-col overflow-hidden">
          <div className="flex-1 overflow-y-auto px-6 py-5">
            {error && (
              <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700">
                {error}
              </div>
            )}

            {activeTab === 'general' ? (
              <div className="space-y-5">
                <div>
                  <label
                    htmlFor="settings-project-name"
                    className="mb-1.5 block text-sm font-semibold text-slate-800"
                  >
                    プロジェクト名 <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="settings-project-name"
                    type="text"
                    required
                    maxLength={100}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:ring-2 focus:ring-slate-200 focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="settings-project-description"
                    className="mb-1.5 block text-sm font-semibold text-slate-800"
                  >
                    説明（任意）
                  </label>
                  <textarea
                    id="settings-project-description"
                    rows={3}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="作業の目的やメモの書き方ルールなどがあれば記入できます"
                    className="w-full resize-y rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:ring-2 focus:ring-slate-200 focus:outline-none"
                  />
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-800">
                      <Target className="h-4 w-4 text-slate-600" />
                      目標設定
                    </span>
                    <span className="text-xs font-medium text-slate-500">
                      全体: {project.totalCount} {unitLabel}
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
                        mapType={project.mapType}
                        selectedCodes={targetAreaCodes}
                        onChange={handleTargetAreaCodesChange}
                      />
                    </div>
                  ) : (
                    <>
                      <div className="mt-3 flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-2">
                          <input
                            id="settings-target-count"
                            type="number"
                            min={1}
                            max={project.totalCount}
                            value={targetCount}
                            onChange={(e) => handleTargetChange(Number(e.target.value))}
                            className="w-24 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-900 focus:border-slate-500 focus:ring-2 focus:ring-slate-200 focus:outline-none"
                          />
                          <span className="text-sm text-slate-600">
                            / {project.totalCount} 箇所
                          </span>
                        </div>

                        <input
                          type="range"
                          min={1}
                          max={project.totalCount}
                          value={targetCount}
                          onChange={(e) => handleTargetChange(Number(e.target.value))}
                          aria-label="目標達成数スライダー"
                          className="min-w-[140px] flex-1 accent-slate-900"
                        />
                      </div>

                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                        {TARGET_PRESETS[project.mapType].map((preset) => (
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
                            {preset === project.totalCount
                              ? `全制覇 (${preset})`
                              : `${preset}箇所`}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>

                <div>
                  <span className="mb-2 block text-sm font-semibold text-slate-800">
                    基本の塗りつぶし色
                  </span>
                  <div className="flex flex-wrap items-center gap-2.5">
                    {PRESET_COLORS.map((preset) => {
                      const selected =
                        color.toLowerCase() === preset.value.toLowerCase();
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
              </div>
            ) : (
              <AreaSettingsEditor
                mapType={project.mapType}
                baseColor={color}
                value={areaSettings}
                onChange={handleAreaSettingsChange}
                initialSelectedAreaCode={initialAreaCode}
              />
            )}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-end gap-2 border-t border-slate-100 bg-white px-6 py-4">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
            >
              キャンセル
            </button>
            <button
              type="submit"
              disabled={submitting || !name.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-slate-800 disabled:opacity-50"
            >
              <Check className="h-4 w-4" />
              {submitting ? '保存中...' : '設定を保存'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
