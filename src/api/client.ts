import type {
  CreateProjectInput,
  ProjectDetail,
  ProjectSummary,
  UpdateProjectInput,
  UpsertAreaRecordInput,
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
