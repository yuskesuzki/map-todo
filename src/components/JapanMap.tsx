import { useMemo } from 'react';
import { Minus, Plus, RotateCcw } from 'lucide-react';
import { JAPAN_MAP_PREFECTURES } from '../data/japanMapData.ts';
import {
  blendHexWithWhite,
  getAreaFillIntensity,
  getContrastingTextColor,
} from '../shared/colors.ts';
import {
  computeZoomedViewBox,
  filterOutTownBlockLayers,
  projectJapanPoint,
} from '../shared/gis.ts';
import type {
  AreaRecord,
  GisLayer,
  KanbanColumn,
  TodoFeatureCheck,
} from '../shared/types.ts';
import {
  GisOverlayLayer,
  type GisFeatureSelection,
} from './GisOverlayLayer.tsx';
import { TodoGeometryOverlayLayer } from './TodoGeometryOverlayLayer.tsx';
import { useMapViewport } from './useMapViewport.ts';

interface JapanMapProps {
  records: Record<string, AreaRecord>;
  accentColor: string;
  highlightedAreaCode: string | null;
  gisLayers?: GisLayer[];
  kanbanColumns?: readonly KanbanColumn[];
  todoFeatureChecks?: readonly TodoFeatureCheck[];
  showTodoGeometries?: boolean;
  selectedKanbanColumnIds?: ReadonlySet<string>;
  selectedGisFeatureKey?: string | null;
  onSelectGisFeature?: (selection: GisFeatureSelection) => void;
  onSelectArea: (code: string) => void;
  onHoverArea: (code: string | null, clientX: number, clientY: number) => void;
}

