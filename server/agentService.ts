import {
  getAreasForMapType,
  getTotalCountForMapType,
  resolveAreaByQuery,
} from '../src/shared/areas.ts';
import { DEFAULT_PROJECT_COLOR, isValidHexColor } from '../src/shared/colors.ts';
import {
  getDaysUntilTargetDate,
  getLocalDateTimeInputValue,
  isValidDateString,
} from '../src/shared/datetime.ts';
import type {
  AreaSettingInput,
  AreaTodoSettingInput,
  GisFeature,
  KanbanColumnInput,
  MapType,
  ProjectDetail,
  TodoItem,
  UserSnapshot,
} from '../src/shared/types.ts';
import {
  createGisLayer,
  createProject,
  getProject,
  getProjectAsync,
  moveKanbanTodo,
  updateProject,
  upsertAreaRecord,
  upsertGisLayerFeature,
} from './db.ts';
import {
  geocodeJapaneseAddress,
  type GeocodeAddressFn,
  type ServerGeocodeResult,
} from './geocoder.ts';
import { listUsers } from './usersDb.ts';

export const AI_AGENT_USER_SNAPSHOT: UserSnapshot = {
  id: 'ai-agent',
  name: 'AIエージェント',
  icon: '🤖',
  color: '#6366f1',
};

export type AgentResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: 400 | 404; error: string };

export function resolveActorSnapshot(
  dataDir: string,
  actor?: string | null
): AgentResult<UserSnapshot | null> {
  if (actor === undefined) {
    return { ok: true, data: AI_AGENT_USER_SNAPSHOT };
  }
  if (actor === null) {
    return { ok: true, data: null };
  }
  const trimmed = actor.trim();
  if (!trimmed) {
    return { ok: false, status: 400, error: 'actor に空文字は指定できません' };
  }
  if (trimmed === AI_AGENT_USER_SNAPSHOT.id || trimmed === AI_AGENT_USER_SNAPSHOT.name) {
    return { ok: true, data: AI_AGENT_USER_SNAPSHOT };
  }
  const users = listUsers(dataDir);
  const matched = users.find((u) => u.id === trimmed || u.name === trimmed);
  if (!matched) {
    return {
      ok: false,
      status: 400,
      error: `指定された利用者（actor: ${trimmed}）が利用者マスタに見つかりません`,
    };
  }
  return {
    ok: true,
    data: {
      id: matched.id,
      name: matched.name,
      icon: matched.icon,
      color: matched.color,
    },
  };
}

export interface AgentAreaInput {
  area: string;
  isTarget?: boolean;
  targetDate?: string | null;
  color?: string | null;
  todos?: Array<{ title: string; memo?: string; targetDate?: string | null }>;
}

export interface AgentCreateProjectInput {
  name: string;
  mapType?: MapType;
  description?: string;
  color?: string;
  targetCount?: number;
  targetAreas?: string[];
  areas?: AgentAreaInput[];
}

