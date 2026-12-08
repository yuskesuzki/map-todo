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
import type {
  AreaSettingInput,
  AreaTodoSettingInput,
  MapType,
  UpsertAreaTodoInput,
  UserSnapshot,
} from '../src/shared/types.ts';
import { WORLD_COUNTRY_BY_CODE } from '../src/shared/worldCountries.ts';
import {
  createProject,
  deleteAreaRecord,
  deleteProject,
  getDefaultDataDir,
  getProject,
  isValidProjectId,
  listProjects,
  updateProject,
  upsertAreaRecord,
} from './db.ts';
import {
  createUser,
  deleteUser,
  listUsers,
  updateUser,
} from './usersDb.ts';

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
      completedBy?: unknown;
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
    const parsedCompletedBy = parseUserSnapshotBody(obj.completedBy);
    if (!parsedCompletedBy.ok) {
      return { ok: false, error: parsedCompletedBy.error };
    }
    todos.push({
      id: typeof obj.id === 'string' ? obj.id : undefined,
      title,
      completed: obj.completed,
      memo: typeof obj.memo === 'string' ? obj.memo : '',
      completedBy: parsedCompletedBy.value,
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
        const todoObj = item as { id?: unknown; title?: unknown; memo?: unknown };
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
        todos.push({
          id: typeof todoObj.id === 'string' ? todoObj.id : undefined,
          title,
          memo: typeof todoObj.memo === 'string' ? todoObj.memo : undefined,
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
  return c.json({ project: result.project });
}

function handleDeleteArea(c: Context, dataDir: string, id: string, areaCode: string) {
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
  return c.json({ project: result.project });
}

export function createApp(dataDir: string = getDefaultDataDir()): Hono {
  const app = new Hono();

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

    let mapType: MapType = 'japan';
    if (body.mapType !== undefined) {
      if (body.mapType !== 'japan' && body.mapType !== 'world') {
        return c.json({ error: '地図の種類が不正です' }, 400);
      }
      mapType = body.mapType;
    }

    const totalCount = getTotalCountForMapType(mapType);
    let targetCount = totalCount;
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

    const project = createProject(dataDir, {
      name,
      description,
      color,
      mapType,
      targetCount,
      targetAreaCodes: parsedTargetAreaCodes.targetAreaCodes,
      areaSettings: parsedAreaSettings.areaSettings,
    });
    return c.json({ project }, 201);
  });

  app.get('/api/projects/:id', (c) => {
    const id = c.req.param('id');
    if (!isValidProjectId(id)) {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }

    const project = getProject(dataDir, id);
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

    const updated = updateProject(dataDir, id, {
      name,
      description,
      color,
      targetCount,
      targetAreaCodes: parsedTargetAreaCodes.targetAreaCodes,
      areaSettings: parsedAreaSettings.areaSettings,
    });
    if (!updated) {
      return c.json({ error: 'プロジェクトが見つかりません' }, 404);
    }
    return c.json({ project: updated });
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
