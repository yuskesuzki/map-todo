import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getAreaByCode, getTotalCountForMapType } from '../src/shared/areas.ts';
import { DEFAULT_PROJECT_COLOR, isValidHexColor } from '../src/shared/colors.ts';
import type {
  AreaRecord,
  AreaSettingInput,
  CreateProjectInput,
  MapType,
  ProjectDetail,
  ProjectSummary,
  TodoItem,
  UpdateProjectInput,
  UpsertAreaRecordInput,
  UserSnapshot,
} from '../src/shared/types.ts';
import { DEFAULT_USER_COLOR, DEFAULT_USER_ICON } from '../src/shared/users.ts';

const PROJECT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

interface ProjectMetaRow {
  id: string;
  name: string;
  description: string;
  color: string;
  map_type: string;
  target_count: number;
  created_at: string;
  updated_at: string;
}

interface AreaRecordRow {
  area_code: string;
  area_name: string;
  manual_completed: number;
  color: string | null;
  updated_at: string;
  memo: string;
  updated_by_id: string | null;
  updated_by_name: string | null;
  updated_by_icon: string | null;
  updated_by_color: string | null;
}

interface AreaTodoRow {
  id: string;
  area_code: string;
  title: string;
  completed: number;
  memo: string;
  sort_order: number;
  completed_by_id: string | null;
  completed_by_name: string | null;
  completed_by_icon: string | null;
  completed_by_color: string | null;
}

export type AreaMutationResult =
  | { status: 'ok'; project: ProjectDetail }
  | { status: 'not_found' }
  | { status: 'invalid_area' };

export function getDefaultDataDir(): string {
  return process.env.DATA_DIR
    ? path.resolve(process.env.DATA_DIR)
    : path.resolve(process.cwd(), 'data/projects');
}

export function isValidProjectId(projectId: string): boolean {
  return PROJECT_ID_PATTERN.test(projectId);
}

export function getProjectDbPath(dataDir: string, projectId: string): string {
  if (!isValidProjectId(projectId)) {
    throw new Error('Invalid project ID');
  }
  return path.join(dataDir, `${projectId}.sqlite`);
}

function ensureDataDir(dataDir: string): void {
  fs.mkdirSync(dataDir, { recursive: true });
}

function tableExists(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName) as { found: number } | undefined;
  return Boolean(row?.found);
}

function ensureSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = DELETE;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS project_meta (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '#10b981',
      map_type TEXT NOT NULL DEFAULT 'japan',
      target_count INTEGER NOT NULL DEFAULT 47,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS area_records (
      area_code TEXT PRIMARY KEY,
      area_name TEXT NOT NULL,
      manual_completed INTEGER NOT NULL DEFAULT 1,
      color TEXT DEFAULT NULL,
      updated_at TEXT NOT NULL,
      memo TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS area_todos (
      id TEXT PRIMARY KEY,
      area_code TEXT NOT NULL,
      title TEXT NOT NULL,
      completed INTEGER NOT NULL DEFAULT 0,
      memo TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (area_code) REFERENCES area_records(area_code) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_area_todos_area_code ON area_todos(area_code, sort_order);
  `);

  const metaCols = db.prepare('PRAGMA table_info(project_meta)').all() as Array<{
    name: string;
  }>;
  const colNames = new Set(metaCols.map((c) => c.name));
  if (!colNames.has('map_type')) {
    db.exec("ALTER TABLE project_meta ADD COLUMN map_type TEXT NOT NULL DEFAULT 'japan';");
  }
  if (!colNames.has('target_count')) {
    db.exec('ALTER TABLE project_meta ADD COLUMN target_count INTEGER NOT NULL DEFAULT 47;');
  }

  const todoCols = db.prepare('PRAGMA table_info(area_todos)').all() as Array<{
    name: string;
  }>;
  const todoColNames = new Set(todoCols.map((c) => c.name));
  if (!todoColNames.has('memo')) {
    db.exec("ALTER TABLE area_todos ADD COLUMN memo TEXT NOT NULL DEFAULT '';");
  }
  if (!todoColNames.has('completed_by_id')) {
    db.exec('ALTER TABLE area_todos ADD COLUMN completed_by_id TEXT DEFAULT NULL;');
  }
  if (!todoColNames.has('completed_by_name')) {
    db.exec('ALTER TABLE area_todos ADD COLUMN completed_by_name TEXT DEFAULT NULL;');
  }
  if (!todoColNames.has('completed_by_icon')) {
    db.exec('ALTER TABLE area_todos ADD COLUMN completed_by_icon TEXT DEFAULT NULL;');
  }
  if (!todoColNames.has('completed_by_color')) {
    db.exec('ALTER TABLE area_todos ADD COLUMN completed_by_color TEXT DEFAULT NULL;');
  }

  const recordCols = db.prepare('PRAGMA table_info(area_records)').all() as Array<{
    name: string;
  }>;
  const recordColNames = new Set(recordCols.map((c) => c.name));
  if (!recordColNames.has('updated_by_id')) {
    db.exec('ALTER TABLE area_records ADD COLUMN updated_by_id TEXT DEFAULT NULL;');
  }
  if (!recordColNames.has('updated_by_name')) {
    db.exec('ALTER TABLE area_records ADD COLUMN updated_by_name TEXT DEFAULT NULL;');
  }
  if (!recordColNames.has('updated_by_icon')) {
    db.exec('ALTER TABLE area_records ADD COLUMN updated_by_icon TEXT DEFAULT NULL;');
  }
  if (!recordColNames.has('updated_by_color')) {
    db.exec('ALTER TABLE area_records ADD COLUMN updated_by_color TEXT DEFAULT NULL;');
  }

  if (tableExists(db, 'prefecture_records')) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`
        INSERT OR IGNORE INTO area_records (area_code, area_name, manual_completed, color, updated_at, memo)
        SELECT CAST(pref_code AS TEXT), pref_name, 1, NULL, updated_at, memo
        FROM prefecture_records;
        DROP TABLE prefecture_records;
      `);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

function withProjectDb<T>(
  dataDir: string,
  projectId: string,
  fn: (db: DatabaseSync) => T,
  options: { requireExistingMeta?: boolean } = {}
): T {
  const dbPath = getProjectDbPath(dataDir, projectId);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    if (options.requireExistingMeta && !tableExists(db, 'project_meta')) {
      return null as T;
    }
    ensureSchema(db);
    return fn(db);
  } finally {
    db.close();
  }
}

function normalizeMapType(raw: string | undefined): MapType {
  return raw === 'world' ? 'world' : 'japan';
}

function readProjectSummaryFromDb(db: DatabaseSync): ProjectSummary | null {
  const meta = db
    .prepare(
      'SELECT id, name, description, color, map_type, target_count, created_at, updated_at FROM project_meta LIMIT 1'
    )
    .get() as ProjectMetaRow | undefined;

  if (!meta) {
    return null;
  }

  const mapType = normalizeMapType(meta.map_type);
  const totalCount = getTotalCountForMapType(mapType);
  const targetCount = Math.min(totalCount, Math.max(1, Number(meta.target_count || totalCount)));

  const countRow = db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM area_records ar
       WHERE (
         EXISTS (SELECT 1 FROM area_todos at WHERE at.area_code = ar.area_code)
         AND NOT EXISTS (SELECT 1 FROM area_todos at WHERE at.area_code = ar.area_code AND at.completed = 0)
       ) OR (
         NOT EXISTS (SELECT 1 FROM area_todos at WHERE at.area_code = ar.area_code)
         AND ar.manual_completed = 1
       )`
    )
    .get() as { count: number };

  const completedCount = Number(countRow?.count ?? 0);

  return {
    id: meta.id,
    name: meta.name,
    description: meta.description,
    color: meta.color,
    mapType,
    totalCount,
    targetCount,
    completedCount,
    uncheckedCount: Math.max(0, totalCount - completedCount),
    isTargetAchieved: completedCount >= targetCount,
    createdAt: meta.created_at,
    updatedAt: meta.updated_at,
  };
}

function buildUserSnapshot(
  id: string | null | undefined,
  name: string | null | undefined,
  icon: string | null | undefined,
  color: string | null | undefined
): UserSnapshot | null {
  const trimmedName = typeof name === 'string' ? name.trim() : '';
  if (!trimmedName) {
    return null;
  }
  return {
    id: id ?? null,
    name: trimmedName,
    icon: icon && icon.trim() ? icon.trim() : DEFAULT_USER_ICON,
    color: color && isValidHexColor(color) ? color : DEFAULT_USER_COLOR,
  };
}

function readProjectDetailFromDb(db: DatabaseSync): ProjectDetail | null {
  const summary = readProjectSummaryFromDb(db);
  if (!summary) {
    return null;
  }

  const recordRows = db
    .prepare(
      `SELECT area_code, area_name, manual_completed, color, updated_at, memo,
              updated_by_id, updated_by_name, updated_by_icon, updated_by_color
       FROM area_records ORDER BY area_code ASC`
    )
    .all() as unknown as AreaRecordRow[];

  const todoRows = db
    .prepare(
      `SELECT id, area_code, title, completed, memo, sort_order,
              completed_by_id, completed_by_name, completed_by_icon, completed_by_color
       FROM area_todos ORDER BY area_code ASC, sort_order ASC`
    )
    .all() as unknown as AreaTodoRow[];

  const todosByArea = new Map<string, TodoItem[]>();
  for (const todo of todoRows) {
    let list = todosByArea.get(todo.area_code);
    if (!list) {
      list = [];
      todosByArea.set(todo.area_code, list);
    }
    list.push({
      id: todo.id,
      title: todo.title,
      completed: Boolean(todo.completed),
      memo: todo.memo ?? '',
      completedBy: buildUserSnapshot(
        todo.completed_by_id,
        todo.completed_by_name,
        todo.completed_by_icon,
        todo.completed_by_color
      ),
    });
  }

  const records: Record<string, AreaRecord> = {};
  for (const row of recordRows) {
    const todos = todosByArea.get(row.area_code) ?? [];
    const manualCompleted = Boolean(row.manual_completed);
    const isCompleted =
      todos.length > 0 ? todos.every((todo) => todo.completed) : manualCompleted;

    records[row.area_code] = {
      areaCode: row.area_code,
      areaName: row.area_name,
      isCompleted,
      manualCompleted,
      color: row.color ?? null,
      updatedAt: row.updated_at,
      memo: row.memo,
      updatedBy: buildUserSnapshot(
        row.updated_by_id,
        row.updated_by_name,
        row.updated_by_icon,
        row.updated_by_color
      ),
      todos,
    };
  }

  return {
    ...summary,
    records,
  };
}

function applyAreaSettings(
  db: DatabaseSync,
  mapType: MapType,
  areaSettings: Record<string, AreaSettingInput>
): void {
  const selectRecord = db.prepare(
    `SELECT area_code, area_name, manual_completed, color, updated_at, memo,
            updated_by_id, updated_by_name, updated_by_icon, updated_by_color
     FROM area_records WHERE area_code = ?`
  );
  const selectTodos = db.prepare(
    `SELECT id, area_code, title, completed, memo, sort_order,
            completed_by_id, completed_by_name, completed_by_icon, completed_by_color
     FROM area_todos WHERE area_code = ? ORDER BY sort_order ASC`
  );
  const selectOtherTodoIds = db.prepare(
    'SELECT id FROM area_todos WHERE area_code != ?'
  );
  const upsertRecord = db.prepare(
    `INSERT INTO area_records (area_code, area_name, manual_completed, color, updated_at, memo)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(area_code) DO UPDATE SET
       area_name = excluded.area_name,
       manual_completed = excluded.manual_completed,
       color = excluded.color,
       updated_at = excluded.updated_at,
       memo = excluded.memo`
  );
  const deleteAreaRecordStmt = db.prepare('DELETE FROM area_records WHERE area_code = ?');
  const deleteAreaTodosStmt = db.prepare('DELETE FROM area_todos WHERE area_code = ?');
  const insertTodoStmt = db.prepare(
    `INSERT INTO area_todos (
       id, area_code, title, completed, memo, sort_order,
       completed_by_id, completed_by_name, completed_by_icon, completed_by_color
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  for (const [areaCode, setting] of Object.entries(areaSettings)) {
    const area = getAreaByCode(mapType, areaCode);
    if (!area || !setting) {
      continue;
    }

    const existingRow = selectRecord.get(area.code) as AreaRecordRow | undefined;
    const existingTodos = selectTodos.all(area.code) as unknown as AreaTodoRow[];

    const nextColor =
      setting.color !== undefined
        ? isValidHexColor(setting.color)
          ? setting.color
          : null
        : existingRow?.color ?? null;

    let nextTodos: Array<{
      id: string;
      title: string;
      completed: number;
      memo: string;
      completedById: string | null;
      completedByName: string | null;
      completedByIcon: string | null;
      completedByColor: string | null;
    }>;
    if (setting.todos !== undefined) {
      const otherIds = new Set(
        (selectOtherTodoIds.all(area.code) as Array<{ id: string }>).map((row) => row.id)
      );
      const existingById = new Map(existingTodos.map((t) => [t.id, t]));
      const usedExistingIds = new Set<string>();
      const assignedIds = new Set<string>();

      nextTodos = setting.todos.map((item) => {
        const trimmedTitle = item.title.trim();
        let matched: AreaTodoRow | undefined;
        if (item.id && existingById.has(item.id) && !usedExistingIds.has(item.id)) {
          matched = existingById.get(item.id);
        } else {
          matched = existingTodos.find(
            (t) => !usedExistingIds.has(t.id) && t.title.trim() === trimmedTitle
          );
        }
        if (matched) {
          usedExistingIds.add(matched.id);
        }

        let todoId = matched?.id ?? (item.id && item.id.trim() ? item.id.trim() : '');
        if (!todoId || otherIds.has(todoId) || assignedIds.has(todoId)) {
          todoId = crypto.randomUUID();
        }
        assignedIds.add(todoId);

        const completed = matched ? matched.completed : 0;
        const memo =
          item.memo !== undefined ? item.memo : matched ? matched.memo ?? '' : '';

        return {
          id: todoId,
          title: trimmedTitle,
          completed,
          memo,
          completedById: matched ? matched.completed_by_id ?? null : null,
          completedByName: matched ? matched.completed_by_name ?? null : null,
          completedByIcon: matched ? matched.completed_by_icon ?? null : null,
          completedByColor: matched ? matched.completed_by_color ?? null : null,
        };
      });
    } else {
      nextTodos = existingTodos.map((t) => ({
        id: t.id,
        title: t.title,
        completed: t.completed,
        memo: t.memo ?? '',
        completedById: t.completed_by_id ?? null,
        completedByName: t.completed_by_name ?? null,
        completedByIcon: t.completed_by_icon ?? null,
        completedByColor: t.completed_by_color ?? null,
      }));
    }

    let nextManualCompleted = 0;
    if (existingRow) {
      if (existingTodos.length > 0 && nextTodos.length === 0) {
        nextManualCompleted = existingTodos.every((t) => t.completed === 1) ? 1 : 0;
      } else {
        nextManualCompleted = existingRow.manual_completed;
      }
    }

    const nextUpdatedAt = existingRow?.updated_at ?? '';
    const nextMemo = existingRow?.memo ?? '';

    if (
      nextColor === null &&
      nextTodos.length === 0 &&
      nextManualCompleted === 0 &&
      nextUpdatedAt === '' &&
      nextMemo.trim() === ''
    ) {
      deleteAreaRecordStmt.run(area.code);
      continue;
    }

    upsertRecord.run(
      area.code,
      area.name,
      nextManualCompleted,
      nextColor,
      nextUpdatedAt,
      nextMemo
    );

    if (setting.todos !== undefined) {
      deleteAreaTodosStmt.run(area.code);
      nextTodos.forEach((todo, index) => {
        insertTodoStmt.run(
          todo.id,
          area.code,
          todo.title,
          todo.completed,
          todo.memo,
          index,
          todo.completedById,
          todo.completedByName,
          todo.completedByIcon,
          todo.completedByColor
        );
      });
    }
  }
}

export function createProject(dataDir: string, input: CreateProjectInput): ProjectDetail {
  ensureDataDir(dataDir);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const name = input.name.trim();
  const description = (input.description ?? '').trim();
  const color = isValidHexColor(input.color) ? input.color : DEFAULT_PROJECT_COLOR;
  const mapType: MapType = input.mapType === 'world' ? 'world' : 'japan';
  const totalCount = getTotalCountForMapType(mapType);
  const targetCount =
    typeof input.targetCount === 'number' && Number.isInteger(input.targetCount)
      ? Math.min(totalCount, Math.max(1, input.targetCount))
      : totalCount;

  return withProjectDb(dataDir, id, (db) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        `INSERT INTO project_meta (id, name, description, color, map_type, target_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, name, description, color, mapType, targetCount, now, now);

      if (input.areaSettings) {
        applyAreaSettings(db, mapType, input.areaSettings);
      }

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    return readProjectDetailFromDb(db)!;
  });
}

