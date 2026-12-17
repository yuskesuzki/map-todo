import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getAreaByCode, getTotalCountForMapType, normalizeSubAreaPath } from '../src/shared/areas.ts';
import { DEFAULT_PROJECT_COLOR, isValidHexColor } from '../src/shared/colors.ts';
import { isValidDateString } from '../src/shared/datetime.ts';
import { DEFAULT_KANBAN_COLUMNS, resolveKanbanColumnId } from '../src/shared/kanban.ts';
import {
  bboxesIntersect,
  buildTodoFeatureCheckSet,
  computeFeaturesBBox,
  computeGeometryBBox,
  EXTERNAL_GIS_STORAGE_THRESHOLD,
  getContainedSyncFeaturesForTodo,
  makeTodoFeatureCheckKey,
  normalizeGeometry,
} from '../src/shared/gis.ts';
import type {
  AreaRecord,
  AreaSettingInput,
  BulkDeleteTodosInput,
  CreateGisLayerInput,
  CreateProjectInput,
  GisBBox,
  GisFeature,
  GisFeatureQueryParams,
  GisFeatureQueryResult,
  GisGeometry,
  GisLayer,
  GisStorageType,
  KanbanColumn,
  KanbanColumnInput,
  MapType,
  MoveKanbanTodoInput,
  ProjectDetail,
  ProjectSummary,
  SetTodoFeatureCheckInput,
  SubTodoInput,
  SubTodoItem,
  TodoFeatureCheck,
  TodoGeometrySource,
  TodoItem,
  UpdateGisLayerInput,
  UpdateProjectInput,
  UpsertAreaRecordInput,
  UserSnapshot,
} from '../src/shared/types.ts';
import { DEFAULT_USER_COLOR, DEFAULT_USER_ICON } from '../src/shared/users.ts';
import {
  deleteFlatGeobufFile,
  deleteProjectGisDir,
  getGisExternalRelativePath,
  readFlatGeobufFeatures,
  serializeFeaturesToFlatGeobuf,
  writeFlatGeobufFeatures,
} from './gisStorage.ts';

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
  is_target: number;
  target_date: string | null;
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
  kanban_column_id: string | null;
  kanban_order: number;
  completed_by_id: string | null;
  completed_by_name: string | null;
  completed_by_icon: string | null;
  completed_by_color: string | null;
  completed_at: string | null;
  target_date: string | null;
  sub_area_path: string;
  geometry_json: string | null;
  geometry_source: string | null;
  bbox_min_lng: number | null;
  bbox_min_lat: number | null;
  bbox_max_lng: number | null;
  bbox_max_lat: number | null;
}

interface TodoFeatureCheckRow {
  todo_id: string;
  layer_id: string;
  feature_id: string;
  completed: number;
  completed_at: string | null;
}

