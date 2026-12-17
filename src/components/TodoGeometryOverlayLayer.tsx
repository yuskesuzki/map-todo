import { useMemo } from 'react';
import {
  computeZoomCappedStrokeWidth,
  projectFeatureToSvg,
  resolveKanbanColorForMatchedTodos,
  type PointProjector,
} from '../shared/gis.ts';
import { resolveKanbanColumnId } from '../shared/kanban.ts';
import type {
  AreaRecord,
  KanbanColumn,
  TodoItem,
} from '../shared/types.ts';

export type TodoOverlayViewLevel =
  | 'prefecture'
  | 'country'
  | 'municipality'
  | 'town';

interface TodoGeometryOverlayLayerProps {
  records?: Record<string, AreaRecord>;
  kanbanColumns?: readonly KanbanColumn[];
  selectedKanbanColumnIds?: ReadonlySet<string>;
  viewLevel: TodoOverlayViewLevel;
  restrictAreaCode?: string;
  projector: PointProjector;
  zoom: number;
  visible?: boolean;
  baseStrokeWidth?: number;
  basePointRadius?: number;
}

function shouldSuppressTodoPolygonForViewLevel(
  todo: TodoItem,
  viewLevel: TodoOverlayViewLevel
): boolean {
  const geomType = todo.geometry?.type;
  if (geomType !== 'Polygon' && geomType !== 'MultiPolygon') {
    return false;
  }
  const source = todo.geometrySource;
  if (viewLevel === 'prefecture') {
    return source === 'prefecture';
  }
  if (viewLevel === 'country') {
    return source === 'country';
  }
  if (viewLevel === 'municipality') {
    return (
      source === 'prefecture' ||
      source === 'country' ||
      source === 'municipality'
    );
  }
  if (viewLevel === 'town') {
    return (
      source === 'prefecture' ||
      source === 'country' ||
      source === 'municipality' ||
      source === 'town'
    );
  }
  return false;
}

export function TodoGeometryOverlayLayer({
  records,
  kanbanColumns = [],
  selectedKanbanColumnIds,
  viewLevel,
  restrictAreaCode,
  projector,
  zoom,
  visible = true,
  baseStrokeWidth = 1.6,
  basePointRadius = 4.5,
}: TodoGeometryOverlayLayerProps) {
  const scaleInv = 1 / Math.sqrt(Math.max(1, zoom));
  const strokeWidth = computeZoomCappedStrokeWidth(baseStrokeWidth, zoom);
  const pointRadius = basePointRadius * scaleInv;

  const items = useMemo(() => {
    if (!visible || !records) return [];
    const colIdSet = new Set(kanbanColumns.map((c) => c.id));
    const result: Array<{
      todo: TodoItem;
      color: string;
      svg: ReturnType<typeof projectFeatureToSvg>;
    }> = [];

    for (const record of Object.values(records)) {
      if (restrictAreaCode && record.areaCode !== restrictAreaCode) continue;
      for (const todo of record.todos) {
        if (!todo.geometry) continue;
        if (shouldSuppressTodoPolygonForViewLevel(todo, viewLevel)) continue;
        if (selectedKanbanColumnIds && selectedKanbanColumnIds.size > 0) {
          const colId = colIdSet.has(todo.kanbanColumnId)
            ? todo.kanbanColumnId
            : resolveKanbanColumnId(kanbanColumns, todo.completed);
          if (!selectedKanbanColumnIds.has(colId)) continue;
        }
        const color =
          resolveKanbanColorForMatchedTodos([todo], kanbanColumns) ??
          (todo.completed ? '#22c55e' : '#3b82f6');
        const svg = projectFeatureToSvg(
          { id: todo.id, geometry: todo.geometry, properties: {} },
          projector
        );
        if (
          svg.polygonPaths.length === 0 &&
          svg.linePaths.length === 0 &&
          svg.points.length === 0
        ) {
          continue;
        }
        result.push({ todo, color, svg });
      }
    }
    return result;
  }, [
    visible,
    records,
    restrictAreaCode,
    viewLevel,
    selectedKanbanColumnIds,
    kanbanColumns,
    projector,
  ]);

  if (!visible || items.length === 0) {
    return null;
  }

  return (
    <g className="todo-geometry-overlay-layer" style={{ pointerEvents: 'none' }}>
      {items.map(({ todo, color, svg }) => (
        <g key={`todo-geom-${todo.id}`}>
          {svg.polygonPaths.map((d, idx) => (
            <path
              key={`poly-${idx}`}
              d={d}
              fill={color}
              fillOpacity={0.22}
              stroke={color}
              strokeOpacity={0.85}
              strokeWidth={strokeWidth}
              strokeDasharray={`${strokeWidth * 2.5} ${strokeWidth * 1.6}`}
              strokeLinejoin="round"
            />
          ))}
          {svg.linePaths.map((d, idx) => (
            <path
              key={`line-${idx}`}
              d={d}
              fill="none"
              stroke={color}
              strokeOpacity={0.85}
              strokeWidth={strokeWidth * 1.3}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}
          {svg.points.map(([cx, cy], idx) => (
            <circle
              key={`pt-${idx}`}
              cx={cx}
              cy={cy}
              r={pointRadius}
              fill={color}
              fillOpacity={0.9}
              stroke="#ffffff"
              strokeWidth={strokeWidth * 0.8}
            />
          ))}
        </g>
      ))}
    </g>
  );
}