function validateAndBuildAreaSetting(
  mapType: MapType,
  item: AgentAreaInput
): AgentResult<{ areaCode: string; setting: AreaSettingInput; todos: AreaTodoSettingInput[] }> {
  const area = resolveAreaByQuery(mapType, item.area);
  if (!area) {
    return {
      ok: false,
      status: 400,
      error: `指定されたエリア「${item.area}」が見つかりません`,
    };
  }

  let color: string | null | undefined;
  if (item.color !== undefined) {
    if (item.color === null || item.color === '') {
      color = null;
    } else if (isValidHexColor(item.color)) {
      color = item.color;
    } else {
      return { ok: false, status: 400, error: `エリア「${area.name}」の配色形式が不正です` };
    }
  }

  let targetDate: string | null | undefined;
  if (item.targetDate !== undefined) {
    if (item.targetDate === null || item.targetDate === '') {
      targetDate = null;
    } else if (isValidDateString(item.targetDate)) {
      targetDate = item.targetDate;
    } else {
      return {
        ok: false,
        status: 400,
        error: `エリア「${area.name}」の目標日は YYYY-MM-DD 形式で指定してください`,
      };
    }
  }

  const todos: AreaTodoSettingInput[] = [];
  if (item.todos !== undefined) {
    for (const rawTodo of item.todos) {
      const title = typeof rawTodo.title === 'string' ? rawTodo.title.trim() : '';
      if (!title) {
        return {
          ok: false,
          status: 400,
          error: `エリア「${area.name}」に空のToDoタイトルが含まれています`,
        };
      }
      if (title.length > 200) {
        return {
          ok: false,
          status: 400,
          error: `ToDoタイトルは200文字以内で指定してください（${title.slice(0, 20)}...）`,
        };
      }
      const memo = typeof rawTodo.memo === 'string' ? rawTodo.memo : '';
      if (memo.length > 1000) {
        return {
          ok: false,
          status: 400,
          error: `ToDoメモは1000文字以内で指定してください（${title}）`,
        };
      }
      let todoTargetDate: string | null | undefined;
      if (rawTodo.targetDate !== undefined) {
        if (rawTodo.targetDate === null || rawTodo.targetDate === '') {
          todoTargetDate = null;
        } else if (isValidDateString(rawTodo.targetDate)) {
          todoTargetDate = rawTodo.targetDate;
        } else {
          return {
            ok: false,
            status: 400,
            error: `ToDo「${title}」の目標日は YYYY-MM-DD 形式で指定してください`,
          };
        }
      }
      todos.push({ title, memo, targetDate: todoTargetDate });
    }
  }

  return {
    ok: true,
    data: {
      areaCode: area.code,
      setting: {
        color,
        isTarget: item.isTarget,
        targetDate,
        todos: item.todos !== undefined ? todos : undefined,
      },
      todos,
    },
  };
}

export function agentCreateProject(
  dataDir: string,
  input: AgentCreateProjectInput
): AgentResult<{ project: ProjectDetail }> {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 100) {
    return {
      ok: false,
      status: 400,
      error: 'プロジェクト名は1〜100文字で指定してください',
    };
  }

  const mapType: MapType = input.mapType === 'world' ? 'world' : 'japan';
  if (input.mapType !== undefined && input.mapType !== 'japan' && input.mapType !== 'world') {
    return { ok: false, status: 400, error: 'mapType は japan または world を指定してください' };
  }

  const totalCount = getTotalCountForMapType(mapType);
  let targetCount = totalCount;
  if (input.targetCount !== undefined) {
    if (
      !Number.isInteger(input.targetCount) ||
      input.targetCount < 1 ||
      input.targetCount > totalCount
    ) {
      return {
        ok: false,
        status: 400,
        error: `targetCount は1〜${totalCount}の整数で指定してください`,
      };
    }
    targetCount = input.targetCount;
  }

  let color = DEFAULT_PROJECT_COLOR;
  if (input.color !== undefined && input.color !== '') {
    if (!isValidHexColor(input.color)) {
      return { ok: false, status: 400, error: '配色の形式が不正です（#rrggbb）' };
    }
    color = input.color;
  }

  let targetAreaCodes: string[] | undefined;
  if (input.targetAreas !== undefined) {
    const seen = new Set<string>();
    targetAreaCodes = [];
    for (const rawArea of input.targetAreas) {
      const resolved = resolveAreaByQuery(mapType, rawArea);
      if (!resolved) {
        return {
          ok: false,
          status: 400,
          error: `targetAreas のエリア「${rawArea}」が見つかりません`,
        };
      }
      if (!seen.has(resolved.code)) {
        seen.add(resolved.code);
        targetAreaCodes.push(resolved.code);
      }
    }
  }

  let areaSettings: Record<string, AreaSettingInput> | undefined;
  if (input.areas !== undefined) {
    areaSettings = {};
    for (const areaItem of input.areas) {
      const parsed = validateAndBuildAreaSetting(mapType, areaItem);
      if (!parsed.ok) {
        return parsed;
      }
      areaSettings[parsed.data.areaCode] = parsed.data.setting;
    }
  }

  const project = createProject(dataDir, {
    name,
    description: typeof input.description === 'string' ? input.description.trim() : '',
    color,
    mapType,
    targetCount,
    targetAreaCodes,
    areaSettings,
  });

  return { ok: true, data: { project } };
}

