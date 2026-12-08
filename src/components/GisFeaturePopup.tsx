import { Layers, X } from 'lucide-react';
import type { GisFeatureSelection } from './GisOverlayLayer.tsx';

interface GisFeaturePopupProps {
  selection: GisFeatureSelection | null;
  onClose: () => void;
}

export function GisFeaturePopup({ selection, onClose }: GisFeaturePopupProps) {
  if (!selection) {
    return null;
  }

  const { layer, feature, clientX, clientY } = selection;
  const entries = Object.entries(feature.properties ?? {});

  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 800;
  const width = 280;
  const height = Math.min(320, 88 + entries.length * 26);

  const left = Math.min(Math.max(12, clientX + 12), Math.max(12, viewportWidth - width - 12));
  const top = Math.min(Math.max(12, clientY + 12), Math.max(12, viewportHeight - height - 12));

  return (
    <div
      className="fixed z-50 w-[280px] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
      style={{ left, top }}
      role="dialog"
      aria-label="GIS地物プロパティ"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className="h-2.5 w-2.5 shrink-0 rounded-full border border-black/15"
            style={{ backgroundColor: layer.color }}
          />
          <Layers className="h-3.5 w-3.5 shrink-0 text-slate-500" />
          <span className="truncate text-xs font-bold text-slate-800">{layer.name}</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-0.5 text-slate-400 hover:bg-slate-200/60 hover:text-slate-600"
          aria-label="閉じる"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="max-h-60 overflow-y-auto px-3 py-2 text-xs">
        <div className="mb-1.5 text-[10px] font-medium text-slate-400">
          {feature.geometry.type} / ID: {feature.id}
        </div>
        {entries.length === 0 ? (
          <p className="py-2 text-slate-400">属性データ（properties）はありません</p>
        ) : (
          <dl className="divide-y divide-slate-100">
            {entries.map(([key, val]) => (
              <div key={key} className="flex items-start justify-between gap-2 py-1.5">
                <dt className="shrink-0 font-medium text-slate-500">{key}</dt>
                <dd className="break-all text-right text-slate-800">
                  {val === null || val === undefined
                    ? '—'
                    : typeof val === 'object'
                    ? JSON.stringify(val)
                    : String(val)}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  );
}
