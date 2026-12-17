import { useEffect, useMemo, useState } from 'react';
import { Check, ListTodo, Sparkles, X } from 'lucide-react';
import {
  updateGisLayer,
  updateProject,
  upsertGisLayerFeature,
} from '../api/client.ts';
import {
  extractSubAreaPathFromProperties,
  getAreaByCode,
  getAreasForMapType,
  getAreaUnitLabel,
} from '../shared/areas.ts';
import {
  buildMergedAreaSettingsForGisTodos,
  detectAreasForGisLayer,
  type GisTodoDraftItem,
} from '../shared/gisTodo.ts';
import type { GisLayer, ProjectDetail } from '../shared/types.ts';

interface GisTodoGeneratorDialogProps {
  layer: GisLayer | null;
  project: ProjectDetail;
  onClose: () => void;
  onProjectUpdated: (updated: ProjectDetail) => void;
}

interface EditableRow {
  featureId: string;
  include: boolean;
  title: string;
  memo: string;
  areaCode: string;
  detectedBy: GisTodoDraftItem['detectedBy'];
}

export function GisTodoGeneratorDialog({
  layer,
  project,
  onClose,
  onProjectUpdated,
}: GisTodoGeneratorDialogProps) {
  const allAreas = useMemo(
    () => getAreasForMapType(project.mapType),
    [project.mapType]
  );
  const unitLabel = getAreaUnitLabel(project.mapType);

  const propertyKeys = useMemo(() => {
    if (!layer) return [];
    const keys = new Set<string>();
    for (const f of layer.features) {
      for (const k of Object.keys(f.properties ?? {})) {
        keys.add(k);
      }
    }
    return Array.from(keys);
  }, [layer]);

  const [titleProperty, setTitleProperty] = useState('');
  const [memoProperty, setMemoProperty] = useState('');
  const [rows, setRows] = useState<EditableRow[]>([]);
  const [detecting, setDetecting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!layer) {
      setRows([]);
      return;
    }
    const defaultTitleProp =
      layer.labelProperty && propertyKeys.includes(layer.labelProperty)
        ? layer.labelProperty
        : propertyKeys[0] ?? '';
    setTitleProperty(defaultTitleProp);
    setMemoProperty('');
    setError(null);

    let cancelled = false;
    setDetecting(true);
    detectAreasForGisLayer(layer, project.mapType)
      .then((detected) => {
        if (cancelled) return;
        setRows(
          detected.map((item, idx) => {
            const rawTitle = defaultTitleProp
              ? item.feature.properties?.[defaultTitleProp]
              : undefined;
            const title =
              rawTitle !== undefined && rawTitle !== null && String(rawTitle).trim()
                ? String(rawTitle).trim()
                : `${layer.name} #${idx + 1}`;
            return {
              featureId: item.featureId,
              include: item.areaCode !== null,
              title: title.slice(0, 200),
              memo: '',
              areaCode: item.areaCode ?? '',
              detectedBy: item.detectedBy,
            };
          })
        );
      })
      .finally(() => {
        if (!cancelled) setDetecting(false);
      });

    return () => {
      cancelled = true;
    };
  }, [layer, project.mapType, propertyKeys]);

  const handleChangeTitleProperty = (nextProp: string) => {
    setTitleProperty(nextProp);
    if (!layer) return;
    const byId = new Map(layer.features.map((f) => [f.id, f]));
    setRows((prev) =>
      prev.map((row, idx) => {
        const feat = byId.get(row.featureId);
        const raw = nextProp && feat ? feat.properties?.[nextProp] : undefined;
        const nextTitle =
          raw !== undefined && raw !== null && String(raw).trim()
            ? String(raw).trim()
            : `${layer.name} #${idx + 1}`;
        return { ...row, title: nextTitle.slice(0, 200) };
      })
    );
  };

  const handleChangeMemoProperty = (nextProp: string) => {
    setMemoProperty(nextProp);
    if (!layer) return;
    const byId = new Map(layer.features.map((f) => [f.id, f]));
    setRows((prev) =>
      prev.map((row) => {
        if (!nextProp) return { ...row, memo: '' };
        const feat = byId.get(row.featureId);
        const raw = feat ? feat.properties?.[nextProp] : undefined;
        const nextMemo =
          raw !== undefined && raw !== null ? String(raw).trim().slice(0, 1000) : '';
        return { ...row, memo: nextMemo };
      })
    );
  };

  if (!layer) {
    return null;
  }

  const readyRows = rows.filter(
    (r) => r.include && r.areaCode !== '' && r.title.trim() !== ''
  );
  const distinctAreaCount = new Set(readyRows.map((r) => r.areaCode)).size;

  const handleApply = async () => {
    if (readyRows.length === 0) {
      setError(`追加対象のToDoがありません（${unitLabel}が割り当てられた項目を選択してください）`);
      return;
    }

    const featureMapById = new Map(layer.features.map((f) => [f.id, f]));
    const { areaSettings, addedCount, featureTodoLinks } =
      buildMergedAreaSettingsForGisTodos(
        readyRows.map((r) => {
          const areaInfo = getAreaByCode(project.mapType, r.areaCode);
          const feat = featureMapById.get(r.featureId);
          const subAreaPath = extractSubAreaPathFromProperties(
            feat?.properties,
            areaInfo?.name,
            areaInfo?.shortName
          );
          return {
            featureId: r.featureId,
            areaCode: r.areaCode,
            title: r.title,
            memo: r.memo,
            ...(subAreaPath ? { subAreaPath } : {}),
            ...(feat
              ? { geometry: feat.geometry, geometrySource: 'gis_feature' as const }
              : {}),
          };
        }),
        project.records
      );

    if (addedCount === 0) {
      setError('選択した項目はすべて既に同名ToDoとして登録済みです');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      let updated = await updateProject(project.id, { areaSettings });
      try {
        updated = await updateGisLayer(project.id, layer.id, {
          todoSyncEnabled: true,
          todoMatchProperty: titleProperty || layer.labelProperty,
        });
      } catch {
        // レイヤー連動設定の自動ON失敗はToDo作成成功を妨げない
      }
      const featureMap = new Map(layer.features.map((f) => [f.id, f]));
      for (const link of featureTodoLinks) {
        const feat = featureMap.get(link.featureId);
        if (!feat || feat.properties?.todoId === link.todoId) continue;
        try {
          updated = await upsertGisLayerFeature(project.id, layer.id, {
            ...feat,
            properties: {
              ...feat.properties,
              todoId: link.todoId,
            },
          });
        } catch {
          // 個別地物へのtodoId付与失敗はToDo作成成功を妨げない
        }
      }
      onProjectUpdated(updated);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ToDoリストの作成に失敗しました');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px]"
      onClick={() => {
        if (!submitting) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="gis-todo-gen-title"
    >
      <div
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white">
              <ListTodo className="h-4 w-4" />
            </div>
            <div>
              <h2 id="gis-todo-gen-title" className="text-base font-bold text-slate-900">
                GISデータから{unitLabel}ごとのToDoを作成
              </h2>
              <p className="text-xs text-slate-500">
                レイヤー「{layer.name}」（{layer.features.length}件）を{unitLabel}ごとに自動振り分けし、既存ToDoの末尾に追加します
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            aria-label="閉じる"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-6 py-4">
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
              {error}
            </div>
          )}

          {/* Property mapping */}
          <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 sm:grid-cols-2">
            <div>
              <label
                htmlFor="gis-todo-title-prop"
                className="mb-1 block text-[11px] font-semibold text-slate-600"
              >
                ToDoタイトルに使う属性
              </label>
              <select
                id="gis-todo-title-prop"
                value={titleProperty}
                onChange={(e) => handleChangeTitleProperty(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-500 focus:outline-none"
              >
                <option value="">（連番タイトルを使用）</option>
                {propertyKeys.map((key) => (
                  <option key={key} value={key}>
                    {key}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="gis-todo-memo-prop"
                className="mb-1 block text-[11px] font-semibold text-slate-600"
              >
                メモに使う属性（任意）
              </label>
              <select
                id="gis-todo-memo-prop"
                value={memoProperty}
                onChange={(e) => handleChangeMemoProperty(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-500 focus:outline-none"
              >
                <option value="">なし</option>
                {propertyKeys.map((key) => (
                  <option key={key} value={key}>
                    {key}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Preview list */}
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-3.5 py-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
                <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                自動判定結果・割当調整
              </span>
              <div className="flex items-center gap-2 text-[11px] text-slate-500">
                <button
                  type="button"
                  onClick={() =>
                    setRows((prev) =>
                      prev.map((r) => ({ ...r, include: r.areaCode !== '' }))
                    )
                  }
                  className="font-medium text-slate-700 hover:underline"
                >
                  割当済みをすべて選択
                </button>
                <span>/</span>
                <button
                  type="button"
                  onClick={() =>
                    setRows((prev) => prev.map((r) => ({ ...r, include: false })))
                  }
                  className="font-medium text-slate-500 hover:underline"
                >
                  すべて解除
                </button>
              </div>
            </div>

            {detecting ? (
              <div className="py-10 text-center text-xs text-slate-500">
                {unitLabel}を判定中...
              </div>
            ) : (
              <div className="max-h-72 divide-y divide-slate-100 overflow-y-auto">
                {rows.map((row, idx) => (
                  <div
                    key={row.featureId}
                    className="flex flex-wrap items-center gap-2.5 px-3.5 py-2 text-xs"
                  >
                    <input
                      type="checkbox"
                      checked={row.include}
                      onChange={(e) =>
                        setRows((prev) =>
                          prev.map((r, i) =>
                            i === idx ? { ...r, include: e.target.checked } : r
                          )
                        )
                      }
                      aria-label={`${row.title}を含める`}
                      className="h-4 w-4 shrink-0 rounded border-slate-300 accent-slate-900"
                    />

                    <input
                      type="text"
                      value={row.title}
                      maxLength={200}
                      onChange={(e) =>
                        setRows((prev) =>
                          prev.map((r, i) =>
                            i === idx ? { ...r, title: e.target.value } : r
                          )
                        )
                      }
                      className="min-w-[160px] flex-1 rounded border border-slate-200 px-2 py-1 text-xs text-slate-900 focus:border-slate-400 focus:outline-none"
                    />

                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                        row.detectedBy === 'property'
                          ? 'bg-emerald-50 text-emerald-700'
                          : row.detectedBy === 'coordinate'
                          ? 'bg-sky-50 text-sky-700'
                          : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {row.detectedBy === 'property'
                        ? '属性判定'
                        : row.detectedBy === 'coordinate'
                        ? '座標判定'
                        : '未判定'}
                    </span>

                    <select
                      value={row.areaCode}
                      onChange={(e) => {
                        const nextCode = e.target.value;
                        setRows((prev) =>
                          prev.map((r, i) =>
                            i === idx
                              ? {
                                  ...r,
                                  areaCode: nextCode,
                                  include: nextCode !== '' ? true : r.include,
                                }
                              : r
                          )
                        );
                      }}
                      aria-label={`${row.title}の${unitLabel}`}
                      className="w-40 shrink-0 rounded border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800 focus:border-slate-400 focus:outline-none"
                    >
                      <option value="">-- 未割当 --</option>
                      {allAreas.map((area) => (
                        <option key={area.code} value={area.code}>
                          {area.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-white px-6 py-4">
          <div className="text-xs font-medium text-slate-600">
            追加対象: <span className="font-bold text-slate-900">{readyRows.length}</span> 件（
            {distinctAreaCount} {unitLabel}）
            <span className="ml-2 text-[11px] text-slate-400">
              ※ 同名ToDoはスキップされます
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              キャンセル
            </button>
            <button
              type="button"
              disabled={submitting || detecting || readyRows.length === 0}
              onClick={() => void handleApply()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-slate-800 disabled:opacity-50"
            >
              <Check className="h-4 w-4" />
              {submitting ? '追加中...' : 'ToDoリストに追加'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
