import fs from 'node:fs';
import path from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono, type Context } from 'hono';
import {
  getAreaByCode,
  getTotalCountForMapType,
  JAPAN_AREA_BY_CODE,
} from '../src/shared/areas.ts';
import { DEFAULT_PROJECT_COLOR, isValidHexColor } from '../src/shared/colors.ts';
import { isValidDateString } from '../src/shared/datetime.ts';
import { normalizeGeometry } from '../src/shared/gis.ts';
import type {
  AreaSettingInput,
  AreaTodoSettingInput,
  GisBBox,
  GisFeature,
  GisGeometry,
  GisGeometryType,
  GisStorageType,
  KanbanColumnInput,
  MapType,
  SubTodoInput,
  TodoGeometrySource,
  UpsertAreaTodoInput,
  UserSnapshot,
} from '../src/shared/types.ts';
import { WORLD_COUNTRY_BY_CODE } from '../src/shared/worldCountries.ts';
import {
  agentCompleteTodos,
  agentCreateProject,
  agentGetRemainingTodos,
  agentMoveKanbanTodo,
  agentPrepareAreaTodos,
  agentSetTodoLocation,
  agentUpdateKanbanColumns,
  type AgentCompleteTodosInput,
  type AgentCreateProjectInput,
  type AgentMoveKanbanTodoInput,
  type AgentPrepareAreaTodosInput,
  type AgentSetTodoLocationInput,
} from './agentService.ts';
import { geocodeJapaneseAddress } from './geocoder.ts';
import {
  addTodoSubTodo,
  bulkDeleteProjectTodos,
  createGisLayer,
  createProjectAsync,
  deleteAreaRecord,
  deleteGisLayer,
  deleteGisLayerFeature,
  deleteProject,
  deleteTodoSubTodo,
  exportGisLayerFlatGeobuf,
  getDefaultDataDir,
  getProject,
  getProjectAsync,
  hydrateProjectExternalGisLayers,
  isValidProjectId,
  listProjects,
  moveKanbanTodo,
  queryGisLayerFeatures,
  setTodoFeatureCheck,
  updateTodoSubTodo,
  syncFeatureChecksForCompletedTodosAsync,
  updateGisLayer,
  updateProject,
  upsertAreaRecord,
  upsertGisLayerFeature,
} from './db.ts';
import {
  createUser,
  deleteUser,
  listUsers,
  updateUser,
} from './usersDb.ts';
import {
  fetchMunicipalityTownBlocks,
  type LoaFetchFn,
} from './loaService.ts';

const AREA_CODE_PATTERN = /^[A-Za-z0-9_-]{1,16}$/;

function isKnownAreaCode(code: string): boolean {
  return (
    AREA_CODE_PATTERN.test(code) &&
    Boolean(JAPAN_AREA_BY_CODE[code] || WORLD_COUNTRY_BY_CODE[code])
  );
}

function parsePrefCode(raw: string): string | null {
  const num = Number(raw);
  if (!Number.isInteger(num)) {
    return null;
  }
  const code = String(num);
  return JAPAN_AREA_BY_CODE[code] ? code : null;
}

function parseUserSnapshotBody(
  raw: unknown
): { ok: true; value?: UserSnapshot | null } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true, value: undefined };
  }
  if (raw === null) {
    return { ok: true, value: null };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '利用者の形式が不正です' };
  }
  const obj = raw as { id?: unknown; name?: unknown; icon?: unknown; color?: unknown };
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!name || name.length > 50) {
    return { ok: false, error: '利用者名は1〜50文字で指定してください' };
  }
  const icon = typeof obj.icon === 'string' ? obj.icon.trim() : '';
  if (!icon || icon.length > 16) {
    return { ok: false, error: '利用者アイコンの形式が不正です' };
  }
  if (!isValidHexColor(obj.color)) {
    return { ok: false, error: '利用者カラーの形式が不正です' };
  }
  if (obj.id !== undefined && obj.id !== null && typeof obj.id !== 'string') {
    return { ok: false, error: '利用者IDの形式が不正です' };
  }
  return {
    ok: true,
    value: {
      id: typeof obj.id === 'string' ? obj.id : null,
      name,
      icon,
      color: obj.color,
    },
  };
}

const VALID_TODO_GEOMETRY_SOURCES = new Set<TodoGeometrySource>([
  'prefecture',
  'country',
  'municipality',
  'town',
  'point',
  'gis_feature',
  'custom',
]);

function parseTodoGeometryFields(obj: {
  geometry?: unknown;
  geometrySource?: unknown;
}):
  | {
      ok: true;
      geometry?: GisGeometry | null;
      geometrySource?: TodoGeometrySource | null;
    }
  | { ok: false; error: string } {
  let geometry: GisGeometry | null | undefined;
  if (obj.geometry !== undefined) {
    if (obj.geometry === null) {
      geometry = null;
    } else {
      const normalized = normalizeGeometry(obj.geometry);
      if (!normalized) {
        return { ok: false, error: 'ToDo項目のジオメトリが不正です' };
      }
      geometry = normalized;
    }
  }

  let geometrySource: TodoGeometrySource | null | undefined;
  if (obj.geometrySource !== undefined) {
    if (obj.geometrySource === null || obj.geometrySource === '') {
      geometrySource = null;
    } else if (
      typeof obj.geometrySource === 'string' &&
      VALID_TODO_GEOMETRY_SOURCES.has(obj.geometrySource as TodoGeometrySource)
    ) {
      geometrySource = obj.geometrySource as TodoGeometrySource;
    } else {
      return { ok: false, error: 'ToDo項目のジオメトリ由来が不正です' };
    }
  }

  return { ok: true, geometry, geometrySource };
}

function parseSubTodosField(raw: unknown):
  | { ok: true; subTodos?: SubTodoInput[] }
  | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: '子ToDo項目の形式が不正です' };
  }
  if (raw.length > 200) {
    return { ok: false, error: '子ToDo項目は1つのToDoにつき200件までです' };
  }
  const subTodos: SubTodoInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: '子ToDo項目の形式が不正です' };
    }
    const obj = item as { id?: unknown; title?: unknown; completed?: unknown };
    const title = typeof obj.title === 'string' ? obj.title.trim() : '';
    if (!title) {
      return { ok: false, error: '子ToDo項目のタイトルは必須です' };
    }
    if (title.length > 100) {
      return { ok: false, error: '子ToDo項目のタイトルは100文字以内で入力してください' };
    }
    if (obj.completed !== undefined && typeof obj.completed !== 'boolean') {
      return { ok: false, error: '子ToDo項目の完了フラグが不正です' };
    }
    subTodos.push({
      id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : undefined,
      title,
      ...(obj.completed !== undefined ? { completed: obj.completed } : {}),
    });
  }
  return { ok: true, subTodos };
}