export interface AgentPrepareAreaTodosInput {
  mode?: 'append' | 'replace';
  areas: AgentAreaInput[];
}

export function agentPrepareAreaTodos(
  dataDir: string,
  projectId: string,
  input: AgentPrepareAreaTodosInput
): AgentResult<{
  project: ProjectDetail;
  addedCount: number;
  skippedCount: number;
  updatedAreas: Array<{ areaCode: string; areaName: string; totalTodos: number }>;
}> {
  const project = getProject(dataDir, projectId, { includeGisFeatures: false });
  if (!project) {
    return { ok: false, status: 404, error: 'プロジェクトが見つかりません' };
  }

  const mode = input.mode ?? 'append';
  if (mode !== 'append' && mode !== 'replace') {
    return { ok: false, status: 400, error: 'mode は append または replace を指定してください' };
  }

  if (!Array.isArray(input.areas) || input.areas.length === 0) {
    return { ok: false, status: 400, error: 'areas は1件以上指定してください' };
  }

  const areaSettings: Record<string, AreaSettingInput> = {};
  let addedCount = 0;
  let skippedCount = 0;
  const updatedAreaCodes: string[] = [];

  for (const areaItem of input.areas) {
    const parsed = validateAndBuildAreaSetting(project.mapType, areaItem);
    if (!parsed.ok) {
      return parsed;
    }

    const { areaCode, setting, todos: incomingTodos } = parsed.data;
    const existingRecord = project.records[areaCode];
    const existingTodos = existingRecord?.todos ?? [];

    let nextTodos: AreaTodoSettingInput[] | undefined;
    if (areaItem.todos !== undefined) {
      if (mode === 'replace') {
        nextTodos = incomingTodos;
        addedCount += incomingTodos.length;
      } else {
        const seen = new Set(existingTodos.map((t) => t.title.trim()));
        nextTodos = existingTodos.map((t) => ({
          id: t.id,
          title: t.title,
          memo: t.memo,
          ...(t.subAreaPath !== undefined ? { subAreaPath: t.subAreaPath } : {}),
          targetDate: t.targetDate ?? null,
        }));
        for (const todo of incomingTodos) {
          if (seen.has(todo.title)) {
            skippedCount++;
            continue;
          }
          seen.add(todo.title);
          nextTodos.push(todo);
          addedCount++;
        }
      }
    }

    const prevSetting = areaSettings[areaCode];
    areaSettings[areaCode] = {
      color: setting.color !== undefined ? setting.color : prevSetting?.color,
      isTarget: setting.isTarget !== undefined ? setting.isTarget : prevSetting?.isTarget,
      targetDate:
        setting.targetDate !== undefined ? setting.targetDate : prevSetting?.targetDate,
      todos: nextTodos !== undefined ? nextTodos : prevSetting?.todos,
    };

    if (!updatedAreaCodes.includes(areaCode)) {
      updatedAreaCodes.push(areaCode);
    }
  }

  const updated = updateProject(dataDir, projectId, { areaSettings });
  if (!updated) {
    return { ok: false, status: 404, error: 'プロジェクトが見つかりません' };
  }

  const areaMap = new Map(
    getAreasForMapType(updated.mapType).map((a) => [a.code, a.name])
  );
  const updatedAreas = updatedAreaCodes.map((code) => ({
    areaCode: code,
    areaName: areaMap.get(code) ?? code,
    totalTodos: updated.records[code]?.todos.length ?? 0,
  }));

  return {
    ok: true,
    data: {
      project: updated,
      addedCount,
      skippedCount,
      updatedAreas,
    },
  };
}

export type AgentCompleteItemInput =
  | {
      todoId?: string;
      area?: string;
      title?: string;
      completed?: boolean;
      memo?: string;
      appendMemo?: boolean;
    }
  | {
      area: string;
      completeArea: true;
      completed?: boolean;
      memo?: string;
      appendMemo?: boolean;
    };

export interface AgentCompleteTodosInput {
  actor?: string | null;
  items: AgentCompleteItemInput[];
}

function mergeMemo(existing: string, incoming: string, append?: boolean): string {
  if (!append || !existing.trim()) {
    return incoming.slice(0, 1000);
  }
  return `${existing}\n${incoming}`.slice(0, 1000);
}