interface KanbanColumnRow {
  id: string;
  name: string;
  color: string;
  is_done: number;
  sort_order: number;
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
      is_target INTEGER NOT NULL DEFAULT 0,
      target_date TEXT DEFAULT NULL,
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
      target_date TEXT DEFAULT NULL,
      sub_area_path TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (area_code) REFERENCES area_records(area_code) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_area_todos_area_code ON area_todos(area_code, sort_order);
    CREATE TABLE IF NOT EXISTS gis_layers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      color TEXT NOT NULL DEFAULT '#ef4444',
      opacity REAL NOT NULL DEFAULT 0.7,
      visible INTEGER NOT NULL DEFAULT 1,
      show_labels INTEGER NOT NULL DEFAULT 0,
      label_property TEXT NOT NULL DEFAULT 'name',
      todo_sync_enabled INTEGER NOT NULL DEFAULT 0,
      completed_color TEXT NOT NULL DEFAULT '#22c55e',
      todo_match_property TEXT NOT NULL DEFAULT '',
      storage_type TEXT NOT NULL DEFAULT 'sqlite',
      external_path TEXT DEFAULT NULL,
      feature_count INTEGER NOT NULL DEFAULT 0,
      bbox_min_lng REAL DEFAULT NULL,
      bbox_min_lat REAL DEFAULT NULL,
      bbox_max_lng REAL DEFAULT NULL,
      bbox_max_lat REAL DEFAULT NULL,
      features_json TEXT NOT NULL DEFAULT '[]',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS gis_features (
      id TEXT NOT NULL,
      layer_id TEXT NOT NULL,
      geometry_type TEXT NOT NULL,
      bbox_min_lng REAL DEFAULT NULL,
      bbox_min_lat REAL DEFAULT NULL,
      bbox_max_lng REAL DEFAULT NULL,
      bbox_max_lat REAL DEFAULT NULL,
      geometry_json TEXT NOT NULL,
      properties_json TEXT NOT NULL DEFAULT '{}',
      sort_order INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (layer_id, id),
      FOREIGN KEY (layer_id) REFERENCES gis_layers(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_gis_features_layer_order ON gis_features(layer_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_gis_features_bbox ON gis_features(layer_id, bbox_min_lng, bbox_max_lng, bbox_min_lat, bbox_max_lat);
    CREATE INDEX IF NOT EXISTS idx_gis_features_geom_type ON gis_features(layer_id, geometry_type);
    CREATE TABLE IF NOT EXISTS kanban_columns (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      color TEXT NOT NULL DEFAULT '#64748b',
      is_done INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS todo_feature_checks (
      todo_id TEXT NOT NULL,
      layer_id TEXT NOT NULL,
      feature_id TEXT NOT NULL,
      completed INTEGER NOT NULL DEFAULT 1,
      completed_at TEXT DEFAULT NULL,
      PRIMARY KEY (todo_id, layer_id, feature_id),
      FOREIGN KEY (todo_id) REFERENCES area_todos(id) ON DELETE CASCADE,
      FOREIGN KEY (layer_id) REFERENCES gis_layers(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_todo_feature_checks_todo ON todo_feature_checks(todo_id);
    CREATE INDEX IF NOT EXISTS idx_todo_feature_checks_feature ON todo_feature_checks(layer_id, feature_id);
    CREATE TABLE IF NOT EXISTS todo_sub_todos (
      id TEXT PRIMARY KEY,
      todo_id TEXT NOT NULL,
      title TEXT NOT NULL,
      completed INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (todo_id) REFERENCES area_todos(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_todo_sub_todos_todo ON todo_sub_todos(todo_id);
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
  if (!todoColNames.has('kanban_column_id')) {
    db.exec('ALTER TABLE area_todos ADD COLUMN kanban_column_id TEXT DEFAULT NULL;');
  }
  if (!todoColNames.has('kanban_order')) {
    db.exec('ALTER TABLE area_todos ADD COLUMN kanban_order INTEGER NOT NULL DEFAULT 0;');
  }
  if (!todoColNames.has('completed_at')) {
    db.exec('ALTER TABLE area_todos ADD COLUMN completed_at TEXT DEFAULT NULL;');
  }
  if (!todoColNames.has('target_date')) {
    db.exec('ALTER TABLE area_todos ADD COLUMN target_date TEXT DEFAULT NULL;');
  }
  if (!todoColNames.has('sub_area_path')) {
    db.exec("ALTER TABLE area_todos ADD COLUMN sub_area_path TEXT NOT NULL DEFAULT '';");
  }
  if (!todoColNames.has('geometry_json')) {
    db.exec('ALTER TABLE area_todos ADD COLUMN geometry_json TEXT DEFAULT NULL;');
  }
  if (!todoColNames.has('geometry_source')) {
    db.exec('ALTER TABLE area_todos ADD COLUMN geometry_source TEXT DEFAULT NULL;');
  }
  if (!todoColNames.has('bbox_min_lng')) {
    db.exec('ALTER TABLE area_todos ADD COLUMN bbox_min_lng REAL DEFAULT NULL;');
  }
  if (!todoColNames.has('bbox_min_lat')) {
    db.exec('ALTER TABLE area_todos ADD COLUMN bbox_min_lat REAL DEFAULT NULL;');
  }
  if (!todoColNames.has('bbox_max_lng')) {
    db.exec('ALTER TABLE area_todos ADD COLUMN bbox_max_lng REAL DEFAULT NULL;');
  }
  if (!todoColNames.has('bbox_max_lat')) {
    db.exec('ALTER TABLE area_todos ADD COLUMN bbox_max_lat REAL DEFAULT NULL;');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_area_todos_area_sub_path ON area_todos(area_code, sub_area_path);');

  const colCountRow = db
    .prepare('SELECT COUNT(*) AS count FROM kanban_columns')
    .get() as { count: number };
  if (Number(colCountRow?.count ?? 0) === 0) {
    const insertCol = db.prepare(
      'INSERT INTO kanban_columns (id, name, color, is_done, sort_order) VALUES (?, ?, ?, ?, ?)'
    );
    for (const col of DEFAULT_KANBAN_COLUMNS) {
      insertCol.run(col.id, col.name, col.color, col.isDone ? 1 : 0, col.sortOrder);
    }
  }

  const nullColTodos = db
    .prepare(
      'SELECT id, completed FROM area_todos WHERE kanban_column_id IS NULL ORDER BY area_code ASC, sort_order ASC'
    )
    .all() as Array<{ id: string; completed: number }>;
  if (nullColTodos.length > 0) {
    const cols = readKanbanColumnsFromDb(db);
    const updateTodoCol = db.prepare(
      'UPDATE area_todos SET kanban_column_id = ?, kanban_order = ? WHERE id = ?'
    );
    const orderCounters = new Map<string, number>();
    for (const todo of nullColTodos) {
      const colId = resolveKanbanColumnId(cols, Boolean(todo.completed));
      const order = orderCounters.get(colId) ?? 0;
      orderCounters.set(colId, order + 1);
      updateTodoCol.run(colId, order, todo.id);
    }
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
  if (!recordColNames.has('is_target')) {
    db.exec('ALTER TABLE area_records ADD COLUMN is_target INTEGER NOT NULL DEFAULT 0;');
  }
  if (!recordColNames.has('target_date')) {
    db.exec('ALTER TABLE area_records ADD COLUMN target_date TEXT DEFAULT NULL;');
  }

  const gisCols = db.prepare('PRAGMA table_info(gis_layers)').all() as Array<{
    name: string;
  }>;
  const gisColNames = new Set(gisCols.map((c) => c.name));
  if (!gisColNames.has('todo_sync_enabled')) {
    db.exec('ALTER TABLE gis_layers ADD COLUMN todo_sync_enabled INTEGER NOT NULL DEFAULT 0;');
  }
  if (!gisColNames.has('completed_color')) {
    db.exec("ALTER TABLE gis_layers ADD COLUMN completed_color TEXT NOT NULL DEFAULT '#22c55e';");
  }
  if (!gisColNames.has('todo_match_property')) {
    db.exec("ALTER TABLE gis_layers ADD COLUMN todo_match_property TEXT NOT NULL DEFAULT '';");
  }
  if (!gisColNames.has('storage_type')) {
    db.exec("ALTER TABLE gis_layers ADD COLUMN storage_type TEXT NOT NULL DEFAULT 'sqlite';");
  }
  if (!gisColNames.has('external_path')) {
    db.exec('ALTER TABLE gis_layers ADD COLUMN external_path TEXT DEFAULT NULL;');
  }
  if (!gisColNames.has('feature_count')) {
    db.exec('ALTER TABLE gis_layers ADD COLUMN feature_count INTEGER NOT NULL DEFAULT 0;');
  }
  if (!gisColNames.has('bbox_min_lng')) {
    db.exec('ALTER TABLE gis_layers ADD COLUMN bbox_min_lng REAL DEFAULT NULL;');
  }
  if (!gisColNames.has('bbox_min_lat')) {
    db.exec('ALTER TABLE gis_layers ADD COLUMN bbox_min_lat REAL DEFAULT NULL;');
  }
  if (!gisColNames.has('bbox_max_lng')) {
    db.exec('ALTER TABLE gis_layers ADD COLUMN bbox_max_lng REAL DEFAULT NULL;');
  }
  if (!gisColNames.has('bbox_max_lat')) {
    db.exec('ALTER TABLE gis_layers ADD COLUMN bbox_max_lat REAL DEFAULT NULL;');
  }

  // Migrate legacy features_json rows into normalized gis_features table
  const legacyGisRows = db
    .prepare(
      `SELECT id, features_json
       FROM gis_layers
       WHERE storage_type = 'sqlite' AND features_json != '[]' AND features_json != ''`
    )
    .all() as Array<{ id: string; features_json: string }>;

  if (legacyGisRows.length > 0) {
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of legacyGisRows) {
        let features: GisFeature[] = [];
        try {
          const parsed = JSON.parse(row.features_json);
          if (Array.isArray(parsed)) {
            features = parsed as GisFeature[];
          }
        } catch {
          features = [];
        }
        insertSqliteGisFeatures(db, row.id, features);
        refreshSqliteLayerStats(db, row.id);
        db.prepare("UPDATE gis_layers SET features_json = '[]' WHERE id = ?").run(row.id);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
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
    db.exec('PRAGMA busy_timeout = 5000;');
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
  const fallbackTargetCount = Math.min(
    totalCount,
    Math.max(1, Number(meta.target_count || totalCount))
  );

  const completedCondition = `(
    (
      EXISTS (SELECT 1 FROM area_todos at WHERE at.area_code = ar.area_code)
      AND NOT EXISTS (SELECT 1 FROM area_todos at WHERE at.area_code = ar.area_code AND at.completed = 0)
    ) OR (
      NOT EXISTS (SELECT 1 FROM area_todos at WHERE at.area_code = ar.area_code)
      AND ar.manual_completed = 1
    )
  )`;

  const countRow = db
    .prepare(`SELECT COUNT(*) AS count FROM area_records ar WHERE ${completedCondition}`)
    .get() as { count: number };

  const completedCount = Number(countRow?.count ?? 0);

  const targetRows = db
    .prepare('SELECT area_code FROM area_records WHERE is_target = 1 ORDER BY area_code ASC')
    .all() as Array<{ area_code: string }>;
  const targetAreaCodes = targetRows.map((row) => row.area_code);

  let targetCount = fallbackTargetCount;
  let targetCompletedCount = completedCount;
  let isTargetAchieved = completedCount >= fallbackTargetCount;

  if (targetAreaCodes.length > 0) {
    const targetCompletedRow = db
      .prepare(
        `SELECT COUNT(*) AS count FROM area_records ar WHERE ar.is_target = 1 AND ${completedCondition}`
      )
      .get() as { count: number };
    targetCount = targetAreaCodes.length;
    targetCompletedCount = Number(targetCompletedRow?.count ?? 0);
    isTargetAchieved = targetCompletedCount >= targetAreaCodes.length;
  }

  return {
    id: meta.id,
    name: meta.name,
    description: meta.description,
    color: meta.color,
    mapType,
    totalCount,
    targetCount,
    targetAreaCodes,
    targetCompletedCount,
    completedCount,
    uncheckedCount: Math.max(0, totalCount - completedCount),
    isTargetAchieved,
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

function readKanbanColumnsFromDb(db: DatabaseSync): KanbanColumn[] {
  const rows = db
    .prepare(
      'SELECT id, name, color, is_done, sort_order FROM kanban_columns ORDER BY sort_order ASC'
    )
    .all() as unknown as KanbanColumnRow[];
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    color: isValidHexColor(row.color) ? row.color : '#64748b',
    isDone: Boolean(row.is_done),
    sortOrder: Number(row.sort_order),
  }));
}

function getNextKanbanOrdersByColumn(db: DatabaseSync): Map<string, number> {
  const rows = db
    .prepare(
      'SELECT kanban_column_id, COALESCE(MAX(kanban_order), -1) AS max_order FROM area_todos GROUP BY kanban_column_id'
    )
    .all() as Array<{ kanban_column_id: string | null; max_order: number }>;
  const map = new Map<string, number>();
  for (const row of rows) {
    if (row.kanban_column_id) {
      map.set(row.kanban_column_id, Number(row.max_order) + 1);
    }
  }
  return map;
}

function applyKanbanColumns(db: DatabaseSync, columns: KanbanColumnInput[]): void {
  if (columns.length === 0) {
    return;
  }

  const usedIds = new Set<string>();
  const normalized: KanbanColumn[] = columns.map((col, index) => {
    let id = col.id && col.id.trim() ? col.id.trim() : crypto.randomUUID();
    while (usedIds.has(id)) {
      id = crypto.randomUUID();
    }
    usedIds.add(id);
    return {
      id,
      name: col.name.trim(),
      color: isValidHexColor(col.color) ? col.color : '#64748b',
      isDone: Boolean(col.isDone),
      sortOrder: index,
    };
  });

  db.prepare('DELETE FROM kanban_columns').run();
  const insertCol = db.prepare(
    'INSERT INTO kanban_columns (id, name, color, is_done, sort_order) VALUES (?, ?, ?, ?, ?)'
  );
  for (const col of normalized) {
    insertCol.run(col.id, col.name, col.color, col.isDone ? 1 : 0, col.sortOrder);
  }

  const colMap = new Map(normalized.map((c) => [c.id, c]));
  const todos = db
    .prepare(
      'SELECT id, completed, kanban_column_id, kanban_order FROM area_todos ORDER BY kanban_order ASC, area_code ASC, sort_order ASC'
    )
    .all() as Array<{
    id: string;
    completed: number;
    kanban_column_id: string | null;
    kanban_order: number;
  }>;

  const updateTodo = db.prepare(
    `UPDATE area_todos
     SET kanban_column_id = ?, kanban_order = ?, completed = ?,
         completed_by_id = CASE WHEN ? = 0 THEN NULL ELSE completed_by_id END,
         completed_by_name = CASE WHEN ? = 0 THEN NULL ELSE completed_by_name END,
         completed_by_icon = CASE WHEN ? = 0 THEN NULL ELSE completed_by_icon END,
         completed_by_color = CASE WHEN ? = 0 THEN NULL ELSE completed_by_color END,
         completed_at = CASE WHEN ? = 0 THEN NULL ELSE completed_at END
     WHERE id = ?`
  );

  const orderByCol = new Map<string, number>();
  for (const todo of todos) {
    const existingCol = todo.kanban_column_id ? colMap.get(todo.kanban_column_id) : undefined;
    const nextColId = existingCol
      ? existingCol.id
      : resolveKanbanColumnId(normalized, Boolean(todo.completed));
    const nextCol = colMap.get(nextColId) ?? normalized[0];
    const nextCompleted = nextCol.isDone ? 1 : 0;
    const order = orderByCol.get(nextCol.id) ?? 0;
    orderByCol.set(nextCol.id, order + 1);
    updateTodo.run(
      nextCol.id,
      order,
      nextCompleted,
      nextCompleted,
      nextCompleted,
      nextCompleted,
      nextCompleted,
      nextCompleted,
      todo.id
    );
  }
}

function rowToBBox(row: {
  bbox_min_lng: number | null;
  bbox_min_lat: number | null;
  bbox_max_lng: number | null;
  bbox_max_lat: number | null;
}): GisBBox | null {
  if (
    typeof row.bbox_min_lng === 'number' &&
    Number.isFinite(row.bbox_min_lng) &&
    typeof row.bbox_min_lat === 'number' &&
    Number.isFinite(row.bbox_min_lat) &&
    typeof row.bbox_max_lng === 'number' &&
    Number.isFinite(row.bbox_max_lng) &&
    typeof row.bbox_max_lat === 'number' &&
    Number.isFinite(row.bbox_max_lat)
  ) {
    return [
      row.bbox_min_lng,
      row.bbox_min_lat,
      row.bbox_max_lng,
      row.bbox_max_lat,
    ];
  }
  return null;
}

function insertSqliteGisFeatures(
  db: DatabaseSync,
  layerId: string,
  features: readonly GisFeature[],
  startOrder = 0
): void {
  const stmt = db.prepare(
    `INSERT OR REPLACE INTO gis_features (
       id, layer_id, geometry_type,
       bbox_min_lng, bbox_min_lat, bbox_max_lng, bbox_max_lat,
       geometry_json, properties_json, sort_order
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  for (let i = 0; i < features.length; i++) {
    const feat = features[i];
    const normalizedGeom = normalizeGeometry(feat.geometry);
    if (!normalizedGeom) continue;
    const bbox = computeGeometryBBox(normalizedGeom);
    stmt.run(
      feat.id,
      layerId,
      normalizedGeom.type,
      bbox ? bbox[0] : null,
      bbox ? bbox[1] : null,
      bbox ? bbox[2] : null,
      bbox ? bbox[3] : null,
      JSON.stringify(normalizedGeom),
      JSON.stringify(feat.properties ?? {}),
      startOrder + i
    );
  }
}

function readSqliteGisFeatures(db: DatabaseSync, layerId: string): GisFeature[] {
  const rows = db
    .prepare(
      `SELECT id, geometry_json, properties_json
       FROM gis_features
       WHERE layer_id = ?
       ORDER BY sort_order ASC`
    )
    .all(layerId) as Array<{
    id: string;
    geometry_json: string;
    properties_json: string;
  }>;

  const features: GisFeature[] = [];
  for (const row of rows) {
    try {
      const parsedGeom = JSON.parse(row.geometry_json);
      const normalizedGeom = normalizeGeometry(parsedGeom);
      if (!normalizedGeom) continue;
      let props: Record<string, unknown> = {};
      try {
        const parsedProps = JSON.parse(row.properties_json);
        if (
          parsedProps &&
          typeof parsedProps === 'object' &&
          !Array.isArray(parsedProps)
        ) {
          props = parsedProps as Record<string, unknown>;
        }
      } catch {
        props = {};
      }
      features.push({
        id: row.id,
        geometry: normalizedGeom,
        properties: props,
      });
    } catch {
      // Skip malformed row
    }
  }
  return features;
}

function refreshSqliteLayerStats(db: DatabaseSync, layerId: string): void {
  const stats = db
    .prepare(
      `SELECT COUNT(*) AS cnt,
              MIN(bbox_min_lng) AS min_lng,
              MIN(bbox_min_lat) AS min_lat,
              MAX(bbox_max_lng) AS max_lng,
              MAX(bbox_max_lat) AS max_lat
       FROM gis_features
       WHERE layer_id = ?`
    )
    .get(layerId) as {
    cnt: number;
    min_lng: number | null;
    min_lat: number | null;
    max_lng: number | null;
    max_lat: number | null;
  };

  db.prepare(
    `UPDATE gis_layers
     SET feature_count = ?,
         bbox_min_lng = ?,
         bbox_min_lat = ?,
         bbox_max_lng = ?,
         bbox_max_lat = ?
     WHERE id = ?`
  ).run(
    Number(stats?.cnt ?? 0),
    stats?.min_lng ?? null,
    stats?.min_lat ?? null,
    stats?.max_lng ?? null,
    stats?.max_lat ?? null,
    layerId
  );
}

function readProjectDetailFromDb(
  db: DatabaseSync,
  options: { includeGisFeatures?: boolean } = {}
): ProjectDetail | null {
  const summary = readProjectSummaryFromDb(db);
  if (!summary) {
    return null;
  }

  const kanbanColumns = readKanbanColumnsFromDb(db);

  const recordRows = db
    .prepare(
      `SELECT area_code, area_name, manual_completed, is_target, target_date, color, updated_at, memo,
              updated_by_id, updated_by_name, updated_by_icon, updated_by_color
       FROM area_records ORDER BY area_code ASC`
    )
    .all() as unknown as AreaRecordRow[];

  const todoRows = db
    .prepare(
      `SELECT id, area_code, title, completed, memo, sort_order, kanban_column_id, kanban_order,
              completed_by_id, completed_by_name, completed_by_icon, completed_by_color, completed_at, target_date, sub_area_path,
              geometry_json, geometry_source, bbox_min_lng, bbox_min_lat, bbox_max_lng, bbox_max_lat
       FROM area_todos ORDER BY area_code ASC, sort_order ASC`
    )
    .all() as unknown as AreaTodoRow[];

  const subTodoRows = db
    .prepare(
      `SELECT id, todo_id, title, completed, sort_order
       FROM todo_sub_todos
       ORDER BY sort_order ASC, id ASC`
    )
    .all() as unknown as Array<{
    id: string;
    todo_id: string;
    title: string;
    completed: number;
    sort_order: number;
  }>;
  const subTodosByTodoId = new Map<string, SubTodoItem[]>();
  for (const row of subTodoRows) {
    let list = subTodosByTodoId.get(row.todo_id);
    if (!list) {
      list = [];
      subTodosByTodoId.set(row.todo_id, list);
    }
    list.push({
      id: row.id,
      title: row.title,
      completed: Boolean(row.completed),
      sortOrder: Number(row.sort_order ?? 0),
    });
  }

  const colIdSet = new Set(kanbanColumns.map((c) => c.id));
  const todosByArea = new Map<string, TodoItem[]>();
  for (const todo of todoRows) {
    let list = todosByArea.get(todo.area_code);
    if (!list) {
      list = [];
      todosByArea.set(todo.area_code, list);
    }
    const completed = Boolean(todo.completed);
    const kanbanColumnId =
      todo.kanban_column_id && colIdSet.has(todo.kanban_column_id)
        ? todo.kanban_column_id
        : resolveKanbanColumnId(kanbanColumns, completed);
    let parsedGeometry: GisGeometry | null | undefined;
    if (todo.geometry_json) {
      try {
        parsedGeometry = normalizeGeometry(JSON.parse(todo.geometry_json));
      } catch {
        parsedGeometry = undefined;
      }
    }
    const parsedSource = normalizeTodoGeometrySource(todo.geometry_source);
    const parsedBBox =
      parsedGeometry &&
      todo.bbox_min_lng !== null &&
      todo.bbox_min_lat !== null &&
      todo.bbox_max_lng !== null &&
      todo.bbox_max_lat !== null
        ? ([
            Number(todo.bbox_min_lng),
            Number(todo.bbox_min_lat),
            Number(todo.bbox_max_lng),
            Number(todo.bbox_max_lat),
          ] as GisBBox)
        : parsedGeometry
        ? computeGeometryBBox(parsedGeometry)
        : undefined;

    const subTodos = subTodosByTodoId.get(todo.id);

    list.push({
      id: todo.id,
      title: todo.title,
      completed,
      memo: todo.memo ?? '',
      ...(todo.sub_area_path ? { subAreaPath: todo.sub_area_path } : {}),
      ...(todo.target_date ? { targetDate: todo.target_date } : {}),
      completedBy: buildUserSnapshot(
        todo.completed_by_id,
        todo.completed_by_name,
        todo.completed_by_icon,
        todo.completed_by_color
      ),
      ...(todo.completed_at ? { completedAt: todo.completed_at } : {}),
      kanbanColumnId,
      kanbanOrder: Number(todo.kanban_order ?? 0),
      ...(parsedGeometry ? { geometry: parsedGeometry } : {}),
      ...(parsedGeometry && parsedSource ? { geometrySource: parsedSource } : {}),
      ...(parsedGeometry && parsedBBox ? { geometryBBox: parsedBBox } : {}),
      ...(subTodos && subTodos.length > 0 ? { subTodos } : {}),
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
      isTarget: Boolean(row.is_target),
      targetDate: row.target_date ?? null,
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

  const includeGisFeatures = options.includeGisFeatures !== false;

  const gisRows = db
    .prepare(
      `SELECT id, name, color, opacity, visible, show_labels, label_property,
              todo_sync_enabled, completed_color, todo_match_property,
              storage_type, external_path, feature_count,
              bbox_min_lng, bbox_min_lat, bbox_max_lng, bbox_max_lat,
              created_at
       FROM gis_layers ORDER BY sort_order ASC, created_at ASC`
    )
    .all() as Array<{
    id: string;
    name: string;
    color: string;
    opacity: number;
    visible: number;
    show_labels: number;
    label_property: string;
    todo_sync_enabled: number;
    completed_color: string;
    todo_match_property: string;
    storage_type: string;
    external_path: string | null;
    feature_count: number;
    bbox_min_lng: number | null;
    bbox_min_lat: number | null;
    bbox_max_lng: number | null;
    bbox_max_lat: number | null;
    created_at: string;
  }>;

  const gisLayers: GisLayer[] = gisRows.map((row) => {
    const storageType: GisStorageType =
      row.storage_type === 'flatgeobuf' ? 'flatgeobuf' : 'sqlite';
    const features =
      includeGisFeatures && storageType === 'sqlite'
        ? readSqliteGisFeatures(db, row.id)
        : [];
    return {
      id: row.id,
      name: row.name,
      color: row.color,
      opacity: Number(row.opacity),
      visible: Boolean(row.visible),
      showLabels: Boolean(row.show_labels),
      labelProperty: row.label_property ?? 'name',
      todoSyncEnabled: Boolean(row.todo_sync_enabled),
      completedColor: isValidHexColor(row.completed_color) ? row.completed_color : '#22c55e',
      todoMatchProperty: row.todo_match_property ?? '',
      storageType,
      featureCount: Number(row.feature_count ?? features.length),
      bbox: rowToBBox(row),
      features,
      createdAt: row.created_at,
    };
  });

  const checkRows = db
    .prepare(
      `SELECT todo_id, layer_id, feature_id, completed, completed_at
       FROM todo_feature_checks`
    )
    .all() as unknown as TodoFeatureCheckRow[];

  const todoFeatureChecks: TodoFeatureCheck[] = checkRows.map((row) => ({
    todoId: row.todo_id,
    layerId: row.layer_id,
    featureId: row.feature_id,
    completed: Boolean(row.completed),
    completedAt: row.completed_at ?? null,
  }));

  return {
    ...summary,
    records,
    gisLayers,
    kanbanColumns,
    todoFeatureChecks,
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

function normalizeTodoGeometrySource(raw: unknown): TodoGeometrySource | null {
  return typeof raw === 'string' &&
    VALID_TODO_GEOMETRY_SOURCES.has(raw as TodoGeometrySource)
    ? (raw as TodoGeometrySource)
    : null;
}

function resolveTodoGeometryColumnsForInsert(options: {
  inputGeometry?: GisGeometry | null;
  inputSource?: TodoGeometrySource | null;
  existingRow?: Pick<
    AreaTodoRow,
    | 'geometry_json'
    | 'geometry_source'
    | 'bbox_min_lng'
    | 'bbox_min_lat'
    | 'bbox_max_lng'
    | 'bbox_max_lat'
  >;
}): {
  geometryJson: string | null;
  geometrySource: string | null;
  bbox: GisBBox | null;
} {
  if (options.inputGeometry === null) {
    return { geometryJson: null, geometrySource: null, bbox: null };
  }
  if (options.inputGeometry !== undefined) {
    const normalized = normalizeGeometry(options.inputGeometry);
    if (normalized) {
      const bbox = computeGeometryBBox(normalized);
      const source =
        normalizeTodoGeometrySource(options.inputSource) ??
        (normalized.type === 'Point' ? 'point' : 'custom');
      return {
        geometryJson: JSON.stringify(normalized),
        geometrySource: source,
        bbox,
      };
    }
  }
  if (options.existingRow) {
    const existingBBox =
      options.existingRow.bbox_min_lng !== null &&
      options.existingRow.bbox_min_lat !== null &&
      options.existingRow.bbox_max_lng !== null &&
      options.existingRow.bbox_max_lat !== null
        ? ([
            Number(options.existingRow.bbox_min_lng),
            Number(options.existingRow.bbox_min_lat),
            Number(options.existingRow.bbox_max_lng),
            Number(options.existingRow.bbox_max_lat),
          ] as GisBBox)
        : null;
    return {
      geometryJson: options.existingRow.geometry_json ?? null,
      geometrySource: options.existingRow.geometry_source ?? null,
      bbox: existingBBox,
    };
  }
  return { geometryJson: null, geometrySource: null, bbox: null };
}

function snapshotTodoFeatureChecksForArea(
  db: DatabaseSync,
  areaCode: string
): TodoFeatureCheckRow[] {
  return db
    .prepare(
      `SELECT c.todo_id, c.layer_id, c.feature_id, c.completed, c.completed_at
       FROM todo_feature_checks c
       INNER JOIN area_todos t ON t.id = c.todo_id
       WHERE t.area_code = ?`
    )
    .all(areaCode) as unknown as TodoFeatureCheckRow[];
}

function restoreTodoFeatureChecks(
  db: DatabaseSync,
  checks: readonly TodoFeatureCheckRow[]
): void {
  if (checks.length === 0) return;
  const checkTodo = db.prepare('SELECT id FROM area_todos WHERE id = ?');
  const checkLayer = db.prepare('SELECT id FROM gis_layers WHERE id = ?');
  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO todo_feature_checks (
       todo_id, layer_id, feature_id, completed, completed_at
     ) VALUES (?, ?, ?, ?, ?)`
  );
  for (const row of checks) {
    if (!checkTodo.get(row.todo_id) || !checkLayer.get(row.layer_id)) continue;
    insertStmt.run(
      row.todo_id,
      row.layer_id,
      row.feature_id,
      row.completed,
      row.completed_at
    );
  }
}

interface TodoSubTodoRow {
  id: string;
  todo_id: string;
  title: string;
  completed: number;
  sort_order: number;
}

function snapshotTodoSubTodosForArea(
  db: DatabaseSync,
  areaCode: string
): Map<string, TodoSubTodoRow[]> {
  const rows = db
    .prepare(
      `SELECT s.id, s.todo_id, s.title, s.completed, s.sort_order
       FROM todo_sub_todos s
       INNER JOIN area_todos t ON t.id = s.todo_id
       WHERE t.area_code = ?
       ORDER BY s.sort_order ASC, s.id ASC`
    )
    .all(areaCode) as unknown as TodoSubTodoRow[];
  const map = new Map<string, TodoSubTodoRow[]>();
  for (const row of rows) {
    let list = map.get(row.todo_id);
    if (!list) {
      list = [];
      map.set(row.todo_id, list);
    }
    list.push(row);
  }
  return map;
}

function saveOrRestoreTodoSubTodos(
  db: DatabaseSync,
  todoId: string,
  inputSubTodos: readonly SubTodoInput[] | undefined,
  snapshotMap: Map<string, TodoSubTodoRow[]>,
  forceCompleted?: boolean
): void {
  const insertStmt = db.prepare(
    `INSERT INTO todo_sub_todos (id, todo_id, title, completed, sort_order)
     VALUES (?, ?, ?, ?, ?)`
  );
  if (inputSubTodos !== undefined) {
    const usedIds = new Set<string>();
    let order = 0;
    for (const item of inputSubTodos) {
      const trimmedTitle = item.title.trim();
      if (!trimmedTitle) continue;
      let subId =
        typeof item.id === 'string' && item.id.trim()
          ? item.id.trim()
          : crypto.randomUUID();
      if (usedIds.has(subId)) {
        subId = crypto.randomUUID();
      }
      usedIds.add(subId);
      const completed = forceCompleted || item.completed ? 1 : 0;
      insertStmt.run(subId, todoId, trimmedTitle, completed, order++);
    }
    return;
  }

  const preserved = snapshotMap.get(todoId);
  if (!preserved || preserved.length === 0) return;
  preserved.forEach((row, index) => {
    insertStmt.run(
      row.id,
      todoId,
      row.title,
      forceCompleted ? 1 : row.completed,
      index
    );
  });
}

function applyAreaSettings(
  db: DatabaseSync,
  mapType: MapType,
  areaSettings: Record<string, AreaSettingInput>
): void {
  const kanbanColumns = readKanbanColumnsFromDb(db);
  const kanbanColMap = new Map(kanbanColumns.map((c) => [c.id, c]));
  const nextOrdersByCol = getNextKanbanOrdersByColumn(db);

  const selectRecord = db.prepare(
    `SELECT area_code, area_name, manual_completed, is_target, target_date, color, updated_at, memo,
            updated_by_id, updated_by_name, updated_by_icon, updated_by_color
     FROM area_records WHERE area_code = ?`
  );
  const selectTodos = db.prepare(
    `SELECT id, area_code, title, completed, memo, sort_order, kanban_column_id, kanban_order,
            completed_by_id, completed_by_name, completed_by_icon, completed_by_color, target_date, sub_area_path,
            geometry_json, geometry_source, bbox_min_lng, bbox_min_lat, bbox_max_lng, bbox_max_lat
     FROM area_todos WHERE area_code = ? ORDER BY sort_order ASC`
  );
  const selectOtherTodoIds = db.prepare(
    'SELECT id FROM area_todos WHERE area_code != ?'
  );
  const upsertRecord = db.prepare(
    `INSERT INTO area_records (area_code, area_name, manual_completed, is_target, target_date, color, updated_at, memo)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(area_code) DO UPDATE SET
       area_name = excluded.area_name,
       manual_completed = excluded.manual_completed,
       is_target = excluded.is_target,
       target_date = excluded.target_date,
       color = excluded.color,
       updated_at = excluded.updated_at,
       memo = excluded.memo`
  );
  const deleteAreaRecordStmt = db.prepare('DELETE FROM area_records WHERE area_code = ?');
  const deleteAreaTodosStmt = db.prepare('DELETE FROM area_todos WHERE area_code = ?');
  const insertTodoStmt = db.prepare(
    `INSERT INTO area_todos (
       id, area_code, title, completed, memo, sort_order, kanban_column_id, kanban_order,
       completed_by_id, completed_by_name, completed_by_icon, completed_by_color, target_date, sub_area_path,
       geometry_json, geometry_source, bbox_min_lng, bbox_min_lat, bbox_max_lng, bbox_max_lat
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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

    const nextIsTarget =
      setting.isTarget !== undefined
        ? setting.isTarget
          ? 1
          : 0
        : existingRow?.is_target ?? 0;

    const nextTargetDate =
      setting.targetDate !== undefined
        ? setting.targetDate && isValidDateString(setting.targetDate)
          ? setting.targetDate
          : null
        : existingRow?.target_date ?? null;

    let nextTodos: Array<{
      id: string;
      title: string;
      completed: number;
      memo: string;
      targetDate: string | null;
      subAreaPath: string;
      kanbanColumnId: string;
      kanbanOrder: number;
      completedById: string | null;
      completedByName: string | null;
      completedByIcon: string | null;
      completedByColor: string | null;
      geometryJson: string | null;
      geometrySource: string | null;
      bbox: GisBBox | null;
      subTodos?: SubTodoInput[];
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

        let completed = matched ? matched.completed : 0;
        let kanbanColumnId: string;
        if (item.kanbanColumnId && kanbanColMap.has(item.kanbanColumnId)) {
          kanbanColumnId = item.kanbanColumnId;
          completed = kanbanColMap.get(kanbanColumnId)!.isDone ? 1 : 0;
        } else {
          kanbanColumnId = resolveKanbanColumnId(
            kanbanColumns,
            Boolean(completed),
            matched?.kanban_column_id
          );
        }

        let kanbanOrder: number;
        if (matched && matched.kanban_column_id === kanbanColumnId) {
          kanbanOrder = Number(matched.kanban_order ?? 0);
        } else {
          const nextOrder = nextOrdersByCol.get(kanbanColumnId) ?? 0;
          kanbanOrder = nextOrder;
          nextOrdersByCol.set(kanbanColumnId, nextOrder + 1);
        }

        const memo =
          item.memo !== undefined ? item.memo : matched ? matched.memo ?? '' : '';
        const targetDate =
          item.targetDate !== undefined
            ? item.targetDate && isValidDateString(item.targetDate)
              ? item.targetDate
              : null
            : matched?.target_date ?? null;

        const subAreaPath =
          item.subAreaPath !== undefined
            ? normalizeSubAreaPath(item.subAreaPath, area.name, area.shortName)
            : matched?.sub_area_path ?? '';

        const geomCols = resolveTodoGeometryColumnsForInsert({
          inputGeometry: item.geometry,
          inputSource: item.geometrySource,
          existingRow: matched,
        });

        return {
          id: todoId,
          title: trimmedTitle,
          completed,
          memo,
          targetDate,
          subAreaPath,
          kanbanColumnId,
          kanbanOrder,
          completedById: completed && matched ? matched.completed_by_id ?? null : null,
          completedByName: completed && matched ? matched.completed_by_name ?? null : null,
          completedByIcon: completed && matched ? matched.completed_by_icon ?? null : null,
          completedByColor: completed && matched ? matched.completed_by_color ?? null : null,
          geometryJson: geomCols.geometryJson,
          geometrySource: geomCols.geometrySource,
          bbox: geomCols.bbox,
          subTodos: item.subTodos,
        };
      });
    } else {
      nextTodos = existingTodos.map((t) => ({
        id: t.id,
        title: t.title,
        completed: t.completed,
        memo: t.memo ?? '',
        targetDate: t.target_date ?? null,
        subAreaPath: t.sub_area_path ?? '',
        kanbanColumnId: resolveKanbanColumnId(
          kanbanColumns,
          Boolean(t.completed),
          t.kanban_column_id
        ),
        kanbanOrder: Number(t.kanban_order ?? 0),
        completedById: t.completed_by_id ?? null,
        completedByName: t.completed_by_name ?? null,
        completedByIcon: t.completed_by_icon ?? null,
        completedByColor: t.completed_by_color ?? null,
        geometryJson: t.geometry_json ?? null,
        geometrySource: t.geometry_source ?? null,
        bbox:
          t.bbox_min_lng !== null &&
          t.bbox_min_lat !== null &&
          t.bbox_max_lng !== null &&
          t.bbox_max_lat !== null
            ? ([
                Number(t.bbox_min_lng),
                Number(t.bbox_min_lat),
                Number(t.bbox_max_lng),
                Number(t.bbox_max_lat),
              ] as GisBBox)
            : null,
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
      nextMemo.trim() === '' &&
      nextIsTarget === 0 &&
      nextTargetDate === null
    ) {
      deleteAreaRecordStmt.run(area.code);
      continue;
    }

    upsertRecord.run(
      area.code,
      area.name,
      nextManualCompleted,
      nextIsTarget,
      nextTargetDate,
      nextColor,
      nextUpdatedAt,
      nextMemo
    );

    if (setting.todos !== undefined) {
      const preservedChecks = snapshotTodoFeatureChecksForArea(db, area.code);
      const preservedSubTodos = snapshotTodoSubTodosForArea(db, area.code);
      deleteAreaTodosStmt.run(area.code);
      nextTodos.forEach((todo, index) => {
        insertTodoStmt.run(
          todo.id,
          area.code,
          todo.title,
          todo.completed,
          todo.memo,
          index,
          todo.kanbanColumnId,
          todo.kanbanOrder,
          todo.completedById,
          todo.completedByName,
          todo.completedByIcon,
          todo.completedByColor,
          todo.targetDate,
          todo.subAreaPath,
          todo.geometryJson,
          todo.geometrySource,
          todo.bbox ? todo.bbox[0] : null,
          todo.bbox ? todo.bbox[1] : null,
          todo.bbox ? todo.bbox[2] : null,
          todo.bbox ? todo.bbox[3] : null
        );
        saveOrRestoreTodoSubTodos(
          db,
          todo.id,
          todo.subTodos,
          preservedSubTodos,
          todo.completed === 1
        );
      });
      restoreTodoFeatureChecks(db, preservedChecks);
    }
  }
}

function applyTargetAreaCodes(
  db: DatabaseSync,
  mapType: MapType,
  targetAreaCodes: string[]
): void {
  const validCodes = new Set<string>();
  for (const code of targetAreaCodes) {
    const area = getAreaByCode(mapType, code);
    if (area) {
      validCodes.add(area.code);
    }
  }

  const existingTargets = db
    .prepare('SELECT area_code FROM area_records WHERE is_target = 1')
    .all() as Array<{ area_code: string }>;

  for (const row of existingTargets) {
    if (!validCodes.has(row.area_code)) {
      db.prepare('UPDATE area_records SET is_target = 0 WHERE area_code = ?').run(
        row.area_code
      );
      const todoCount = (
        db
          .prepare('SELECT COUNT(*) AS count FROM area_todos WHERE area_code = ?')
          .get(row.area_code) as { count: number }
      ).count;
      const rec = db
        .prepare(
          'SELECT color, target_date, manual_completed, updated_at, memo FROM area_records WHERE area_code = ?'
        )
        .get(row.area_code) as
        | {
            color: string | null;
            target_date: string | null;
            manual_completed: number;
            updated_at: string;
            memo: string;
          }
        | undefined;
      if (
        rec &&
        rec.color === null &&
        rec.target_date === null &&
        rec.manual_completed === 0 &&
        rec.updated_at === '' &&
        rec.memo.trim() === '' &&
        Number(todoCount) === 0
      ) {
        db.prepare('DELETE FROM area_records WHERE area_code = ?').run(row.area_code);
      }
    }
  }

  for (const code of validCodes) {
    const area = getAreaByCode(mapType, code)!;
    db.prepare(
      `INSERT INTO area_records (area_code, area_name, manual_completed, is_target, updated_at, memo)
       VALUES (?, ?, 0, 1, '', '')
       ON CONFLICT(area_code) DO UPDATE SET is_target = 1`
    ).run(area.code, area.name);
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
    input.targetAreaCodes && input.targetAreaCodes.length > 0
      ? Math.min(totalCount, input.targetAreaCodes.length)
      : typeof input.targetCount === 'number' && Number.isInteger(input.targetCount)
      ? Math.min(totalCount, Math.max(1, input.targetCount))
      : totalCount;

  return withProjectDb(dataDir, id, (db) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        `INSERT INTO project_meta (id, name, description, color, map_type, target_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, name, description, color, mapType, targetCount, now, now);

      if (input.kanbanColumns && input.kanbanColumns.length > 0) {
        applyKanbanColumns(db, input.kanbanColumns);
      }
      if (input.areaSettings) {
        applyAreaSettings(db, mapType, input.areaSettings);
      }
      if (input.targetAreaCodes !== undefined) {
        applyTargetAreaCodes(db, mapType, input.targetAreaCodes);
      }

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    return readProjectDetailFromDb(db)!;
  });
}

export type CreateProjectAsyncResult =
  | { status: 'ok'; project: ProjectDetail }
  | { status: 'source_not_found' };

export async function createProjectAsync(
  dataDir: string,
  input: CreateProjectInput
): Promise<CreateProjectAsyncResult> {
  if (!input.sourceProjectId) {
    return { status: 'ok', project: createProject(dataDir, input) };
  }

  const source = await getProjectAsync(dataDir, input.sourceProjectId);
  if (!source) {
    return { status: 'source_not_found' };
  }

  const mapType: MapType = input.mapType ?? source.mapType;
  const oldToNewTodoId = new Map<string, string>();
  const clonedAreaSettings: Record<string, AreaSettingInput> = {};

  const targetCodesFromSource: string[] = [];
  for (const [areaCode, record] of Object.entries(source.records)) {
    if (record.isTarget) {
      targetCodesFromSource.push(areaCode);
    }
    const hasTodos = record.todos.length > 0;
    const hasMeta =
      record.isTarget || Boolean(record.targetDate) || Boolean(record.color);
    if (!hasTodos && !hasMeta) {
      continue;
    }
    clonedAreaSettings[areaCode] = {
      ...(record.color ? { color: record.color } : {}),
      ...(record.isTarget ? { isTarget: true } : {}),
      ...(record.targetDate ? { targetDate: record.targetDate } : {}),
      todos: record.todos.map((t) => {
        const newId = crypto.randomUUID();
        oldToNewTodoId.set(t.id, newId);
        return {
          id: newId,
          title: t.title,
          memo: t.memo ?? '',
          ...(t.subAreaPath ? { subAreaPath: t.subAreaPath } : {}),
          ...(t.targetDate ? { targetDate: t.targetDate } : {}),
          ...(t.geometry !== undefined ? { geometry: t.geometry } : {}),
          ...(t.geometrySource !== undefined
            ? { geometrySource: t.geometrySource }
            : {}),
          ...(t.subTodos && t.subTodos.length > 0
            ? {
                subTodos: t.subTodos.map((s) => ({
                  title: s.title,
                  completed: false,
                })),
              }
            : {}),
        };
      }),
    };
  }

  const mergedAreaSettings: Record<string, AreaSettingInput> = {
    ...clonedAreaSettings,
    ...(input.areaSettings ?? {}),
  };

  const targetAreaCodes =
    input.targetAreaCodes !== undefined
      ? input.targetAreaCodes
      : targetCodesFromSource.length > 0
      ? targetCodesFromSource
      : undefined;

  const created = createProject(dataDir, {
    name: input.name,
    description: input.description,
    color: input.color,
    mapType,
    targetCount: input.targetCount ?? source.targetCount,
    targetAreaCodes,
    areaSettings: mergedAreaSettings,
    kanbanColumns: input.kanbanColumns,
  });

  if (input.includeGisLayers !== false && source.gisLayers.length > 0) {
    for (const layer of source.gisLayers) {
      if (layer.features.length === 0) continue;
      const clonedFeatures: GisFeature[] = layer.features.map((feat) => {
        const oldTodoId =
          typeof feat.properties?.todoId === 'string'
            ? feat.properties.todoId
            : undefined;
        const mappedTodoId = oldTodoId ? oldToNewTodoId.get(oldTodoId) : undefined;
        return {
          id: feat.id,
          geometry: feat.geometry,
          properties: mappedTodoId
            ? { ...feat.properties, todoId: mappedTodoId }
            : { ...feat.properties },
        };
      });
      await createGisLayer(dataDir, created.id, {
        name: layer.name,
        color: layer.color,
        opacity: layer.opacity,
        visible: layer.visible,
        showLabels: layer.showLabels,
        labelProperty: layer.labelProperty,
        todoSyncEnabled: layer.todoSyncEnabled,
        completedColor: layer.completedColor,
        todoMatchProperty: layer.todoMatchProperty,
        storageType: layer.storageType,
        features: clonedFeatures,
      });
    }
    const hydrated = await getProjectAsync(dataDir, created.id);
    if (hydrated) {
      return { status: 'ok', project: hydrated };
    }
  }

  return { status: 'ok', project: created };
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

        if (input.kanbanColumns !== undefined) {
          applyKanbanColumns(db, input.kanbanColumns);
        }
        if (input.areaSettings !== undefined) {
          applyAreaSettings(db, current.mapType, input.areaSettings);
        }
        if (input.targetAreaCodes !== undefined) {
          applyTargetAreaCodes(db, current.mapType, input.targetAreaCodes);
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

export function getProject(
  dataDir: string,
  projectId: string,
  options: { includeGisFeatures?: boolean } = {}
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
    (db) => readProjectDetailFromDb(db, options),
    { requireExistingMeta: true }
  );
}

export async function hydrateProjectExternalGisLayers(
  dataDir: string,
  project: ProjectDetail
): Promise<ProjectDetail> {
  const hasExternal = project.gisLayers.some(
    (layer) => layer.storageType === 'flatgeobuf'
  );
  if (!hasExternal) {
    return project;
  }

  const externalPathMap = withProjectDb(
    dataDir,
    project.id,
    (db) => {
      const rows = db
        .prepare(
          "SELECT id, external_path FROM gis_layers WHERE storage_type = 'flatgeobuf'"
        )
        .all() as Array<{ id: string; external_path: string | null }>;
      const map = new Map<string, string>();
      for (const r of rows) {
        if (r.external_path) {
          map.set(r.id, r.external_path);
        }
      }
      return map;
    },
    { requireExistingMeta: true }
  );

  const hydratedLayers = await Promise.all(
    project.gisLayers.map(async (layer) => {
      if (layer.storageType !== 'flatgeobuf') {
        return layer;
      }
      const extPath = externalPathMap.get(layer.id);
      if (!extPath) {
        return layer;
      }
      const features = await readFlatGeobufFeatures(dataDir, extPath);
      return {
        ...layer,
        features,
      };
    })
  );

  return {
    ...project,
    gisLayers: hydratedLayers,
  };
}

export async function getProjectAsync(
  dataDir: string,
  projectId: string,
  options: { includeGisFeatures?: boolean } = {}
): Promise<ProjectDetail | null> {
  const project = getProject(dataDir, projectId, options);
  if (!project || options.includeGisFeatures === false) {
    return project;
  }
  return hydrateProjectExternalGisLayers(dataDir, project);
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
          'SELECT color, is_target, target_date, updated_by_id, updated_by_name, updated_by_icon, updated_by_color FROM area_records WHERE area_code = ?'
        )
        .get(area.code) as
        | {
            color: string | null;
            is_target: number;
            target_date: string | null;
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
      const isTarget =
        input.isTarget !== undefined
          ? input.isTarget
            ? 1
            : 0
          : existingRow?.is_target ?? 0;
      const targetDate =
        input.targetDate !== undefined
          ? input.targetDate && isValidDateString(input.targetDate)
            ? input.targetDate
            : null
          : existingRow?.target_date ?? null;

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
             area_code, area_name, manual_completed, is_target, target_date, color, updated_at, memo,
             updated_by_id, updated_by_name, updated_by_icon, updated_by_color
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(area_code) DO UPDATE SET
             area_name = excluded.area_name,
             manual_completed = excluded.manual_completed,
             is_target = excluded.is_target,
             target_date = excluded.target_date,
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
          isTarget,
          targetDate,
          color,
          updatedAt,
          memo,
          updatedBy?.id ?? null,
          updatedBy?.name ?? null,
          updatedBy?.icon ?? null,
          updatedBy?.color ?? null
        );

        if (hasTodosInput) {
          const kanbanColumns = readKanbanColumnsFromDb(db);
          const kanbanColMap = new Map(kanbanColumns.map((c) => [c.id, c]));
          const existingTodoRows = db
            .prepare(
              `SELECT id, kanban_column_id, kanban_order, completed, completed_at, target_date, sub_area_path,
                      geometry_json, geometry_source, bbox_min_lng, bbox_min_lat, bbox_max_lng, bbox_max_lat
               FROM area_todos WHERE area_code = ?`
            )
            .all(area.code) as Array<{
            id: string;
            kanban_column_id: string | null;
            kanban_order: number;
            completed: number;
            completed_at: string | null;
            target_date: string | null;
            sub_area_path: string;
            geometry_json: string | null;
            geometry_source: string | null;
            bbox_min_lng: number | null;
            bbox_min_lat: number | null;
            bbox_max_lng: number | null;
            bbox_max_lat: number | null;
          }>;
          const existingTodoMap = new Map(existingTodoRows.map((r) => [r.id, r]));
          const nextOrdersByCol = getNextKanbanOrdersByColumn(db);
          const preservedChecks = snapshotTodoFeatureChecksForArea(db, area.code);
          const preservedSubTodos = snapshotTodoSubTodosForArea(db, area.code);

          db.prepare('DELETE FROM area_todos WHERE area_code = ?').run(area.code);
          const insertTodo = db.prepare(
            `INSERT INTO area_todos (
               id, area_code, title, completed, memo, sort_order, kanban_column_id, kanban_order,
               completed_by_id, completed_by_name, completed_by_icon, completed_by_color, completed_at, target_date, sub_area_path,
               geometry_json, geometry_source, bbox_min_lng, bbox_min_lat, bbox_max_lng, bbox_max_lat
             )
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          todos.forEach((todo, index) => {
            const todoId = todo.id && todo.id.trim() ? todo.id.trim() : crypto.randomUUID();
            const existing = existingTodoMap.get(todoId);

            let kanbanColumnId: string;
            let completed: boolean;
            if (todo.kanbanColumnId && kanbanColMap.has(todo.kanbanColumnId)) {
              kanbanColumnId = todo.kanbanColumnId;
              completed = kanbanColMap.get(kanbanColumnId)!.isDone;
            } else {
              completed = Boolean(todo.completed);
              kanbanColumnId = resolveKanbanColumnId(
                kanbanColumns,
                completed,
                existing?.kanban_column_id
              );
            }

            let kanbanOrder: number;
            if (typeof todo.kanbanOrder === 'number' && Number.isFinite(todo.kanbanOrder)) {
              kanbanOrder = Math.max(0, Math.trunc(todo.kanbanOrder));
            } else if (existing && existing.kanban_column_id === kanbanColumnId) {
              kanbanOrder = Number(existing.kanban_order ?? 0);
            } else {
              const nextOrder = nextOrdersByCol.get(kanbanColumnId) ?? 0;
              kanbanOrder = nextOrder;
              nextOrdersByCol.set(kanbanColumnId, nextOrder + 1);
            }

            const completedBy = completed
              ? buildUserSnapshot(
                  todo.completedBy?.id,
                  todo.completedBy?.name,
                  todo.completedBy?.icon,
                  todo.completedBy?.color
                )
              : null;
            const completedAt = completed
              ? (existing?.completed ? existing.completed_at : null) ?? now
              : null;
            const todoTargetDate =
              todo.targetDate !== undefined
                ? todo.targetDate && isValidDateString(todo.targetDate)
                  ? todo.targetDate
                  : null
                : existing?.target_date ?? null;
            const todoSubAreaPath =
              todo.subAreaPath !== undefined
                ? normalizeSubAreaPath(todo.subAreaPath, area.name, area.shortName)
                : existing?.sub_area_path ?? '';
            const geomCols = resolveTodoGeometryColumnsForInsert({
              inputGeometry: todo.geometry,
              inputSource: todo.geometrySource,
              existingRow: existing,
            });
            insertTodo.run(
              todoId,
              area.code,
              todo.title.trim(),
              completed ? 1 : 0,
              todo.memo ?? '',
              index,
              kanbanColumnId,
              kanbanOrder,
              completedBy?.id ?? null,
              completedBy?.name ?? null,
              completedBy?.icon ?? null,
              completedBy?.color ?? null,
              completedAt,
              todoTargetDate,
              todoSubAreaPath,
              geomCols.geometryJson,
              geomCols.geometrySource,
              geomCols.bbox ? geomCols.bbox[0] : null,
              geomCols.bbox ? geomCols.bbox[1] : null,
              geomCols.bbox ? geomCols.bbox[2] : null,
              geomCols.bbox ? geomCols.bbox[3] : null
            );
            saveOrRestoreTodoSubTodos(
              db,
              todoId,
              todo.subTodos,
              preservedSubTodos,
              completed
            );
          });
          restoreTodoFeatureChecks(db, preservedChecks);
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
        .prepare('SELECT color, is_target, target_date FROM area_records WHERE area_code = ?')
        .get(area.code) as
        | { color: string | null; is_target: number; target_date: string | null }
        | undefined;
      const todoCountRow = db
        .prepare('SELECT COUNT(*) AS count FROM area_todos WHERE area_code = ?')
        .get(area.code) as { count: number };
      const hasAreaSettings =
        Boolean(existingRecord?.color) ||
        Boolean(existingRecord?.is_target) ||
        Boolean(existingRecord?.target_date) ||
        Number(todoCountRow?.count ?? 0) > 0;

      db.exec('BEGIN IMMEDIATE');
      try {
        if (hasAreaSettings) {
          db.prepare(
            `UPDATE area_records
             SET manual_completed = 0, updated_at = '', memo = '',
                 updated_by_id = NULL, updated_by_name = NULL, updated_by_icon = NULL, updated_by_color = NULL
             WHERE area_code = ?`
          ).run(area.code);
          const kanbanColumns = readKanbanColumnsFromDb(db);
          const resetColId = resolveKanbanColumnId(kanbanColumns, false);
          db.prepare(
            `UPDATE area_todos
             SET completed = 0, memo = '', kanban_column_id = ?,
                 completed_by_id = NULL, completed_by_name = NULL, completed_by_icon = NULL, completed_by_color = NULL
             WHERE area_code = ?`
          ).run(resetColId, area.code);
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
  deleteProjectGisDir(dataDir, projectId);
  return true;
}

export type GisMutationResult =
  | { status: 'ok'; project: ProjectDetail }
  | { status: 'not_found' };

export async function createGisLayer(
  dataDir: string,
  projectId: string,
  input: CreateGisLayerInput
): Promise<GisMutationResult> {
  if (!isValidProjectId(projectId)) {
    return { status: 'not_found' };
  }
  const dbPath = getProjectDbPath(dataDir, projectId);
  if (!fs.existsSync(dbPath)) {
    return { status: 'not_found' };
  }

  const id = crypto.randomUUID();
  const storageType: GisStorageType =
    input.storageType === 'sqlite' || input.storageType === 'flatgeobuf'
      ? input.storageType
      : !input.todoSyncEnabled &&
        input.features.length >= EXTERNAL_GIS_STORAGE_THRESHOLD
      ? 'flatgeobuf'
      : 'sqlite';

  const externalPath =
    storageType === 'flatgeobuf'
      ? getGisExternalRelativePath(projectId, id)
      : null;
  const featureCount = input.features.length;
  const bbox = computeFeaturesBBox(input.features);

  if (storageType === 'flatgeobuf' && externalPath) {
    writeFlatGeobufFeatures(dataDir, externalPath, input.features);
  }

  const dbResult = withProjectDb<GisMutationResult>(
    dataDir,
    projectId,
    (db) => {
      const meta = db
        .prepare('SELECT id FROM project_meta LIMIT 1')
        .get() as { id: string } | undefined;
      if (!meta) {
        return { status: 'not_found' };
      }

      const now = new Date().toISOString();
      const name = input.name.trim().slice(0, 100);
      const color = isValidHexColor(input.color) ? input.color : '#ef4444';
      const opacity =
        typeof input.opacity === 'number' && Number.isFinite(input.opacity)
          ? Math.min(1, Math.max(0.1, input.opacity))
          : 0.75;
      const visible = input.visible === false ? 0 : 1;
      const showLabels = input.showLabels ? 1 : 0;
      const labelProperty = (input.labelProperty ?? 'name').trim().slice(0, 100);
      const todoSyncEnabled = input.todoSyncEnabled ? 1 : 0;
      const completedColor = isValidHexColor(input.completedColor)
        ? input.completedColor
        : '#22c55e';
      const todoMatchProperty = (input.todoMatchProperty ?? '').trim().slice(0, 100);

      const maxOrderRow = db
        .prepare('SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM gis_layers')
        .get() as { max_order: number };
      const sortOrder = Number(maxOrderRow?.max_order ?? -1) + 1;

      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(
          `INSERT INTO gis_layers (
             id, name, color, opacity, visible, show_labels, label_property,
             todo_sync_enabled, completed_color, todo_match_property,
             storage_type, external_path, feature_count,
             bbox_min_lng, bbox_min_lat, bbox_max_lng, bbox_max_lat,
             features_json, sort_order, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?)`
        ).run(
          id,
          name,
          color,
          opacity,
          visible,
          showLabels,
          labelProperty,
          todoSyncEnabled,
          completedColor,
          todoMatchProperty,
          storageType,
          externalPath,
          featureCount,
          bbox ? bbox[0] : null,
          bbox ? bbox[1] : null,
          bbox ? bbox[2] : null,
          bbox ? bbox[3] : null,
          sortOrder,
          now
        );
        if (storageType === 'sqlite') {
          insertSqliteGisFeatures(db, id, input.features);
        }
        db.prepare('UPDATE project_meta SET updated_at = ? WHERE id = ?').run(now, meta.id);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        if (externalPath) {
          deleteFlatGeobufFile(dataDir, externalPath);
        }
        throw err;
      }

      const detail = readProjectDetailFromDb(db);
      return detail ? { status: 'ok', project: detail } : { status: 'not_found' };
    },
    { requireExistingMeta: true }
  );

  if (dbResult.status !== 'ok') {
    if (externalPath) {
      deleteFlatGeobufFile(dataDir, externalPath);
    }
    return dbResult;
  }

  return {
    status: 'ok',
    project: await hydrateProjectExternalGisLayers(dataDir, dbResult.project),
  };
}

export async function updateGisLayer(
  dataDir: string,
  projectId: string,
  layerId: string,
  input: UpdateGisLayerInput
): Promise<GisMutationResult> {
  if (!isValidProjectId(projectId) || !isValidProjectId(layerId)) {
    return { status: 'not_found' };
  }
  const dbPath = getProjectDbPath(dataDir, projectId);
  if (!fs.existsSync(dbPath)) {
    return { status: 'not_found' };
  }

  const preRead = withProjectDb(
    dataDir,
    projectId,
    (db) => {
      const existing = db
        .prepare(
          `SELECT id, storage_type, external_path
           FROM gis_layers WHERE id = ?`
        )
        .get(layerId) as
        | { id: string; storage_type: string; external_path: string | null }
        | undefined;
      if (!existing) return null;
      const currentStorage: GisStorageType =
        existing.storage_type === 'flatgeobuf' ? 'flatgeobuf' : 'sqlite';
      const sqliteFeatures =
        currentStorage === 'sqlite' && input.storageType === 'flatgeobuf'
          ? readSqliteGisFeatures(db, layerId)
          : null;
      return {
        currentStorage,
        externalPath: existing.external_path,
        sqliteFeatures,
      };
    },
    { requireExistingMeta: true }
  );

  if (!preRead) {
    return { status: 'not_found' };
  }

  const targetStorage: GisStorageType =
    input.storageType === 'sqlite' || input.storageType === 'flatgeobuf'
      ? input.storageType
      : preRead.currentStorage;

  let convertedFeatures: GisFeature[] | null = null;
  let newExternalPath: string | null = preRead.externalPath;

  if (targetStorage !== preRead.currentStorage) {
    if (targetStorage === 'flatgeobuf') {
      convertedFeatures = preRead.sqliteFeatures ?? [];
      newExternalPath = getGisExternalRelativePath(projectId, layerId);
      writeFlatGeobufFeatures(dataDir, newExternalPath, convertedFeatures);
    } else {
      convertedFeatures = preRead.externalPath
        ? await readFlatGeobufFeatures(dataDir, preRead.externalPath)
        : [];
      newExternalPath = null;
    }
  }

  const dbResult = withProjectDb<GisMutationResult>(
    dataDir,
    projectId,
    (db) => {
      const meta = db
        .prepare('SELECT id FROM project_meta LIMIT 1')
        .get() as { id: string } | undefined;
      const existing = db
        .prepare(
          `SELECT id, name, color, opacity, visible, show_labels, label_property,
                  todo_sync_enabled, completed_color, todo_match_property,
                  storage_type, external_path, feature_count,
                  bbox_min_lng, bbox_min_lat, bbox_max_lng, bbox_max_lat
           FROM gis_layers WHERE id = ?`
        )
        .get(layerId) as
        | {
            id: string;
            name: string;
            color: string;
            opacity: number;
            visible: number;
            show_labels: number;
            label_property: string;
            todo_sync_enabled: number;
            completed_color: string;
            todo_match_property: string;
            storage_type: string;
            external_path: string | null;
            feature_count: number;
            bbox_min_lng: number | null;
            bbox_min_lat: number | null;
            bbox_max_lng: number | null;
            bbox_max_lat: number | null;
          }
        | undefined;
      if (!meta || !existing) {
        return { status: 'not_found' };
      }

      const nextName =
        input.name !== undefined ? input.name.trim().slice(0, 100) : existing.name;
      const nextColor =
        input.color !== undefined && isValidHexColor(input.color)
          ? input.color
          : existing.color;
      const nextOpacity =
        input.opacity !== undefined && Number.isFinite(input.opacity)
          ? Math.min(1, Math.max(0.1, input.opacity))
          : existing.opacity;
      const nextVisible =
        input.visible !== undefined ? (input.visible ? 1 : 0) : existing.visible;
      const nextShowLabels =
        input.showLabels !== undefined
          ? input.showLabels
            ? 1
            : 0
          : existing.show_labels;
      const nextLabelProperty =
        input.labelProperty !== undefined
          ? input.labelProperty.trim().slice(0, 100)
          : existing.label_property;
      const nextTodoSyncEnabled =
        input.todoSyncEnabled !== undefined
          ? input.todoSyncEnabled
            ? 1
            : 0
          : existing.todo_sync_enabled;
      const nextCompletedColor =
        input.completedColor !== undefined && isValidHexColor(input.completedColor)
          ? input.completedColor
          : existing.completed_color;
      const nextTodoMatchProperty =
        input.todoMatchProperty !== undefined
          ? input.todoMatchProperty.trim().slice(0, 100)
          : existing.todo_match_property;
      const now = new Date().toISOString();

      let nextFeatureCount = existing.feature_count;
      let nextBBox = rowToBBox(existing);
      if (convertedFeatures !== null) {
        nextFeatureCount = convertedFeatures.length;
        nextBBox = computeFeaturesBBox(convertedFeatures);
      }

      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(
          `UPDATE gis_layers
           SET name = ?, color = ?, opacity = ?, visible = ?, show_labels = ?, label_property = ?,
               todo_sync_enabled = ?, completed_color = ?, todo_match_property = ?,
               storage_type = ?, external_path = ?, feature_count = ?,
               bbox_min_lng = ?, bbox_min_lat = ?, bbox_max_lng = ?, bbox_max_lat = ?
           WHERE id = ?`
        ).run(
          nextName,
          nextColor,
          nextOpacity,
          nextVisible,
          nextShowLabels,
          nextLabelProperty,
          nextTodoSyncEnabled,
          nextCompletedColor,
          nextTodoMatchProperty,
          targetStorage,
          newExternalPath,
          nextFeatureCount,
          nextBBox ? nextBBox[0] : null,
          nextBBox ? nextBBox[1] : null,
          nextBBox ? nextBBox[2] : null,
          nextBBox ? nextBBox[3] : null,
          layerId
        );

        if (convertedFeatures !== null) {
          db.prepare('DELETE FROM gis_features WHERE layer_id = ?').run(layerId);
          if (targetStorage === 'sqlite') {
            insertSqliteGisFeatures(db, layerId, convertedFeatures);
          }
        }

        db.prepare('UPDATE project_meta SET updated_at = ? WHERE id = ?').run(now, meta.id);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        if (targetStorage === 'flatgeobuf' && newExternalPath) {
          deleteFlatGeobufFile(dataDir, newExternalPath);
        }
        throw err;
      }

      const detail = readProjectDetailFromDb(db);
      return detail ? { status: 'ok', project: detail } : { status: 'not_found' };
    },
    { requireExistingMeta: true }
  );

  if (dbResult.status !== 'ok') {
    if (
      targetStorage === 'flatgeobuf' &&
      targetStorage !== preRead.currentStorage &&
      newExternalPath
    ) {
      deleteFlatGeobufFile(dataDir, newExternalPath);
    }
    return dbResult;
  }

  if (
    targetStorage === 'sqlite' &&
    preRead.currentStorage === 'flatgeobuf' &&
    preRead.externalPath
  ) {
    deleteFlatGeobufFile(dataDir, preRead.externalPath);
  }

  return {
    status: 'ok',
    project: await hydrateProjectExternalGisLayers(dataDir, dbResult.project),
  };
}

export async function deleteGisLayer(
  dataDir: string,
  projectId: string,
  layerId: string
): Promise<GisMutationResult> {
  if (!isValidProjectId(projectId) || !isValidProjectId(layerId)) {
    return { status: 'not_found' };
  }
  const dbPath = getProjectDbPath(dataDir, projectId);
  if (!fs.existsSync(dbPath)) {
    return { status: 'not_found' };
  }

  let deletedExternalPath: string | null = null;
  const dbResult = withProjectDb<GisMutationResult>(
    dataDir,
    projectId,
    (db) => {
      const meta = db
        .prepare('SELECT id FROM project_meta LIMIT 1')
        .get() as { id: string } | undefined;
      if (!meta) {
        return { status: 'not_found' };
      }

      const existing = db
        .prepare('SELECT external_path FROM gis_layers WHERE id = ?')
        .get(layerId) as { external_path: string | null } | undefined;
      if (!existing) {
        return { status: 'not_found' };
      }
      deletedExternalPath = existing.external_path;

      const now = new Date().toISOString();
      db.exec('BEGIN IMMEDIATE');
      try {
        const info = db.prepare('DELETE FROM gis_layers WHERE id = ?').run(layerId);
        if (info.changes === 0) {
          db.exec('ROLLBACK');
          return { status: 'not_found' };
        }
        db.prepare('UPDATE project_meta SET updated_at = ? WHERE id = ?').run(now, meta.id);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      const detail = readProjectDetailFromDb(db);
      return detail ? { status: 'ok', project: detail } : { status: 'not_found' };
    },
    { requireExistingMeta: true }
  );

  if (dbResult.status !== 'ok') {
    return dbResult;
  }

  if (deletedExternalPath) {
    deleteFlatGeobufFile(dataDir, deletedExternalPath);
  }

  return {
    status: 'ok',
    project: await hydrateProjectExternalGisLayers(dataDir, dbResult.project),
  };
}

export type KanbanMoveResult =
  | { status: 'ok'; project: ProjectDetail }
  | { status: 'not_found' }
  | { status: 'todo_not_found' }
  | { status: 'invalid_column' };

export function moveKanbanTodo(
  dataDir: string,
  projectId: string,
  input: MoveKanbanTodoInput
): KanbanMoveResult {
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
        .prepare('SELECT id FROM project_meta LIMIT 1')
        .get() as { id: string } | undefined;
      if (!meta) {
        return { status: 'not_found' };
      }

      const columns = readKanbanColumnsFromDb(db);
      const targetCol = columns.find((c) => c.id === input.targetColumnId);
      if (!targetCol) {
        return { status: 'invalid_column' };
      }

      const todoRow = db
        .prepare(
          `SELECT id, kanban_column_id, completed, completed_at,
                  completed_by_id, completed_by_name, completed_by_icon, completed_by_color
           FROM area_todos WHERE id = ?`
        )
        .get(input.todoId) as
        | {
            id: string;
            kanban_column_id: string | null;
            completed: number;
            completed_at: string | null;
            completed_by_id: string | null;
            completed_by_name: string | null;
            completed_by_icon: string | null;
            completed_by_color: string | null;
          }
        | undefined;

      if (!todoRow) {
        return { status: 'todo_not_found' };
      }

      const sourceColId =
        todoRow.kanban_column_id ??
        resolveKanbanColumnId(columns, Boolean(todoRow.completed));

      const targetListRows = db
        .prepare(
          `SELECT id FROM area_todos
           WHERE kanban_column_id = ? AND id != ?
           ORDER BY kanban_order ASC, area_code ASC, sort_order ASC`
        )
        .all(targetCol.id, input.todoId) as Array<{ id: string }>;

      const targetIds = targetListRows.map((r) => r.id);
      const clampedIndex = Math.max(
        0,
        Math.min(
          Number.isFinite(input.targetIndex) ? Math.trunc(input.targetIndex) : targetIds.length,
          targetIds.length
        )
      );
      targetIds.splice(clampedIndex, 0, input.todoId);

      const nextCompleted = targetCol.isDone ? 1 : 0;
      let completedBy: UserSnapshot | null = null;
      if (nextCompleted === 1) {
        if (input.actor !== undefined) {
          completedBy = input.actor
            ? buildUserSnapshot(
                input.actor.id,
                input.actor.name,
                input.actor.icon,
                input.actor.color
              )
            : null;
        } else {
          completedBy = buildUserSnapshot(
            todoRow.completed_by_id,
            todoRow.completed_by_name,
            todoRow.completed_by_icon,
            todoRow.completed_by_color
          );
        }
      }

      const now = new Date().toISOString();
      const nextCompletedAt =
        nextCompleted === 1
          ? todoRow.completed
            ? todoRow.completed_at ?? now
            : now
          : null;
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(
          `UPDATE area_todos
           SET kanban_column_id = ?, completed = ?,
               completed_by_id = ?, completed_by_name = ?, completed_by_icon = ?, completed_by_color = ?,
               completed_at = ?
           WHERE id = ?`
        ).run(
          targetCol.id,
          nextCompleted,
          completedBy?.id ?? null,
          completedBy?.name ?? null,
          completedBy?.icon ?? null,
          completedBy?.color ?? null,
          nextCompletedAt,
          input.todoId
        );

        const updateOrder = db.prepare('UPDATE area_todos SET kanban_order = ? WHERE id = ?');
        targetIds.forEach((id, idx) => {
          updateOrder.run(idx, id);
        });

        if (sourceColId !== targetCol.id) {
          const sourceListRows = db
            .prepare(
              `SELECT id FROM area_todos
               WHERE kanban_column_id = ?
               ORDER BY kanban_order ASC, area_code ASC, sort_order ASC`
            )
            .all(sourceColId) as Array<{ id: string }>;
          sourceListRows.forEach((row, idx) => {
            updateOrder.run(idx, row.id);
          });
        }

        db.prepare('UPDATE project_meta SET updated_at = ? WHERE id = ?').run(now, meta.id);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      const detail = readProjectDetailFromDb(db);
      return detail ? { status: 'ok', project: detail } : { status: 'not_found' };
    },
    { requireExistingMeta: true }
  );
}

export async function upsertGisLayerFeature(
  dataDir: string,
  projectId: string,
  layerId: string,
  feature: GisFeature
): Promise<GisMutationResult> {
  if (!isValidProjectId(projectId) || !isValidProjectId(layerId)) {
    return { status: 'not_found' };
  }
  const dbPath = getProjectDbPath(dataDir, projectId);
  if (!fs.existsSync(dbPath)) {
    return { status: 'not_found' };
  }

  const layerInfo = withProjectDb(
    dataDir,
    projectId,
    (db) => {
      const row = db
        .prepare('SELECT storage_type, external_path FROM gis_layers WHERE id = ?')
        .get(layerId) as
        | { storage_type: string; external_path: string | null }
        | undefined;
      return row ?? null;
    },
    { requireExistingMeta: true }
  );

  if (!layerInfo) {
    return { status: 'not_found' };
  }

  const storageType: GisStorageType =
    layerInfo.storage_type === 'flatgeobuf' ? 'flatgeobuf' : 'sqlite';

  if (storageType === 'flatgeobuf') {
    const relPath =
      layerInfo.external_path ?? getGisExternalRelativePath(projectId, layerId);
    const features = await readFlatGeobufFeatures(dataDir, relPath);
    const existingIdx = features.findIndex((f) => f.id === feature.id);
    if (existingIdx >= 0) {
      features[existingIdx] = feature;
    } else {
      features.push(feature);
    }
    writeFlatGeobufFeatures(dataDir, relPath, features);
    const nextBBox = computeFeaturesBBox(features);

    const dbResult = withProjectDb<GisMutationResult>(
      dataDir,
      projectId,
      (db) => {
        const meta = db
          .prepare('SELECT id FROM project_meta LIMIT 1')
          .get() as { id: string } | undefined;
        if (!meta) return { status: 'not_found' };
        const now = new Date().toISOString();
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare(
            `UPDATE gis_layers
             SET external_path = ?, feature_count = ?,
                 bbox_min_lng = ?, bbox_min_lat = ?, bbox_max_lng = ?, bbox_max_lat = ?
             WHERE id = ?`
          ).run(
            relPath,
            features.length,
            nextBBox ? nextBBox[0] : null,
            nextBBox ? nextBBox[1] : null,
            nextBBox ? nextBBox[2] : null,
            nextBBox ? nextBBox[3] : null,
            layerId
          );
          db.prepare('UPDATE project_meta SET updated_at = ? WHERE id = ?').run(now, meta.id);
          db.exec('COMMIT');
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
        const detail = readProjectDetailFromDb(db);
        return detail ? { status: 'ok', project: detail } : { status: 'not_found' };
      },
      { requireExistingMeta: true }
    );

    if (dbResult.status !== 'ok') return dbResult;
    return {
      status: 'ok',
      project: await hydrateProjectExternalGisLayers(dataDir, dbResult.project),
    };
  }

  const dbResult = withProjectDb<GisMutationResult>(
    dataDir,
    projectId,
    (db) => {
      const meta = db
        .prepare('SELECT id FROM project_meta LIMIT 1')
        .get() as { id: string } | undefined;
      if (!meta) {
        return { status: 'not_found' };
      }

      const layerRow = db
        .prepare('SELECT id FROM gis_layers WHERE id = ?')
        .get(layerId) as { id: string } | undefined;
      if (!layerRow) {
        return { status: 'not_found' };
      }

      const normalizedGeom = normalizeGeometry(feature.geometry);
      if (!normalizedGeom) {
        return { status: 'not_found' };
      }
      const bbox = computeGeometryBBox(normalizedGeom);
      const maxOrderRow = db
        .prepare(
          'SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM gis_features WHERE layer_id = ?'
        )
        .get(layerId) as { max_order: number };
      const nextSortOrder = Number(maxOrderRow?.max_order ?? -1) + 1;
      const now = new Date().toISOString();

      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(
          `INSERT INTO gis_features (
             id, layer_id, geometry_type,
             bbox_min_lng, bbox_min_lat, bbox_max_lng, bbox_max_lat,
             geometry_json, properties_json, sort_order
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(layer_id, id) DO UPDATE SET
             geometry_type = excluded.geometry_type,
             bbox_min_lng = excluded.bbox_min_lng,
             bbox_min_lat = excluded.bbox_min_lat,
             bbox_max_lng = excluded.bbox_max_lng,
             bbox_max_lat = excluded.bbox_max_lat,
             geometry_json = excluded.geometry_json,
             properties_json = excluded.properties_json`
        ).run(
          feature.id,
          layerId,
          normalizedGeom.type,
          bbox ? bbox[0] : null,
          bbox ? bbox[1] : null,
          bbox ? bbox[2] : null,
          bbox ? bbox[3] : null,
          JSON.stringify(normalizedGeom),
          JSON.stringify(feature.properties ?? {}),
          nextSortOrder
        );
        refreshSqliteLayerStats(db, layerId);
        db.prepare('UPDATE project_meta SET updated_at = ? WHERE id = ?').run(now, meta.id);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      const detail = readProjectDetailFromDb(db);
      return detail ? { status: 'ok', project: detail } : { status: 'not_found' };
    },
    { requireExistingMeta: true }
  );

  if (dbResult.status !== 'ok') return dbResult;
  return {
    status: 'ok',
    project: await hydrateProjectExternalGisLayers(dataDir, dbResult.project),
  };
}

export async function deleteGisLayerFeature(
  dataDir: string,
  projectId: string,
  layerId: string,
  featureId: string
): Promise<GisMutationResult> {
  if (!isValidProjectId(projectId) || !isValidProjectId(layerId)) {
    return { status: 'not_found' };
  }
  const dbPath = getProjectDbPath(dataDir, projectId);
  if (!fs.existsSync(dbPath)) {
    return { status: 'not_found' };
  }

  const layerInfo = withProjectDb(
    dataDir,
    projectId,
    (db) => {
      const row = db
        .prepare('SELECT storage_type, external_path FROM gis_layers WHERE id = ?')
        .get(layerId) as
        | { storage_type: string; external_path: string | null }
        | undefined;
      return row ?? null;
    },
    { requireExistingMeta: true }
  );

  if (!layerInfo) {
    return { status: 'not_found' };
  }

  const storageType: GisStorageType =
    layerInfo.storage_type === 'flatgeobuf' ? 'flatgeobuf' : 'sqlite';

  if (storageType === 'flatgeobuf') {
    if (!layerInfo.external_path) {
      return { status: 'not_found' };
    }
    const features = await readFlatGeobufFeatures(dataDir, layerInfo.external_path);
    const nextFeatures = features.filter((f) => f.id !== featureId);
    if (nextFeatures.length === features.length) {
      return { status: 'not_found' };
    }
    writeFlatGeobufFeatures(dataDir, layerInfo.external_path, nextFeatures);
    const nextBBox = computeFeaturesBBox(nextFeatures);

    const dbResult = withProjectDb<GisMutationResult>(
      dataDir,
      projectId,
      (db) => {
        const meta = db
          .prepare('SELECT id FROM project_meta LIMIT 1')
          .get() as { id: string } | undefined;
        if (!meta) return { status: 'not_found' };
        const now = new Date().toISOString();
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare(
            `UPDATE gis_layers
             SET feature_count = ?,
                 bbox_min_lng = ?, bbox_min_lat = ?, bbox_max_lng = ?, bbox_max_lat = ?
             WHERE id = ?`
          ).run(
            nextFeatures.length,
            nextBBox ? nextBBox[0] : null,
            nextBBox ? nextBBox[1] : null,
            nextBBox ? nextBBox[2] : null,
            nextBBox ? nextBBox[3] : null,
            layerId
          );
          db.prepare(
            'DELETE FROM todo_feature_checks WHERE layer_id = ? AND feature_id = ?'
          ).run(layerId, featureId);
          db.prepare('UPDATE project_meta SET updated_at = ? WHERE id = ?').run(now, meta.id);
          db.exec('COMMIT');
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
        const detail = readProjectDetailFromDb(db);
        return detail ? { status: 'ok', project: detail } : { status: 'not_found' };
      },
      { requireExistingMeta: true }
    );

    if (dbResult.status !== 'ok') return dbResult;
    return {
      status: 'ok',
      project: await hydrateProjectExternalGisLayers(dataDir, dbResult.project),
    };
  }

  const dbResult = withProjectDb<GisMutationResult>(
    dataDir,
    projectId,
    (db) => {
      const meta = db
        .prepare('SELECT id FROM project_meta LIMIT 1')
        .get() as { id: string } | undefined;
      if (!meta) {
        return { status: 'not_found' };
      }

      const now = new Date().toISOString();
      db.exec('BEGIN IMMEDIATE');
      try {
        const info = db
          .prepare('DELETE FROM gis_features WHERE layer_id = ? AND id = ?')
          .run(layerId, featureId);
        if (info.changes === 0) {
          db.exec('ROLLBACK');
          return { status: 'not_found' };
        }
        db.prepare(
          'DELETE FROM todo_feature_checks WHERE layer_id = ? AND feature_id = ?'
        ).run(layerId, featureId);
        refreshSqliteLayerStats(db, layerId);
        db.prepare('UPDATE project_meta SET updated_at = ? WHERE id = ?').run(now, meta.id);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      const detail = readProjectDetailFromDb(db);
      return detail ? { status: 'ok', project: detail } : { status: 'not_found' };
    },
    { requireExistingMeta: true }
  );

  if (dbResult.status !== 'ok') return dbResult;
  return {
    status: 'ok',
    project: await hydrateProjectExternalGisLayers(dataDir, dbResult.project),
  };
}

export type GisFeatureQueryOutcome =
  | { status: 'ok'; result: GisFeatureQueryResult }
  | { status: 'not_found' };

export async function queryGisLayerFeatures(
  dataDir: string,
  projectId: string,
  layerId: string,
  query: GisFeatureQueryParams
): Promise<GisFeatureQueryOutcome> {
  if (!isValidProjectId(projectId) || !isValidProjectId(layerId)) {
    return { status: 'not_found' };
  }
  const dbPath = getProjectDbPath(dataDir, projectId);
  if (!fs.existsSync(dbPath)) {
    return { status: 'not_found' };
  }

  const dbSnapshot = withProjectDb(
    dataDir,
    projectId,
    (db) => {
      const layerRow = db
        .prepare(
          `SELECT id, storage_type, external_path, feature_count,
                  bbox_min_lng, bbox_min_lat, bbox_max_lng, bbox_max_lat
           FROM gis_layers WHERE id = ?`
        )
        .get(layerId) as
        | {
            id: string;
            storage_type: string;
            external_path: string | null;
            feature_count: number;
            bbox_min_lng: number | null;
            bbox_min_lat: number | null;
            bbox_max_lng: number | null;
            bbox_max_lat: number | null;
          }
        | undefined;
      if (!layerRow) return null;

      const storageType: GisStorageType =
        layerRow.storage_type === 'flatgeobuf' ? 'flatgeobuf' : 'sqlite';
      const totalCount = Number(layerRow.feature_count ?? 0);
      const layerBBox = rowToBBox(layerRow);

      if (query.bbox && layerBBox && !bboxesIntersect(layerBBox, query.bbox)) {
        return {
          storageType,
          externalPath: layerRow.external_path,
          totalCount,
          candidates: [] as GisFeature[],
          earlyEmpty: true,
        };
      }

      if (storageType === 'flatgeobuf') {
        return {
          storageType,
          externalPath: layerRow.external_path,
          totalCount,
          candidates: null as GisFeature[] | null,
          earlyEmpty: false,
        };
      }

      const conditions = ['layer_id = ?'];
      const params: Array<string | number> = [layerId];
      if (query.bbox) {
        conditions.push(
          'bbox_max_lng >= ? AND bbox_min_lng <= ? AND bbox_max_lat >= ? AND bbox_min_lat <= ?'
        );
        params.push(query.bbox[0], query.bbox[2], query.bbox[1], query.bbox[3]);
      }
      if (query.geometryType) {
        conditions.push('geometry_type = ?');
        params.push(query.geometryType);
      }

      const rows = db
        .prepare(
          `SELECT id, geometry_json, properties_json
           FROM gis_features
           WHERE ${conditions.join(' AND ')}
           ORDER BY sort_order ASC`
        )
        .all(...params) as Array<{
        id: string;
        geometry_json: string;
        properties_json: string;
      }>;

      const candidates: GisFeature[] = [];
      for (const r of rows) {
        try {
          const geom = normalizeGeometry(JSON.parse(r.geometry_json));
          if (!geom) continue;
          let props: Record<string, unknown> = {};
          try {
            const parsedProps = JSON.parse(r.properties_json);
            if (
              parsedProps &&
              typeof parsedProps === 'object' &&
              !Array.isArray(parsedProps)
            ) {
              props = parsedProps as Record<string, unknown>;
            }
          } catch {
            props = {};
          }
          candidates.push({ id: r.id, geometry: geom, properties: props });
        } catch {
          // Skip malformed
        }
      }

      return {
        storageType,
        externalPath: null,
        totalCount,
        candidates,
        earlyEmpty: false,
      };
    },
    { requireExistingMeta: true }
  );

  if (!dbSnapshot) {
    return { status: 'not_found' };
  }

  let candidates: GisFeature[];
  if (dbSnapshot.earlyEmpty) {
    candidates = [];
  } else if (dbSnapshot.candidates !== null) {
    candidates = dbSnapshot.candidates;
  } else {
    const raw = dbSnapshot.externalPath
      ? await readFlatGeobufFeatures(dataDir, dbSnapshot.externalPath, query.bbox)
      : [];
    candidates = query.geometryType
      ? raw.filter((f) => f.geometry.type === query.geometryType)
      : raw;
  }

  const propKey = query.propertyKey?.trim();
  const propVal = query.propertyValue;
  const searchQ = query.q?.trim().toLowerCase();

  const filtered = candidates.filter((feat) => {
    if (propKey) {
      if (!(propKey in feat.properties)) return false;
      const val = feat.properties[propKey];
      if (val === undefined || val === null) return false;
      if (propVal !== undefined && String(val) !== propVal) return false;
    }
    if (searchQ) {
      const idMatch = feat.id.toLowerCase().includes(searchQ);
      const propMatch = Object.values(feat.properties).some((v) =>
        v !== null && v !== undefined && String(v).toLowerCase().includes(searchQ)
      );
      if (!idMatch && !propMatch) return false;
    }
    return true;
  });

  const matchedCount = filtered.length;
  const offset =
    typeof query.offset === 'number' && Number.isFinite(query.offset) && query.offset >= 0
      ? Math.floor(query.offset)
      : 0;
  const limit =
    typeof query.limit === 'number' && Number.isFinite(query.limit) && query.limit > 0
      ? Math.min(10000, Math.floor(query.limit))
      : undefined;

  const sliced =
    limit !== undefined
      ? filtered.slice(offset, offset + limit)
      : offset > 0
      ? filtered.slice(offset)
      : filtered;

  return {
    status: 'ok',
    result: {
      layerId,
      storageType: dbSnapshot.storageType,
      totalCount: dbSnapshot.totalCount,
      matchedCount,
      features: sliced,
    },
  };
}

export type GisExportOutcome =
  | { status: 'ok'; layerName: string; bytes: Uint8Array }
  | { status: 'not_found' };

export async function exportGisLayerFlatGeobuf(
  dataDir: string,
  projectId: string,
  layerId: string
): Promise<GisExportOutcome> {
  if (!isValidProjectId(projectId) || !isValidProjectId(layerId)) {
    return { status: 'not_found' };
  }
  const dbPath = getProjectDbPath(dataDir, projectId);
  if (!fs.existsSync(dbPath)) {
    return { status: 'not_found' };
  }

  const info = withProjectDb(
    dataDir,
    projectId,
    (db) => {
      const row = db
        .prepare('SELECT name, storage_type, external_path FROM gis_layers WHERE id = ?')
        .get(layerId) as
        | { name: string; storage_type: string; external_path: string | null }
        | undefined;
      if (!row) return null;
      const storageType: GisStorageType =
        row.storage_type === 'flatgeobuf' ? 'flatgeobuf' : 'sqlite';
      const sqliteFeatures =
        storageType === 'sqlite' ? readSqliteGisFeatures(db, layerId) : null;
      return {
        name: row.name,
        storageType,
        externalPath: row.external_path,
        sqliteFeatures,
      };
    },
    { requireExistingMeta: true }
  );

  if (!info) {
    return { status: 'not_found' };
  }

  const features =
    info.storageType === 'flatgeobuf' && info.externalPath
      ? await readFlatGeobufFeatures(dataDir, info.externalPath)
      : info.sqliteFeatures ?? [];

  const bytes = serializeFeaturesToFlatGeobuf(features, {
    includeInternalMetadata: false,
  });
  return {
    status: 'ok',
    layerName: info.name,
    bytes,
  };
}

export async function bulkDeleteProjectTodos(
  dataDir: string,
  projectId: string,
  input: BulkDeleteTodosInput
): Promise<{ project: ProjectDetail; deletedCount: number } | null> {
  if (!isValidProjectId(projectId)) {
    return null;
  }
  const dbPath = getProjectDbPath(dataDir, projectId);
  if (!fs.existsSync(dbPath)) {
    return null;
  }

  const normalizedIds = Array.isArray(input.todoIds)
    ? Array.from(
        new Set(
          input.todoIds
            .filter((id): id is string => typeof id === 'string')
            .map((id) => id.trim())
            .filter(Boolean)
        )
      )
    : [];
  const deleteAll = Boolean(input.deleteAll);

  if (!deleteAll && normalizedIds.length === 0) {
    const project = await getProjectAsync(dataDir, projectId);
    if (!project) return null;
    return { project, deletedCount: 0 };
  }

  const dbResult = withProjectDb(
    dataDir,
    projectId,
    (db) => {
      const now = new Date().toISOString();
      let deletedIdSet = new Set<string>();
      const externalLayers: Array<{ id: string; externalPath: string }> = [];

      db.exec('BEGIN IMMEDIATE');
      try {
        if (deleteAll) {
          const allRows = db
            .prepare('SELECT id FROM area_todos')
            .all() as Array<{ id: string }>;
          deletedIdSet = new Set(allRows.map((r) => r.id));
          db.prepare('DELETE FROM area_todos').run();
        } else {
          const chunkSize = 400;
          for (let i = 0; i < normalizedIds.length; i += chunkSize) {
            const chunk = normalizedIds.slice(i, i + chunkSize);
            const placeholders = chunk.map(() => '?').join(', ');
            const foundRows = db
              .prepare(`SELECT id FROM area_todos WHERE id IN (${placeholders})`)
              .all(...chunk) as Array<{ id: string }>;
            for (const row of foundRows) {
              deletedIdSet.add(row.id);
            }
            db.prepare(`DELETE FROM area_todos WHERE id IN (${placeholders})`).run(
              ...chunk
            );
          }
        }

        if (deletedIdSet.size > 0) {
          // SQLite 保存の GIS 地物にある削除済み ToDo への todoId リンクのみ解除（地物自体は残す）
          const featureRows = db
            .prepare(
              `SELECT layer_id, id, properties_json
               FROM gis_features
               WHERE properties_json LIKE '%"todoId"%'`
            )
            .all() as Array<{
            layer_id: string;
            id: string;
            properties_json: string;
          }>;
          const updateFeatProps = db.prepare(
            'UPDATE gis_features SET properties_json = ? WHERE layer_id = ? AND id = ?'
          );
          for (const feat of featureRows) {
            try {
              const parsed = JSON.parse(feat.properties_json) as Record<
                string,
                unknown
              >;
              if (
                typeof parsed?.todoId === 'string' &&
                deletedIdSet.has(parsed.todoId)
              ) {
                const { todoId: _removed, ...rest } = parsed;
                updateFeatProps.run(
                  JSON.stringify(rest),
                  feat.layer_id,
                  feat.id
                );
              }
            } catch {
              // 不正JSONはスキップ
            }
          }

          const extRows = db
            .prepare(
              `SELECT id, external_path
               FROM gis_layers
               WHERE storage_type = 'flatgeobuf' AND external_path IS NOT NULL`
            )
            .all() as Array<{ id: string; external_path: string }>;
          for (const row of extRows) {
            externalLayers.push({ id: row.id, externalPath: row.external_path });
          }

          db.prepare('UPDATE project_meta SET updated_at = ? WHERE id = ?').run(
            now,
            projectId
          );
        }

        db.exec('COMMIT');
        return { deletedIdSet, externalLayers };
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    { requireExistingMeta: true }
  );

  if (!dbResult) {
    return null;
  }

  if (dbResult.deletedIdSet.size > 0 && dbResult.externalLayers.length > 0) {
    for (const layer of dbResult.externalLayers) {
      const features = await readFlatGeobufFeatures(dataDir, layer.externalPath);
      let changed = false;
      const nextFeatures = features.map((feat) => {
        if (
          typeof feat.properties?.todoId === 'string' &&
          dbResult.deletedIdSet.has(feat.properties.todoId)
        ) {
          changed = true;
          const { todoId: _removed, ...rest } = feat.properties;
          return { ...feat, properties: rest };
        }
        return feat;
      });
      if (changed) {
        writeFlatGeobufFeatures(dataDir, layer.externalPath, nextFeatures);
      }
    }
  }

  const project = await getProjectAsync(dataDir, projectId);
  if (!project) {
    return null;
  }
  return { project, deletedCount: dbResult.deletedIdSet.size };
}

export async function syncFeatureChecksForCompletedTodosAsync(
  dataDir: string,
  projectId: string,
  completedTodoIds: readonly string[]
): Promise<ProjectDetail | null> {
  if (!isValidProjectId(projectId)) {
    return null;
  }
  const project = await getProjectAsync(dataDir, projectId);
  if (!project) {
    return null;
  }
  const targetIdSet = new Set(
    completedTodoIds.map((id) => id.trim()).filter(Boolean)
  );
  if (targetIdSet.size === 0) {
    return project;
  }

  const completedParentIds: string[] = [];
  const pairsToMark: Array<{ todoId: string; layerId: string; featureId: string }> = [];
  for (const record of Object.values(project.records)) {
    for (const todo of record.todos) {
      if (!targetIdSet.has(todo.id) || !todo.completed) continue;
      completedParentIds.push(todo.id);
      const contained = getContainedSyncFeaturesForTodo(todo, project.gisLayers);
      for (const item of contained) {
        pairsToMark.push({
          todoId: todo.id,
          layerId: item.layer.id,
          featureId: item.feature.id,
        });
      }
    }
  }

  if (pairsToMark.length === 0 && completedParentIds.length === 0) {
    return project;
  }

  const now = new Date().toISOString();
  withProjectDb(
    dataDir,
    projectId,
    (db) => {
      const meta = db
        .prepare('SELECT id FROM project_meta LIMIT 1')
        .get() as { id: string } | undefined;
      if (!meta) return;
      const upsertStmt = db.prepare(
        `INSERT INTO todo_feature_checks (todo_id, layer_id, feature_id, completed, completed_at)
         VALUES (?, ?, ?, 1, ?)
         ON CONFLICT(todo_id, layer_id, feature_id) DO UPDATE SET
           completed = 1,
           completed_at = COALESCE(completed_at, excluded.completed_at)`
      );
      const markSubTodosStmt = db.prepare(
        'UPDATE todo_sub_todos SET completed = 1 WHERE todo_id = ?'
      );
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const p of pairsToMark) {
          upsertStmt.run(p.todoId, p.layerId, p.featureId, now);
        }
        for (const parentId of completedParentIds) {
          markSubTodosStmt.run(parentId);
        }
        db.prepare('UPDATE project_meta SET updated_at = ? WHERE id = ?').run(now, meta.id);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    { requireExistingMeta: true }
  );

  return getProjectAsync(dataDir, projectId);
}

function reconcileParentTodoCompletionInDb(
  db: DatabaseSync,
  todoId: string,
  containedFeatures: ReadonlyArray<{ completed: boolean }>,
  actor: UserSnapshot | null | undefined,
  now: string
): void {
  const todoRow = db
    .prepare(
      `SELECT id, completed, kanban_column_id, completed_at,
              completed_by_id, completed_by_name, completed_by_icon, completed_by_color
       FROM area_todos WHERE id = ?`
    )
    .get(todoId) as
    | {
        id: string;
        completed: number;
        kanban_column_id: string | null;
        completed_at: string | null;
        completed_by_id: string | null;
        completed_by_name: string | null;
        completed_by_icon: string | null;
        completed_by_color: string | null;
      }
    | undefined;
  if (!todoRow) return;

  const subRows = db
    .prepare('SELECT completed FROM todo_sub_todos WHERE todo_id = ?')
    .all(todoId) as Array<{ completed: number }>;

  const totalCount = containedFeatures.length + subRows.length;
  if (totalCount === 0) return;

  const allCompleted =
    containedFeatures.every((item) => item.completed) &&
    subRows.every((s) => Number(s.completed) === 1);
  const anyCompleted =
    containedFeatures.some((item) => item.completed) ||
    subRows.some((s) => Number(s.completed) === 1);

  const columns = readKanbanColumnsFromDb(db);
  if (columns.length === 0) return;

  if (allCompleted && todoRow.completed !== 1) {
    const doneCol = columns.find((c) => c.isDone) ?? columns[columns.length - 1];
    if (!doneCol) return;
    const maxOrderRow = db
      .prepare(
        'SELECT COALESCE(MAX(kanban_order), -1) AS max_order FROM area_todos WHERE kanban_column_id = ?'
      )
      .get(doneCol.id) as { max_order: number } | undefined;
    const nextOrder = Number(maxOrderRow?.max_order ?? -1) + 1;
    const completedBy =
      actor !== undefined
        ? actor
          ? buildUserSnapshot(actor.id, actor.name, actor.icon, actor.color)
          : null
        : buildUserSnapshot(
            todoRow.completed_by_id,
            todoRow.completed_by_name,
            todoRow.completed_by_icon,
            todoRow.completed_by_color
          );
    db.prepare(
      `UPDATE area_todos
       SET completed = 1, kanban_column_id = ?, kanban_order = ?,
           completed_by_id = ?, completed_by_name = ?, completed_by_icon = ?, completed_by_color = ?,
           completed_at = ?
       WHERE id = ?`
    ).run(
      doneCol.id,
      nextOrder,
      completedBy?.id ?? null,
      completedBy?.name ?? null,
      completedBy?.icon ?? null,
      completedBy?.color ?? null,
      todoRow.completed_at ?? now,
      todoId
    );
  } else if (!allCompleted && todoRow.completed === 1) {
    const nonDoneCols = columns.filter((c) => !c.isDone);
    const targetCol =
      nonDoneCols.length === 0
        ? columns[0]
        : anyCompleted && nonDoneCols.length > 1
        ? nonDoneCols[1]
        : nonDoneCols[0];
    if (!targetCol) return;
    const maxOrderRow = db
      .prepare(
        'SELECT COALESCE(MAX(kanban_order), -1) AS max_order FROM area_todos WHERE kanban_column_id = ?'
      )
      .get(targetCol.id) as { max_order: number } | undefined;
    const nextOrder = Number(maxOrderRow?.max_order ?? -1) + 1;
    db.prepare(
      `UPDATE area_todos
       SET completed = 0, kanban_column_id = ?, kanban_order = ?,
           completed_by_id = NULL, completed_by_name = NULL, completed_by_icon = NULL, completed_by_color = NULL,
           completed_at = NULL
       WHERE id = ?`
    ).run(targetCol.id, nextOrder, todoId);
  }
}

export async function setTodoFeatureCheck(
  dataDir: string,
  projectId: string,
  todoId: string,
  input: SetTodoFeatureCheckInput
): Promise<GisMutationResult> {
  if (!isValidProjectId(projectId)) {
    return { status: 'not_found' };
  }
  const project = await getProjectAsync(dataDir, projectId);
  if (!project) {
    return { status: 'not_found' };
  }

  let targetTodo: TodoItem | undefined;
  for (const record of Object.values(project.records)) {
    const found = record.todos.find((t) => t.id === todoId);
    if (found) {
      targetTodo = found;
      break;
    }
  }
  const targetLayer = project.gisLayers.find((l) => l.id === input.layerId);
  const targetFeatureExists = targetLayer?.features.some(
    (f) => f.id === input.featureId
  );
  if (!targetTodo || !targetLayer || !targetFeatureExists) {
    return { status: 'not_found' };
  }

  const checkKey = makeTodoFeatureCheckKey(todoId, input.layerId, input.featureId);
  const nextCheckSet = buildTodoFeatureCheckSet(project.todoFeatureChecks);
  if (input.completed) {
    nextCheckSet.add(checkKey);
  } else {
    nextCheckSet.delete(checkKey);
  }

  const contained = getContainedSyncFeaturesForTodo(
    targetTodo,
    project.gisLayers,
    nextCheckSet
  );

  const now = new Date().toISOString();
  const dbOutcome = withProjectDb<'ok' | 'not_found'>(
    dataDir,
    projectId,
    (db) => {
      const meta = db
        .prepare('SELECT id FROM project_meta LIMIT 1')
        .get() as { id: string } | undefined;
      if (!meta) return 'not_found';

      const exists = db
        .prepare('SELECT id FROM area_todos WHERE id = ?')
        .get(todoId);
      if (!exists) return 'not_found';

      db.exec('BEGIN IMMEDIATE');
      try {
        if (input.completed) {
          db.prepare(
            `INSERT INTO todo_feature_checks (todo_id, layer_id, feature_id, completed, completed_at)
             VALUES (?, ?, ?, 1, ?)
             ON CONFLICT(todo_id, layer_id, feature_id) DO UPDATE SET
               completed = 1,
               completed_at = COALESCE(completed_at, excluded.completed_at)`
          ).run(todoId, input.layerId, input.featureId, now);
        } else {
          db.prepare(
            'DELETE FROM todo_feature_checks WHERE todo_id = ? AND layer_id = ? AND feature_id = ?'
          ).run(todoId, input.layerId, input.featureId);
        }

        reconcileParentTodoCompletionInDb(db, todoId, contained, input.actor, now);

        db.prepare('UPDATE project_meta SET updated_at = ? WHERE id = ?').run(now, meta.id);
        db.exec('COMMIT');
        return 'ok';
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    { requireExistingMeta: true }
  );

  if (dbOutcome !== 'ok') {
    return { status: 'not_found' };
  }
  const updated = await getProjectAsync(dataDir, projectId);
  return updated ? { status: 'ok', project: updated } : { status: 'not_found' };
}

export async function addTodoSubTodo(
  dataDir: string,
  projectId: string,
  todoId: string,
  input: { title: string; actor?: UserSnapshot | null }
): Promise<GisMutationResult> {
  if (!isValidProjectId(projectId)) {
    return { status: 'not_found' };
  }
  const project = await getProjectAsync(dataDir, projectId);
  if (!project) {
    return { status: 'not_found' };
  }
  let targetTodo: TodoItem | undefined;
  for (const record of Object.values(project.records)) {
    const found = record.todos.find((t) => t.id === todoId);
    if (found) {
      targetTodo = found;
      break;
    }
  }
  if (!targetTodo) {
    return { status: 'not_found' };
  }

  const trimmedTitle = input.title.trim();
  const checkSet = buildTodoFeatureCheckSet(project.todoFeatureChecks);
  const contained = getContainedSyncFeaturesForTodo(
    targetTodo,
    project.gisLayers,
    checkSet
  );
  const now = new Date().toISOString();

  const dbOutcome = withProjectDb<'ok' | 'not_found'>(
    dataDir,
    projectId,
    (db) => {
      const meta = db
        .prepare('SELECT id FROM project_meta LIMIT 1')
        .get() as { id: string } | undefined;
      if (!meta) return 'not_found';
      const exists = db
        .prepare('SELECT id FROM area_todos WHERE id = ?')
        .get(todoId);
      if (!exists) return 'not_found';

      const maxRow = db
        .prepare(
          'SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM todo_sub_todos WHERE todo_id = ?'
        )
        .get(todoId) as { max_order: number } | undefined;
      const nextOrder = Number(maxRow?.max_order ?? -1) + 1;

      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(
          `INSERT INTO todo_sub_todos (id, todo_id, title, completed, sort_order)
           VALUES (?, ?, ?, 0, ?)`
        ).run(crypto.randomUUID(), todoId, trimmedTitle, nextOrder);

        reconcileParentTodoCompletionInDb(db, todoId, contained, input.actor, now);

        db.prepare('UPDATE project_meta SET updated_at = ? WHERE id = ?').run(now, meta.id);
        db.exec('COMMIT');
        return 'ok';
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    { requireExistingMeta: true }
  );

  if (dbOutcome !== 'ok') {
    return { status: 'not_found' };
  }
  const updated = await getProjectAsync(dataDir, projectId);
  return updated ? { status: 'ok', project: updated } : { status: 'not_found' };
}

export async function updateTodoSubTodo(
  dataDir: string,
  projectId: string,
  todoId: string,
  subTodoId: string,
  input: { title?: string; completed?: boolean; actor?: UserSnapshot | null }
): Promise<GisMutationResult> {
  if (!isValidProjectId(projectId)) {
    return { status: 'not_found' };
  }
  const project = await getProjectAsync(dataDir, projectId);
  if (!project) {
    return { status: 'not_found' };
  }
  let targetTodo: TodoItem | undefined;
  for (const record of Object.values(project.records)) {
    const found = record.todos.find((t) => t.id === todoId);
    if (found) {
      targetTodo = found;
      break;
    }
  }
  if (!targetTodo) {
    return { status: 'not_found' };
  }

  const checkSet = buildTodoFeatureCheckSet(project.todoFeatureChecks);
  const contained = getContainedSyncFeaturesForTodo(
    targetTodo,
    project.gisLayers,
    checkSet
  );
  const now = new Date().toISOString();

  const dbOutcome = withProjectDb<'ok' | 'not_found'>(
    dataDir,
    projectId,
    (db) => {
      const meta = db
        .prepare('SELECT id FROM project_meta LIMIT 1')
        .get() as { id: string } | undefined;
      if (!meta) return 'not_found';
      const existingSub = db
        .prepare('SELECT id, title, completed FROM todo_sub_todos WHERE id = ? AND todo_id = ?')
        .get(subTodoId, todoId) as
        | { id: string; title: string; completed: number }
        | undefined;
      if (!existingSub) return 'not_found';

      const nextTitle =
        input.title !== undefined ? input.title.trim() : existingSub.title;
      const nextCompleted =
        input.completed !== undefined
          ? input.completed
            ? 1
            : 0
          : existingSub.completed;

      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(
          'UPDATE todo_sub_todos SET title = ?, completed = ? WHERE id = ? AND todo_id = ?'
        ).run(nextTitle, nextCompleted, subTodoId, todoId);

        if (input.completed !== undefined) {
          reconcileParentTodoCompletionInDb(db, todoId, contained, input.actor, now);
        }

        db.prepare('UPDATE project_meta SET updated_at = ? WHERE id = ?').run(now, meta.id);
        db.exec('COMMIT');
        return 'ok';
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    { requireExistingMeta: true }
  );

  if (dbOutcome !== 'ok') {
    return { status: 'not_found' };
  }
  const updated = await getProjectAsync(dataDir, projectId);
  return updated ? { status: 'ok', project: updated } : { status: 'not_found' };
}

export async function deleteTodoSubTodo(
  dataDir: string,
  projectId: string,
  todoId: string,
  subTodoId: string,
  actor?: UserSnapshot | null
): Promise<GisMutationResult> {
  if (!isValidProjectId(projectId)) {
    return { status: 'not_found' };
  }
  const project = await getProjectAsync(dataDir, projectId);
  if (!project) {
    return { status: 'not_found' };
  }
  let targetTodo: TodoItem | undefined;
  for (const record of Object.values(project.records)) {
    const found = record.todos.find((t) => t.id === todoId);
    if (found) {
      targetTodo = found;
      break;
    }
  }
  if (!targetTodo) {
    return { status: 'not_found' };
  }

  const checkSet = buildTodoFeatureCheckSet(project.todoFeatureChecks);
  const contained = getContainedSyncFeaturesForTodo(
    targetTodo,
    project.gisLayers,
    checkSet
  );
  const now = new Date().toISOString();

  const dbOutcome = withProjectDb<'ok' | 'not_found'>(
    dataDir,
    projectId,
    (db) => {
      const meta = db
        .prepare('SELECT id FROM project_meta LIMIT 1')
        .get() as { id: string } | undefined;
      if (!meta) return 'not_found';

      db.exec('BEGIN IMMEDIATE');
      try {
        const info = db
          .prepare('DELETE FROM todo_sub_todos WHERE id = ? AND todo_id = ?')
          .run(subTodoId, todoId);
        if (info.changes === 0) {
          db.exec('ROLLBACK');
          return 'not_found';
        }

        reconcileParentTodoCompletionInDb(db, todoId, contained, actor, now);

        db.prepare('UPDATE project_meta SET updated_at = ? WHERE id = ?').run(now, meta.id);
        db.exec('COMMIT');
        return 'ok';
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    { requireExistingMeta: true }
  );

  if (dbOutcome !== 'ok') {
    return { status: 'not_found' };
  }
  const updated = await getProjectAsync(dataDir, projectId);
  return updated ? { status: 'ok', project: updated } : { status: 'not_found' };
}
