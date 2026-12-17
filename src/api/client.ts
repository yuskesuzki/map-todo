import type {
  BulkDeleteTodosInput,
  CreateGisLayerInput,
  CreateProjectInput,
  CreateUserInput,
  GisFeature,
  GisFeatureQueryParams,
  GisFeatureQueryResult,
  MasterUser,
  MoveKanbanTodoInput,
  ProjectDetail,
  ProjectSummary,
  SetTodoFeatureCheckInput,
  UpdateGisLayerInput,
  UpdateProjectInput,
  UpdateUserInput,
  UpsertAreaRecordInput,
  UserSnapshot,
} from '../shared/types.ts';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(data.error || `リクエストに失敗しました (${res.status})`);
  }
  return data;
}

export async function fetchProjects(): Promise<ProjectSummary[]> {
  const data = await requestJson<{ projects: ProjectSummary[] }>('/api/projects');
  return data.projects;
}

export async function createProject(input: CreateProjectInput): Promise<ProjectDetail> {
  const data = await requestJson<{ project: ProjectDetail }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return data.project;
}

export async function updateProject(
  id: string,
  input: UpdateProjectInput
): Promise<ProjectDetail> {
  const data = await requestJson<{ project: ProjectDetail }>(
    `/api/projects/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    }
  );
  return data.project;
}

export async function fetchProject(id: string): Promise<ProjectDetail> {
  const data = await requestJson<{ project: ProjectDetail }>(
    `/api/projects/${encodeURIComponent(id)}`
  );
  return data.project;
}

export async function saveAreaRecord(
  projectId: string,
  areaCode: string,
  input: UpsertAreaRecordInput
): Promise<ProjectDetail> {
  const data = await requestJson<{ project: ProjectDetail }>(
    `/api/projects/${encodeURIComponent(projectId)}/areas/${encodeURIComponent(areaCode)}`,
    {
      method: 'PUT',
      body: JSON.stringify(input),
    }
  );
  return data.project;
}

export async function clearAreaRecord(
  projectId: string,
  areaCode: string
): Promise<ProjectDetail> {
  const data = await requestJson<{ project: ProjectDetail }>(
    `/api/projects/${encodeURIComponent(projectId)}/areas/${encodeURIComponent(areaCode)}`,
    {
      method: 'DELETE',
    }
  );
  return data.project;
}

export async function deleteProject(id: string): Promise<void> {
  await requestJson<{ deleted: boolean; id: string }>(
    `/api/projects/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
    }
  );
}

export async function fetchUsers(): Promise<MasterUser[]> {
  const data = await requestJson<{ users: MasterUser[] }>('/api/users');
  return data.users;
}

export async function createUser(input: CreateUserInput): Promise<MasterUser> {
  const data = await requestJson<{ user: MasterUser }>('/api/users', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return data.user;
}

export async function updateUser(
  id: string,
  input: UpdateUserInput
): Promise<MasterUser> {
  const data = await requestJson<{ user: MasterUser }>(
    `/api/users/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    }
  );
  return data.user;
}

export async function deleteUser(id: string): Promise<void> {
  await requestJson<{ deleted: boolean; id: string }>(
    `/api/users/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
    }
  );
}

export async function createGisLayer(
  projectId: string,
  input: CreateGisLayerInput
): Promise<ProjectDetail> {
  const data = await requestJson<{ project: ProjectDetail }>(
    `/api/projects/${encodeURIComponent(projectId)}/gis-layers`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    }
  );
  return data.project;
}