export function agentCompleteTodos(
  dataDir: string,
  projectId: string,
  input: AgentCompleteTodosInput
): AgentResult<{
  project: ProjectDetail;
  updatedTodoCount: number;
  updatedAreaCodes: string[];
}> {
  const project = getProject(dataDir, projectId, { includeGisFeatures: false });
  if (!project) {
    return { ok: false, status: 404, error: 'プロジェクトが見つかりません' };
  }

  if (!Array.isArray(input.items) || input.items.length === 0) {
    return { ok: false, status: 400, error: 'items は1件以上指定してください' };
  }

  const actorResult = resolveActorSnapshot(dataDir, input.actor);
  if (!actorResult.ok) {
    return actorResult;
  }
  const actorSnapshot = actorResult.data;

  // Build mutable working state per area so multiple items in the same area accumulate atomically
  const workingRecords = new Map<
    string,
    {
      memo: string;
      manualCompleted: boolean;
      todos: TodoItem[];
    }
  >();

  const getWorkingArea = (areaCode: string) => {
    let entry = workingRecords.get(areaCode);
    if (!entry) {
      const rec = project.records[areaCode];
      entry = {
        memo: rec?.memo ?? '',
        manualCompleted: rec?.manualCompleted ?? false,
        todos: (rec?.todos ?? []).map((t) => ({ ...t })),
      };
      workingRecords.set(areaCode, entry);
    }
    return entry;
  };

  const touchedAreas = new Set<string>();
  let updatedTodoCount = 0;

  for (const item of input.items) {
    if ('completeArea' in item && item.completeArea) {
      const area = resolveAreaByQuery(project.mapType, item.area);
      if (!area) {
        return {
          ok: false,
          status: 400,
          error: `指定されたエリア「${item.area}」が見つかりません`,
        };
      }
      const working = getWorkingArea(area.code);
      if (working.todos.length > 0) {
        return {
          ok: false,
          status: 400,
          error: `エリア「${area.name}」にはToDoが設定されているため、completeArea では完了できません（個別のToDoを完了してください）`,
        };
      }
      working.manualCompleted = item.completed ?? true;
      if (item.memo !== undefined) {
        working.memo = mergeMemo(working.memo, item.memo, item.appendMemo);
      }
      touchedAreas.add(area.code);
      continue;
    }

    const todoItem = item as {
      todoId?: string;
      area?: string;
      title?: string;
      completed?: boolean;
      memo?: string;
      appendMemo?: boolean;
    };

    let targetAreaCode: string | null = null;
    let targetTodoIndex = -1;

    if (todoItem.area !== undefined) {
      const resolved = resolveAreaByQuery(project.mapType, todoItem.area);
      if (!resolved) {
        return {
          ok: false,
          status: 400,
          error: `指定されたエリア「${todoItem.area}」が見つかりません`,
        };
      }
      targetAreaCode = resolved.code;
    }

    if (todoItem.todoId) {
      const searchCodes = targetAreaCode
        ? [targetAreaCode]
        : Object.keys(project.records);
      for (const code of searchCodes) {
        const working = getWorkingArea(code);
        const idx = working.todos.findIndex((t) => t.id === todoItem.todoId);
        if (idx !== -1) {
          targetAreaCode = code;
          targetTodoIndex = idx;
          break;
        }
      }
      if (targetTodoIndex === -1 || !targetAreaCode) {
        return {
          ok: false,
          status: 400,
          error: `指定された todoId「${todoItem.todoId}」が見つかりません`,
        };
      }
    } else if (targetAreaCode && typeof todoItem.title === 'string' && todoItem.title.trim()) {
      const trimmedTitle = todoItem.title.trim();
      const working = getWorkingArea(targetAreaCode);
      targetTodoIndex = working.todos.findIndex((t) => t.title.trim() === trimmedTitle);
      if (targetTodoIndex === -1) {
        const candidates = working.todos.map((t) => t.title).slice(0, 10);
        return {
          ok: false,
          status: 400,
          error: `ToDo「${trimmedTitle}」が見つかりません（候補: ${
            candidates.length > 0 ? candidates.join(', ') : 'なし'
          }）`,
        };
      }
    } else {
      return {
        ok: false,
        status: 400,
        error: 'todoId、または (area と title) を指定してください',
      };
    }

    const working = getWorkingArea(targetAreaCode);
    const targetTodo = working.todos[targetTodoIndex];
    const nextCompleted = todoItem.completed ?? true;
    targetTodo.completed = nextCompleted;
    targetTodo.completedBy = nextCompleted ? actorSnapshot : null;
    if (todoItem.memo !== undefined) {
      targetTodo.memo = mergeMemo(targetTodo.memo, todoItem.memo, todoItem.appendMemo);
    }
    touchedAreas.add(targetAreaCode);
    updatedTodoCount++;
  }

  const nowLocal = getLocalDateTimeInputValue();
  const updatedAreaCodes = Array.from(touchedAreas);
  let latestProject: ProjectDetail = project;

  for (const areaCode of updatedAreaCodes) {
    const working = workingRecords.get(areaCode)!;
    const res = upsertAreaRecord(dataDir, projectId, areaCode, {
      updatedAt: nowLocal,
      memo: working.memo,
      manualCompleted: working.todos.length === 0 ? working.manualCompleted : false,
      updatedBy: actorSnapshot,
      todos: working.todos.map((t) => ({
        id: t.id,
        title: t.title,
        completed: t.completed,
        memo: t.memo,
        completedBy: t.completedBy ?? null,
      })),
    });
    if (res.status === 'ok') {
      latestProject = res.project;
    }
  }

  return {
    ok: true,
    data: {
      project: latestProject,
      updatedTodoCount,
      updatedAreaCodes,
    },
  };
}

