import { useMemo, useState } from 'react';
import { Check, Search, X } from 'lucide-react';
import { getAreasForMapType, getAreaUnitLabel } from '../shared/areas.ts';
import type { MapType } from '../shared/types.ts';

interface TargetAreaPickerProps {
  mapType: MapType;
  selectedCodes: string[];
  onChange: (nextCodes: string[]) => void;
}

export function TargetAreaPicker({
  mapType,
  selectedCodes,
  onChange,
}: TargetAreaPickerProps) {
  const [search, setSearch] = useState('');
  const allAreas = useMemo(() => getAreasForMapType(mapType), [mapType]);
  const unitLabel = getAreaUnitLabel(mapType);
  const selectedSet = useMemo(() => new Set(selectedCodes), [selectedCodes]);

  const filteredAreas = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) {
      return allAreas;
    }
    return allAreas.filter(
      (area) =>
        area.name.toLowerCase().includes(query) ||
        area.region.toLowerCase().includes(query)
    );
  }, [allAreas, search]);

  const toggleArea = (code: string) => {
    if (selectedSet.has(code)) {
      onChange(selectedCodes.filter((c) => c !== code));
    } else {
      onChange([...selectedCodes, code]);
    }
  };

  const selectAllFiltered = () => {
    const next = new Set(selectedCodes);
    for (const area of filteredAreas) {
      next.add(area.code);
    }
    onChange(Array.from(next));
  };

  const clearAll = () => {
    onChange([]);
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault();
            }}
            placeholder={`${unitLabel}名・地域で検索...`}
            className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pr-3 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none"
          />
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={selectAllFiltered}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
          >
            {search.trim() ? '検索結果をすべて選択' : 'すべて選択'}
          </button>
          {selectedCodes.length > 0 && (
            <button
              type="button"
              onClick={clearAll}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
            >
              すべて解除
            </button>
          )}
        </div>
      </div>

      <div className="max-h-52 overflow-y-auto rounded-xl border border-slate-200 bg-white p-2">
        {filteredAreas.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-400">
            該当する{unitLabel}はありません
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
            {filteredAreas.map((area) => {
              const checked = selectedSet.has(area.code);
              return (
                <button
                  key={area.code}
                  type="button"
                  onClick={() => toggleArea(area.code)}
                  className={`flex items-center justify-between gap-1.5 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors ${
                    checked
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <span className="truncate font-medium">{area.name}</span>
                  {checked && <Check className="h-3.5 w-3.5 shrink-0" />}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {selectedCodes.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold text-slate-600">
            選択中 ({selectedCodes.length}件):
          </span>
          {allAreas
            .filter((area) => selectedSet.has(area.code))
            .slice(0, 12)
            .map((area) => (
              <span
                key={area.code}
                className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700"
              >
                {area.name}
                <button
                  type="button"
                  onClick={() => toggleArea(area.code)}
                  aria-label={`${area.name}を目標から外す`}
                  className="text-slate-400 hover:text-slate-700"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          {selectedCodes.length > 12 && (
            <span className="text-[11px] text-slate-500">
              ほか {selectedCodes.length - 12} 件
            </span>
          )}
        </div>
      )}
    </div>
  );
}
