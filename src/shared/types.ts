export type MapType = 'japan' | 'world';

export interface AreaInfo {
  code: string;
  name: string;
  shortName: string;
  region: string;
}

export interface TodoItem {
  id: string;
  title: string;
  completed: boolean;
  memo: string;
}

export interface AreaRecord {
  areaCode: string;
  areaName: string;
  isCompleted: boolean;
  manualCompleted: boolean;
  color: string | null;
  updatedAt: string;
  memo: string;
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
  completedCount: number;
  uncheckedCount: number;
  isTargetAchieved: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectDetail extends ProjectSummary {
  records: Record<string, AreaRecord>;
}

export interface AreaTodoSettingInput {
  id?: string;
  title: string;
  memo?: string;
}

export interface AreaSettingInput {
  color?: string | null;
  todos?: AreaTodoSettingInput[];
}

export interface CreateProjectInput {
  name: string;
  description?: string;
  color?: string;
  mapType?: MapType;
  targetCount?: number;
  areaSettings?: Record<string, AreaSettingInput>;
}

export interface UpdateProjectInput {
  name?: string;
  description?: string;
  color?: string;
  targetCount?: number;
  areaSettings?: Record<string, AreaSettingInput>;
}

export interface UpsertAreaTodoInput {
  id?: string;
  title: string;
  completed: boolean;
  memo?: string;
}

export interface UpsertAreaRecordInput {
  updatedAt: string;
  memo: string;
  color?: string | null;
  manualCompleted?: boolean;
  todos?: UpsertAreaTodoInput[];
}