export interface AgentRemainingTodosQuery {
  area?: string;
  targetOnly?: boolean;
  overdueOnly?: boolean;
}

export interface RemainingTodoEntry {
  todoId: string;
  title: string;
  memo: string;
  areaCode: string;
  areaName: string;
  isTarget: boolean;
  targetDate: string | null;
  daysRemaining: number | null;
  kanbanColumnId: string;
  kanbanColumnName: string;
  kanbanOrder: number;
}

export interface UncompletedTargetAreaEntry {
  areaCode: string;
  areaName: string;
  targetDate: string | null;
  daysRemaining: number | null;
  memo: string;
}

function compareTargetDates(a: string | null, b: string | null): number {
  if (a && b) return a.localeCompare(b);
  if (a) return -1;
  if (b) return 1;
  return 0;
}

export function agentGetRemainingTodos(
  dataDir: string,
  projectId: string,
  query: AgentRemainingTodosQuery = {}
): AgentResult<{
  project: {
    id: string;
    name: string;
    mapType: MapType;
    completedCount: number;
    targetCount: number;
    targetCompletedCount: number;
    isTargetAchieved: boolean;
  };
  remainingTodoCount: number;
  remainingTodos: RemainingTodoEntry[];
  uncompletedTargetAreas: UncompletedTargetAreaEntry[];
}> {
  const project = getProject(dataDir, projectId, { includeGisFeatures: false });
  if (!project) {
    return { ok: false, status: 404, error: 'プロジェクトが見つかりません' };
  }

  let filterAreaCode: string | null = null;
  if (query.area !== undefined && query.area.trim() !== '') {
    const resolved = resolveAreaByQuery(project.mapType, query.area);
    if (!resolved) {
      return {
        ok: false,
        status: 400,
        error: `指定されたエリア「${query.area}」が見つかりません`,
      };
    }
    filterAreaCode = resolved.code;
  }

  const colNameById = new Map(project.kanbanColumns.map((c) => [c.id, c.name]));
  const now = new Date();
  const areas = getAreasForMapType(project.mapType);
  const remainingTodos: RemainingTodoEntry[] = [];
  const uncompletedTargetAreas: UncompletedTargetAreaEntry[] = [];

  for (const area of areas) {
    if (filterAreaCode && area.code !== filterAreaCode) {
      continue;
    }
    const record = project.records[area.code];
    const isTarget = Boolean(record?.isTarget);
    if (query.targetOnly && !isTarget) {
      continue;
    }

    const areaTargetDate = record?.targetDate ?? null;
    const areaDaysRemaining = areaTargetDate
      ? getDaysUntilTargetDate(areaTargetDate, now)
      : null;

    const todos = record?.todos ?? [];
    for (const todo of todos) {
      if (!todo.completed) {
        const effectiveTargetDate = todo.targetDate ?? areaTargetDate;
        const daysRemaining = effectiveTargetDate
          ? getDaysUntilTargetDate(effectiveTargetDate, now)
          : null;
        if (query.overdueOnly && (daysRemaining === null || daysRemaining >= 0)) {
          continue;
        }
        remainingTodos.push({
          todoId: todo.id,
          title: todo.title,
          memo: todo.memo ?? '',
          areaCode: area.code,
          areaName: area.name,
          isTarget,
          targetDate: effectiveTargetDate,
          daysRemaining,
          kanbanColumnId: todo.kanbanColumnId,
          kanbanColumnName: colNameById.get(todo.kanbanColumnId) ?? todo.kanbanColumnId,
          kanbanOrder: todo.kanbanOrder,
        });
      }
    }

    if (
      isTarget &&
      !record?.isCompleted &&
      todos.length === 0 &&
      (!query.overdueOnly || (areaDaysRemaining !== null && areaDaysRemaining < 0))
    ) {
      uncompletedTargetAreas.push({
        areaCode: area.code,
        areaName: area.name,
        targetDate: areaTargetDate,
        daysRemaining: areaDaysRemaining,
        memo: record?.memo ?? '',
      });
    }
  }

  remainingTodos.sort((a, b) => compareTargetDates(a.targetDate, b.targetDate));
  uncompletedTargetAreas.sort((a, b) => compareTargetDates(a.targetDate, b.targetDate));

  return {
    ok: true,
    data: {
      project: {
        id: project.id,
        name: project.name,
        mapType: project.mapType,
        completedCount: project.completedCount,
        targetCount: project.targetCount,
        targetCompletedCount: project.targetCompletedCount,
        isTargetAchieved: project.isTargetAchieved,
      },
      remainingTodoCount: remainingTodos.length,
      remainingTodos,
      uncompletedTargetAreas,
    },
  };
}