function parseTodosBody(
  raw: unknown
): { ok: true; todos?: UpsertAreaTodoInput[] } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'ToDoリストの形式が不正です' };
  }

  const todos: UpsertAreaTodoInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      return { ok: false, error: 'ToDo項目の形式が不正です' };
    }
    const obj = item as {
      id?: unknown;
      title?: unknown;
      completed?: unknown;
      memo?: unknown;
      subAreaPath?: unknown;
      areaPath?: unknown;
      targetDate?: unknown;
      completedBy?: unknown;
      kanbanColumnId?: unknown;
      kanbanOrder?: unknown;
      geometry?: unknown;
      geometrySource?: unknown;
    };
    const title = typeof obj.title === 'string' ? obj.title.trim() : '';
    if (!title) {
      return { ok: false, error: 'ToDo項目のタイトルは必須です' };
    }
    if (title.length > 200) {
      return { ok: false, error: 'ToDo項目のタイトルは200文字以内で入力してください' };
    }
    if (typeof obj.completed !== 'boolean') {
      return { ok: false, error: 'ToDo項目の完了状態が不正です' };
    }
    if (obj.id !== undefined && typeof obj.id !== 'string') {
      return { ok: false, error: 'ToDo項目のIDが不正です' };
    }
    if (obj.memo !== undefined && typeof obj.memo !== 'string') {
      return { ok: false, error: 'ToDo項目のメモの形式が不正です' };
    }
    if (typeof obj.memo === 'string' && obj.memo.length > 1000) {
      return { ok: false, error: 'ToDo項目のメモは1000文字以内で入力してください' };
    }
    const rawSubArea =
      obj.subAreaPath !== undefined ? obj.subAreaPath : obj.areaPath;
    let todoSubAreaPath: string | null | undefined;
    if (rawSubArea !== undefined) {
      if (rawSubArea === null) {
        todoSubAreaPath = '';
      } else if (typeof rawSubArea === 'string') {
        if (rawSubArea.trim().length > 200) {
          return {
            ok: false,
            error: 'ToDo項目のサブエリアパスは200文字以内で入力してください',
          };
        }
        todoSubAreaPath = rawSubArea;
      } else {
        return { ok: false, error: 'ToDo項目のサブエリアパスの形式が不正です' };
      }
    }
    let todoTargetDate: string | null | undefined;
    if (obj.targetDate !== undefined) {
      if (obj.targetDate === null || obj.targetDate === '') {
        todoTargetDate = null;
      } else if (typeof obj.targetDate === 'string' && isValidDateString(obj.targetDate)) {
        todoTargetDate = obj.targetDate;
      } else {
        return {
          ok: false,
          error: 'ToDo項目の目標日は YYYY-MM-DD 形式で指定してください',
        };
      }
    }
    if (obj.kanbanColumnId !== undefined && typeof obj.kanbanColumnId !== 'string') {
      return { ok: false, error: 'ToDo項目のカンバン列IDが不正です' };
    }
    if (
      obj.kanbanOrder !== undefined &&
      (typeof obj.kanbanOrder !== 'number' || !Number.isFinite(obj.kanbanOrder))
    ) {
      return { ok: false, error: 'ToDo項目のカンバン並び順が不正です' };
    }
    const parsedCompletedBy = parseUserSnapshotBody(obj.completedBy);
    if (!parsedCompletedBy.ok) {
      return { ok: false, error: parsedCompletedBy.error };
    }
    const parsedGeometry = parseTodoGeometryFields(obj);
    if (!parsedGeometry.ok) {
      return { ok: false, error: parsedGeometry.error };
    }
    const parsedSubTodos = parseSubTodosField(
      (obj as { subTodos?: unknown }).subTodos
    );
    if (!parsedSubTodos.ok) {
      return { ok: false, error: parsedSubTodos.error };
    }
    todos.push({
      id: typeof obj.id === 'string' ? obj.id : undefined,
      title,
      completed: obj.completed,
      memo: typeof obj.memo === 'string' ? obj.memo : '',
      ...(todoSubAreaPath !== undefined ? { subAreaPath: todoSubAreaPath } : {}),
      targetDate: todoTargetDate,
      completedBy: parsedCompletedBy.value,
      kanbanColumnId:
        typeof obj.kanbanColumnId === 'string' && obj.kanbanColumnId.trim()
          ? obj.kanbanColumnId.trim()
          : undefined,
      kanbanOrder: typeof obj.kanbanOrder === 'number' ? obj.kanbanOrder : undefined,
      ...(parsedGeometry.geometry !== undefined
        ? { geometry: parsedGeometry.geometry }
        : {}),
      ...(parsedGeometry.geometrySource !== undefined
        ? { geometrySource: parsedGeometry.geometrySource }
        : {}),
      ...(parsedSubTodos.subTodos !== undefined
        ? { subTodos: parsedSubTodos.subTodos }
        : {}),
    });
  }

  return { ok: true, todos };
}

function parseAreaSettingsBody(
  raw: unknown,
  mapType: MapType
):
  | { ok: true; areaSettings?: Record<string, AreaSettingInput> }
  | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'エリア設定の形式が不正です' };
  }

  const areaSettings: Record<string, AreaSettingInput> = {};
  for (const [areaCode, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!getAreaByCode(mapType, areaCode)) {
      return { ok: false, error: '指定されたエリアコードは対象地図に存在しません' };
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false, error: 'エリア設定の形式が不正です' };
    }

    const obj = value as {
      color?: unknown;
      isTarget?: unknown;
      targetDate?: unknown;
      todos?: unknown;
    };
    let color: string | null | undefined;
    if (obj.color !== undefined) {
      if (obj.color === null || obj.color === '') {
        color = null;
      } else if (isValidHexColor(obj.color)) {
        color = obj.color;
      } else {
        return { ok: false, error: '配色の形式が不正です' };
      }
    }

    let isTarget: boolean | undefined;
    if (obj.isTarget !== undefined) {
      if (typeof obj.isTarget !== 'boolean') {
        return { ok: false, error: '目標フラグの形式が不正です' };
      }
      isTarget = obj.isTarget;
    }

    let targetDate: string | null | undefined;
    if (obj.targetDate !== undefined) {
      if (obj.targetDate === null || obj.targetDate === '') {
        targetDate = null;
      } else if (typeof obj.targetDate === 'string' && isValidDateString(obj.targetDate)) {
        targetDate = obj.targetDate;
      } else {
        return { ok: false, error: '達成目標日の形式が不正です（YYYY-MM-DD形式で指定してください）' };
      }
    }

    let todos: AreaTodoSettingInput[] | undefined;
    if (obj.todos !== undefined) {
      if (!Array.isArray(obj.todos)) {
        return { ok: false, error: 'ToDoリストの形式が不正です' };
      }
      todos = [];
      for (const item of obj.todos) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          return { ok: false, error: 'ToDo項目の形式が不正です' };
        }
        const todoObj = item as {
          id?: unknown;
          title?: unknown;
          memo?: unknown;
          subAreaPath?: unknown;
          areaPath?: unknown;
          targetDate?: unknown;
          kanbanColumnId?: unknown;
          geometry?: unknown;
          geometrySource?: unknown;
        };
        const title = typeof todoObj.title === 'string' ? todoObj.title.trim() : '';
        if (!title) {
          return { ok: false, error: 'ToDo項目のタイトルは必須です' };
        }
        if (title.length > 200) {
          return {
            ok: false,
            error: 'ToDo項目のタイトルは200文字以内で入力してください',
          };
        }
        if (todoObj.id !== undefined && typeof todoObj.id !== 'string') {
          return { ok: false, error: 'ToDo項目のIDが不正です' };
        }
        if (todoObj.memo !== undefined && typeof todoObj.memo !== 'string') {
          return { ok: false, error: 'ToDo項目のメモの形式が不正です' };
        }
        if (typeof todoObj.memo === 'string' && todoObj.memo.length > 1000) {
          return {
            ok: false,
            error: 'ToDo項目のメモは1000文字以内で入力してください',
          };
        }
        const rawTodoSubArea =
          todoObj.subAreaPath !== undefined ? todoObj.subAreaPath : todoObj.areaPath;
        let todoSubAreaPath: string | null | undefined;
        if (rawTodoSubArea !== undefined) {
          if (rawTodoSubArea === null) {
            todoSubAreaPath = '';
          } else if (typeof rawTodoSubArea === 'string') {
            if (rawTodoSubArea.trim().length > 200) {
              return {
                ok: false,
                error: 'ToDo項目のサブエリアパスは200文字以内で入力してください',
              };
            }
            todoSubAreaPath = rawTodoSubArea;
          } else {
            return {
              ok: false,
              error: 'ToDo項目のサブエリアパスの形式が不正です',
            };
          }
        }
        let todoTargetDate: string | null | undefined;
        if (todoObj.targetDate !== undefined) {
          if (todoObj.targetDate === null || todoObj.targetDate === '') {
            todoTargetDate = null;
          } else if (
            typeof todoObj.targetDate === 'string' &&
            isValidDateString(todoObj.targetDate)
          ) {
            todoTargetDate = todoObj.targetDate;
          } else {
            return {
              ok: false,
              error: 'ToDo項目の目標日は YYYY-MM-DD 形式で指定してください',
            };
          }
        }
        if (todoObj.kanbanColumnId !== undefined && typeof todoObj.kanbanColumnId !== 'string') {
          return { ok: false, error: 'ToDo項目のカンバン列IDが不正です' };
        }
        const parsedGeometry = parseTodoGeometryFields(todoObj);
        if (!parsedGeometry.ok) {
          return { ok: false, error: parsedGeometry.error };
        }
        const parsedSubTodos = parseSubTodosField(
          (todoObj as { subTodos?: unknown }).subTodos
        );
        if (!parsedSubTodos.ok) {
          return { ok: false, error: parsedSubTodos.error };
        }
        todos.push({
          id: typeof todoObj.id === 'string' ? todoObj.id : undefined,
          title,
          memo: typeof todoObj.memo === 'string' ? todoObj.memo : undefined,
          ...(todoSubAreaPath !== undefined ? { subAreaPath: todoSubAreaPath } : {}),
          targetDate: todoTargetDate,
          kanbanColumnId:
            typeof todoObj.kanbanColumnId === 'string' && todoObj.kanbanColumnId.trim()
              ? todoObj.kanbanColumnId.trim()
              : undefined,
          ...(parsedGeometry.geometry !== undefined
            ? { geometry: parsedGeometry.geometry }
            : {}),
          ...(parsedGeometry.geometrySource !== undefined
            ? { geometrySource: parsedGeometry.geometrySource }
            : {}),
          ...(parsedSubTodos.subTodos !== undefined
            ? { subTodos: parsedSubTodos.subTodos }
            : {}),
        });
      }
    }

    areaSettings[areaCode] = { color, isTarget, targetDate, todos };
  }

  return { ok: true, areaSettings };
}

