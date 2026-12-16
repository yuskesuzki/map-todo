export type MapType = 'japan' | 'world';

export interface AreaInfo {
  code: string;
  name: string;
  shortName: string;
  region: string;
}

export interface UserSnapshot {
  id: string | null;
  name: string;
  icon: string;
  color: string;
}

export interface MasterUser {
  id: string;
  name: string;
  icon: string;
  color: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateUserInput {
  name: string;
  icon: string;
  color: string;
}

export interface UpdateUserInput {
  name?: string;
  icon?: string;
  color?: string;
}

export interface KanbanColumn {
  id: string;
  name: string;
  color: string;
  isDone: boolean;
  sortOrder: number;
}

export interface KanbanColumnInput {
  id?: string;
  name: string;
  color?: string;
  isDone?: boolean;
}

export interface TodoItem {
  id: string;
  title: string;
  completed: boolean;
  memo: string;
  subAreaPath?: string;
  targetDate?: string | null;
  completedBy?: UserSnapshot | null;
  completedAt?: string | null;
  kanbanColumnId: string;
  kanbanOrder: number;
}

export interface AreaRecord {
  areaCode: string;
  areaName: string;
  isCompleted: boolean;
  manualCompleted: boolean;
  isTarget: boolean;
  targetDate: string | null;
  color: string | null;
  updatedAt: string;
  memo: string;
  updatedBy?: UserSnapshot | null;
  todos: TodoItem[];
}

export interface ProjectSummary {
  id: string;
  name: string;
  description: string;
  color: string;
  mapType: MapType;
  totalCount: number;
  targetCount: number;
  targetAreaCodes: string[];
  targetCompletedCount: number;
  completedCount: number;
  uncheckedCount: number;
  isTargetAchieved: boolean;
  createdAt: string;
  updatedAt: string;
}

export type GisGeometryType =
  | 'Point'
  | 'MultiPoint'
  | 'LineString'
  | 'MultiLineString'
  | 'Polygon'
  | 'MultiPolygon';

export type GisStorageType = 'sqlite' | 'flatgeobuf';

export type GisBBox = [number, number, number, number];

export interface GisFeature {
  id: string;
  geometry: {
    type: GisGeometryType;
    coordinates: unknown;
  };
  properties: Record<string, unknown>;
}

export interface GisLayer {
  id: string;
  name: string;
  color: string;
  opacity: number;
  visible: boolean;
  showLabels: boolean;
  labelProperty: string;
  todoSyncEnabled: boolean;
  completedColor: string;
  todoMatchProperty: string;
  storageType: GisStorageType;
  featureCount: number;
  bbox: GisBBox | null;
  features: GisFeature[];
  createdAt: string;
}

export interface CreateGisLayerInput {
  name: string;
  color?: string;
  opacity?: number;
  visible?: boolean;
  showLabels?: boolean;
  labelProperty?: string;
  todoSyncEnabled?: boolean;
  completedColor?: string;
  todoMatchProperty?: string;
  storageType?: GisStorageType;
  features: GisFeature[];
}

export interface UpdateGisLayerInput {
  name?: string;
  color?: string;
  opacity?: number;
  visible?: boolean;
  showLabels?: boolean;
  labelProperty?: string;
  todoSyncEnabled?: boolean;
  completedColor?: string;
  todoMatchProperty?: string;
  storageType?: GisStorageType;
}

export interface GisFeatureQueryParams {
  bbox?: GisBBox;
  geometryType?: GisGeometryType;
  propertyKey?: string;
  propertyValue?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface GisFeatureQueryResult {
  layerId: string;
  storageType: GisStorageType;
  totalCount: number;
  matchedCount: number;
  features: GisFeature[];
}

export interface ProjectDetail extends ProjectSummary {
  records: Record<string, AreaRecord>;
  gisLayers: GisLayer[];
  kanbanColumns: KanbanColumn[];
}

export interface AreaTodoSettingInput {
  id?: string;
  title: string;
  memo?: string;
  subAreaPath?: string | null;
  targetDate?: string | null;
  kanbanColumnId?: string;
}

export interface AreaSettingInput {
  color?: string | null;
  isTarget?: boolean;
  targetDate?: string | null;
  todos?: AreaTodoSettingInput[];
}

export interface CreateProjectInput {
  name: string;
  description?: string;
  color?: string;
  mapType?: MapType;
  targetCount?: number;
  targetAreaCodes?: string[];
  areaSettings?: Record<string, AreaSettingInput>;
  kanbanColumns?: KanbanColumnInput[];
  sourceProjectId?: string;
  includeGisLayers?: boolean;
}

export interface UpdateProjectInput {
  name?: string;
  description?: string;
  color?: string;
  targetCount?: number;
  targetAreaCodes?: string[];
  areaSettings?: Record<string, AreaSettingInput>;
  kanbanColumns?: KanbanColumnInput[];
  sourceProjectId?: string;
  includeGisLayers?: boolean;
}

export interface UpsertAreaTodoInput {
  id?: string;
  title: string;
  completed: boolean;
  memo?: string;
  subAreaPath?: string | null;
  targetDate?: string | null;
  completedBy?: UserSnapshot | null;
  kanbanColumnId?: string;
  kanbanOrder?: number;
}

export interface BulkDeleteTodosInput {
  todoIds?: string[];
  deleteAll?: boolean;
}

export interface MoveKanbanTodoInput {
  todoId: string;
  targetColumnId: string;
  targetIndex: number;
  actor?: UserSnapshot | null;
}

export interface UpsertAreaRecordInput {
  updatedAt: string;
  memo: string;
  color?: string | null;
  isTarget?: boolean;
  targetDate?: string | null;
  manualCompleted?: boolean;
  updatedBy?: UserSnapshot | null;
  todos?: UpsertAreaTodoInput[];
}