export function agentUpdateKanbanColumns(
  dataDir: string,
  projectId: string,
  columns: KanbanColumnInput[]
): AgentResult<{ project: ProjectDetail }> {
  if (!Array.isArray(columns) || columns.length === 0 || columns.length > 20) {
    return {
      ok: false,
      status: 400,
      error: 'カンバン列は1〜20個の範囲で指定してください',
    };
  }
  const normalized: KanbanColumnInput[] = [];
  for (const col of columns) {
    const name = typeof col.name === 'string' ? col.name.trim() : '';
    if (!name || name.length > 40) {
      return {
        ok: false,
        status: 400,
        error: 'カンバン列の名前は1〜40文字で指定してください',
      };
    }
    if (col.color !== undefined && !isValidHexColor(col.color)) {
      return {
        ok: false,
        status: 400,
        error: `カンバン列「${name}」の配色形式が不正です`,
      };
    }
    normalized.push({
      id: typeof col.id === 'string' && col.id.trim() ? col.id.trim() : undefined,
      name,
      color: col.color,
      isDone: Boolean(col.isDone),
    });
  }

  const updated = updateProject(dataDir, projectId, { kanbanColumns: normalized });
  if (!updated) {
    return { ok: false, status: 404, error: 'プロジェクトが見つかりません' };
  }
  return { ok: true, data: { project: updated } };
}

export interface AgentMoveKanbanTodoInput {
  todoId?: string;
  area?: string;
  title?: string;
  targetColumn: string;
  targetIndex?: number;
  actor?: string | null;
}