export function JapanMap({
  records,
  accentColor,
  highlightedAreaCode,
  gisLayers = [],
  kanbanColumns,
  todoFeatureChecks,
  showTodoGeometries = true,
  selectedKanbanColumnIds,
  selectedGisFeatureKey,
  onSelectGisFeature,
  onSelectArea,
  onHoverArea,
}: JapanMapProps) {
  const {
    zoom,
    pan,
    isDragging,
    minZoom,
    maxZoom,
    handleZoomIn,
    handleZoomOut,
    handleResetView,
    handleWheel,
    handlePointerDown,
    handlePointerMove,
    endDrag,
    wrapClick,
    wrapHover,
  } = useMapViewport({
    minZoom: 1,
    maxZoom: 4,
    zoomStep: 0.4,
    wheelStep: 0.25,
    viewBoxWidth: 1000,
    viewBoxHeight: 1000,
  });

  const visibleOverlayLayers = useMemo(
    () => filterOutTownBlockLayers(gisLayers),
    [gisLayers]
  );

  return (
    <div className="relative flex h-full min-h-[480px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-sky-50/40 shadow-sm">
      {/* Zoom Controls */}
      <div className="absolute top-3 right-3 z-20 flex items-center gap-1 rounded-xl border border-slate-200 bg-white/90 p-1 shadow-sm backdrop-blur-sm">
        <button
          type="button"
          onClick={handleZoomIn}
          disabled={zoom >= maxZoom}
          title="拡大"
          aria-label="地図を拡大"
          className="rounded-lg p-1.5 text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-40"
        >
          <Plus className="h-4 w-4" />
        </button>
        <span className="min-w-[3.2rem] text-center text-xs font-medium text-slate-600">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          onClick={handleZoomOut}
          disabled={zoom <= minZoom}
          title="縮小"
          aria-label="地図を縮小"
          className="rounded-lg p-1.5 text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-40"
        >
          <Minus className="h-4 w-4" />
        </button>
        <div className="mx-0.5 h-4 w-px bg-slate-200" />
        <button
          type="button"
          onClick={handleResetView}
          title="表示をリセット"
          aria-label="表示をリセット"
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          リセット
        </button>
      </div>

      {/* Hint badge */}
      <div className="pointer-events-none absolute bottom-3 left-3 z-20 rounded-lg border border-slate-200/80 bg-white/85 px-2.5 py-1 text-[11px] text-slate-500 backdrop-blur-sm">
        都道府県をクリックして進捗・記録を更新 ／ ホイール拡大・ドラッグ移動
      </div>

      {/* Interactive SVG Viewport */}
      <div
        className={`flex flex-1 select-none items-center justify-center overflow-hidden p-2 sm:p-4 ${
          isDragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onPointerLeave={() => {
          endDrag();
          onHoverArea(null, 0, 0);
        }}
      >
        <div className="flex h-full w-full items-center justify-center">
          <svg
            viewBox={computeZoomedViewBox('0 0 1000 1000', zoom, pan)}
            className="h-full max-h-[680px] w-full max-w-[760px]"
            aria-label="日本全国47都道府県白地図"
          >
            {/* Okinawa inset frame */}
            <rect
              x="46"
              y="109"
              width="260"
              height="271"
              rx="12"
              fill="#ffffff"
              fillOpacity="0.45"
              stroke="none"
            />
            <polyline
              points="46,380 280,380 420,240"
              fill="none"
              stroke="#94a3b8"
              strokeWidth={2.5}
              vectorEffect="non-scaling-stroke"
              strokeDasharray="6 4"
              strokeLinejoin="round"
            />

            <g>
              {JAPAN_MAP_PREFECTURES.map((pref) => {
                const code = String(pref.code);
                const record = records[code];
                const intensity = getAreaFillIntensity(record);
                const hasColor = intensity > 0;
                const isHighlighted = highlightedAreaCode === code;
                const baseFillColor = record?.color ?? accentColor;
                const blendedFill = hasColor
                  ? blendHexWithWhite(baseFillColor, intensity)
                  : '#ffffff';

                const fill = hasColor
                  ? blendedFill
                  : isHighlighted
                  ? '#e2e8f0'
                  : '#ffffff';

                const stroke = isHighlighted ? '#0f172a' : '#475569';
                const strokeWidth = isHighlighted ? 2.0 : 1.0;

                return (
                  <g
                    key={code}
                    data-code={code}
                    transform={pref.transform || undefined}
                    fill={fill}
                    fillOpacity={hasColor && isHighlighted ? 0.84 : 1}
                    fillRule="evenodd"
                    stroke={stroke}
                    strokeWidth={strokeWidth}
                    strokeLinejoin="round"
                    className="prefecture-shape cursor-pointer"
                    onClick={() => wrapClick(onSelectArea, code)}
                    onMouseEnter={(e) => wrapHover(onHoverArea, code, e)}
                    onMouseMove={(e) => wrapHover(onHoverArea, code, e)}
                    onMouseLeave={(e) => wrapHover(onHoverArea, null, e)}
                  >
                    {pref.code === 47 && (
                      <>
                        {/* Wider invisible hit target for Okinawa islands */}
                        {pref.paths.map((d, idx) => (
                          <path
                            key={`hit-path-${idx}`}
                            d={d}
                            fill="transparent"
                            stroke="transparent"
                            strokeWidth={18}
                          />
                        ))}
                        {/* Clickable inset badge inside Okinawa frame */}
                        <rect
                          x="58"
                          y="120"
                          width="74"
                          height="28"
                          rx="6"
                          fill={hasColor ? blendedFill : '#ffffff'}
                          stroke={isHighlighted ? '#0f172a' : '#64748b'}
                          strokeWidth={isHighlighted ? 2 : 1.2}
                          vectorEffect="non-scaling-stroke"
                        />
                        <text
                          x="95"
                          y="139"
                          textAnchor="middle"
                          fontSize="14"
                          fontWeight="700"
                          fill={hasColor ? getContrastingTextColor(blendedFill) : '#334155'}
                          stroke="none"
                        >
                          沖縄県
                        </text>
                      </>
                    )}

                    {pref.polygons.map((points, idx) => (
                      <polygon
                        key={`poly-${idx}`}
                        points={points}
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                    {pref.paths.map((d, idx) => (
                      <path
                        key={`path-${idx}`}
                        d={d}
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                  </g>
                );
              })}
            </g>

            <TodoGeometryOverlayLayer
              records={records}
              kanbanColumns={kanbanColumns}
              selectedKanbanColumnIds={selectedKanbanColumnIds}
              viewLevel="prefecture"
              projector={projectJapanPoint}
              zoom={zoom}
              visible={showTodoGeometries}
              baseStrokeWidth={1.6}
              basePointRadius={5}
            />

            {visibleOverlayLayers.length > 0 && (
              <GisOverlayLayer
                layers={visibleOverlayLayers}
                projector={projectJapanPoint}
                records={records}
                kanbanColumns={kanbanColumns}
                todoFeatureChecks={todoFeatureChecks}
                selectedKanbanColumnIds={selectedKanbanColumnIds}
                zoom={zoom}
                baseStrokeWidth={2}
                basePointRadius={6}
                baseFontSize={11}
                selectedFeatureKey={selectedGisFeatureKey}
                onSelectFeature={onSelectGisFeature}
              />
            )}
          </svg>
        </div>
      </div>
    </div>
  );
}