export function updateProject(
  dataDir: string,
  projectId: string,
  input: UpdateProjectInput
): ProjectDetail | null {
  if (!isValidProjectId(projectId)) {
    return null;
  }
  const dbPath = getProjectDbPath(dataDir, projectId);
  if (!fs.existsSync(dbPath)) {
    return null;
  }

  return withProjectDb(
    dataDir,
    projectId,
    (db) => {
      const current = readProjectSummaryFromDb(db);
      if (!current) {
        return null;
      }

      const nextName = input.name !== undefined ? input.name.trim() : current.name;
      const nextDescription =
        input.description !== undefined ? input.description.trim() : current.description;
      const nextColor =
        input.color !== undefined && isValidHexColor(input.color)
          ? input.color
          : current.color;
      const nextTargetCount =
        input.targetCount !== undefined
          ? Math.min(current.totalCount, Math.max(1, Math.trunc(input.targetCount)))
          : current.targetCount;
      const now = new Date().toISOString();

      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(
          `UPDATE project_meta
           SET name = ?, description = ?, color = ?, target_count = ?, updated_at = ?
           WHERE id = ?`
        ).run(nextName, nextDescription, nextColor, nextTargetCount, now, current.id);

        if (input.areaSettings !== undefined) {
          applyAreaSettings(db, current.mapType, input.areaSettings);
        }

        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      return readProjectDetailFromDb(db);
    },
    { requireExistingMeta: true }
  );
}

