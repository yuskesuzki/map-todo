import { Minus, Plus, RotateCcw } from 'lucide-react';
import {
  WORLD_MAP_COUNTRIES,
  WORLD_MAP_NEUTRAL_PATHS,
} from '../data/worldMapData.ts';
import { blendHexWithWhite, getAreaFillIntensity } from '../shared/colors.ts';
import {
  computeZoomedViewBox,
  projectWorldPoint,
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

interface WorldMapProps {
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

export function WorldMap({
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
}: WorldMapProps) {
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
    maxZoom: 10,
    zoomStep: 0.6,
    wheelStep: 0.35,
    viewBoxWidth: 1200,
    viewBoxHeight: 600,
  });

  const microHitRadius = 6 / Math.sqrt(zoom);
  const microDotRadius = 2.8 / Math.sqrt(zoom);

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
        <span className="min-w-[3.4rem] text-center text-xs font-medium text-slate-600">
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
        国・地域をクリックして進捗・記録を更新 ／ ホイール拡大・ドラッグ移動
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
            viewBox={computeZoomedViewBox('0 0 1200 600', zoom, pan)}
            className="h-full max-h-[680px] w-full"
            aria-label="世界白地図"
          >
            <rect
              x="12"
              y="10"
              width="1176"
              height="580"
              rx="24"
              fill="#e0f2fe"
              fillOpacity="0.45"
              stroke="#cbd5e1"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />

            {WORLD_MAP_NEUTRAL_PATHS.map((d, idx) => (
              <path
                key={`neutral-${idx}`}
                d={d}
                fill="#f1f5f9"
                stroke="#94a3b8"
                strokeWidth={0.7}
                vectorEffect="non-scaling-stroke"
              />
            ))}

            {WORLD_MAP_COUNTRIES.map((country) => {
              const record = records[country.code];
              const intensity = getAreaFillIntensity(record);
              const hasColor = intensity > 0;
              const isHighlighted = highlightedAreaCode === country.code;
              const baseFillColor = record?.color ?? accentColor;
              const blendedFill = hasColor
                ? blendHexWithWhite(baseFillColor, intensity)
                : '#ffffff';

              const fill = hasColor
                ? blendedFill
                : isHighlighted
                ? '#cbd5e1'
                : '#ffffff';

              const stroke = isHighlighted ? '#0f172a' : '#475569';
              const strokeWidth = isHighlighted ? 1.8 : 0.75;

              return (
                <g
                  key={country.code}
                  data-code={country.code}
                  fill={fill}
                  fillOpacity={hasColor && isHighlighted ? 0.84 : 1}
                  stroke={stroke}
                  strokeWidth={strokeWidth}
                  strokeLinejoin="round"
                  className="prefecture-shape cursor-pointer"
                  onClick={() => wrapClick(onSelectArea, country.code)}
                  onMouseEnter={(e) => wrapHover(onHoverArea, country.code, e)}
                  onMouseMove={(e) => wrapHover(onHoverArea, country.code, e)}
                  onMouseLeave={(e) => wrapHover(onHoverArea, null, e)}
                >
                  {country.paths.map((d, idx) => (
                    <path
                      key={`path-${idx}`}
                      d={d}
                      fillRule="evenodd"
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
                  {country.isMicrostate && (
                    <>
                      <circle
                        cx={country.centerX}
                        cy={country.centerY}
                        r={microHitRadius}
                        fill="transparent"
                        stroke="transparent"
                      />
                      <circle
                        cx={country.centerX}
                        cy={country.centerY}
                        r={microDotRadius}
                        fill={fill}
                        stroke={stroke}
                        strokeWidth={isHighlighted ? 1.6 : 0.9}
                        vectorEffect="non-scaling-stroke"
                      />
                    </>
                  )}
                </g>
              );
            })}
            <TodoGeometryOverlayLayer
              records={records}
              kanbanColumns={kanbanColumns}
              selectedKanbanColumnIds={selectedKanbanColumnIds}
              viewLevel="country"
              projector={projectWorldPoint}
              zoom={zoom}
              visible={showTodoGeometries}
              baseStrokeWidth={1.2}
              basePointRadius={3.8}
            />
            {gisLayers.length > 0 && (
              <GisOverlayLayer
                layers={gisLayers}
                projector={projectWorldPoint}
                records={records}
                kanbanColumns={kanbanColumns}
                todoFeatureChecks={todoFeatureChecks}
                selectedKanbanColumnIds={selectedKanbanColumnIds}
                zoom={zoom}
                baseStrokeWidth={1.4}
                basePointRadius={4}
                baseFontSize={9}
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