function parseTargetAreaCodesBody(
  raw: unknown,
  mapType: MapType
): { ok: true; targetAreaCodes?: string[] } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: '目標エリアの形式が不正です' };
  }
  const seen = new Set<string>();
  const targetAreaCodes: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !getAreaByCode(mapType, item)) {
      return { ok: false, error: '指定された目標エリアコードは対象地図に存在しません' };
    }
    if (!seen.has(item)) {
      seen.add(item);
      targetAreaCodes.push(item);
    }
  }
  return { ok: true, targetAreaCodes };
}

function parseKanbanColumnsBody(
  raw: unknown
): { ok: true; kanbanColumns?: KanbanColumnInput[] } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'カンバン列の形式が不正です' };
  }
  if (raw.length === 0 || raw.length > 20) {
    return { ok: false, error: 'カンバン列は1〜20個の範囲で指定してください' };
  }
  const columns: KanbanColumnInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: 'カンバン列の形式が不正です' };
    }
    const obj = item as {
      id?: unknown;
      name?: unknown;
      color?: unknown;
      isDone?: unknown;
    };
    const name = typeof obj.name === 'string' ? obj.name.trim() : '';
    if (!name) {
      return { ok: false, error: 'カンバン列の名前は必須です' };
    }
    if (name.length > 40) {
      return { ok: false, error: 'カンバン列の名前は40文字以内で入力してください' };
    }
    if (obj.id !== undefined && (typeof obj.id !== 'string' || obj.id.length > 64)) {
      return { ok: false, error: 'カンバン列のIDが不正です' };
    }
    if (obj.color !== undefined && !isValidHexColor(obj.color)) {
      return { ok: false, error: 'カンバン列の配色の形式が不正です' };
    }
    if (obj.isDone !== undefined && typeof obj.isDone !== 'boolean') {
      return { ok: false, error: 'カンバン列の完了フラグの形式が不正です' };
    }
    columns.push({
      id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : undefined,
      name,
      color: typeof obj.color === 'string' ? obj.color : undefined,
      isDone: typeof obj.isDone === 'boolean' ? obj.isDone : undefined,
    });
  }
  return { ok: true, kanbanColumns: columns };
}

async function handleUpsertArea(c: Context, dataDir: string, id: string, areaCode: string) {
  if (!isValidProjectId(id)) {
    return c.json({ error: 'プロジェクトが見つかりません' }, 404);
  }

  let body: {
    updatedAt?: unknown;
    memo?: unknown;
    color?: unknown;
    isTarget?: unknown;
    targetDate?: unknown;
    manualCompleted?: unknown;
    updatedBy?: unknown;
    todos?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: '不正なJSONリクエストです' }, 400);
  }

  const updatedAt = typeof body.updatedAt === 'string' ? body.updatedAt.trim() : '';
  if (!updatedAt) {
    return c.json({ error: '更新日時は必須です' }, 400);
  }
  const memo = typeof body.memo === 'string' ? body.memo : '';

  let color: string | null | undefined;
  if (body.color !== undefined) {
    if (body.color === null || body.color === '') {
      color = null;
    } else if (!isValidHexColor(body.color)) {
      return c.json({ error: '配色の形式が不正です' }, 400);
    } else {
      color = body.color;
    }
  }

  if (body.isTarget !== undefined && typeof body.isTarget !== 'boolean') {
    return c.json({ error: '目標フラグの形式が不正です' }, 400);
  }

  let targetDate: string | null | undefined;
  if (body.targetDate !== undefined) {
    if (body.targetDate === null || body.targetDate === '') {
      targetDate = null;
    } else if (typeof body.targetDate === 'string' && isValidDateString(body.targetDate)) {
      targetDate = body.targetDate;
    } else {
      return c.json(
        { error: '達成目標日の形式が不正です（YYYY-MM-DD形式で指定してください）' },
        400
      );
    }
  }

  if (body.manualCompleted !== undefined && typeof body.manualCompleted !== 'boolean') {
    return c.json({ error: '完了フラグの形式が不正です' }, 400);
  }

  const parsedUpdatedBy = parseUserSnapshotBody(body.updatedBy);
  if (!parsedUpdatedBy.ok) {
    return c.json({ error: parsedUpdatedBy.error }, 400);
  }

  const parsedTodos = parseTodosBody(body.todos);
  if (!parsedTodos.ok) {
    return c.json({ error: parsedTodos.error }, 400);
  }

  const result = upsertAreaRecord(dataDir, id, areaCode, {
    updatedAt,
    memo,
    color,
    isTarget: typeof body.isTarget === 'boolean' ? body.isTarget : undefined,
    targetDate,
    manualCompleted:
      typeof body.manualCompleted === 'boolean' ? body.manualCompleted : undefined,
    updatedBy: parsedUpdatedBy.value,
    todos: parsedTodos.todos,
  });

  if (result.status === 'not_found') {
    return c.json({ error: 'プロジェクトが見つかりません' }, 404);
  }
  if (result.status === 'invalid_area') {
    return c.json({ error: '指定されたエリアコードは対象地図に存在しません' }, 400);
  }
  const completedTodoIds = (
    result.project.records[areaCode]?.todos ?? []
  )
    .filter((t) => t.completed)
    .map((t) => t.id);
  const syncedProject =
    completedTodoIds.length > 0
      ? (await syncFeatureChecksForCompletedTodosAsync(dataDir, id, completedTodoIds)) ??
        (await hydrateProjectExternalGisLayers(dataDir, result.project))
      : await hydrateProjectExternalGisLayers(dataDir, result.project);
  return c.json({
    project: syncedProject,
  });
}