export function listProjects(dataDir: string): ProjectSummary[] {
  ensureDataDir(dataDir);
  const files = fs.readdirSync(dataDir);
  const projects: ProjectSummary[] = [];

  for (const file of files) {
    if (!file.endsWith('.sqlite')) {
      continue;
    }
    const projectId = file.slice(0, -'.sqlite'.length);
    if (!isValidProjectId(projectId)) {
      continue;
    }

    try {
      const summary = withProjectDb(
        dataDir,
        projectId,
        (db) => readProjectSummaryFromDb(db),
        { requireExistingMeta: true }
      );
      if (summary) {
        projects.push(summary);
      }
    } catch {
      // Skip unreadable or non-project sqlite files
    }
  }

  projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return projects;
}

export function getProject(dataDir: string, projectId: string): ProjectDetail | null {
  if (!isValidProjectId(projectId)) {
    return null;
  }
  const dbPath = getProjectDbPath(dataDir, projectId);
  if (!fs.existsSync(dbPath)) {
    return null;
  }

  return withProjectDb(
    dataDir,
    projectId,
    (db) => readProjectDetailFromDb(db),
    { requireExistingMeta: true }
  );
}

export function upsertAreaRecord(
  dataDir: string,
  projectId: string,
  areaCode: string,
  input: UpsertAreaRecordInput
): AreaMutationResult {
  if (!isValidProjectId(projectId)) {
    return { status: 'not_found' };
  }
  const dbPath = getProjectDbPath(dataDir, projectId);
  if (!fs.existsSync(dbPath)) {
    return { status: 'not_found' };
  }

  return withProjectDb(
    dataDir,
    projectId,
    (db) => {
      const meta = db
        .prepare('SELECT id, map_type FROM project_meta LIMIT 1')
        .get() as { id: string; map_type: string } | undefined;

      if (!meta) {
        return { status: 'not_found' };
      }

      const mapType = normalizeMapType(meta.map_type);
      const area = getAreaByCode(mapType, areaCode);
      if (!area) {
        return { status: 'invalid_area' };
      }

      const now = new Date().toISOString();
      const updatedAt = input.updatedAt.trim();
      const memo = input.memo ?? '';
      const existingRow = db
        .prepare(
          'SELECT color, updated_by_id, updated_by_name, updated_by_icon, updated_by_color FROM area_records WHERE area_code = ?'
        )
        .get(area.code) as
        | {
            color: string | null;
            updated_by_id: string | null;
            updated_by_name: string | null;
            updated_by_icon: string | null;
            updated_by_color: string | null;
          }
        | undefined;
      const color =
        input.color === undefined
          ? existingRow?.color ?? null
          : isValidHexColor(input.color)
          ? input.color
          : null;

      let updatedBy: UserSnapshot | null;
      if (input.updatedBy === undefined) {
        updatedBy = buildUserSnapshot(
          existingRow?.updated_by_id,
          existingRow?.updated_by_name,
          existingRow?.updated_by_icon,
          existingRow?.updated_by_color
        );
      } else if (input.updatedBy === null) {
        updatedBy = null;
      } else {
        updatedBy = buildUserSnapshot(
          input.updatedBy.id,
          input.updatedBy.name,
          input.updatedBy.icon,
          input.updatedBy.color
        );
      }

      const hasTodosInput = Array.isArray(input.todos);
      const todos = hasTodosInput ? input.todos! : [];

      let manualCompleted = 1;
      if (input.manualCompleted !== undefined) {
        manualCompleted = input.manualCompleted ? 1 : 0;
      } else if (hasTodosInput && todos.length > 0) {
        manualCompleted = 0;
      }

      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(
          `INSERT INTO area_records (
             area_code, area_name, manual_completed, color, updated_at, memo,
             updated_by_id, updated_by_name, updated_by_icon, updated_by_color
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(area_code) DO UPDATE SET
             area_name = excluded.area_name,
             manual_completed = excluded.manual_completed,
             color = excluded.color,
             updated_at = excluded.updated_at,
             memo = excluded.memo,
             updated_by_id = excluded.updated_by_id,
             updated_by_name = excluded.updated_by_name,
             updated_by_icon = excluded.updated_by_icon,
             updated_by_color = excluded.updated_by_color`
        ).run(
          area.code,
          area.name,
          manualCompleted,
          color,
          updatedAt,
          memo,
          updatedBy?.id ?? null,
          updatedBy?.name ?? null,
          updatedBy?.icon ?? null,
          updatedBy?.color ?? null
        );

        if (hasTodosInput) {
          db.prepare('DELETE FROM area_todos WHERE area_code = ?').run(area.code);
          const insertTodo = db.prepare(
            `INSERT INTO area_todos (
               id, area_code, title, completed, memo, sort_order,
               completed_by_id, completed_by_name, completed_by_icon, completed_by_color
             )
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          todos.forEach((todo, index) => {
            const todoId = todo.id && todo.id.trim() ? todo.id.trim() : crypto.randomUUID();
            const completedBy = todo.completed
              ? buildUserSnapshot(
                  todo.completedBy?.id,
                  todo.completedBy?.name,
                  todo.completedBy?.icon,
                  todo.completedBy?.color
                )
              : null;
            insertTodo.run(
              todoId,
              area.code,
              todo.title.trim(),
              todo.completed ? 1 : 0,
              todo.memo ?? '',
              index,
              completedBy?.id ?? null,
              completedBy?.name ?? null,
              completedBy?.icon ?? null,
              completedBy?.color ?? null
            );
          });
        }

        db.prepare('UPDATE project_meta SET updated_at = ? WHERE id = ?').run(now, meta.id);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      const detail = readProjectDetailFromDb(db);
      if (!detail) {
        return { status: 'not_found' };
      }
      return { status: 'ok', project: detail };
    },
    { requireExistingMeta: true }
  );
}

export function deleteAreaRecord(
  dataDir: string,
  projectId: string,
  areaCode: string
): AreaMutationResult {
  if (!isValidProjectId(projectId)) {
    return { status: 'not_found' };
  }
  const dbPath = getProjectDbPath(dataDir, projectId);
  if (!fs.existsSync(dbPath)) {
    return { status: 'not_found' };
  }

  return withProjectDb(
    dataDir,
    projectId,
    (db) => {
      const meta = db
        .prepare('SELECT id, map_type FROM project_meta LIMIT 1')
        .get() as { id: string; map_type: string } | undefined;

      if (!meta) {
        return { status: 'not_found' };
      }

      const mapType = normalizeMapType(meta.map_type);
      const area = getAreaByCode(mapType, areaCode);
      if (!area) {
        return { status: 'invalid_area' };
      }

      const now = new Date().toISOString();
      const existingRecord = db
        .prepare('SELECT color FROM area_records WHERE area_code = ?')
        .get(area.code) as { color: string | null } | undefined;
      const todoCountRow = db
        .prepare('SELECT COUNT(*) AS count FROM area_todos WHERE area_code = ?')
        .get(area.code) as { count: number };
      const hasAreaSettings =
        Boolean(existingRecord?.color) || Number(todoCountRow?.count ?? 0) > 0;

      db.exec('BEGIN IMMEDIATE');
      try {
        if (hasAreaSettings) {
          db.prepare(
            `UPDATE area_records
             SET manual_completed = 0, updated_at = '', memo = '',
                 updated_by_id = NULL, updated_by_name = NULL, updated_by_icon = NULL, updated_by_color = NULL
             WHERE area_code = ?`
          ).run(area.code);
          db.prepare(
            `UPDATE area_todos
             SET completed = 0, memo = '',
                 completed_by_id = NULL, completed_by_name = NULL, completed_by_icon = NULL, completed_by_color = NULL
             WHERE area_code = ?`
          ).run(area.code);
        } else {
          db.prepare('DELETE FROM area_records WHERE area_code = ?').run(area.code);
        }
        db.prepare('UPDATE project_meta SET updated_at = ? WHERE id = ?').run(now, meta.id);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      const detail = readProjectDetailFromDb(db);
      if (!detail) {
        return { status: 'not_found' };
      }
      return { status: 'ok', project: detail };
    },
    { requireExistingMeta: true }
  );
}

export function deleteProject(dataDir: string, projectId: string): boolean {
  if (!isValidProjectId(projectId)) {
    return false;
  }
  const dbPath = getProjectDbPath(dataDir, projectId);
  if (!fs.existsSync(dbPath)) {
    return false;
  }

  fs.rmSync(dbPath, { force: true });
  fs.rmSync(`${dbPath}-wal`, { force: true });
  fs.rmSync(`${dbPath}-shm`, { force: true });
  return true;
}
