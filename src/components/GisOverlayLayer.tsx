import { useMemo } from 'react';
import {
  buildPolygonTodoIndex,
  buildTodoFeatureCheckSet,
  buildTodoIndexByTitle,
  computeZoomCappedFontSize,
  computeZoomCappedStrokeWidth,
  getFeatureLabel,
  projectFeatureToSvg,
  resolveGisFeatureTodoMatch,
  resolveGisFeatureVisualStyle,
  shouldShowGisFeatureForKanbanFilter,
  type PointProjector,
} from '../shared/gis.ts';
import type {
  AreaRecord,
  GisFeature,
  GisLayer,
  KanbanColumn,
  TodoFeatureCheck,
} from '../shared/types.ts';

export interface GisFeatureSelection {
  layer: GisLayer;
  feature: GisFeature;
  clientX: number;
  clientY: number;
}

interface GisOverlayLayerProps {
  layers: GisLayer[];
  records?: Record<string, AreaRecord>;
  kanbanColumns?: readonly KanbanColumn[];
  todoFeatureChecks?: readonly TodoFeatureCheck[];
  selectedKanbanColumnIds?: ReadonlySet<string>;
  restrictAreaCode?: string;
  projector: PointProjector;
  zoom: number;
  baseStrokeWidth?: number;
  basePointRadius?: number;
  baseFontSize?: number;
  selectedFeatureKey?: string | null;
  onSelectFeature?: (selection: GisFeatureSelection) => void;
}

export function GisOverlayLayer({
  layers,
  records,
  kanbanColumns,
  todoFeatureChecks,
  selectedKanbanColumnIds,
  restrictAreaCode,
  projector,
  zoom,
  baseStrokeWidth = 1.6,
  basePointRadius = 5,
  baseFontSize = 10,
  selectedFeatureKey,
  onSelectFeature,
}: GisOverlayLayerProps) {
  const scaleInv = 1 / Math.sqrt(Math.max(1, zoom));
  const strokeWidth = computeZoomCappedStrokeWidth(baseStrokeWidth, zoom);
  const pointRadius = basePointRadius * scaleInv;
  const fontSize = computeZoomCappedFontSize(baseFontSize, zoom);

  const todoIndex = useMemo(
    () => buildTodoIndexByTitle(records ?? {}),
    [records]
  );

  const polygonTodos = useMemo(
    () => buildPolygonTodoIndex(records ?? {}),
    [records]
  );

  const completedCheckKeys = useMemo(
    () => buildTodoFeatureCheckSet(todoFeatureChecks),
    [todoFeatureChecks]
  );

  const projectedLayers = useMemo(() => {
    return layers
      .filter((layer) => layer.visible)
      .map((layer) => ({
        layer,
        items: layer.features.map((feature) => ({
          feature,
          svg: projectFeatureToSvg(feature, projector),
        })),
      }));
  }, [layers, projector]);

  if (projectedLayers.length === 0) {
    return null;
  }

  return (
    <g className="gis-overlay-layers">
      {projectedLayers.map(({ layer, items }) => (
        <g key={layer.id} data-layer-id={layer.id}>
          {items.map(({ feature, svg }) => {
            const key = `${layer.id}:${feature.id}`;
            const isSelected = selectedFeatureKey === key;
            const todoMatch = layer.todoSyncEnabled
              ? resolveGisFeatureTodoMatch(feature, layer, todoIndex, restrictAreaCode, {
                  layerId: layer.id,
                  polygonTodos,
                  completedCheckKeys,
                })
              : null;
            if (
              !shouldShowGisFeatureForKanbanFilter(
                layer,
                todoMatch?.matchedTodos,
                kanbanColumns,
                selectedKanbanColumnIds
              )
            ) {
              return null;
            }
            const style = resolveGisFeatureVisualStyle(
              layer,
              todoMatch ? todoMatch.status : 'incomplete',
              {
                matchedTodos: todoMatch?.matchedTodos,
                kanbanColumns,
              }
            );

            const handleClick = (e: React.MouseEvent) => {
              e.stopPropagation();
              onSelectFeature?.({
                layer,
                feature,
                clientX: e.clientX,
                clientY: e.clientY,
              });
            };
            const label = layer.showLabels
              ? getFeatureLabel(feature, layer.labelProperty)
              : '';

            return (
              <g key={key}>
                {svg.polygonPaths.map((d, idx) => (
                  <path
                    key={`poly-${idx}`}
                    d={d}
                    fill={style.color}
                    fillOpacity={isSelected ? Math.min(1, style.opacity * 0.7) : style.fillOpacity}
                    stroke={isSelected ? '#0f172a' : style.color}
                    strokeOpacity={style.opacity}
                    strokeWidth={isSelected ? strokeWidth * 1.8 : strokeWidth}
                    strokeLinejoin="round"
                    className="cursor-pointer transition-opacity hover:opacity-90"
                    onClick={handleClick}
                  />
                ))}

                {svg.linePaths.map((d, idx) => (
                  <path
                    key={`line-${idx}`}
                    d={d}
                    fill="none"
                    stroke={isSelected ? '#0f172a' : style.color}
                    strokeOpacity={style.opacity}
                    strokeWidth={isSelected ? strokeWidth * 2.2 : strokeWidth * 1.4}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="cursor-pointer"
                    onClick={handleClick}
                  />
                ))}

                {svg.points.map(([cx, cy], idx) => (
                  <circle
                    key={`pt-${idx}`}
                    cx={cx}
                    cy={cy}
                    r={isSelected ? pointRadius * 1.35 : pointRadius}
                    fill={style.color}
                    fillOpacity={style.opacity}
                    stroke={isSelected ? '#0f172a' : '#ffffff'}
                    strokeWidth={strokeWidth * 0.9}
                    className="cursor-pointer"
                    onClick={handleClick}
                  />
                ))}

                {label && svg.labelPoint && (
                  <text
                    x={svg.labelPoint[0] + (svg.points.length > 0 ? pointRadius * 1.35 : 0)}
                    y={svg.labelPoint[1]}
                    dominantBaseline="central"
                    textAnchor={svg.points.length > 0 ? 'start' : 'middle'}
                    fontSize={fontSize}
                    fontWeight={600}
                    fill="#0f172a"
                    stroke="#ffffff"
                    strokeWidth={fontSize * 0.24}
                    style={{ paintOrder: 'stroke', pointerEvents: 'none' }}
                  >
                    {label}
                  </text>
                )}
              </g>
            );
          })}
        </g>
      ))}
    </g>
  );
}