export function agentMoveKanbanTodo(
  dataDir: string,
  projectId: string,
  input: AgentMoveKanbanTodoInput
): AgentResult<{ project: ProjectDetail; movedTodoId: string; targetColumnId: string }> {
  const project = getProject(dataDir, projectId, { includeGisFeatures: false });
  if (!project) {
    return { ok: false, status: 404, error: 'プロジェクトが見つかりません' };
  }

  const actorResult = resolveActorSnapshot(dataDir, input.actor);
  if (!actorResult.ok) {
    return actorResult;
  }

  const colQuery = input.targetColumn.trim();
  const targetCol = project.kanbanColumns.find(
    (c) => c.id === colQuery || c.name === colQuery
  );
  if (!targetCol) {
    return {
      ok: false,
      status: 400,
      error: `指定されたカンバン列「${input.targetColumn}」が見つかりません`,
    };
  }

  let resolvedTodoId = input.todoId?.trim() ?? '';
  if (!resolvedTodoId) {
    if (!input.area || !input.title) {
      return {
        ok: false,
        status: 400,
        error: 'todoId または area + title を指定してください',
      };
    }
    const area = resolveAreaByQuery(project.mapType, input.area);
    if (!area) {
      return {
        ok: false,
        status: 400,
        error: `指定されたエリア「${input.area}」が見つかりません`,
      };
    }
    const record = project.records[area.code];
    const matched = record?.todos.find((t) => t.title === input.title!.trim());
    if (!matched) {
      return {
        ok: false,
        status: 404,
        error: `エリア「${area.name}」にToDo「${input.title}」が見つかりません`,
      };
    }
    resolvedTodoId = matched.id;
  }

  const targetIndex =
    typeof input.targetIndex === 'number' && Number.isInteger(input.targetIndex) && input.targetIndex >= 0
      ? input.targetIndex
      : 999999;

  const moved = moveKanbanTodo(dataDir, projectId, {
    todoId: resolvedTodoId,
    targetColumnId: targetCol.id,
    targetIndex,
    actor: actorResult.data,
  });

  if (moved.status === 'not_found') {
    return { ok: false, status: 404, error: 'プロジェクトが見つかりません' };
  }
  if (moved.status === 'todo_not_found') {
    return { ok: false, status: 404, error: '指定されたToDoが見つかりません' };
  }
  if (moved.status === 'invalid_column') {
    return { ok: false, status: 400, error: '指定されたカンバン列が見つかりません' };
  }

  return {
    ok: true,
    data: {
      project: moved.project,
      movedTodoId: resolvedTodoId,
      targetColumnId: targetCol.id,
    },
  };
}

export interface AgentSetTodoLocationInput {
  todoId?: string;
  area?: string;
  title?: string;
  address?: string;
  lat?: number;
  lng?: number;
  layerId?: string;
  layerName?: string;
  layerColor?: string;
}

export async function agentSetTodoLocation(
  dataDir: string,
  projectId: string,
  input: AgentSetTodoLocationInput,
  geocodeFn: GeocodeAddressFn = geocodeJapaneseAddress
): Promise<
  AgentResult<{
    project: ProjectDetail;
    layerId: string;
    feature: GisFeature;
    geocoded: ServerGeocodeResult | null;
  }>