async function handleDeleteArea(
  c: Context,
  dataDir: string,
  id: string,
  areaCode: string
) {
  if (!isValidProjectId(id)) {
    return c.json({ error: 'プロジェクトが見つかりません' }, 404);
  }

  const result = deleteAreaRecord(dataDir, id, areaCode);
  if (result.status === 'not_found') {
    return c.json({ error: 'プロジェクトが見つかりません' }, 404);
  }
  if (result.status === 'invalid_area') {
    return c.json({ error: '指定されたエリアコードは対象地図に存在しません' }, 400);
  }
  const completedTodoIds = (
    result.project.records[areaCode]?.todos ?? []
  )
    .filter((t) => t.completed)
    .map((t) => t.id);
  const syncedProject =
    completedTodoIds.length > 0
      ? (await syncFeatureChecksForCompletedTodosAsync(dataDir, id, completedTodoIds)) ??
        (await hydrateProjectExternalGisLayers(dataDir, result.project))
      : await hydrateProjectExternalGisLayers(dataDir, result.project);
  return c.json({
    project: syncedProject,
  });
}

export function createApp(
  dataDir: string = getDefaultDataDir(),
  options: { apiToken?: string; loaFetcher?: LoaFetchFn } = {}
): Hono {
  const app = new Hono();
  const configuredToken = options.apiToken ?? process.env.API_TOKEN;

  app.use('/api/agent/*', async (c, next) => {
    if (configuredToken) {
      const auth = c.req.header('Authorization') ?? '';
      if (auth !== `Bearer ${configuredToken}`) {
        return c.json({ error: '認証に失敗しました（有効な Bearer トークンが必要です）' }, 401);
      }
    }
    await next();
  });

  app.get('/api/loa/towns', async (c) => {
    const prefName = c.req.query('prefName')?.trim() ?? '';
    const muniName = c.req.query('muniName')?.trim() ?? '';
    const forceRefresh = c.req.query('refresh') === 'true';

    if (!prefName || !muniName) {
      return c.json(
        { error: 'prefName と muniName は必須です' },
        400
      );
    }
    if (prefName.length > 30 || muniName.length > 50) {
      return c.json({ error: '地域名の長さが不正です' }, 400);
    }

    try {
      const result = await fetchMunicipalityTownBlocks(
        dataDir,
        prefName,
        muniName,
        {
          fetcher: options.loaFetcher,
          forceRefresh,
        }
      );
      return c.json(result);
    } catch (err) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : '住所LODからのデータ取得に失敗しました',
        },
        502
      );
    }
  });

  app.get('/api/users', (c) => {
    const users = listUsers(dataDir);
    return c.json({ users });
  });

  app.post('/api/users', async (c) => {
    let body: { name?: unknown; icon?: unknown; color?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: '不正なJSONリクエストです' }, 400);
    }

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) {
      return c.json({ error: '利用者名は必須です' }, 400);
    }
    if (name.length > 50) {
      return c.json({ error: '利用者名は50文字以内で入力してください' }, 400);
    }

    const icon = typeof body.icon === 'string' ? body.icon.trim() : '';
    if (!icon || icon.length > 16) {
      return c.json({ error: 'アイコンの形式が不正です' }, 400);
    }

    if (!isValidHexColor(body.color)) {
      return c.json({ error: 'カラーの形式が不正です' }, 400);
    }

    const user = createUser(dataDir, { name, icon, color: body.color });
    return c.json({ user }, 201);
  });

  app.patch('/api/users/:id', async (c) => {
    const userId = c.req.param('id');
    if (!isValidProjectId(userId)) {
      return c.json({ error: '利用者が見つかりません' }, 404);
    }

    let body: { name?: unknown; icon?: unknown; color?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: '不正なJSONリクエストです' }, 400);
    }

    let name: string | undefined;
    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || !body.name.trim()) {
        return c.json({ error: '利用者名は必須です' }, 400);
      }
      if (body.name.trim().length > 50) {
        return c.json({ error: '利用者名は50文字以内で入力してください' }, 400);
      }
      name = body.name.trim();
    }

    let icon: string | undefined;
    if (body.icon !== undefined) {
      if (
        typeof body.icon !== 'string' ||
        !body.icon.trim() ||
        body.icon.trim().length > 16
      ) {
        return c.json({ error: 'アイコンの形式が不正です' }, 400);
      }
      icon = body.icon.trim();
    }

    let color: string | undefined;
    if (body.color !== undefined) {
      if (!isValidHexColor(body.color)) {
        return c.json({ error: 'カラーの形式が不正です' }, 400);
      }
      color = body.color;
    }

    const user = updateUser(dataDir, userId, { name, icon, color });
    if (!user) {
      return c.json({ error: '利用者が見つかりません' }, 404);
    }
    return c.json({ user });
  });

  app.delete('/api/users/:id', (c) => {
    const userId = c.req.param('id');
    if (!isValidProjectId(userId)) {
      return c.json({ error: '利用者が見つかりません' }, 404);
    }
    const deleted = deleteUser(dataDir, userId);
    if (!deleted) {
      return c.json({ error: '利用者が見つかりません' }, 404);
    }
    return c.json({ deleted: true, id: userId });
  });

  app.get('/api/projects', (c) => {
    const projects = listProjects(dataDir);
    return c.json({ projects });
  });

  app.post('/api/projects', async (c) => {
    let body: {
      name?: unknown;
      description?: unknown;
      color?: unknown;
      mapType?: unknown;
      targetCount?: unknown;
      targetAreaCodes?: unknown;
      areaSettings?: unknown;
      kanbanColumns?: unknown;
      sourceProjectId?: unknown;
      includeGisLayers?: unknown;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: '不正なJSONリクエストです' }, 400);
    }

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) {
      return c.json({ error: 'プロジェクト名は必須です' }, 400);
    }
    if (name.length > 100) {
      return c.json({ error: 'プロジェクト名は100文字以内で入力してください' }, 400);
    }

    let sourceProjectId: string | undefined;
    let sourceMapType: MapType | undefined;
    if (body.sourceProjectId !== undefined && body.sourceProjectId !== '') {
      if (
        typeof body.sourceProjectId !== 'string' ||
        !isValidProjectId(body.sourceProjectId)
      ) {
        return c.json({ error: '引き継ぎ元のプロジェクトが見つかりません' }, 404);
      }
      const sourceMeta = getProject(dataDir, body.sourceProjectId, {
        includeGisFeatures: false,
      });
      if (!sourceMeta) {
        return c.json({ error: '引き継ぎ元のプロジェクトが見つかりません' }, 404);
      }
      sourceProjectId = body.sourceProjectId;
      sourceMapType = sourceMeta.mapType;
    }

    if (
      body.includeGisLayers !== undefined &&
      typeof body.includeGisLayers !== 'boolean'
    ) {
      return c.json({ error: 'GISレイヤー引き継ぎフラグの形式が不正です' }, 400);
    }

    let mapType: MapType = sourceMapType ?? 'japan';
    if (body.mapType !== undefined) {
      if (body.mapType !== 'japan' && body.mapType !== 'world') {
        return c.json({ error: '地図の種類が不正です' }, 400);
      }
      if (sourceMapType && body.mapType !== sourceMapType) {
        return c.json(
          { error: '引き継ぎ元プロジェクトと異なる地図の種類は指定できません' },
          400
        );
      }
      mapType = body.mapType;
    }

    const totalCount = getTotalCountForMapType(mapType);
    let targetCount: number | undefined;
    if (body.targetCount !== undefined) {
      if (
        typeof body.targetCount !== 'number' ||
        !Number.isInteger(body.targetCount) ||
        body.targetCount < 1 ||
        body.targetCount > totalCount
      ) {
        return c.json(
          { error: `目標値は1から${totalCount}の整数で入力してください` },
          400
        );
      }
      targetCount = body.targetCount;
    } else if (!sourceProjectId) {
      targetCount = totalCount;
    }

    let color = DEFAULT_PROJECT_COLOR;
    if (body.color !== undefined && body.color !== '') {
      if (!isValidHexColor(body.color)) {
        return c.json({ error: '配色の形式が不正です' }, 400);
      }
      color = body.color;
    }

    const description = typeof body.description === 'string' ? body.description : '';

    const parsedAreaSettings = parseAreaSettingsBody(body.areaSettings, mapType);
    if (!parsedAreaSettings.ok) {
      return c.json({ error: parsedAreaSettings.error }, 400);
    }

    const parsedTargetAreaCodes = parseTargetAreaCodesBody(body.targetAreaCodes, mapType);
    if (!parsedTargetAreaCodes.ok) {
      return c.json({ error: parsedTargetAreaCodes.error }, 400);
    }

    const parsedKanbanColumns = parseKanbanColumnsBody(body.kanbanColumns);
    if (!parsedKanbanColumns.ok) {
      return c.json({ error: parsedKanbanColumns.error }, 400);
    }

    const result = await createProjectAsync(dataDir, {
      name,
      description,
      color,
      mapType,
      targetCount,
      targetAreaCodes: parsedTargetAreaCodes.targetAreaCodes,
      areaSettings: parsedAreaSettings.areaSettings,
      kanbanColumns: parsedKanbanColumns.kanbanColumns,
      sourceProjectId,
      includeGisLayers:
        typeof body.includeGisLayers === 'boolean' ? body.includeGisLayers : undefined,
    });
    if (result.status === 'source_not_found') {
      return c.json({ error: '引き継ぎ元のプロジェクトが見つかりません' }, 404);
    }
    return c.json({ project: result.project }, 201);
  });

  app.get('/api/projects/:id', async (c) => {
    const id = c.req.param('id');
    if (!isValidProjectId(id)) {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }

    const includeGisFeatures = c.req.query('includeGisFeatures') !== 'false';
    const project = await getProjectAsync(dataDir, id, { includeGisFeatures });
    if (!project) {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }
    return c.json({ project });
  });

  app.patch('/api/projects/:id', async (c) => {
    const id = c.req.param('id');
    if (!isValidProjectId(id)) {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }

    const existing = getProject(dataDir, id);
    if (!existing) {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }

    let body: {
      name?: unknown;
      description?: unknown;
      color?: unknown;
      targetCount?: unknown;
      targetAreaCodes?: unknown;
      areaSettings?: unknown;
      kanbanColumns?: unknown;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: '不正なJSONリクエストです' }, 400);
    }

    let name: string | undefined;
    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || !body.name.trim()) {
        return c.json({ error: 'プロジェクト名は必須です' }, 400);
      }
      if (body.name.trim().length > 100) {
        return c.json({ error: 'プロジェクト名は100文字以内で入力してください' }, 400);
      }
      name = body.name.trim();
    }

    let description: string | undefined;
    if (body.description !== undefined) {
      if (typeof body.description !== 'string') {
        return c.json({ error: '説明の形式が不正です' }, 400);
      }
      description = body.description;
    }

    let color: string | undefined;
    if (body.color !== undefined) {
      if (!isValidHexColor(body.color)) {
        return c.json({ error: '配色の形式が不正です' }, 400);
      }
      color = body.color;
    }

    let targetCount: number | undefined;
    if (body.targetCount !== undefined) {
      if (
        typeof body.targetCount !== 'number' ||
        !Number.isInteger(body.targetCount) ||
        body.targetCount < 1 ||
        body.targetCount > existing.totalCount
      ) {
        return c.json(
          { error: `目標値は1から${existing.totalCount}の整数で入力してください` },
          400
        );
      }
      targetCount = body.targetCount;
    }

    const parsedAreaSettings = parseAreaSettingsBody(body.areaSettings, existing.mapType);
    if (!parsedAreaSettings.ok) {
      return c.json({ error: parsedAreaSettings.error }, 400);
    }

    const parsedTargetAreaCodes = parseTargetAreaCodesBody(
      body.targetAreaCodes,
      existing.mapType
    );
    if (!parsedTargetAreaCodes.ok) {
      return c.json({ error: parsedTargetAreaCodes.error }, 400);
    }

    const parsedKanbanColumns = parseKanbanColumnsBody(body.kanbanColumns);
    if (!parsedKanbanColumns.ok) {
      return c.json({ error: parsedKanbanColumns.error }, 400);
    }

    const updated = updateProject(dataDir, id, {
      name,
      description,
      color,
      targetCount,
      targetAreaCodes: parsedTargetAreaCodes.targetAreaCodes,
      areaSettings: parsedAreaSettings.areaSettings,
      kanbanColumns: parsedKanbanColumns.kanbanColumns,
    });
    if (!updated) {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }
    return c.json({
      project: await hydrateProjectExternalGisLayers(dataDir, updated),
    });
  });

  app.post('/api/projects/:id/todos/bulk-delete', async (c) => {
    const id = c.req.param('id');
    if (!isValidProjectId(id)) {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }

    let body: { todoIds?: unknown; deleteAll?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: '不正なJSONリクエストです' }, 400);
    }

    const deleteAll = body.deleteAll === true;
    let todoIds: string[] | undefined;
    if (body.todoIds !== undefined) {
      if (
        !Array.isArray(body.todoIds) ||
        body.todoIds.some((item) => typeof item !== 'string')
      ) {
        return c.json({ error: 'todoIds は文字列配列で指定してください' }, 400);
      }
      todoIds = body.todoIds;
    }

    if (!deleteAll && (!todoIds || todoIds.length === 0)) {
      return c.json(
        { error: '削除対象の todoIds または deleteAll: true を指定してください' },
        400
      );
    }

    const result = await bulkDeleteProjectTodos(dataDir, id, {
      todoIds,
      deleteAll,
    });
    if (!result) {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }
    return c.json({
      project: await hydrateProjectExternalGisLayers(dataDir, result.project),
      deletedCount: result.deletedCount,
    });
  });

  app.patch('/api/projects/:id/kanban/move', async (c) => {
    const id = c.req.param('id');
    if (!isValidProjectId(id)) {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }

    let body: {
      todoId?: unknown;
      targetColumnId?: unknown;
      targetIndex?: unknown;
      actor?: unknown;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: '不正なJSONリクエストです' }, 400);
    }

    const todoId = typeof body.todoId === 'string' ? body.todoId.trim() : '';
    if (!todoId) {
      return c.json({ error: 'todoId は必須です' }, 400);
    }
    const targetColumnId =
      typeof body.targetColumnId === 'string' ? body.targetColumnId.trim() : '';
    if (!targetColumnId) {
      return c.json({ error: 'targetColumnId は必須です' }, 400);
    }
    if (
      typeof body.targetIndex !== 'number' ||
      !Number.isInteger(body.targetIndex) ||
      body.targetIndex < 0
    ) {
      return c.json({ error: 'targetIndex は0以上の整数で指定してください' }, 400);
    }
    const parsedActor = parseUserSnapshotBody(body.actor);
    if (!parsedActor.ok) {
      return c.json({ error: parsedActor.error }, 400);
    }

    const result = moveKanbanTodo(dataDir, id, {
      todoId,
      targetColumnId,
      targetIndex: body.targetIndex,
      actor: parsedActor.value,
    });
    if (result.status === 'not_found') {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }
    if (result.status === 'todo_not_found') {
      return c.json({ error: '対象のToDoが見つかりません' }, 404);
    }
    if (result.status === 'invalid_column') {
      return c.json({ error: '指定されたカンバン列が見つかりません' }, 400);
    }
    const targetCol = result.project.kanbanColumns.find(
      (col) => col.id === targetColumnId
    );
    const syncedProject = targetCol?.isDone
      ? (await syncFeatureChecksForCompletedTodosAsync(dataDir, id, [todoId])) ??
        (await hydrateProjectExternalGisLayers(dataDir, result.project))
      : await hydrateProjectExternalGisLayers(dataDir, result.project);
    return c.json({
      project: syncedProject,
    });
  });

  app.put('/api/projects/:id/todos/:todoId/feature-checks', async (c) => {
    const id = c.req.param('id');
    const todoId = c.req.param('todoId');
    if (!isValidProjectId(id) || !todoId) {
      return c.json({ error: '対象が見つかりません' }, 404);
    }

    let body: {
      layerId?: unknown;
      featureId?: unknown;
      completed?: unknown;
      actor?: unknown;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: '不正なJSONリクエストです' }, 400);
    }

    const layerId = typeof body.layerId === 'string' ? body.layerId.trim() : '';
    const featureId = typeof body.featureId === 'string' ? body.featureId.trim() : '';
    if (!layerId || !featureId) {
      return c.json({ error: 'layerId と featureId は必須です' }, 400);
    }
    if (typeof body.completed !== 'boolean') {
      return c.json({ error: 'completed は真偽値で指定してください' }, 400);
    }
    const parsedActor = parseUserSnapshotBody(body.actor);
    if (!parsedActor.ok) {
      return c.json({ error: parsedActor.error }, 400);
    }

    const result = await setTodoFeatureCheck(dataDir, id, todoId, {
      layerId,
      featureId,
      completed: body.completed,
      actor: parsedActor.value,
    });
    if (result.status === 'not_found') {
      return c.json({ error: '対象のプロジェクト・ToDo・または地物が見つかりません' }, 404);
    }
    return c.json({ project: result.project });
  });

  app.post('/api/projects/:id/todos/:todoId/subtodos', async (c) => {
    const id = c.req.param('id');
    const todoId = c.req.param('todoId');
    if (!isValidProjectId(id) || !todoId) {
      return c.json({ error: '対象が見つかりません' }, 404);
    }
    let body: { title?: unknown; actor?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: '不正なJSONリクエストです' }, 400);
    }
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title) {
      return c.json({ error: '子ToDo項目のタイトルは必須です' }, 400);
    }
    if (title.length > 100) {
      return c.json({ error: '子ToDo項目のタイトルは100文字以内で入力してください' }, 400);
    }
    const parsedActor = parseUserSnapshotBody(body.actor);
    if (!parsedActor.ok) {
      return c.json({ error: parsedActor.error }, 400);
    }
    const result = await addTodoSubTodo(dataDir, id, todoId, {
      title,
      actor: parsedActor.value,
    });
    if (result.status === 'not_found') {
      return c.json({ error: '対象のプロジェクトまたはToDoが見つかりません' }, 404);
    }
    return c.json({ project: result.project }, 201);
  });

  app.patch('/api/projects/:id/todos/:todoId/subtodos/:subTodoId', async (c) => {
    const id = c.req.param('id');
    const todoId = c.req.param('todoId');
    const subTodoId = c.req.param('subTodoId');
    if (!isValidProjectId(id) || !todoId || !subTodoId) {
      return c.json({ error: '対象が見つかりません' }, 404);
    }
    let body: { title?: unknown; completed?: unknown; actor?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: '不正なJSONリクエストです' }, 400);
    }
    let title: string | undefined;
    if (body.title !== undefined) {
      if (typeof body.title !== 'string' || !body.title.trim()) {
        return c.json({ error: '子ToDo項目のタイトルは必須です' }, 400);
      }
      if (body.title.trim().length > 100) {
        return c.json({ error: '子ToDo項目のタイトルは100文字以内で入力してください' }, 400);
      }
      title = body.title.trim();
    }
    if (body.completed !== undefined && typeof body.completed !== 'boolean') {
      return c.json({ error: 'completed は真偽値で指定してください' }, 400);
    }
    const parsedActor = parseUserSnapshotBody(body.actor);
    if (!parsedActor.ok) {
      return c.json({ error: parsedActor.error }, 400);
    }
    const result = await updateTodoSubTodo(dataDir, id, todoId, subTodoId, {
      title,
      completed: typeof body.completed === 'boolean' ? body.completed : undefined,
      actor: parsedActor.value,
    });
    if (result.status === 'not_found') {
      return c.json({ error: '対象のプロジェクト・ToDo・または子ToDoが見つかりません' }, 404);
    }
    return c.json({ project: result.project });
  });

  app.delete('/api/projects/:id/todos/:todoId/subtodos/:subTodoId', async (c) => {
    const id = c.req.param('id');
    const todoId = c.req.param('todoId');
    const subTodoId = c.req.param('subTodoId');
    if (!isValidProjectId(id) || !todoId || !subTodoId) {
      return c.json({ error: '対象が見つかりません' }, 404);
    }
    const result = await deleteTodoSubTodo(dataDir, id, todoId, subTodoId);
    if (result.status === 'not_found') {
      return c.json({ error: '対象のプロジェクト・ToDo・または子ToDoが見つかりません' }, 404);
    }
    return c.json({ project: result.project });
  });

  app.put('/api/projects/:id/areas/:code', async (c) => {
    const id = c.req.param('id');
    const code = c.req.param('code');
    if (!isKnownAreaCode(code)) {
      return c.json({ error: 'エリアコードが不正です' }, 400);
    }
    return handleUpsertArea(c, dataDir, id, code);
  });

  app.delete('/api/projects/:id/areas/:code', (c) => {
    const id = c.req.param('id');
    const code = c.req.param('code');
    if (!isKnownAreaCode(code)) {
      return c.json({ error: 'エリアコードが不正です' }, 400);
    }
    return handleDeleteArea(c, dataDir, id, code);
  });

  app.put('/api/projects/:id/prefectures/:code', async (c) => {
    const id = c.req.param('id');
    const prefCode = parsePrefCode(c.req.param('code'));
    if (!prefCode) {
      return c.json({ error: '都道府県コードが不正です' }, 400);
    }
    return handleUpsertArea(c, dataDir, id, prefCode);
  });

  app.delete('/api/projects/:id/prefectures/:code', (c) => {
    const id = c.req.param('id');
    const prefCode = parsePrefCode(c.req.param('code'));
    if (!prefCode) {
      return c.json({ error: '都道府県コードが不正です' }, 400);
    }
    return handleDeleteArea(c, dataDir, id, prefCode);
  });

  app.delete('/api/projects/:id', (c) => {
    const id = c.req.param('id');
    const deleted = deleteProject(dataDir, id);
    if (!deleted) {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }
    return c.json({ deleted: true, id });
  });

  function parseGisLayerStyleBody(body: {
    color?: unknown;
    opacity?: unknown;
    visible?: unknown;
    showLabels?: unknown;
    labelProperty?: unknown;
    todoSyncEnabled?: unknown;
    completedColor?: unknown;
    todoMatchProperty?: unknown;
  }):
    | {
        ok: true;
        style: {
          color?: string;
          opacity?: number;
          visible?: boolean;
          showLabels?: boolean;
          labelProperty?: string;
          todoSyncEnabled?: boolean;
          completedColor?: string;
          todoMatchProperty?: string;
        };
      }
    | { ok: false; error: string } {
    if (body.color !== undefined && !isValidHexColor(body.color)) {
      return { ok: false, error: 'レイヤー配色の形式が不正です' };
    }
    if (
      body.opacity !== undefined &&
      (typeof body.opacity !== 'number' ||
        !Number.isFinite(body.opacity) ||
        body.opacity < 0.1 ||
        body.opacity > 1)
    ) {
      return { ok: false, error: '透過度は0.1〜1.0の範囲で指定してください' };
    }
    if (body.visible !== undefined && typeof body.visible !== 'boolean') {
      return { ok: false, error: '表示フラグの形式が不正です' };
    }
    if (body.showLabels !== undefined && typeof body.showLabels !== 'boolean') {
      return { ok: false, error: 'ラベル表示フラグの形式が不正です' };
    }
    if (
      body.labelProperty !== undefined &&
      (typeof body.labelProperty !== 'string' || body.labelProperty.length > 100)
    ) {
      return { ok: false, error: 'ラベル項目名の形式が不正です' };
    }
    if (body.todoSyncEnabled !== undefined && typeof body.todoSyncEnabled !== 'boolean') {
      return { ok: false, error: 'ToDo連動フラグの形式が不正です' };
    }
    if (body.completedColor !== undefined && !isValidHexColor(body.completedColor)) {
      return { ok: false, error: '完了色の形式が不正です' };
    }
    if (
      body.todoMatchProperty !== undefined &&
      (typeof body.todoMatchProperty !== 'string' || body.todoMatchProperty.length > 100)
    ) {
      return { ok: false, error: 'ToDo照合項目名の形式が不正です' };
    }

    return {
      ok: true,
      style: {
        color: typeof body.color === 'string' ? body.color : undefined,
        opacity: typeof body.opacity === 'number' ? body.opacity : undefined,
        visible: typeof body.visible === 'boolean' ? body.visible : undefined,
        showLabels: typeof body.showLabels === 'boolean' ? body.showLabels : undefined,
        labelProperty:
          typeof body.labelProperty === 'string' ? body.labelProperty : undefined,
        todoSyncEnabled:
          typeof body.todoSyncEnabled === 'boolean' ? body.todoSyncEnabled : undefined,
        completedColor:
          typeof body.completedColor === 'string' ? body.completedColor : undefined,
        todoMatchProperty:
          typeof body.todoMatchProperty === 'string'
            ? body.todoMatchProperty
            : undefined,
      },
    };
  }

  app.post('/api/projects/:id/gis-layers', async (c) => {
    const id = c.req.param('id');
    if (!isValidProjectId(id)) {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }

    let body: {
      name?: unknown;
      color?: unknown;
      opacity?: unknown;
      visible?: unknown;
      showLabels?: unknown;
      labelProperty?: unknown;
      todoSyncEnabled?: unknown;
      completedColor?: unknown;
      todoMatchProperty?: unknown;
      storageType?: unknown;
      features?: unknown;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: '不正なJSONリクエストです' }, 400);
    }

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 100) {
      return c.json({ error: 'レイヤー名は1〜100文字で入力してください' }, 400);
    }

    let storageType: GisStorageType | undefined;
    if (body.storageType !== undefined) {
      if (body.storageType !== 'sqlite' && body.storageType !== 'flatgeobuf') {
        return c.json({ error: 'ストレージ種別の指定が不正です' }, 400);
      }
      storageType = body.storageType;
    }

    const parsedStyle = parseGisLayerStyleBody(body);
    if (!parsedStyle.ok) {
      return c.json({ error: parsedStyle.error }, 400);
    }

    if (!Array.isArray(body.features) || body.features.length === 0) {
      return c.json({ error: '有効なGeoJSON地物（features）が1件以上必要です' }, 400);
    }

    const features: GisFeature[] = [];
    for (let i = 0; i < body.features.length; i++) {
      const item = body.features[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return c.json({ error: 'GeoJSON地物の形式が不正です' }, 400);
      }
      const fObj = item as { id?: unknown; geometry?: unknown; properties?: unknown };
      const normalizedGeom = normalizeGeometry(fObj.geometry);
      if (!normalizedGeom) {
        return c.json({ error: 'サポートされていないまたは不正なジオメトリが含まれています' }, 400);
      }
      const props =
        fObj.properties && typeof fObj.properties === 'object' && !Array.isArray(fObj.properties)
          ? (fObj.properties as Record<string, unknown>)
          : {};
      const featId =
        typeof fObj.id === 'string' && fObj.id.trim() ? fObj.id.trim() : `feat-${i + 1}`;
      features.push({
        id: featId,
        geometry: normalizedGeom,
        properties: props,
      });
    }

    const result = await createGisLayer(dataDir, id, {
      name,
      ...parsedStyle.style,
      storageType,
      features,
    });
    if (result.status === 'not_found') {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }
    return c.json({ project: result.project }, 201);
  });

  app.patch('/api/projects/:id/gis-layers/:layerId', async (c) => {
    const id = c.req.param('id');
    const layerId = c.req.param('layerId');
    if (!isValidProjectId(id) || !isValidProjectId(layerId)) {
      return c.json({ error: 'レイヤーが見つかりません' }, 404);
    }

    let body: {
      name?: unknown;
      color?: unknown;
      opacity?: unknown;
      visible?: unknown;
      showLabels?: unknown;
      labelProperty?: unknown;
      todoSyncEnabled?: unknown;
      completedColor?: unknown;
      todoMatchProperty?: unknown;
      storageType?: unknown;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: '不正なJSONリクエストです' }, 400);
    }

    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 100) {
        return c.json({ error: 'レイヤー名は1〜100文字で入力してください' }, 400);
      }
    }

    let storageType: GisStorageType | undefined;
    if (body.storageType !== undefined) {
      if (body.storageType !== 'sqlite' && body.storageType !== 'flatgeobuf') {
        return c.json({ error: 'ストレージ種別の指定が不正です' }, 400);
      }
      storageType = body.storageType;
    }

    const parsedStyle = parseGisLayerStyleBody(body);
    if (!parsedStyle.ok) {
      return c.json({ error: parsedStyle.error }, 400);
    }

    const result = await updateGisLayer(dataDir, id, layerId, {
      name: typeof body.name === 'string' ? body.name : undefined,
      ...parsedStyle.style,
      storageType,
    });
    if (result.status === 'not_found') {
      return c.json({ error: 'レイヤーまたはプロジェクトが見つかりません' }, 404);
    }
    return c.json({ project: result.project });
  });

  app.delete('/api/projects/:id/gis-layers/:layerId', async (c) => {
    const id = c.req.param('id');
    const layerId = c.req.param('layerId');
    const result = await deleteGisLayer(dataDir, id, layerId);
    if (result.status === 'not_found') {
      return c.json({ error: 'レイヤーまたはプロジェクトが見つかりません' }, 404);
    }
    return c.json({ project: result.project });
  });

  app.get('/api/projects/:id/gis-layers/:layerId/features', async (c) => {
    const id = c.req.param('id');
    const layerId = c.req.param('layerId');
    if (!isValidProjectId(id) || !isValidProjectId(layerId)) {
      return c.json({ error: 'レイヤーが見つかりません' }, 404);
    }

    let bbox: GisBBox | undefined;
    const rawBBox = c.req.query('bbox');
    if (rawBBox !== undefined && rawBBox !== '') {
      const parts = rawBBox.split(',').map((s) => Number(s.trim()));
      if (
        parts.length !== 4 ||
        parts.some((n) => !Number.isFinite(n)) ||
        parts[0] > parts[2] ||
        parts[1] > parts[3]
      ) {
        return c.json(
          { error: 'bbox は minLng,minLat,maxLng,maxLat の4数値で指定してください' },
          400
        );
      }
      bbox = [parts[0], parts[1], parts[2], parts[3]];
    }

    const validGeomTypes = new Set<GisGeometryType>([
      'Point',
      'MultiPoint',
      'LineString',
      'MultiLineString',
      'Polygon',
      'MultiPolygon',
    ]);
    const rawGeomType = c.req.query('geometryType');
    let geometryType: GisGeometryType | undefined;
    if (rawGeomType !== undefined && rawGeomType !== '') {
      if (!validGeomTypes.has(rawGeomType as GisGeometryType)) {
        return c.json({ error: 'geometryType の指定が不正です' }, 400);
      }
      geometryType = rawGeomType as GisGeometryType;
    }

    const rawLimit = c.req.query('limit');
    let limit: number | undefined;
    if (rawLimit !== undefined && rawLimit !== '') {
      const parsed = Number(rawLimit);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10000) {
        return c.json({ error: 'limit は1〜10000の整数で指定してください' }, 400);
      }
      limit = parsed;
    }

    const rawOffset = c.req.query('offset');
    let offset: number | undefined;
    if (rawOffset !== undefined && rawOffset !== '') {
      const parsed = Number(rawOffset);
      if (!Number.isInteger(parsed) || parsed < 0) {
        return c.json({ error: 'offset は0以上の整数で指定してください' }, 400);
      }
      offset = parsed;
    }

    const propertyKey = c.req.query('propertyKey');
    const propertyValue = c.req.query('propertyValue');
    const q = c.req.query('q');

    const outcome = await queryGisLayerFeatures(dataDir, id, layerId, {
      bbox,
      geometryType,
      propertyKey: propertyKey !== undefined && propertyKey !== '' ? propertyKey : undefined,
      propertyValue: propertyValue !== undefined ? propertyValue : undefined,
      q: q !== undefined && q !== '' ? q : undefined,
      limit,
      offset,
    });
    if (outcome.status === 'not_found') {
      return c.json({ error: 'レイヤーまたはプロジェクトが見つかりません' }, 404);
    }
    return c.json(outcome.result);
  });

  app.get('/api/projects/:id/gis-layers/:layerId/export.fgb', async (c) => {
    const id = c.req.param('id');
    const layerId = c.req.param('layerId');
    const outcome = await exportGisLayerFlatGeobuf(dataDir, id, layerId);
    if (outcome.status === 'not_found') {
      return c.json({ error: 'レイヤーまたはプロジェクトが見つかりません' }, 404);
    }
    return new Response(Buffer.from(outcome.bytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${layerId}.fgb"`,
      },
    });
  });

  app.put('/api/projects/:id/gis-layers/:layerId/features', async (c) => {
    const id = c.req.param('id');
    const layerId = c.req.param('layerId');
    if (!isValidProjectId(id) || !isValidProjectId(layerId)) {
      return c.json({ error: 'レイヤーが見つかりません' }, 404);
    }

    let body: { id?: unknown; geometry?: unknown; properties?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: '不正なJSONリクエストです' }, 400);
    }

    const normalizedGeom = normalizeGeometry(body.geometry);
    if (!normalizedGeom) {
      return c.json({ error: 'サポートされていないまたは不正なジオメトリです' }, 400);
    }

    const featId =
      typeof body.id === 'string' && body.id.trim()
        ? body.id.trim().slice(0, 128)
        : `feat-${Date.now()}`;
    const props =
      body.properties && typeof body.properties === 'object' && !Array.isArray(body.properties)
        ? (body.properties as Record<string, unknown>)
        : {};

    const result = await upsertGisLayerFeature(dataDir, id, layerId, {
      id: featId,
      geometry: normalizedGeom,
      properties: props,
    });
    if (result.status === 'not_found') {
      return c.json({ error: 'レイヤーまたはプロジェクトが見つかりません' }, 404);
    }
    return c.json({ project: result.project });
  });

  app.delete('/api/projects/:id/gis-layers/:layerId/features/:featureId', async (c) => {
    const id = c.req.param('id');
    const layerId = c.req.param('layerId');
    const featureId = c.req.param('featureId');
    const result = await deleteGisLayerFeature(dataDir, id, layerId, featureId);
    if (result.status === 'not_found') {
      return c.json({ error: '地物またはレイヤーが見つかりません' }, 404);
    }
    return c.json({ project: result.project });
  });

  // --- Agent REST API (/api/agent/*) ---
  app.get('/api/agent/projects', (c) => {
    return c.json({ projects: listProjects(dataDir) });
  });

  app.get('/api/agent/projects/:id', async (c) => {
    const id = c.req.param('id');
    if (!isValidProjectId(id)) {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }
    const project = await getProjectAsync(dataDir, id);
    if (!project) {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }
    return c.json({ project });
  });

  app.post('/api/agent/projects', async (c) => {
    let body: AgentCreateProjectInput;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: '不正なJSONリクエストです' }, 400);
    }
    const result = agentCreateProject(dataDir, body);
    if (!result.ok) {
      return c.json({ error: result.error }, result.status);
    }
    return c.json(result.data, 201);
  });

  app.post('/api/agent/projects/:id/todos', async (c) => {
    const id = c.req.param('id');
    if (!isValidProjectId(id)) {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }
    let body: AgentPrepareAreaTodosInput;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: '不正なJSONリクエストです' }, 400);
    }
    const result = agentPrepareAreaTodos(dataDir, id, body);
    if (!result.ok) {
      return c.json({ error: result.error }, result.status);
    }
    return c.json(result.data);
  });

  app.post('/api/agent/projects/:id/todos/complete', async (c) => {
    const id = c.req.param('id');
    if (!isValidProjectId(id)) {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }
    let body: AgentCompleteTodosInput;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: '不正なJSONリクエストです' }, 400);
    }
    const result = agentCompleteTodos(dataDir, id, body);
    if (!result.ok) {
      return c.json({ error: result.error }, result.status);
    }
    return c.json(result.data);
  });

  app.get('/api/agent/projects/:id/todos/remaining', (c) => {
    const id = c.req.param('id');
    if (!isValidProjectId(id)) {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }
    const area = c.req.query('area');
    const targetOnly = c.req.query('targetOnly') === 'true';
    const overdueOnly = c.req.query('overdueOnly') === 'true';
    const result = agentGetRemainingTodos(dataDir, id, {
      area,
      targetOnly,
      overdueOnly,
    });
    if (!result.ok) {
      return c.json({ error: result.error }, result.status);
    }
    return c.json(result.data);
  });

  app.put('/api/agent/projects/:id/kanban/columns', async (c) => {
    const id = c.req.param('id');
    if (!isValidProjectId(id)) {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }
    let body: { columns?: KanbanColumnInput[] };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: '不正なJSONリクエストです' }, 400);
    }
    const result = agentUpdateKanbanColumns(dataDir, id, body.columns ?? []);
    if (!result.ok) {
      return c.json({ error: result.error }, result.status);
    }
    return c.json(result.data);
  });

  app.post('/api/agent/projects/:id/kanban/move', async (c) => {
    const id = c.req.param('id');
    if (!isValidProjectId(id)) {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }
    let body: AgentMoveKanbanTodoInput;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: '不正なJSONリクエストです' }, 400);
    }
    const result = agentMoveKanbanTodo(dataDir, id, body);
    if (!result.ok) {
      return c.json({ error: result.error }, result.status);
    }
    return c.json(result.data);
  });

  app.get('/api/agent/geocode', async (c) => {
    const address = c.req.query('address') ?? '';
    try {
      const result = await geocodeJapaneseAddress(address);
      return c.json(result);
    } catch (err) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : '住所から位置情報を取得できませんでした',
        },
        400
      );
    }
  });

  app.post('/api/agent/projects/:id/todos/location', async (c) => {
    const id = c.req.param('id');
    if (!isValidProjectId(id)) {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }
    let body: AgentSetTodoLocationInput;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: '不正なJSONリクエストです' }, 400);
    }
    const result = await agentSetTodoLocation(dataDir, id, body);
    if (!result.ok) {
      return c.json({ error: result.error }, result.status);
    }
    return c.json(result.data);
  });

  const distDir = path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(distDir)) {
    app.use('/*', serveStatic({ root: './dist' }));
    app.get('*', (c) => {
      if (c.req.path.startsWith('/api')) {
        return c.json({ error: 'Not Found' }, 404);
      }
      const indexHtml = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
      return c.html(indexHtml);
    });
  }

  return app;
}