export async function updateGisLayer(
  projectId: string,
  layerId: string,
  input: UpdateGisLayerInput
): Promise<ProjectDetail> {
  const data = await requestJson<{ project: ProjectDetail }>(
    `/api/projects/${encodeURIComponent(projectId)}/gis-layers/${encodeURIComponent(layerId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    }
  );
  return data.project;
}

export async function deleteGisLayer(
  projectId: string,
  layerId: string
): Promise<ProjectDetail> {
  const data = await requestJson<{ project: ProjectDetail }>(
    `/api/projects/${encodeURIComponent(projectId)}/gis-layers/${encodeURIComponent(layerId)}`,
    {
      method: 'DELETE',
    }
  );
  return data.project;
}

export async function moveKanbanTodo(
  projectId: string,
  input: MoveKanbanTodoInput
): Promise<ProjectDetail> {
  const data = await requestJson<{ project: ProjectDetail }>(
    `/api/projects/${encodeURIComponent(projectId)}/kanban/move`,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    }
  );
  return data.project;
}

export async function setTodoFeatureCheck(
  projectId: string,
  todoId: string,
  input: SetTodoFeatureCheckInput
): Promise<ProjectDetail> {
  const data = await requestJson<{ project: ProjectDetail }>(
    `/api/projects/${encodeURIComponent(projectId)}/todos/${encodeURIComponent(todoId)}/feature-checks`,
    {
      method: 'PUT',
      body: JSON.stringify(input),
    }
  );
  return data.project;
}

export async function bulkDeleteProjectTodos(
  projectId: string,
  input: BulkDeleteTodosInput
): Promise<{ project: ProjectDetail; deletedCount: number }> {
  return requestJson<{ project: ProjectDetail; deletedCount: number }>(
    `/api/projects/${encodeURIComponent(projectId)}/todos/bulk-delete`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    }
  );
}

export async function upsertGisLayerFeature(
  projectId: string,
  layerId: string,
  feature: GisFeature
): Promise<ProjectDetail> {
  const data = await requestJson<{ project: ProjectDetail }>(
    `/api/projects/${encodeURIComponent(projectId)}/gis-layers/${encodeURIComponent(layerId)}/features`,
    {
      method: 'PUT',
      body: JSON.stringify(feature),
    }
  );
  return data.project;
}

export async function deleteGisLayerFeature(
  projectId: string,
  layerId: string,
  featureId: string
): Promise<ProjectDetail> {
  const data = await requestJson<{ project: ProjectDetail }>(
    `/api/projects/${encodeURIComponent(projectId)}/gis-layers/${encodeURIComponent(layerId)}/features/${encodeURIComponent(featureId)}`,
    {
      method: 'DELETE',
    }
  );
  return data.project;
}

export async function queryGisLayerFeatures(
  projectId: string,
  layerId: string,
  params: GisFeatureQueryParams = {}
): Promise<GisFeatureQueryResult> {
  const search = new URLSearchParams();
  if (params.bbox) {
    search.set('bbox', params.bbox.join(','));
  }
  if (params.geometryType) {
    search.set('geometryType', params.geometryType);
  }
  if (params.propertyKey !== undefined && params.propertyKey !== '') {
    search.set('propertyKey', params.propertyKey);
  }
  if (params.propertyValue !== undefined) {
    search.set('propertyValue', params.propertyValue);
  }
  if (params.q !== undefined && params.q !== '') {
    search.set('q', params.q);
  }
  if (params.limit !== undefined) {
    search.set('limit', String(params.limit));
  }
  if (params.offset !== undefined) {
    search.set('offset', String(params.offset));
  }
  const qs = search.toString();
  const suffix = qs ? `?${qs}` : '';
  return requestJson<GisFeatureQueryResult>(
    `/api/projects/${encodeURIComponent(projectId)}/gis-layers/${encodeURIComponent(layerId)}/features${suffix}`
  );
}

export function getGisLayerExportFgbUrl(
  projectId: string,
  layerId: string
): string {
  return `/api/projects/${encodeURIComponent(projectId)}/gis-layers/${encodeURIComponent(layerId)}/export.fgb`;
}

export interface LoaTownBlocksResponse {
  prefName: string;
  muniName: string;
  features: GisFeature[];
  source: 'cache' | 'loa';
}

export async function fetchLoaTownBlocks(
  prefName: string,
  muniName: string,
  forceRefresh = false
): Promise<LoaTownBlocksResponse> {
  const params = new URLSearchParams({
    prefName,
    muniName,
    ...(forceRefresh ? { refresh: 'true' } : {}),
  });
  return requestJson<LoaTownBlocksResponse>(
    `/api/loa/towns?${params.toString()}`
  );
}

export async function addTodoSubTodo(
  projectId: string,
  todoId: string,
  input: { title: string; actor?: UserSnapshot | null }
): Promise<ProjectDetail> {
  const data = await requestJson<{ project: ProjectDetail }>(
    `/api/projects/${encodeURIComponent(projectId)}/todos/${encodeURIComponent(todoId)}/subtodos`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    }
  );
  return data.project;
}

export async function updateTodoSubTodo(
  projectId: string,
  todoId: string,
  subTodoId: string,
  input: { title?: string; completed?: boolean; actor?: UserSnapshot | null }
): Promise<ProjectDetail> {
  const data = await requestJson<{ project: ProjectDetail }>(
    `/api/projects/${encodeURIComponent(projectId)}/todos/${encodeURIComponent(todoId)}/subtodos/${encodeURIComponent(subTodoId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    }
  );
  return data.project;
}

export async function deleteTodoSubTodo(
  projectId: string,
  todoId: string,
  subTodoId: string
): Promise<ProjectDetail> {
  const data = await requestJson<{ project: ProjectDetail }>(
    `/api/projects/${encodeURIComponent(projectId)}/todos/${encodeURIComponent(todoId)}/subtodos/${encodeURIComponent(subTodoId)}`,
    {
      method: 'DELETE',
    }
  );
  return data.project;
}