> {
  const project = await getProjectAsync(dataDir, projectId);
  if (!project) {
    return { ok: false, status: 404, error: 'プロジェクトが見つかりません' };
  }

  let matchedTodo: TodoItem | undefined;
  let matchedAreaCode = '';
  let matchedAreaName = '';

  const trimmedTodoId = input.todoId?.trim() ?? '';
  if (trimmedTodoId) {
    for (const record of Object.values(project.records)) {
      const found = record.todos.find((t) => t.id === trimmedTodoId);
      if (found) {
        matchedTodo = found;
        matchedAreaCode = record.areaCode;
        matchedAreaName = record.areaName;
        break;
      }
    }
    if (!matchedTodo) {
      return {
        ok: false,
        status: 404,
        error: `指定されたToDo（todoId: ${trimmedTodoId}）が見つかりません`,
      };
    }
  } else {
    if (!input.area || !input.title) {
      return {
        ok: false,
        status: 400,
        error: 'todoId または area + title を指定してください',
      };
    }
    const area = resolveAreaByQuery(project.mapType, input.area);
    if (!area) {
      return {
        ok: false,
        status: 400,
        error: `指定されたエリア「${input.area}」が見つかりません`,
      };
    }
    const record = project.records[area.code];
    const found = record?.todos.find((t) => t.title === input.title!.trim());
    if (!found) {
      return {
        ok: false,
        status: 404,
        error: `エリア「${area.name}」にToDo「${input.title}」が見つかりません`,
      };
    }
    matchedTodo = found;
    matchedAreaCode = area.code;
    matchedAreaName = area.name;
  }

  let lat: number;
  let lng: number;
  let geocoded: ServerGeocodeResult | null = null;
  const trimmedAddress = input.address?.trim() ?? '';

  if (typeof input.lat === 'number' && typeof input.lng === 'number') {
    if (
      !Number.isFinite(input.lat) ||
      !Number.isFinite(input.lng) ||
      input.lat < -90 ||
      input.lat > 90 ||
      input.lng < -180 ||
      input.lng > 180
    ) {
      return { ok: false, status: 400, error: '緯度・経度の範囲が不正です' };
    }
    lat = input.lat;
    lng = input.lng;
  } else if (trimmedAddress) {
    try {
      geocoded = await geocodeFn(trimmedAddress);
      lat = geocoded.lat;
      lng = geocoded.lng;
    } catch (err) {
      return {
        ok: false,
        status: 400,
        error:
          err instanceof Error
            ? err.message
            : '住所から位置情報を取得できませんでした',
      };
    }
  } else {
    return {
      ok: false,
      status: 400,
      error: 'address または lat と lng の両方を指定してください',
    };
  }

  if (input.layerColor !== undefined && !isValidHexColor(input.layerColor)) {
    return { ok: false, status: 400, error: 'レイヤーの配色形式が不正です' };
  }

  let targetLayer = input.layerId
    ? project.gisLayers.find((l) => l.id === input.layerId)
    : undefined;
  if (input.layerId && !targetLayer) {
    return { ok: false, status: 404, error: '指定されたGISレイヤーが見つかりません' };
  }

  if (!targetLayer && input.layerName?.trim()) {
    targetLayer = project.gisLayers.find(
      (l) => l.name === input.layerName!.trim()
    );
  }
  if (!targetLayer && !input.layerName?.trim()) {
    targetLayer =
      project.gisLayers.find((l) => l.todoSyncEnabled) ?? project.gisLayers[0];
  }

  const existingFeature = targetLayer?.features.find(
    (f) => f.id === `todo-${matchedTodo!.id}` || f.properties?.todoId === matchedTodo!.id
  );
  const feature: GisFeature = {
    id: existingFeature?.id ?? `todo-${matchedTodo.id}`,
    geometry: {
      type: 'Point',
      coordinates: [lng, lat],
    },
    properties: {
      ...(existingFeature?.properties ?? {}),
      name: matchedTodo.title,
      address: trimmedAddress || geocoded?.formattedAddress || '',
      ...(geocoded?.formattedAddress
        ? { geocodedAddress: geocoded.formattedAddress }
        : {}),
      areaCode: matchedAreaCode,
      areaName: matchedAreaName,
      todoId: matchedTodo.id,
    },
  };

  if (targetLayer) {
    const res = await upsertGisLayerFeature(dataDir, projectId, targetLayer.id, feature);
    if (res.status !== 'ok') {
      return { ok: false, status: 404, error: 'GISレイヤーの更新に失敗しました' };
    }
    return {
      ok: true,
      data: {
        project: res.project,
        layerId: targetLayer.id,
        feature,
        geocoded,
      },
    };
  }

  const layerName = input.layerName?.trim() || 'ToDo位置情報';
  const createRes = await createGisLayer(dataDir, projectId, {
    name: layerName,
    color: input.layerColor ?? '#ef4444',
    opacity: 0.85,
    visible: true,
    showLabels: true,
    labelProperty: 'name',
    todoSyncEnabled: true,
    todoMatchProperty: 'name',
    features: [feature],
  });
  if (createRes.status !== 'ok') {
    return { ok: false, status: 404, error: 'GISレイヤーの作成に失敗しました' };
  }
  const createdLayer =
    createRes.project.gisLayers[createRes.project.gisLayers.length - 1];
  return {
    ok: true,
    data: {
      project: createRes.project,
      layerId: createdLayer.id,
      feature,
      geocoded,
    },
  };
}
