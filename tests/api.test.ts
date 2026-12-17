import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { createMcpServer } from '../server/mcp.ts';
import { formatGeocodedAddress, getGeocodeLevelLabel } from '../src/api/geocoder.ts';
import {
  buildCoordinatePickerMapStyle,
  DEFAULT_PICKER_BASE_MAP,
  PICKER_BASE_MAP_OPTIONS,
  resolvePickerBaseMapId,
} from '../src/components/OsmCoordinatePickerMap.tsx';
import { findTodoGisFeature } from '../src/components/TodoLocationDialog.tsx';
import {
  JAPAN_MAP_MAINLAND_PROJECTION,
  JAPAN_MAP_PREFECTURES,
} from '../src/data/japanMapData.ts';
import { JAPAN_MUNICIPALITIES_BY_PREF } from '../src/data/japanMunicipalities.ts';
import {
  doesSubAreaPathMatchFilter,
  doesTodoMatchMunicipality,
  doesTodoMatchTown,
  extractSubAreaPathFromProperties,
  formatAreaBreadcrumb,
  formatFullAreaPath,
  normalizeSubAreaPath,
  resolveAreaByQuery,
} from '../src/shared/areas.ts';
import {
  blendHexWithWhite,
  getAreaFillIntensity,
  getContrastingTextColor,
  PRESET_COLORS,
} from '../src/shared/colors.ts';
import {
  formatCountdownLabel,
  getDaysUntilTargetDate,
  isValidDateString,
} from '../src/shared/datetime.ts';
import {
  buildCountryGeoJsonGeometry,
  buildMercatorProjectionForBBox,
  buildMunicipalityGeoJsonGeometry,
  buildPolygonTodoIndex,
  buildPrefectureGeoJsonGeometry,
  buildTodoFeatureCheckSet,
  buildTodoIndexByTitle,
  computeGeometryBBox,
  computeMercatorToMercatorTransform,
  computeVisibleLabelPointForSvgPaths,
  computeZoomCappedFontSize,
  computeZoomCappedStrokeWidth,
  computeZoomedViewBox,
  DEFAULT_GIS_COMPLETED_COLOR,
  doesTransformedSvgPathsIntersectBounds,
  filterOutTownBlockLayers,
  findTownBlockLayersForMunicipality,
  getContainedSyncFeaturesForTodo,
  getTownBlockLayerScope,
  GIS_UNREGISTERED_COLOR,
  isGeometryContainedInPolygon,
  isTownBlockGisLayer,
  parseGeoJsonToFeatures,
  parseSvgViewBox,
  projectFeatureToSvg,
  projectJapanPoint,
  projectMunicipalityPoint,
  projectWorldPoint,
  resolveGisFeatureTodoMatch,
  resolveGisFeatureVisualStyle,
  shouldShowGisFeatureForKanbanFilter,
} from '../src/shared/gis.ts';
import {
  buildMergedAreaSettingsForGisTodos,
  detectAreasForGisLayer,
} from '../src/shared/gisTodo.ts';
import { generateKanbanMarkdownReport } from '../src/shared/kanbanReport.ts';
import type { GisFeature, MasterUser, ProjectDetail, ProjectSummary } from '../src/shared/types.ts';
import { TOTAL_WORLD_COUNTRIES } from '../src/shared/worldCountries.ts';

describe('Map Todo API & per-project SQLite persistence', () => {
  let tempDir: string;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'map-todo-test-'));
    app = createApp(tempDir);
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('creates Japan project with targetCount, updates target, supports manual & ToDo completion and custom colors', async () => {
    // 1. Create Japan project with targetCount = 2
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '全国支店チェック',
        description: '47都道府県の確認',
        color: '#3b82f6',
        mapType: 'japan',
        targetCount: 2,
      }),
    });
    expect(createRes.status).toBe(201);
    const createdBody = (await createRes.json()) as { project: ProjectDetail };
    const project = createdBody.project;

    expect(project.name).toBe('全国支店チェック');
    expect(project.color).toBe('#3b82f6');
    expect(project.mapType).toBe('japan');
    expect(project.totalCount).toBe(47);
    expect(project.targetCount).toBe(2);
    expect(project.completedCount).toBe(0);
    expect(project.uncheckedCount).toBe(47);
    expect(project.isTargetAchieved).toBe(false);

    const dbFile = path.join(tempDir, `${project.id}.sqlite`);
    expect(fs.existsSync(dbFile)).toBe(true);

    // 2. Manual completion for prefecture 13 (Tokyo) with custom color
    const putTokyoRes = await app.request(`/api/projects/${project.id}/areas/13`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-06T16:40',
        memo: '東京本社の確認完了',
        color: '#f59e0b',
        manualCompleted: true,
        todos: [],
      }),
    });
    expect(putTokyoRes.status).toBe(200);
    const afterTokyo = ((await putTokyoRes.json()) as { project: ProjectDetail }).project;
    expect(afterTokyo.completedCount).toBe(1);
    expect(afterTokyo.uncheckedCount).toBe(46);
    expect(afterTokyo.isTargetAchieved).toBe(false);
    expect(afterTokyo.records['13']).toEqual({
      areaCode: '13',
      areaName: '東京都',
      isCompleted: true,
      manualCompleted: true,
      isTarget: false,
      targetDate: null,
      color: '#f59e0b',
      updatedAt: '2026-12-06T16:40',
      memo: '東京本社の確認完了',
      updatedBy: null,
      todos: [],
    });

    // 3. Partial ToDo completion for prefecture 14 (Kanagawa) using municipality presets
    const kanagawaCities = JAPAN_MUNICIPALITIES_BY_PREF['14'];
    expect(kanagawaCities.length).toBeGreaterThan(10);
    expect(kanagawaCities).toContain('横浜市鶴見区');
    expect(kanagawaCities).toContain('鎌倉市');

    const partialRes = await app.request(`/api/projects/${project.id}/areas/14`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-06T17:00',
        memo: '横浜だけ完了',
        color: null,
        manualCompleted: false,
        todos: [
          { id: 't1', title: '横浜市鶴見区', completed: true, memo: '駅周辺を調査' },
          { id: 't2', title: '鎌倉市', completed: false },
        ],
      }),
    });
    expect(partialRes.status).toBe(200);
    const afterPartial = ((await partialRes.json()) as { project: ProjectDetail }).project;
    expect(afterPartial.completedCount).toBe(1); // Only Tokyo is completed
    expect(afterPartial.uncheckedCount).toBe(46);
    expect(afterPartial.isTargetAchieved).toBe(false);
    expect(afterPartial.records['14'].isCompleted).toBe(false);
    expect(afterPartial.records['14'].todos).toHaveLength(2);
    expect(afterPartial.records['14'].todos).toMatchObject([
      {
        id: 't1',
        title: '横浜市鶴見区',
        completed: true,
        memo: '駅周辺を調査',
        completedBy: null,
        completedAt: expect.any(String),
        kanbanColumnId: 'done',
        kanbanOrder: 0,
      },
      {
        id: 't2',
        title: '鎌倉市',
        completed: false,
        memo: '',
        completedBy: null,
        kanbanColumnId: 'todo',
        kanbanOrder: 0,
      },
    ]);

    // 4. Complete remaining ToDo for Kanagawa -> reaches targetCount (2)
    const completeTodoRes = await app.request(`/api/projects/${project.id}/areas/14`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-06T17:15',
        memo: '全市チェック完了',
        color: null,
        manualCompleted: false,
        todos: [
          { id: 't1', title: '横浜市鶴見区', completed: true, memo: '駅周辺を調査' },
          { id: 't2', title: '鎌倉市', completed: true, memo: '小町通り確認済み' },
        ],
      }),
    });
    expect(completeTodoRes.status).toBe(200);
    const afterKanagawaDone = (
      (await completeTodoRes.json()) as { project: ProjectDetail }
    ).project;
    expect(afterKanagawaDone.completedCount).toBe(2);
    expect(afterKanagawaDone.uncheckedCount).toBe(45);
    expect(afterKanagawaDone.isTargetAchieved).toBe(true);
    expect(afterKanagawaDone.records['14'].isCompleted).toBe(true);
    expect(afterKanagawaDone.records['14'].color).toBeNull();
    expect(afterKanagawaDone.records['14'].todos[1].memo).toBe('小町通り確認済み');

    // 5. Update targetCount via PATCH /api/projects/:id to 5 -> no longer achieved
    const patchRes = await app.request(`/api/projects/${project.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetCount: 5 }),
    });
    expect(patchRes.status).toBe(200);
    const afterPatch = ((await patchRes.json()) as { project: ProjectDetail }).project;
    expect(afterPatch.targetCount).toBe(5);
    expect(afterPatch.isTargetAchieved).toBe(false);

    // 6. Uncheck one ToDo in Kanagawa -> Kanagawa reverts to incomplete
    const uncheckRes = await app.request(`/api/projects/${project.id}/areas/14`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-06T17:20',
        memo: '再確認中',
        color: null,
        manualCompleted: false,
        todos: [
          { id: 't1', title: '横浜市', completed: true },
          { id: 't2', title: '鎌倉市', completed: false },
        ],
      }),
    });
    expect(uncheckRes.status).toBe(200);
    const afterUncheck = ((await uncheckRes.json()) as { project: ProjectDetail }).project;
    expect(afterUncheck.completedCount).toBe(1);
    expect(afterUncheck.records['14'].isCompleted).toBe(false);

    // 7. Legacy /prefectures/:code DELETE resets Tokyo progress while preserving its custom color
    const resetRes = await app.request(`/api/projects/${project.id}/prefectures/13`, {
      method: 'DELETE',
    });
    expect(resetRes.status).toBe(200);
    const afterReset = ((await resetRes.json()) as { project: ProjectDetail }).project;
    expect(afterReset.completedCount).toBe(0);
    expect(afterReset.records['13']).toEqual({
      areaCode: '13',
      areaName: '東京都',
      isCompleted: false,
      manualCompleted: false,
      isTarget: false,
      targetDate: null,
      color: '#f59e0b',
      updatedAt: '',
      memo: '',
      updatedBy: null,
      todos: [],
    });

    // 8. List projects reports targetCount & counts
    const listRes = await app.request('/api/projects');
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { projects: ProjectSummary[] };
    expect(listBody.projects).toHaveLength(1);
    expect(listBody.projects[0].targetCount).toBe(5);
    expect(listBody.projects[0].completedCount).toBe(0);

    // 9. Delete project deletes the .sqlite file
    const delRes = await app.request(`/api/projects/${project.id}`, {
      method: 'DELETE',
    });
    expect(delRes.status).toBe(200);
    expect(fs.existsSync(dbFile)).toBe(false);
  });

  it('creates World map project, persists country records and ToDos, and rejects invalid area codes', async () => {
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '世界一周計画',
        mapType: 'world',
        targetCount: 10,
        color: '#8b5cf6',
      }),
    });
    expect(createRes.status).toBe(201);
    const project = ((await createRes.json()) as { project: ProjectDetail }).project;
    expect(project.mapType).toBe('world');
    expect(project.totalCount).toBe(TOTAL_WORLD_COUNTRIES);
    expect(project.totalCount).toBe(197);
    expect(project.targetCount).toBe(10);
    expect(project.uncheckedCount).toBe(197);

    // Save JPN, FRA, VAT
    for (const code of ['JPN', 'FRA', 'VAT']) {
      const res = await app.request(`/api/projects/${project.id}/areas/${code}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          updatedAt: '2026-12-06T18:00',
          memo: `${code} visited`,
          color: code === 'FRA' ? '#f43f5e' : null,
          manualCompleted: true,
          todos:
            code === 'JPN'
              ? [{ title: '富士山', completed: true }]
              : [],
        }),
      });
      expect(res.status).toBe(200);
    }

    const detailRes = await app.request(`/api/projects/${project.id}`);
    expect(detailRes.status).toBe(200);
    const detail = ((await detailRes.json()) as { project: ProjectDetail }).project;
    expect(detail.completedCount).toBe(3);
    expect(detail.uncheckedCount).toBe(194);
    expect(detail.records['FRA'].color).toBe('#f43f5e');
    expect(detail.records['JPN'].todos[0].title).toBe('富士山');

    // Prefecture numeric code '13' is invalid for world map
    const invalidForWorld = await app.request(`/api/projects/${project.id}/areas/13`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-06T18:00',
        memo: '',
      }),
    });
    expect(invalidForWorld.status).toBe(400);
  });

  it('automatically migrates legacy sqlite files on read', async () => {
    const legacyId = 'legacy-project-123';
    const legacyPath = path.join(tempDir, `${legacyId}.sqlite`);
    const db = new DatabaseSync(legacyPath);
    try {
      db.exec(`
        CREATE TABLE project_meta (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          color TEXT NOT NULL DEFAULT '#10b981',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE prefecture_records (
          pref_code INTEGER PRIMARY KEY CHECK (pref_code BETWEEN 1 AND 47),
          pref_name TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          memo TEXT NOT NULL DEFAULT ''
        );
        INSERT INTO project_meta (id, name, description, color, created_at, updated_at)
        VALUES ('${legacyId}', '旧プロジェクト', '移行テスト', '#f43f5e', '2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z');
        INSERT INTO prefecture_records (pref_code, pref_name, updated_at, memo)
        VALUES (13, '東京都', '2026-12-02T12:00', 'レガシーメモ');
      `);
    } finally {
      db.close();
    }

    const listRes = await app.request('/api/projects');
    expect(listRes.status).toBe(200);
    const list = ((await listRes.json()) as { projects: ProjectSummary[] }).projects;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: legacyId,
      name: '旧プロジェクト',
      mapType: 'japan',
      totalCount: 47,
      targetCount: 47,
      completedCount: 1,
      uncheckedCount: 46,
      isTargetAchieved: false,
    });

    const getRes = await app.request(`/api/projects/${legacyId}`);
    expect(getRes.status).toBe(200);
    const detail = ((await getRes.json()) as { project: ProjectDetail }).project;
    expect(detail.records['13']).toMatchObject({
      areaCode: '13',
      areaName: '東京都',
      isCompleted: true,
      manualCompleted: true,
      color: null,
      memo: 'レガシーメモ',
      todos: [],
    });
  });

  it('validates inputs and returns 400/404 appropriately', async () => {
    const emptyNameRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '   ' }),
    });
    expect(emptyNameRes.status).toBe(400);

    const badTargetRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'テスト', mapType: 'japan', targetCount: 48 }),
    });
    expect(badTargetRes.status).toBe(400);

    const badMapRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'テスト', mapType: 'mars' }),
    });
    expect(badMapRes.status).toBe(400);

    const missingProjectRes = await app.request('/api/projects/non-existent-id');
    expect(missingProjectRes.status).toBe(404);

    const badPrefRes = await app.request('/api/projects/some-id/prefectures/99', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updatedAt: '2026-12-06T16:40', memo: '' }),
    });
    expect(badPrefRes.status).toBe(400);

    // Check bad area color returns 400
    const created = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'カラー検証' }),
    });
    const proj = ((await created.json()) as { project: ProjectDetail }).project;

    const badColorRes = await app.request(`/api/projects/${proj.id}/areas/13`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-06T16:40',
        memo: '',
        color: 'not-a-hex',
      }),
    });
    expect(badColorRes.status).toBe(400);

    const badPatchTarget = await app.request(`/api/projects/${proj.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetCount: 0 }),
    });
    expect(badPatchTarget.status).toBe(400);

    const badTodoMemoType = await app.request(`/api/projects/${proj.id}/areas/13`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-06T16:40',
        memo: '',
        todos: [{ title: '渋谷区', completed: false, memo: 123 }],
      }),
    });
    expect(badTodoMemoType.status).toBe(400);

    const tooLongTodoMemo = await app.request(`/api/projects/${proj.id}/areas/13`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-06T16:40',
        memo: '',
        todos: [{ title: '渋谷区', completed: false, memo: 'あ'.repeat(1001) }],
      }),
    });
    expect(tooLongTodoMemo.status).toBe(400);
  });

  it('migrates area_todos without memo column and provides 7 rainbow colors', async () => {
    expect(PRESET_COLORS.map((c) => c.label)).toEqual(['赤', '橙', '黄', '緑', '青', '藍', '紫']);
    expect(getContrastingTextColor('#eab308')).toBe('#0f172a');
    expect(getContrastingTextColor('#4f46e5')).toBe('#ffffff');

    const prevId = 'no-todo-memo-project';
    const prevPath = path.join(tempDir, `${prevId}.sqlite`);
    const db = new DatabaseSync(prevPath);
    try {
      db.exec(`
        CREATE TABLE project_meta (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          color TEXT NOT NULL DEFAULT '#22c55e',
          map_type TEXT NOT NULL DEFAULT 'japan',
          target_count INTEGER NOT NULL DEFAULT 47,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE area_records (
          area_code TEXT PRIMARY KEY,
          area_name TEXT NOT NULL,
          manual_completed INTEGER NOT NULL DEFAULT 1,
          color TEXT DEFAULT NULL,
          updated_at TEXT NOT NULL,
          memo TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE area_todos (
          id TEXT PRIMARY KEY,
          area_code TEXT NOT NULL,
          title TEXT NOT NULL,
          completed INTEGER NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 0,
          FOREIGN KEY (area_code) REFERENCES area_records(area_code) ON DELETE CASCADE
        );
        INSERT INTO project_meta (id, name, description, color, map_type, target_count, created_at, updated_at)
        VALUES ('${prevId}', '既存ToDo移行', '', '#22c55e', 'japan', 47, '2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z');
        INSERT INTO area_records (area_code, area_name, manual_completed, color, updated_at, memo)
        VALUES ('13', '東京都', 0, NULL, '2026-12-02T12:00', '');
        INSERT INTO area_todos (id, area_code, title, completed, sort_order)
        VALUES ('todo-1', '13', '新宿区', 1, 0);
      `);
    } finally {
      db.close();
    }

    const getRes = await app.request(`/api/projects/${prevId}`);
    expect(getRes.status).toBe(200);
    const detail = ((await getRes.json()) as { project: ProjectDetail }).project;
    expect(detail.records['13'].todos).toEqual([
      {
        id: 'todo-1',
        title: '新宿区',
        completed: true,
        memo: '',
        completedBy: null,
        kanbanColumnId: 'done',
        kanbanOrder: 0,
      },
    ]);

    const updateRes = await app.request(`/api/projects/${prevId}/areas/13`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-06T20:00',
        memo: '',
        color: '#eab308',
        manualCompleted: false,
        todos: [{ id: 'todo-1', title: '新宿区', completed: true, memo: '都庁訪問済み' }],
      }),
    });
    expect(updateRes.status).toBe(200);
    const updated = ((await updateRes.json()) as { project: ProjectDetail }).project;
    expect(updated.records['13'].todos[0].memo).toBe('都庁訪問済み');
  });

  it('configures per-area colors and ToDos via project settings, preserves color on area save, and keeps settings on reset', async () => {
    // 1. Create project with initial areaSettings (Tokyo custom color + Kanagawa ToDos)
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'プロジェクト設定管理テスト',
        color: '#22c55e',
        mapType: 'japan',
        targetCount: 10,
        areaSettings: {
          '13': { color: '#ef4444', todos: [] },
          '14': {
            color: '#3b82f6',
            todos: [
              { id: 'todo-yokohama', title: '横浜市', memo: 'みなとみらい' },
              { id: 'todo-kamakura', title: '鎌倉市' },
            ],
          },
        },
      }),
    });
    expect(createRes.status).toBe(201);
    const created = ((await createRes.json()) as { project: ProjectDetail }).project;
    expect(created.completedCount).toBe(0);
    expect(created.records['13']).toEqual({
      areaCode: '13',
      areaName: '東京都',
      isCompleted: false,
      manualCompleted: false,
      isTarget: false,
      targetDate: null,
      color: '#ef4444',
      updatedAt: '',
      memo: '',
      updatedBy: null,
      todos: [],
    });
    expect(created.records['14'].todos).toHaveLength(2);
    expect(created.records['14']).toMatchObject({
      areaCode: '14',
      areaName: '神奈川県',
      isCompleted: false,
      manualCompleted: false,
      isTarget: false,
      targetDate: null,
      color: '#3b82f6',
      updatedAt: '',
      memo: '',
      updatedBy: null,
      todos: [
        {
          id: 'todo-yokohama',
          title: '横浜市',
          completed: false,
          memo: 'みなとみらい',
          completedBy: null,
          kanbanColumnId: 'todo',
          kanbanOrder: 0,
        },
        {
          id: 'todo-kamakura',
          title: '鎌倉市',
          completed: false,
          memo: '',
          completedBy: null,
          kanbanColumnId: 'todo',
          kanbanOrder: 1,
        },
      ],
    });

    // 2. Save progress on Tokyo & Kanagawa WITHOUT passing `color` -> preserves project-configured colors
    const saveTokyoRes = await app.request(`/api/projects/${created.id}/areas/13`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-07T09:00',
        memo: '東京完了',
        manualCompleted: true,
        todos: [],
      }),
    });
    expect(saveTokyoRes.status).toBe(200);
    const afterTokyoSave = ((await saveTokyoRes.json()) as { project: ProjectDetail }).project;
    expect(afterTokyoSave.completedCount).toBe(1);
    expect(afterTokyoSave.records['13'].color).toBe('#ef4444');

    const saveKanagawaRes = await app.request(`/api/projects/${created.id}/areas/14`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-07T09:30',
        memo: '横浜のみ完了',
        manualCompleted: false,
        todos: [
          { id: 'todo-yokohama', title: '横浜市', completed: true, memo: 'みなとみらい確認済' },
          { id: 'todo-kamakura', title: '鎌倉市', completed: false, memo: '' },
        ],
      }),
    });
    expect(saveKanagawaRes.status).toBe(200);
    const afterKanagawaSave = ((await saveKanagawaRes.json()) as { project: ProjectDetail }).project;
    expect(afterKanagawaSave.records['14'].color).toBe('#3b82f6');
    expect(afterKanagawaSave.records['14'].isCompleted).toBe(false);

    // 3. PATCH project settings: add a ToDo to Kanagawa, keep existing completion & memo, and clear Tokyo color
    const patchRes = await app.request(`/api/projects/${created.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'プロジェクト設定管理テスト（更新）',
        targetCount: 5,
        areaSettings: {
          '13': { color: null, todos: [] },
          '14': {
            color: '#a855f7',
            todos: [
              { id: 'todo-yokohama', title: '横浜市' },
              { id: 'todo-kamakura', title: '鎌倉市' },
              { title: '川崎市', memo: '駅周辺' },
            ],
          },
        },
      }),
    });
    expect(patchRes.status).toBe(200);
    const afterPatch = ((await patchRes.json()) as { project: ProjectDetail }).project;
    expect(afterPatch.name).toBe('プロジェクト設定管理テスト（更新）');
    expect(afterPatch.targetCount).toBe(5);
    expect(afterPatch.records['13'].color).toBeNull();
    expect(afterPatch.records['13'].isCompleted).toBe(true);
    expect(afterPatch.records['14'].color).toBe('#a855f7');
    expect(afterPatch.records['14'].updatedAt).toBe('2026-12-07T09:30');
    expect(afterPatch.records['14'].memo).toBe('横浜のみ完了');
    expect(afterPatch.records['14'].todos).toHaveLength(3);
    expect(afterPatch.records['14'].todos[0]).toMatchObject({
      id: 'todo-yokohama',
      title: '横浜市',
      completed: true,
      memo: 'みなとみらい確認済',
      completedBy: null,
      kanbanColumnId: 'done',
      kanbanOrder: 0,
    });
    expect(afterPatch.records['14'].todos[2].title).toBe('川崎市');
    expect(afterPatch.records['14'].todos[2].completed).toBe(false);
    expect(afterPatch.records['14'].todos[2].memo).toBe('駅周辺');

    // 4. Resetting area progress keeps color & ToDo definitions for Kanagawa, removes plain Tokyo record
    const resetKanagawaRes = await app.request(`/api/projects/${created.id}/areas/14`, {
      method: 'DELETE',
    });
    expect(resetKanagawaRes.status).toBe(200);
    const afterResetKanagawa = ((await resetKanagawaRes.json()) as { project: ProjectDetail }).project;
    expect(afterResetKanagawa.records['14']).toBeDefined();
    expect(afterResetKanagawa.records['14'].color).toBe('#a855f7');
    expect(afterResetKanagawa.records['14'].isCompleted).toBe(false);
    expect(afterResetKanagawa.records['14'].updatedAt).toBe('');
    expect(afterResetKanagawa.records['14'].memo).toBe('');
    expect(afterResetKanagawa.records['14'].todos.map((t) => t.title)).toEqual([
      '横浜市',
      '鎌倉市',
      '川崎市',
    ]);
    expect(afterResetKanagawa.records['14'].todos.every((t) => !t.completed && t.memo === '')).toBe(
      true
    );

    const resetTokyoRes = await app.request(`/api/projects/${created.id}/areas/13`, {
      method: 'DELETE',
    });
    expect(resetTokyoRes.status).toBe(200);
    const afterResetTokyo = ((await resetTokyoRes.json()) as { project: ProjectDetail }).project;
    expect(afterResetTokyo.records['13']).toBeUndefined();
    expect(afterResetTokyo.completedCount).toBe(0);
  });

  it('validates areaSettings payload on project create and update', async () => {
    const badWorldAreaRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '世界地図検証',
        mapType: 'world',
        areaSettings: {
          '13': { color: '#ef4444' },
        },
      }),
    });
    expect(badWorldAreaRes.status).toBe(400);

    const badColorRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '不正配色検証',
        mapType: 'japan',
        areaSettings: {
          '13': { color: 'red' },
        },
      }),
    });
    expect(badColorRes.status).toBe(400);

    const emptyTodoTitleRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '空ToDo検証',
        mapType: 'japan',
        areaSettings: {
          '13': { todos: [{ title: '   ' }] },
        },
      }),
    });
    expect(emptyTodoTitleRes.status).toBe(400);
  });

  it('computes ToDo progress fill intensity (0%, 30% to 80% when partial, 100% on completion) and blends with white', () => {
    expect(getAreaFillIntensity(undefined)).toBe(0);
    expect(
      getAreaFillIntensity({
        areaCode: '13',
        areaName: '東京都',
        isCompleted: false,
        manualCompleted: false,
        isTarget: false,
        targetDate: null,
        color: null,
        updatedAt: '',
        memo: '',
        todos: [],
      })
    ).toBe(0);
    expect(
      getAreaFillIntensity({
        areaCode: '13',
        areaName: '東京都',
        isCompleted: true,
        manualCompleted: true,
        isTarget: false,
        targetDate: null,
        color: null,
        updatedAt: '2026-12-07T08:00',
        memo: '',
        todos: [],
      })
    ).toBe(1);

    const makeTodos = (done: number, total: number) =>
      Array.from({ length: total }, (_, idx) => ({
        id: `t-${idx}`,
        title: `Task ${idx + 1}`,
        completed: idx < done,
        memo: '',
        kanbanColumnId: idx < done ? 'done' : 'todo',
        kanbanOrder: idx,
      }));

    // 0/4 -> 0
    expect(
      getAreaFillIntensity({
        areaCode: '14',
        areaName: '神奈川県',
        isCompleted: false,
        manualCompleted: false,
        isTarget: false,
        targetDate: null,
        color: null,
        updatedAt: '',
        memo: '',
        todos: makeTodos(0, 4),
      })
    ).toBe(0);

    // 1/4 (25%) -> 0.3 + 0.25 * 0.5 = 0.425 (42.5%)
    expect(
      getAreaFillIntensity({
        areaCode: '14',
        areaName: '神奈川県',
        isCompleted: false,
        manualCompleted: false,
        isTarget: false,
        targetDate: null,
        color: null,
        updatedAt: '',
        memo: '',
        todos: makeTodos(1, 4),
      })
    ).toBeCloseTo(0.425);

    // 2/4 (50%) -> 0.3 + 0.5 * 0.5 = 0.55 (55%)
    expect(
      getAreaFillIntensity({
        areaCode: '14',
        areaName: '神奈川県',
        isCompleted: false,
        manualCompleted: false,
        isTarget: false,
        targetDate: null,
        color: null,
        updatedAt: '',
        memo: '',
        todos: makeTodos(2, 4),
      })
    ).toBeCloseTo(0.55);

    // 3/4 (75%) -> 0.3 + 0.75 * 0.5 = 0.675 (67.5%)
    expect(
      getAreaFillIntensity({
        areaCode: '14',
        areaName: '神奈川県',
        isCompleted: false,
        manualCompleted: false,
        isTarget: false,
        targetDate: null,
        color: null,
        updatedAt: '',
        memo: '',
        todos: makeTodos(3, 4),
      })
    ).toBeCloseTo(0.675);

    // 4/4 (100%) -> 1.0 (full opacity)
    expect(
      getAreaFillIntensity({
        areaCode: '14',
        areaName: '神奈川県',
        isCompleted: true,
        manualCompleted: false,
        isTarget: false,
        targetDate: null,
        color: null,
        updatedAt: '2026-12-07T08:00',
        memo: '',
        todos: makeTodos(4, 4),
      })
    ).toBe(1);

    expect(blendHexWithWhite('#000000', 0)).toBe('#ffffff');
    expect(blendHexWithWhite('#000000', 0.5)).toBe('#808080');
    expect(blendHexWithWhite('#ef4444', 1)).toBe('#ef4444');
  });

  it('has matching municipality polygon JSON files for all 47 prefectures', () => {
    const muniDir = path.resolve(process.cwd(), 'src/data/municipalities');
    for (let prefNum = 1; prefNum <= 47; prefNum++) {
      const code = String(prefNum);
      const jsonPath = path.join(muniDir, `${code}.json`);
      expect(fs.existsSync(jsonPath)).toBe(true);
      const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as {
        prefCode: string;
        municipalities: Array<{ code: string; name: string; paths: string[] }>;
      };
      expect(data.prefCode).toBe(code);
      expect(data.municipalities.length).toBeGreaterThan(0);

      const polygonNames = new Set(data.municipalities.map((m) => m.name));
      for (const name of JAPAN_MUNICIPALITIES_BY_PREF[code]) {
        expect(polygonNames.has(name)).toBe(true);
      }
    }

    for (const splitCode of ['13', '46', '47']) {
      const splitData = JSON.parse(
        fs.readFileSync(path.join(muniDir, `${splitCode}.json`), 'utf8')
      ) as {
        municipalities: Array<{ code: string }>;
        views?: Array<{ id: string; municipalities: Array<{ code: string }> }>;
      };
      expect(splitData.views?.map((v) => v.id)).toEqual(['mainland', 'islands', 'all']);
      const mainland = splitData.views![0].municipalities;
      const islands = splitData.views![1].municipalities;
      const all = splitData.views![2].municipalities;
      expect(mainland.length).toBeGreaterThan(0);
      expect(islands.length).toBeGreaterThan(0);
      expect(mainland.length + islands.length).toBe(all.length);
    }
  });

  it('manages master users (CRUD) and preserves user snapshots on area/ToDo records even after user deletion', async () => {
    // 1. Create users
    const createUser1 = await app.request('/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '田中 太郎', icon: '🦊', color: '#f97316' }),
    });
    expect(createUser1.status).toBe(201);
    const user1 = ((await createUser1.json()) as { user: MasterUser }).user;
    expect(user1.name).toBe('田中 太郎');
    expect(user1.icon).toBe('🦊');
    expect(user1.color).toBe('#f97316');

    const createUser2 = await app.request('/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '佐藤 花子', icon: '🌸', color: '#ec4899' }),
    });
    expect(createUser2.status).toBe(201);
    const user2 = ((await createUser2.json()) as { user: MasterUser }).user;

    // 2. List & update user
    const listRes = await app.request('/api/users');
    expect(listRes.status).toBe(200);
    const listed = ((await listRes.json()) as { users: MasterUser[] }).users;
    expect(listed).toHaveLength(2);

    const patchUserRes = await app.request(`/api/users/${user1.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '田中 次郎', icon: '🧭' }),
    });
    expect(patchUserRes.status).toBe(200);
    const updatedUser1 = ((await patchUserRes.json()) as { user: MasterUser }).user;
    expect(updatedUser1.name).toBe('田中 次郎');
    expect(updatedUser1.icon).toBe('🧭');

    // 3. Create project and record area/ToDo updates with user snapshots
    const projRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '利用者記録テスト', mapType: 'japan' }),
    });
    const project = ((await projRes.json()) as { project: ProjectDetail }).project;

    const putRes = await app.request(`/api/projects/${project.id}/areas/13`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-07T16:30',
        memo: '新宿区完了',
        manualCompleted: false,
        updatedBy: {
          id: updatedUser1.id,
          name: updatedUser1.name,
          icon: updatedUser1.icon,
          color: updatedUser1.color,
        },
        todos: [
          {
            id: 't-shinjuku',
            title: '新宿区',
            completed: true,
            completedBy: {
              id: user2.id,
              name: user2.name,
              icon: user2.icon,
              color: user2.color,
            },
          },
          {
            id: 't-shibuya',
            title: '渋谷区',
            completed: false,
            completedBy: null,
          },
        ],
      }),
    });
    expect(putRes.status).toBe(200);
    const afterPut = ((await putRes.json()) as { project: ProjectDetail }).project;
    expect(afterPut.records['13'].updatedBy).toEqual({
      id: updatedUser1.id,
      name: '田中 次郎',
      icon: '🧭',
      color: '#f97316',
    });
    expect(afterPut.records['13'].todos[0].completedBy).toEqual({
      id: user2.id,
      name: '佐藤 花子',
      icon: '🌸',
      color: '#ec4899',
    });

    // 4. Delete both users from master -> snapshots remain intact in project records
    const del1 = await app.request(`/api/users/${user1.id}`, { method: 'DELETE' });
    const del2 = await app.request(`/api/users/${user2.id}`, { method: 'DELETE' });
    expect(del1.status).toBe(200);
    expect(del2.status).toBe(200);

    const getProjRes = await app.request(`/api/projects/${project.id}`);
    const afterDeleteUsers = ((await getProjRes.json()) as { project: ProjectDetail }).project;
    expect(afterDeleteUsers.records['13'].updatedBy?.name).toBe('田中 次郎');
    expect(afterDeleteUsers.records['13'].todos[0].completedBy?.name).toBe('佐藤 花子');
  });

  it('supports specific targetAreaCodes, per-area targetDate, preserves settings on reset, and validates targetDate', async () => {
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '東名阪目標プロジェクト',
        mapType: 'japan',
        targetAreaCodes: ['13', '23', '27'],
        areaSettings: {
          '13': { isTarget: true, targetDate: '2026-12-20' },
          '23': { isTarget: true, targetDate: '2026-12-05' },
        },
      }),
    });
    expect(createRes.status).toBe(201);
    const created = ((await createRes.json()) as { project: ProjectDetail }).project;
    expect(created.targetAreaCodes).toEqual(['13', '23', '27']);
    expect(created.targetCount).toBe(3);
    expect(created.targetCompletedCount).toBe(0);
    expect(created.isTargetAchieved).toBe(false);
    expect(created.records['13'].isTarget).toBe(true);
    expect(created.records['13'].targetDate).toBe('2026-12-20');
    expect(created.records['27'].isTarget).toBe(true);
    expect(created.records['27'].targetDate).toBeNull();

    // Completing a non-target area (Osaka/27 is target, Hokkaido/1 is not)
    const hokkaidoRes = await app.request(`/api/projects/${created.id}/areas/1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-08T10:00',
        memo: '対象外だが記録',
        manualCompleted: true,
        todos: [],
      }),
    });
    expect(hokkaidoRes.status).toBe(200);
    const afterHokkaido = ((await hokkaidoRes.json()) as { project: ProjectDetail }).project;
    expect(afterHokkaido.completedCount).toBe(1);
    expect(afterHokkaido.targetCompletedCount).toBe(0);
    expect(afterHokkaido.isTargetAchieved).toBe(false);

    // Complete all 3 targeted areas
    for (const code of ['13', '23', '27']) {
      const res = await app.request(`/api/projects/${created.id}/areas/${code}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          updatedAt: '2026-12-08T11:00',
          memo: '',
          manualCompleted: true,
          todos: [],
        }),
      });
      expect(res.status).toBe(200);
    }

    const afterTargets = ((await (await app.request(`/api/projects/${created.id}`)).json()) as {
      project: ProjectDetail;
    }).project;
    expect(afterTargets.targetCompletedCount).toBe(3);
    expect(afterTargets.isTargetAchieved).toBe(true);
    expect(afterTargets.records['13'].targetDate).toBe('2026-12-20');

    // Resetting area 13 clears completion but preserves isTarget and targetDate
    const resetRes = await app.request(`/api/projects/${created.id}/areas/13`, {
      method: 'DELETE',
    });
    expect(resetRes.status).toBe(200);
    const afterReset = ((await resetRes.json()) as { project: ProjectDetail }).project;
    expect(afterReset.records['13'].isCompleted).toBe(false);
    expect(afterReset.records['13'].isTarget).toBe(true);
    expect(afterReset.records['13'].targetDate).toBe('2026-12-20');
    expect(afterReset.targetCompletedCount).toBe(2);
    expect(afterReset.isTargetAchieved).toBe(false);

    // Invalid targetDate returns 400
    const invalidDateRes = await app.request(`/api/projects/${created.id}/areas/13`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-08T12:00',
        memo: '',
        targetDate: '2026-02-30',
        manualCompleted: false,
      }),
    });
    expect(invalidDateRes.status).toBe(400);
  });

  it('computes countdown day differences accurately including overdue negative days', () => {
    const now = new Date(2026, 11, 8, 15, 30, 0); // 2026-12-08 local
    expect(isValidDateString('2026-12-08')).toBe(true);
    expect(isValidDateString('2026-02-30')).toBe(false);
    expect(getDaysUntilTargetDate('2026-12-13', now)).toBe(5);
    expect(getDaysUntilTargetDate('2026-12-08', now)).toBe(0);
    expect(getDaysUntilTargetDate('2026-12-05', now)).toBe(-3);
    expect(formatCountdownLabel(5)).toBe('あと5日');
    expect(formatCountdownLabel(0)).toBe('あと0日（今日）');
    expect(formatCountdownLabel(-3)).toBe('-3日');
  });

  it('parses GeoJSON, projects coordinates for Japan/World/Okinawa, and persists GIS layers via API', async () => {
    const sampleGeoJson = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          id: 'tokyo-sta',
          properties: { name: '東京駅', category: '駅' },
          geometry: { type: 'Point', coordinates: [139.7671, 35.6812] },
        },
        {
          type: 'Feature',
          properties: { name: '那覇', category: '空港' },
          geometry: { type: 'Point', coordinates: [127.646, 26.1958] },
        },
        {
          type: 'Feature',
          properties: { name: 'テスト路線' },
          geometry: {
            type: 'LineString',
            coordinates: [
              [139.7671, 35.6812],
              [135.5023, 34.6937],
            ],
          },
        },
      ],
    });

    const parsed = parseGeoJsonToFeatures(sampleGeoJson);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.features).toHaveLength(3);
    expect(parsed.detectedLabelProperty).toBe('name');

    // Projection sanity checks
    const tokyoJapan = projectJapanPoint([139.7671, 35.6812]);
    expect(tokyoJapan[0]).toBeGreaterThan(500);
    expect(tokyoJapan[1]).toBeGreaterThan(400);

    // Okinawa maps to top-left inset
    const nahaJapan = projectJapanPoint([127.646, 26.1958]);
    expect(nahaJapan[0]).toBeLessThan(350);
    expect(nahaJapan[1]).toBeLessThan(350);

    const tokyoWorld = projectWorldPoint([139.7671, 35.6812]);
    expect(tokyoWorld[0]).toBeGreaterThan(600);
    expect(tokyoWorld[1]).toBeLessThan(300);

    const svgLine = projectFeatureToSvg(parsed.features[2], projectJapanPoint);
    expect(svgLine.linePaths).toHaveLength(1);

    // Invalid GeoJSON returns error
    expect(parseGeoJsonToFeatures('not json').ok).toBe(false);
    expect(
      parseGeoJsonToFeatures(
        JSON.stringify({ type: 'Point', coordinates: [999, 35] })
      ).ok
    ).toBe(false);

    // Create project and test GIS layer CRUD
    const createProjRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'GISテスト', mapType: 'japan' }),
    });
    expect(createProjRes.status).toBe(201);
    const project = ((await createProjRes.json()) as { project: ProjectDetail }).project;
    expect(project.gisLayers).toEqual([]);

    const addLayerRes = await app.request(`/api/projects/${project.id}/gis-layers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '拠点・路線',
        color: '#3b82f6',
        opacity: 0.8,
        showLabels: true,
        labelProperty: 'name',
        features: parsed.features,
      }),
    });
    expect(addLayerRes.status).toBe(201);
    const afterAdd = ((await addLayerRes.json()) as { project: ProjectDetail }).project;
    expect(afterAdd.gisLayers).toHaveLength(1);
    const layer = afterAdd.gisLayers[0];
    expect(layer.name).toBe('拠点・路線');
    expect(layer.color).toBe('#3b82f6');
    expect(layer.opacity).toBe(0.8);
    expect(layer.visible).toBe(true);
    expect(layer.showLabels).toBe(true);
    expect(layer.features).toHaveLength(3);

    const patchLayerRes = await app.request(
      `/api/projects/${project.id}/gis-layers/${layer.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ visible: false, opacity: 0.5, color: '#10b981' }),
      }
    );
    expect(patchLayerRes.status).toBe(200);
    const afterPatch = ((await patchLayerRes.json()) as { project: ProjectDetail }).project;
    expect(afterPatch.gisLayers[0].visible).toBe(false);
    expect(afterPatch.gisLayers[0].opacity).toBe(0.5);
    expect(afterPatch.gisLayers[0].color).toBe('#10b981');

    const delLayerRes = await app.request(
      `/api/projects/${project.id}/gis-layers/${layer.id}`,
      { method: 'DELETE' }
    );
    expect(delLayerRes.status).toBe(200);
    const afterDel = ((await delLayerRes.json()) as { project: ProjectDetail }).project;
    expect(afterDel.gisLayers).toEqual([]);
  });

  it('detects prefectures from GIS properties and coordinates and merges ToDos without duplicates', async () => {
    const detected = await detectAreasForGisLayer(
      {
        id: 'layer-1',
        name: '拠点',
        color: '#ef4444',
        opacity: 0.8,
        visible: true,
        showLabels: false,
        labelProperty: 'name',
        todoSyncEnabled: false,
        completedColor: DEFAULT_GIS_COMPLETED_COLOR,
        todoMatchProperty: '',
        storageType: 'sqlite',
        featureCount: 3,
        bbox: null,
        createdAt: '2026-12-08T00:00:00Z',
        features: [
          {
            id: 'f1',
            geometry: { type: 'Point', coordinates: [139.7671, 35.6812] },
            properties: { name: '東京駅' },
          },
          {
            id: 'f2',
            geometry: { type: 'Point', coordinates: [127.6792, 26.2123] },
            properties: { name: '那覇市役所' },
          },
          {
            id: 'f3',
            geometry: { type: 'Point', coordinates: [0, 0] },
            properties: { name: '大阪城', prefecture: '大阪府' },
          },
        ],
      },
      'japan'
    );

    expect(detected[0].areaCode).toBe('13');
    expect(detected[0].detectedBy).toBe('coordinate');
    expect(detected[1].areaCode).toBe('47');
    expect(detected[1].detectedBy).toBe('coordinate');
    expect(detected[2].areaCode).toBe('27');
    expect(detected[2].detectedBy).toBe('property');

    const existingRecords = {
      '13': {
        areaCode: '13',
        areaName: '東京都',
        isCompleted: false,
        manualCompleted: false,
        isTarget: false,
        targetDate: null,
        color: null,
        updatedAt: '',
        memo: '',
        todos: [
          {
            id: 'existing-1',
            title: '東京駅',
            completed: true,
            memo: '完了済み',
            kanbanColumnId: 'done',
            kanbanOrder: 0,
          },
        ],
      },
    };

    const merged = buildMergedAreaSettingsForGisTodos(
      [
        { areaCode: '13', title: '東京駅', memo: '' }, // duplicate -> skip
        { areaCode: '13', title: '品川駅', memo: '新規' },
        { areaCode: '47', title: '那覇市役所', memo: '' },
      ],
      existingRecords
    );

    expect(merged.addedCount).toBe(2);
    expect(merged.skippedCount).toBe(1);
    expect(merged.affectedAreaCount).toBe(2);
    expect(merged.areaSettings['13'].todos?.map((t) => t.title)).toEqual([
      '東京駅',
      '品川駅',
    ]);
    expect(merged.areaSettings['47'].todos?.map((t) => t.title)).toEqual([
      '那覇市役所',
    ]);
  });

  it('supports AI agent REST API and MCP server (project creation, area resolution, ToDo prep, completion, remaining query, and API_TOKEN auth)', async () => {
    // 1. Area resolution
    expect(resolveAreaByQuery('japan', '13')?.name).toBe('東京都');
    expect(resolveAreaByQuery('japan', '01')?.name).toBe('北海道');
    expect(resolveAreaByQuery('japan', '東京')?.code).toBe('13');
    expect(resolveAreaByQuery('japan', '福岡県')?.code).toBe('40');
    expect(resolveAreaByQuery('world', 'jpn')?.name).toBe('日本');
    expect(resolveAreaByQuery('world', '日本')?.code).toBe('JPN');
    expect(resolveAreaByQuery('japan', '存在しない県')).toBeUndefined();

    // 2. Create project via /api/agent/projects
    const createRes = await app.request('/api/agent/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'AIエージェント連携テスト',
        mapType: 'japan',
        targetAreas: ['東京', '大阪', '福岡'],
        areas: [
          {
            area: '東京都',
            isTarget: true,
            targetDate: '2026-12-01', // overdue relative to 2026-12-09
            todos: [{ title: '新宿視察', memo: '初期メモ' }],
          },
          {
            area: '福岡県',
            isTarget: true,
            targetDate: '2026-12-20',
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = ((await createRes.json()) as { project: ProjectDetail }).project;
    expect(created.targetAreaCodes).toEqual(['13', '27', '40']);
    expect(created.records['13'].todos).toHaveLength(1);
    const shinjukuId = created.records['13'].todos[0].id;

    // 3. Prepare more ToDos (append mode skips duplicate '新宿視察')
    const prepRes = await app.request(`/api/agent/projects/${created.id}/todos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'append',
        areas: [
          {
            area: '東京',
            todos: [
              { title: '新宿視察', memo: '重複なのでスキップ' },
              { title: '渋谷視察', memo: '午後に訪問' },
            ],
          },
          {
            area: '27',
            isTarget: true,
            targetDate: '2026-12-15',
            todos: [{ title: '梅田視察' }],
          },
        ],
      }),
    });
    expect(prepRes.status).toBe(200);
    const prepData = (await prepRes.json()) as {
      project: ProjectDetail;
      addedCount: number;
      skippedCount: number;
    };
    expect(prepData.addedCount).toBe(2);
    expect(prepData.skippedCount).toBe(1);
    expect(prepData.project.records['13'].todos).toHaveLength(2);

    // 4. Query remaining ToDos (should include 3 todos sorted by targetDate + Fukuoka as uncompletedTargetArea)
    const remRes = await app.request(
      `/api/agent/projects/${created.id}/todos/remaining?targetOnly=true`
    );
    expect(remRes.status).toBe(200);
    const remData = (await remRes.json()) as {
      remainingTodoCount: number;
      remainingTodos: Array<{ areaCode: string; title: string; todoId: string }>;
      uncompletedTargetAreas: Array<{ areaCode: string; areaName: string }>;
    };
    expect(remData.remainingTodoCount).toBe(3);
    expect(remData.remainingTodos.map((t) => `${t.areaCode}:${t.title}`)).toEqual([
      '13:新宿視察',
      '13:渋谷視察',
      '27:梅田視察',
    ]);
    expect(remData.uncompletedTargetAreas).toHaveLength(1);
    expect(remData.uncompletedTargetAreas[0].areaCode).toBe('40');

    // Overdue filter returns only Tokyo (2026-12-01)
    const overdueRes = await app.request(
      `/api/agent/projects/${created.id}/todos/remaining?overdueOnly=true`
    );
    expect(overdueRes.status).toBe(200);
    const overdueData = (await overdueRes.json()) as {
      remainingTodos: Array<{ areaCode: string }>;
    };
    expect(overdueData.remainingTodos.every((t) => t.areaCode === '13')).toBe(true);

    // 5. Complete by todoId, by area+title, and completeArea for Fukuoka
    const compRes = await app.request(
      `/api/agent/projects/${created.id}/todos/complete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [
            { todoId: shinjukuId, memo: '完了追記', appendMemo: true },
            { area: '大阪', title: '梅田視察' },
            { area: '福岡', completeArea: true, memo: '福岡は直接完了' },
          ],
        }),
      }
    );
    expect(compRes.status).toBe(200);
    const compData = (await compRes.json()) as {
      project: ProjectDetail;
      updatedTodoCount: number;
    };
    expect(compData.updatedTodoCount).toBe(2);
    expect(compData.project.records['13'].todos[0].completed).toBe(true);
    expect(compData.project.records['13'].todos[0].memo).toBe('初期メモ\n完了追記');
    expect(compData.project.records['13'].todos[0].completedBy?.id).toBe('ai-agent');
    expect(compData.project.records['27'].isCompleted).toBe(true);
    expect(compData.project.records['40'].isCompleted).toBe(true);
    expect(compData.project.records['40'].updatedBy?.name).toBe('AIエージェント');

    // Remaining should now be only 渋谷視察
    const remAfterRes = await app.request(
      `/api/agent/projects/${created.id}/todos/remaining`
    );
    const remAfter = (await remAfterRes.json()) as {
      remainingTodoCount: number;
      remainingTodos: Array<{ title: string }>;
      uncompletedTargetAreas: Array<unknown>;
    };
    expect(remAfter.remainingTodoCount).toBe(1);
    expect(remAfter.remainingTodos[0].title).toBe('渋谷視察');
    expect(remAfter.uncompletedTargetAreas).toHaveLength(0);

    // 6. API_TOKEN auth middleware check
    const authedApp = createApp(tempDir, { apiToken: 'secret-token-123' });
    const unauthRes = await authedApp.request('/api/agent/projects');
    expect(unauthRes.status).toBe(401);
    const authRes = await authedApp.request('/api/agent/projects', {
      headers: { Authorization: 'Bearer secret-token-123' },
    });
    expect(authRes.status).toBe(200);
    // Browser endpoints remain accessible without token
    const uiRes = await authedApp.request('/api/projects');
    expect(uiRes.status).toBe(200);

    // 7. MCP Server instantiation check
    const mcp = createMcpServer(tempDir);
    expect(mcp).toBeDefined();
  });

  it('persists GIS ToDo sync settings, migrates legacy gis_layers, and resolves feature status colors', async () => {
    // 1. Unit checks for matching and style resolution
    const todoIndex = buildTodoIndexByTitle({
      '13': {
        areaCode: '13',
        areaName: '東京都',
        isCompleted: false,
        manualCompleted: false,
        isTarget: false,
        targetDate: null,
        color: null,
        updatedAt: '2026-12-09T00:00:00Z',
        memo: '',
        todos: [
          { id: 't1', title: ' 高尾山 ', completed: true, memo: '', kanbanColumnId: 'done', kanbanOrder: 0 },
          { id: 't2', title: '東京駅', completed: false, memo: '', kanbanColumnId: 'todo', kanbanOrder: 0 },
        ],
      },
      '19': {
        areaCode: '19',
        areaName: '山梨県',
        isCompleted: false,
        manualCompleted: false,
        isTarget: false,
        targetDate: null,
        color: null,
        updatedAt: '2026-12-09T00:00:00Z',
        memo: '',
        todos: [
          { id: 't3', title: '雲取山', completed: true, memo: '', kanbanColumnId: 'done', kanbanOrder: 1 },
        ],
      },
      '11': {
        areaCode: '11',
        areaName: '埼玉県',
        isCompleted: false,
        manualCompleted: false,
        isTarget: false,
        targetDate: null,
        color: null,
        updatedAt: '2026-12-09T00:00:00Z',
        memo: '',
        todos: [
          { id: 't4', title: '雲取山', completed: false, memo: '', kanbanColumnId: 'todo', kanbanOrder: 1 },
        ],
      },
    });

    const baseLayer = {
      color: '#ef4444',
      completedColor: '#16a34a',
      opacity: 0.8,
      labelProperty: 'name',
      todoMatchProperty: '',
      todoSyncEnabled: true,
    };

    // Whitespace trimmed match -> completed
    const takaoMatch = resolveGisFeatureTodoMatch(
      {
        id: 'f-takao',
        geometry: { type: 'Point', coordinates: [139.2436, 35.6253] },
        properties: { name: '高尾山', code: 'TK-01' },
      },
      baseLayer,
      todoIndex
    );
    expect(takaoMatch.status).toBe('completed');
    expect(takaoMatch.matchedTodos).toHaveLength(1);
    expect(resolveGisFeatureVisualStyle(baseLayer, takaoMatch.status)).toEqual({
      color: '#16a34a',
      opacity: 0.8,
      fillOpacity: 0.8 * 0.45,
    });

    // Incomplete ToDo -> keeps layer base color
    const tokyoMatch = resolveGisFeatureTodoMatch(
      {
        id: 'f-tokyo',
        geometry: { type: 'Point', coordinates: [139.7671, 35.6812] },
        properties: { name: '東京駅' },
      },
      baseLayer,
      todoIndex
    );
    expect(tokyoMatch.status).toBe('incomplete');
    expect(resolveGisFeatureVisualStyle(baseLayer, tokyoMatch.status)).toEqual({
      color: '#ef4444',
      opacity: 0.8,
      fillOpacity: 0.8 * 0.4,
    });

    // Duplicate title across areas: global incomplete, but completed when restricted to 19
    const kumotoriFeat = {
      id: 'f-kumo',
      geometry: { type: 'Point' as const, coordinates: [138.943, 35.855] as [number, number] },
      properties: { name: '雲取山' },
    };
    expect(resolveGisFeatureTodoMatch(kumotoriFeat, baseLayer, todoIndex).status).toBe(
      'incomplete'
    );
    expect(
      resolveGisFeatureTodoMatch(kumotoriFeat, baseLayer, todoIndex, '19').status
    ).toBe('completed');

    // Unregistered feature -> muted gray & reduced opacity
    const unregMatch = resolveGisFeatureTodoMatch(
      {
        id: 'f-fuji',
        geometry: { type: 'Point', coordinates: [138.7274, 35.3606] },
        properties: { name: '富士山' },
      },
      baseLayer,
      todoIndex
    );
    expect(unregMatch.status).toBe('unregistered');
    const unregStyle = resolveGisFeatureVisualStyle(baseLayer, unregMatch.status);
    expect(unregStyle.color).toBe(GIS_UNREGISTERED_COLOR);
    expect(unregStyle.opacity).toBeLessThan(baseLayer.opacity);

    // Custom todoMatchProperty overrides labelProperty
    const customMatch = resolveGisFeatureTodoMatch(
      {
        id: 'f-custom',
        geometry: { type: 'Point', coordinates: [139.2436, 35.6253] },
        properties: { name: '別名表示', altName: '高尾山' },
      },
      { ...baseLayer, todoMatchProperty: 'altName' },
      todoIndex
    );
    expect(customMatch.status).toBe('completed');
    expect(customMatch.matchTitle).toBe('高尾山');

    // todoSyncEnabled: false always returns layer base style regardless of status
    expect(
      resolveGisFeatureVisualStyle(
        { ...baseLayer, todoSyncEnabled: false },
        'unregistered'
      )
    ).toEqual({
      color: '#ef4444',
      opacity: 0.8,
      fillOpacity: 0.8 * 0.4,
    });

    // Kanban column colors take precedence over layer colors when matchedTodos & kanbanColumns are provided
    const testColumns = [
      { id: 'col-todo', name: '未着手', color: '#64748b', isDone: false, sortOrder: 0 },
      { id: 'col-doing', name: '進行中', color: '#f59e0b', isDone: false, sortOrder: 1 },
      { id: 'col-done', name: '完了', color: '#10b981', isDone: true, sortOrder: 2 },
    ];
    expect(
      resolveGisFeatureVisualStyle(baseLayer, 'incomplete', {
        matchedTodos: [
          {
            id: 't-1',
            title: '東京駅',
            completed: false,
            memo: '',
            kanbanColumnId: 'col-doing',
            kanbanOrder: 0,
          },
        ],
        kanbanColumns: testColumns,
      }).color
    ).toBe('#f59e0b');

    // When multiple ToDos match, pick the earliest incomplete column (lowest sortOrder)
    expect(
      resolveGisFeatureVisualStyle(baseLayer, 'incomplete', {
        matchedTodos: [
          {
            id: 't-2',
            title: '複数',
            completed: true,
            memo: '',
            kanbanColumnId: 'col-done',
            kanbanOrder: 0,
          },
          {
            id: 't-3',
            title: '複数',
            completed: false,
            memo: '',
            kanbanColumnId: 'col-doing',
            kanbanOrder: 1,
          },
          {
            id: 't-4',
            title: '複数',
            completed: false,
            memo: '',
            kanbanColumnId: 'col-todo',
            kanbanOrder: 2,
          },
        ],
        kanbanColumns: testColumns,
      }).color
    ).toBe('#64748b');

    // When all matched ToDos are completed, use the done column color
    expect(
      resolveGisFeatureVisualStyle(baseLayer, 'completed', {
        matchedTodos: [
          {
            id: 't-5',
            title: '高尾山',
            completed: true,
            memo: '',
            kanbanColumnId: 'col-done',
            kanbanOrder: 0,
          },
        ],
        kanbanColumns: testColumns,
      }).color
    ).toBe('#10b981');

    // Kanban column filter for GIS features
    const todoDoing = {
      id: 't-doing',
      title: '進行中ToDo',
      completed: false,
      memo: '',
      kanbanColumnId: 'col-doing',
      kanbanOrder: 0,
    };
    const todoDone = {
      id: 't-done',
      title: '完了ToDo',
      completed: true,
      memo: '',
      kanbanColumnId: 'col-done',
      kanbanOrder: 0,
    };
    expect(
      shouldShowGisFeatureForKanbanFilter(baseLayer, [], testColumns, new Set())
    ).toBe(true);
    expect(
      shouldShowGisFeatureForKanbanFilter(
        { todoSyncEnabled: false },
        [],
        testColumns,
        new Set(['col-doing'])
      )
    ).toBe(true);
    expect(
      shouldShowGisFeatureForKanbanFilter(
        baseLayer,
        [],
        testColumns,
        new Set(['col-doing'])
      )
    ).toBe(false);
    expect(
      shouldShowGisFeatureForKanbanFilter(
        baseLayer,
        [todoDoing],
        testColumns,
        new Set(['col-doing'])
      )
    ).toBe(true);
    expect(
      shouldShowGisFeatureForKanbanFilter(
        baseLayer,
        [todoDone],
        testColumns,
        new Set(['col-doing'])
      )
    ).toBe(false);
    expect(
      shouldShowGisFeatureForKanbanFilter(
        baseLayer,
        [todoDone],
        testColumns,
        new Set(['col-doing', 'col-done'])
      )
    ).toBe(true);

    // 2. API POST/PATCH validation and persistence
    const createProjRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'GIS連動テスト', mapType: 'japan' }),
    });
    expect(createProjRes.status).toBe(201);
    const createdProj = ((await createProjRes.json()) as { project: ProjectDetail }).project;

    const feature = {
      id: 'pt-1',
      geometry: { type: 'Point', coordinates: [139.7671, 35.6812] },
      properties: { name: '東京駅', spot: '駅' },
    };

    const badPostRes = await app.request(`/api/projects/${createdProj.id}/gis-layers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '不正完了色',
        completedColor: 'not-a-color',
        features: [feature],
      }),
    });
    expect(badPostRes.status).toBe(400);

    const postRes = await app.request(`/api/projects/${createdProj.id}/gis-layers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '連動レイヤー',
        color: '#ef4444',
        completedColor: '#10b981',
        todoSyncEnabled: true,
        todoMatchProperty: 'spot',
        labelProperty: 'name',
        features: [feature],
      }),
    });
    expect(postRes.status).toBe(201);
    const afterPost = ((await postRes.json()) as { project: ProjectDetail }).project;
    expect(afterPost.gisLayers[0].todoSyncEnabled).toBe(true);
    expect(afterPost.gisLayers[0].completedColor).toBe('#10b981');
    expect(afterPost.gisLayers[0].todoMatchProperty).toBe('spot');

    const badPatchRes = await app.request(
      `/api/projects/${createdProj.id}/gis-layers/${afterPost.gisLayers[0].id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ completedColor: '#xyz' }),
      }
    );
    expect(badPatchRes.status).toBe(400);

    const patchRes = await app.request(
      `/api/projects/${createdProj.id}/gis-layers/${afterPost.gisLayers[0].id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          todoSyncEnabled: false,
          completedColor: '#0ea5e9',
          todoMatchProperty: 'name',
        }),
      }
    );
    expect(patchRes.status).toBe(200);
    const afterPatch = ((await patchRes.json()) as { project: ProjectDetail }).project;
    expect(afterPatch.gisLayers[0].todoSyncEnabled).toBe(false);
    expect(afterPatch.gisLayers[0].completedColor).toBe('#0ea5e9');
    expect(afterPatch.gisLayers[0].todoMatchProperty).toBe('name');

    // 3. Legacy gis_layers SQLite table migration check
    const legacyId = 'legacy-gis-layers-project';
    const legacyPath = path.join(tempDir, `${legacyId}.sqlite`);
    const db = new DatabaseSync(legacyPath);
    try {
      db.exec(`
        CREATE TABLE project_meta (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          color TEXT NOT NULL DEFAULT '#22c55e',
          map_type TEXT NOT NULL DEFAULT 'japan',
          target_count INTEGER NOT NULL DEFAULT 47,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE area_records (
          area_code TEXT PRIMARY KEY,
          area_name TEXT NOT NULL,
          manual_completed INTEGER NOT NULL DEFAULT 1,
          color TEXT DEFAULT NULL,
          updated_at TEXT NOT NULL,
          memo TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE gis_layers (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          color TEXT NOT NULL DEFAULT '#ef4444',
          opacity REAL NOT NULL DEFAULT 0.75,
          visible INTEGER NOT NULL DEFAULT 1,
          show_labels INTEGER NOT NULL DEFAULT 1,
          label_property TEXT NOT NULL DEFAULT 'name',
          features_json TEXT NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        INSERT INTO project_meta (id, name, description, color, map_type, target_count, created_at, updated_at)
        VALUES ('${legacyId}', '旧GISテーブル移行', '', '#22c55e', 'japan', 47, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z');
        INSERT INTO gis_layers (id, name, color, opacity, visible, show_labels, label_property, features_json, sort_order, created_at)
        VALUES ('legacy-layer-1', '旧レイヤー', '#ef4444', 0.75, 1, 1, 'name', '[]', 0, '2026-12-08T00:00:00.000Z');
      `);
    } finally {
      db.close();
    }

    const legacyRes = await app.request(`/api/projects/${legacyId}`);
    expect(legacyRes.status).toBe(200);
    const legacyProject = ((await legacyRes.json()) as { project: ProjectDetail }).project;
    expect(legacyProject.gisLayers).toHaveLength(1);
    expect(legacyProject.gisLayers[0].todoSyncEnabled).toBe(false);
    expect(legacyProject.gisLayers[0].completedColor).toBe(DEFAULT_GIS_COMPLETED_COLOR);
    expect(legacyProject.gisLayers[0].todoMatchProperty).toBe('');
  });

  it('supports Kanban columns customization, cross-area priority ordering, completion sync, and MCP tools', async () => {
    // 1. Create project with ToDos across two areas -> default 3 Kanban columns
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'カンバンテスト',
        mapType: 'japan',
        areaSettings: {
          '13': {
            todos: [
              { id: 't-tokyo-1', title: '東京タスクA' },
              { id: 't-tokyo-2', title: '東京タスクB' },
            ],
          },
          '27': {
            todos: [{ id: 't-osaka-1', title: '大阪タスクA' }],
          },
        },
      }),
    });
    expect(createRes.status).toBe(201);
    const created = ((await createRes.json()) as { project: ProjectDetail }).project;
    expect(created.kanbanColumns.map((c) => c.name)).toEqual([
      '未着手',
      '進行中',
      '完了',
    ]);
    expect(created.records['13'].todos.map((t) => [t.kanbanColumnId, t.kanbanOrder])).toEqual([
      ['todo', 0],
      ['todo', 1],
    ]);
    expect(created.records['27'].todos[0].kanbanColumnId).toBe('todo');
    expect(created.records['27'].todos[0].kanbanOrder).toBe(2);

    // 2. Reorder within 'todo' column: move Osaka task to top (index 0)
    const reorderRes = await app.request(`/api/projects/${created.id}/kanban/move`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        todoId: 't-osaka-1',
        targetColumnId: 'todo',
        targetIndex: 0,
      }),
    });
    expect(reorderRes.status).toBe(200);
    const afterReorder = ((await reorderRes.json()) as { project: ProjectDetail }).project;
    expect(afterReorder.records['27'].todos[0].kanbanOrder).toBe(0);
    expect(afterReorder.records['13'].todos[0].kanbanOrder).toBe(1);
    expect(afterReorder.records['13'].todos[1].kanbanOrder).toBe(2);

    // 3. Move Tokyo task 1 to 'in_progress' -> still incomplete
    const inProgRes = await app.request(`/api/projects/${created.id}/kanban/move`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        todoId: 't-tokyo-1',
        targetColumnId: 'in_progress',
        targetIndex: 0,
      }),
    });
    expect(inProgRes.status).toBe(200);
    const afterInProg = ((await inProgRes.json()) as { project: ProjectDetail }).project;
    expect(afterInProg.records['13'].todos[0].kanbanColumnId).toBe('in_progress');
    expect(afterInProg.records['13'].todos[0].completed).toBe(false);

    // 4. Move Osaka task to 'done' with actor -> completed = true & area 27 completed
    const doneRes = await app.request(`/api/projects/${created.id}/kanban/move`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        todoId: 't-osaka-1',
        targetColumnId: 'done',
        targetIndex: 0,
        actor: { id: 'u1', name: '田中', icon: '👩', color: '#ec4899' },
      }),
    });
    expect(doneRes.status).toBe(200);
    const afterDone = ((await doneRes.json()) as { project: ProjectDetail }).project;
    expect(afterDone.records['27'].isCompleted).toBe(true);
    expect(afterDone.records['27'].todos[0].completed).toBe(true);
    expect(afterDone.records['27'].todos[0].completedBy?.name).toBe('田中');
    expect(afterDone.completedCount).toBe(1);

    // 5. Customize columns: rename 'todo' -> 'バックログ', remove 'in_progress', add 'レビュー中'
    //    t-tokyo-1 was in 'in_progress' (not done) -> should automatically move to 'バックログ' (first non-done col)
    const customColsRes = await app.request(`/api/projects/${created.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kanbanColumns: [
          { id: 'todo', name: 'バックログ', color: '#64748b', isDone: false },
          { id: 'review', name: 'レビュー中', color: '#f59e0b', isDone: false },
          { id: 'done', name: '完了済み', color: '#10b981', isDone: true },
        ],
      }),
    });
    expect(customColsRes.status).toBe(200);
    const afterCustomCols = ((await customColsRes.json()) as { project: ProjectDetail }).project;
    expect(afterCustomCols.kanbanColumns.map((c) => c.name)).toEqual([
      'バックログ',
      'レビュー中',
      '完了済み',
    ]);
    expect(afterCustomCols.records['13'].todos[0].kanbanColumnId).toBe('todo');
    expect(afterCustomCols.records['27'].todos[0].kanbanColumnId).toBe('done');

    // 6. Validation errors on kanban/move and kanbanColumns
    const badMoveRes = await app.request(`/api/projects/${created.id}/kanban/move`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        todoId: 't-tokyo-1',
        targetColumnId: 'non_existent',
        targetIndex: 0,
      }),
    });
    expect(badMoveRes.status).toBe(400);

    const emptyColsRes = await app.request(`/api/projects/${created.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kanbanColumns: [] }),
    });
    expect(emptyColsRes.status).toBe(400);

    // 7. MCP server tools: update_kanban_columns, move_kanban_todo, get_remaining_todos
    const mcp = createMcpServer(tempDir);
    const tools = (
      mcp as unknown as {
        _registeredTools: Record<
          string,
          { handler: (args: Record<string, unknown>, extra: unknown) => Promise<{ isError?: boolean; content: Array<{ text: string }> }> }
        >;
      }
    )._registeredTools;

    const mcpMoveRes = await tools.move_kanban_todo.handler(
      {
        projectId: created.id,
        area: '東京',
        title: '東京タスクA',
        targetColumn: 'レビュー中',
        targetIndex: 0,
      },
      {}
    );
    expect(mcpMoveRes.isError).toBeFalsy();
    const mcpMovedData = JSON.parse(mcpMoveRes.content[0].text) as {
      project: ProjectDetail;
      movedTodoId: string;
      targetColumnId: string;
    };
    expect(mcpMovedData.targetColumnId).toBe('review');
    expect(mcpMovedData.project.records['13'].todos[0].kanbanColumnId).toBe('review');

    const mcpRemainingRes = await tools.get_remaining_todos.handler(
      { projectId: created.id },
      {}
    );
    expect(mcpRemainingRes.isError).toBeFalsy();
    const remainingData = JSON.parse(mcpRemainingRes.content[0].text) as {
      remainingTodos: Array<{ todoId: string; kanbanColumnName: string }>;
    };
    const tokyo1Remaining = remainingData.remainingTodos.find(
      (t) => t.todoId === 't-tokyo-1'
    );
    expect(tokyo1Remaining?.kanbanColumnName).toBe('レビュー中');
  });

  it('upserts and deletes individual GIS layer features for ToDo location mapping and formats geocoded addresses', async () => {
    expect(
      formatGeocodedAddress({
        lat: 35.65858,
        lng: 139.74543,
        pref: '東京都',
        city: '港区',
        town: '芝公園四丁目',
        addr: '2-8',
        level: 3,
      })
    ).toBe('東京都港区芝公園四丁目2-8');
    expect(getGeocodeLevelLabel(3)).toBe('町丁目・番地レベルで特定');

    const createProjRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'ToDo位置追加テスト', mapType: 'japan' }),
    });
    expect(createProjRes.status).toBe(201);
    const project = ((await createProjRes.json()) as { project: ProjectDetail }).project;

    const createLayerRes = await app.request(`/api/projects/${project.id}/gis-layers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'ToDo位置情報',
        todoSyncEnabled: true,
        todoMatchProperty: 'name',
        features: [
          {
            id: 'todo-t1',
            geometry: { type: 'Point', coordinates: [139.74543, 35.65858] },
            properties: { name: '東京タワー', address: '東京都港区芝公園4-2-8', todoId: 't1' },
          },
        ],
      }),
    });
    expect(createLayerRes.status).toBe(201);
    const withLayer = ((await createLayerRes.json()) as { project: ProjectDetail }).project;
    const layerId = withLayer.gisLayers[0].id;

    // 1. Add a new feature to existing layer
    const addFeatRes = await app.request(
      `/api/projects/${project.id}/gis-layers/${layerId}/features`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'todo-t2',
          geometry: { type: 'Point', coordinates: [139.8107, 35.71006] },
          properties: { name: '東京スカイツリー', address: '東京都墨田区押上1-1-2', todoId: 't2' },
        }),
      }
    );
    expect(addFeatRes.status).toBe(200);
    const afterAdd = ((await addFeatRes.json()) as { project: ProjectDetail }).project;
    expect(afterAdd.gisLayers[0].features).toHaveLength(2);

    // 2. Update existing feature (upsert by id)
    const updateFeatRes = await app.request(
      `/api/projects/${project.id}/gis-layers/${layerId}/features`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'todo-t1',
          geometry: { type: 'Point', coordinates: [139.7455, 35.6586] },
          properties: { name: '東京タワー', address: '東京都港区芝公園4-2-8（更新）', todoId: 't1' },
        }),
      }
    );
    expect(updateFeatRes.status).toBe(200);
    const afterUpdate = ((await updateFeatRes.json()) as { project: ProjectDetail }).project;
    expect(afterUpdate.gisLayers[0].features).toHaveLength(2);
    expect(afterUpdate.gisLayers[0].features[0].properties.address).toBe(
      '東京都港区芝公園4-2-8（更新）'
    );

    // 3. Reject invalid geometry
    const invalidRes = await app.request(
      `/api/projects/${project.id}/gis-layers/${layerId}/features`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'todo-bad',
          geometry: { type: 'Point', coordinates: [999, 999] },
          properties: {},
        }),
      }
    );
    expect(invalidRes.status).toBe(400);

    // 4. Delete feature
    const delFeatRes = await app.request(
      `/api/projects/${project.id}/gis-layers/${layerId}/features/todo-t2`,
      { method: 'DELETE' }
    );
    expect(delFeatRes.status).toBe(200);
    const afterDel = ((await delFeatRes.json()) as { project: ProjectDetail }).project;
    expect(afterDel.gisLayers[0].features).toHaveLength(1);
    expect(afterDel.gisLayers[0].features[0].id).toBe('todo-t1');
  });

  it('supports MCP geocode_address and set_todo_location tools', async () => {
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'MCPジオコーダーテスト',
        mapType: 'japan',
        areaSettings: {
          '13': {
            todos: [
              { id: 'mcp-t1', title: '東京タワー' },
              { id: 'mcp-t2', title: '浅草寺' },
            ],
          },
        },
      }),
    });
    expect(createRes.status).toBe(201);
    const project = ((await createRes.json()) as { project: ProjectDetail }).project;

    const mockGeocodeFn = async (address: string) => {
      if (address.includes('芝公園')) {
        return {
          lat: 35.65858,
          lng: 139.74543,
          pref: '東京都',
          city: '港区',
          town: '芝公園四丁目',
          addr: '2-8',
          level: 3,
          formattedAddress: '東京都港区芝公園四丁目2-8',
        };
      }
      if (address.includes('浅草')) {
        return {
          lat: 35.71476,
          lng: 139.79665,
          pref: '東京都',
          city: '台東区',
          town: '浅草二丁目',
          addr: '3-1',
          level: 3,
          formattedAddress: '東京都台東区浅草二丁目3-1',
        };
      }
      throw new Error('住所が見つかりません');
    };

    const mcp = createMcpServer(tempDir, { geocodeFn: mockGeocodeFn });
    const tools = (
      mcp as unknown as {
        _registeredTools: Record<
          string,
          {
            handler: (
              args: Record<string, unknown>,
              extra: unknown
            ) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;
          }
        >;
      }
    )._registeredTools;

    // 1. geocode_address
    const geoRes = await tools.geocode_address.handler(
      { address: '東京都港区芝公園4-2-8' },
      {}
    );
    expect(geoRes.isError).toBeFalsy();
    const geoData = JSON.parse(geoRes.content[0].text) as {
      lat: number;
      lng: number;
      formattedAddress: string;
    };
    expect(geoData.lat).toBe(35.65858);
    expect(geoData.lng).toBe(139.74543);
    expect(geoData.formattedAddress).toBe('東京都港区芝公園四丁目2-8');

    // 2. set_todo_location -> auto-creates ToDo-synced GIS layer
    const setRes1 = await tools.set_todo_location.handler(
      {
        projectId: project.id,
        area: '東京',
        title: '東京タワー',
        address: '東京都港区芝公園4-2-8',
      },
      {}
    );
    expect(setRes1.isError).toBeFalsy();
    const set1Data = JSON.parse(setRes1.content[0].text) as {
      project: ProjectDetail;
      layerId: string;
    };
    expect(set1Data.project.gisLayers).toHaveLength(1);
    expect(set1Data.project.gisLayers[0].name).toBe('ToDo位置情報');
    expect(set1Data.project.gisLayers[0].todoSyncEnabled).toBe(true);
    expect(set1Data.project.gisLayers[0].features[0].geometry.coordinates).toEqual([
      139.74543,
      35.65858,
    ]);

    // 3. set_todo_location on second ToDo -> adds to existing synced layer
    const setRes2 = await tools.set_todo_location.handler(
      {
        projectId: project.id,
        todoId: 'mcp-t2',
        address: '東京都台東区浅草2-3-1',
      },
      {}
    );
    expect(setRes2.isError).toBeFalsy();
    const set2Data = JSON.parse(setRes2.content[0].text) as {
      project: ProjectDetail;
    };
    expect(set2Data.project.gisLayers).toHaveLength(1);
    expect(set2Data.project.gisLayers[0].features).toHaveLength(2);

    // 4. Unknown address -> returns error
    const badRes = await tools.set_todo_location.handler(
      {
        projectId: project.id,
        todoId: 'mcp-t1',
        address: '存在しない住所',
      },
      {}
    );
    expect(badRes.isError).toBe(true);
  });

  it('normalizes SQLite GIS features, migrates legacy features_json, supports FlatGeobuf external storage, conversion, query API, and export', async () => {
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'GISストレージテスト', mapType: 'japan' }),
    });
    expect(createRes.status).toBe(201);
    const project = ((await createRes.json()) as { project: ProjectDetail }).project;

    const sampleFeatures = [
      {
        id: 'station-tokyo',
        geometry: { type: 'Point', coordinates: [139.7671, 35.6812] },
        properties: { name: '東京駅', category: 'station', meta: { lines: 10 } },
      },
      {
        id: 'route-chuo',
        geometry: {
          type: 'LineString',
          coordinates: [
            [139.7671, 35.6812],
            [139.7005, 35.6895],
          ],
        },
        properties: { name: '中央線区間', category: 'line', meta: { rapid: true } },
      },
      {
        id: 'park-osaka',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [135.52, 34.68],
              [135.53, 34.68],
              [135.53, 34.69],
              [135.52, 34.69],
              [135.52, 34.68],
            ],
          ],
        },
        properties: { name: '大阪城公園', category: 'park', meta: { area: 'kansai' } },
      },
    ];

    // 1. SQLite normalized storage
    const sqlitePostRes = await app.request(`/api/projects/${project.id}/gis-layers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'SQLite正規化レイヤー',
        storageType: 'sqlite',
        features: sampleFeatures,
      }),
    });
    expect(sqlitePostRes.status).toBe(201);
    const afterSqlite = ((await sqlitePostRes.json()) as { project: ProjectDetail }).project;
    const sqliteLayer = afterSqlite.gisLayers[0];
    expect(sqliteLayer.storageType).toBe('sqlite');
    expect(sqliteLayer.featureCount).toBe(3);
    expect(sqliteLayer.bbox).toEqual([135.52, 34.68, 139.7671, 35.6895]);
    expect(sqliteLayer.features).toHaveLength(3);

    // Inspect SQLite directly: features_json is '[]' and gis_features has 3 rows
    const dbCheck1 = new DatabaseSync(path.join(tempDir, `${project.id}.sqlite`));
    try {
      const layerRow = dbCheck1
        .prepare('SELECT features_json, feature_count FROM gis_layers WHERE id = ?')
        .get(sqliteLayer.id) as { features_json: string; feature_count: number };
      expect(layerRow.features_json).toBe('[]');
      expect(layerRow.feature_count).toBe(3);
      const featRows = dbCheck1
        .prepare('SELECT id, bbox_min_lng, bbox_max_lng FROM gis_features WHERE layer_id = ?')
        .all(sqliteLayer.id) as Array<{ id: string; bbox_min_lng: number; bbox_max_lng: number }>;
      expect(featRows).toHaveLength(3);
    } finally {
      dbCheck1.close();
    }

    // Upsert & delete single feature on SQLite layer
    const upsertRes = await app.request(
      `/api/projects/${project.id}/gis-layers/${sqliteLayer.id}/features`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'sapporo-pt',
          geometry: { type: 'Point', coordinates: [141.3545, 43.0618] },
          properties: { name: '札幌駅', category: 'station' },
        }),
      }
    );
    expect(upsertRes.status).toBe(200);
    const afterUpsert = ((await upsertRes.json()) as { project: ProjectDetail }).project;
    expect(afterUpsert.gisLayers[0].featureCount).toBe(4);
    expect(afterUpsert.gisLayers[0].bbox?.[2]).toBeCloseTo(141.3545, 4);

    const delFeatRes = await app.request(
      `/api/projects/${project.id}/gis-layers/${sqliteLayer.id}/features/sapporo-pt`,
      { method: 'DELETE' }
    );
    expect(delFeatRes.status).toBe(200);
    const afterDelFeat = ((await delFeatRes.json()) as { project: ProjectDetail }).project;
    expect(afterDelFeat.gisLayers[0].featureCount).toBe(3);
    expect(afterDelFeat.gisLayers[0].bbox).toEqual([135.52, 34.68, 139.7671, 35.6895]);

    // 2. FlatGeobuf external storage (mixed geometry + string ID + nested props)
    const fgbPostRes = await app.request(`/api/projects/${project.id}/gis-layers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'FGB外部レイヤー',
        storageType: 'flatgeobuf',
        features: sampleFeatures,
      }),
    });
    expect(fgbPostRes.status).toBe(201);
    const afterFgb = ((await fgbPostRes.json()) as { project: ProjectDetail }).project;
    const fgbLayer = afterFgb.gisLayers[1];
    expect(fgbLayer.storageType).toBe('flatgeobuf');
    expect(fgbLayer.featureCount).toBe(3);
    expect(fgbLayer.features).toHaveLength(3);
    expect(fgbLayer.features[0]).toEqual(sampleFeatures[0]);
    expect(fgbLayer.features[1]).toEqual(sampleFeatures[1]);
    expect(fgbLayer.features[2]).toEqual(sampleFeatures[2]);

    const expectedFgbPath = path.join(tempDir, 'gis', project.id, `${fgbLayer.id}.fgb`);
    expect(fs.existsSync(expectedFgbPath)).toBe(true);

    // Ensure gis_features has 0 rows for flatgeobuf layer
    const dbCheck2 = new DatabaseSync(path.join(tempDir, `${project.id}.sqlite`));
    try {
      const fgbFeatCount = dbCheck2
        .prepare('SELECT COUNT(*) AS cnt FROM gis_features WHERE layer_id = ?')
        .get(fgbLayer.id) as { cnt: number };
      expect(fgbFeatCount.cnt).toBe(0);
    } finally {
      dbCheck2.close();
    }

    // 3. Query extraction API consistency across SQLite and FlatGeobuf
    const qQueries = [
      'bbox=139.0,35.0,140.0,36.0',
      'geometryType=Polygon',
      'propertyKey=category&propertyValue=station',
      'q=大阪',
      'limit=1&offset=1',
    ];
    for (const qs of qQueries) {
      const r1 = await app.request(
        `/api/projects/${project.id}/gis-layers/${sqliteLayer.id}/features?${qs}`
      );
      const r2 = await app.request(
        `/api/projects/${project.id}/gis-layers/${fgbLayer.id}/features?${qs}`
      );
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      const j1 = (await r1.json()) as {
        matchedCount: number;
        totalCount: number;
        features: GisFeature[];
      };
      const j2 = (await r2.json()) as {
        matchedCount: number;
        totalCount: number;
        features: GisFeature[];
      };
      expect(j1.totalCount).toBe(3);
      expect(j2.totalCount).toBe(3);
      expect(j1.matchedCount).toBe(j2.matchedCount);
      expect(j1.features).toEqual(j2.features);
    }

    // Query validation errors
    const badBboxRes = await app.request(
      `/api/projects/${project.id}/gis-layers/${sqliteLayer.id}/features?bbox=140,35,139,36`
    );
    expect(badBboxRes.status).toBe(400);
    const badGeomRes = await app.request(
      `/api/projects/${project.id}/gis-layers/${sqliteLayer.id}/features?geometryType=Invalid`
    );
    expect(badGeomRes.status).toBe(400);

    // 4. Lightweight project metadata query (?includeGisFeatures=false)
    const metaOnlyRes = await app.request(
      `/api/projects/${project.id}?includeGisFeatures=false`
    );
    expect(metaOnlyRes.status).toBe(200);
    const metaOnly = ((await metaOnlyRes.json()) as { project: ProjectDetail }).project;
    expect(metaOnly.gisLayers[0].features).toEqual([]);
    expect(metaOnly.gisLayers[0].featureCount).toBe(3);
    expect(metaOnly.gisLayers[1].features).toEqual([]);
    expect(metaOnly.gisLayers[1].featureCount).toBe(3);

    // 5. .fgb binary export endpoint for both SQLite and FlatGeobuf layers
    for (const l of [sqliteLayer, fgbLayer]) {
      const expRes = await app.request(
        `/api/projects/${project.id}/gis-layers/${l.id}/export.fgb`
      );
      expect(expRes.status).toBe(200);
      const buf = new Uint8Array(await expRes.arrayBuffer());
      expect(String.fromCharCode(...buf.slice(0, 3))).toBe('fgb');
    }

    // 6. Single-feature upsert & delete on FlatGeobuf layer
    const fgbUpsert = await app.request(
      `/api/projects/${project.id}/gis-layers/${fgbLayer.id}/features`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'fukuoka-pt',
          geometry: { type: 'Point', coordinates: [130.4017, 33.5902] },
          properties: { name: '博多駅' },
        }),
      }
    );
    expect(fgbUpsert.status).toBe(200);
    const afterFgbUpsert = ((await fgbUpsert.json()) as { project: ProjectDetail }).project;
    expect(afterFgbUpsert.gisLayers[1].featureCount).toBe(4);

    const fgbDelFeat = await app.request(
      `/api/projects/${project.id}/gis-layers/${fgbLayer.id}/features/fukuoka-pt`,
      { method: 'DELETE' }
    );
    expect(fgbDelFeat.status).toBe(200);
    const afterFgbDelFeat = ((await fgbDelFeat.json()) as { project: ProjectDetail }).project;
    expect(afterFgbDelFeat.gisLayers[1].featureCount).toBe(3);

    // 7. Bidirectional storage conversion: flatgeobuf -> sqlite -> flatgeobuf
    const toSqliteRes = await app.request(
      `/api/projects/${project.id}/gis-layers/${fgbLayer.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ storageType: 'sqlite' }),
      }
    );
    expect(toSqliteRes.status).toBe(200);
    const afterToSqlite = ((await toSqliteRes.json()) as { project: ProjectDetail }).project;
    expect(afterToSqlite.gisLayers[1].storageType).toBe('sqlite');
    expect(afterToSqlite.gisLayers[1].features).toHaveLength(3);
    expect(fs.existsSync(expectedFgbPath)).toBe(false);

    const toFgbRes = await app.request(
      `/api/projects/${project.id}/gis-layers/${fgbLayer.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ storageType: 'flatgeobuf' }),
      }
    );
    expect(toFgbRes.status).toBe(200);
    const afterToFgb = ((await toFgbRes.json()) as { project: ProjectDetail }).project;
    expect(afterToFgb.gisLayers[1].storageType).toBe('flatgeobuf');
    expect(afterToFgb.gisLayers[1].features).toHaveLength(3);
    expect(fs.existsSync(expectedFgbPath)).toBe(true);

    // 8. Cleanup on layer delete and project delete
    const delLayerRes = await app.request(
      `/api/projects/${project.id}/gis-layers/${fgbLayer.id}`,
      { method: 'DELETE' }
    );
    expect(delLayerRes.status).toBe(200);
    expect(fs.existsSync(expectedFgbPath)).toBe(false);

    // Convert remaining SQLite layer to FGB, then delete project -> directory removed
    const toFgb2 = await app.request(
      `/api/projects/${project.id}/gis-layers/${sqliteLayer.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ storageType: 'flatgeobuf' }),
      }
    );
    expect(toFgb2.status).toBe(200);
    const projectGisDir = path.join(tempDir, 'gis', project.id);
    expect(fs.existsSync(projectGisDir)).toBe(true);

    const delProjRes = await app.request(`/api/projects/${project.id}`, {
      method: 'DELETE',
    });
    expect(delProjRes.status).toBe(200);
    expect(fs.existsSync(projectGisDir)).toBe(false);

    // 9. Auto-migration of legacy gis_layers.features_json with real features
    const legacyId = 'legacy-gis-features-mig';
    const legacyDbPath = path.join(tempDir, `${legacyId}.sqlite`);
    const legacyDb = new DatabaseSync(legacyDbPath);
    try {
      legacyDb.exec(`
        CREATE TABLE project_meta (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          color TEXT NOT NULL DEFAULT '#22c55e',
          map_type TEXT NOT NULL DEFAULT 'japan',
          target_count INTEGER NOT NULL DEFAULT 47,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE area_records (
          area_code TEXT PRIMARY KEY,
          area_name TEXT NOT NULL,
          manual_completed INTEGER NOT NULL DEFAULT 1,
          color TEXT DEFAULT NULL,
          updated_at TEXT NOT NULL,
          memo TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE gis_layers (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          color TEXT NOT NULL DEFAULT '#ef4444',
          opacity REAL NOT NULL DEFAULT 0.75,
          visible INTEGER NOT NULL DEFAULT 1,
          show_labels INTEGER NOT NULL DEFAULT 1,
          label_property TEXT NOT NULL DEFAULT 'name',
          features_json TEXT NOT NULL,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        INSERT INTO project_meta (id, name, description, color, map_type, target_count, created_at, updated_at)
        VALUES ('${legacyId}', '旧GIS移行', '', '#22c55e', 'japan', 47, '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z');
      `);
      legacyDb
        .prepare(
          `INSERT INTO gis_layers (id, name, color, opacity, visible, show_labels, label_property, features_json, sort_order, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          'legacy-l1',
          '移行レイヤー',
          '#ef4444',
          0.8,
          1,
          1,
          'name',
          JSON.stringify(sampleFeatures.slice(0, 2)),
          0,
          '2026-12-08T00:00:00.000Z'
        );
    } finally {
      legacyDb.close();
    }

    const migratedRes = await app.request(`/api/projects/${legacyId}`);
    expect(migratedRes.status).toBe(200);
    const migratedProject = ((await migratedRes.json()) as { project: ProjectDetail }).project;
    expect(migratedProject.gisLayers).toHaveLength(1);
    expect(migratedProject.gisLayers[0].storageType).toBe('sqlite');
    expect(migratedProject.gisLayers[0].featureCount).toBe(2);
    expect(migratedProject.gisLayers[0].features).toHaveLength(2);

    const legacyCheck = new DatabaseSync(legacyDbPath);
    try {
      const row = legacyCheck
        .prepare('SELECT features_json, feature_count FROM gis_layers WHERE id = ?')
        .get('legacy-l1') as { features_json: string; feature_count: number };
      expect(row.features_json).toBe('[]');
      expect(row.feature_count).toBe(2);
      const cnt = legacyCheck
        .prepare('SELECT COUNT(*) AS c FROM gis_features WHERE layer_id = ?')
        .get('legacy-l1') as { c: number };
      expect(cnt.c).toBe(2);
    } finally {
      legacyCheck.close();
    }
  });

  it('tracks completedAt on ToDo completion and generates Kanban Markdown progress report', async () => {
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '週次レポートテスト',
        mapType: 'japan',
        kanbanColumns: [
          { id: 'todo', name: '未着手', color: '#64748b', isDone: false },
          { id: 'in_progress', name: '進行中', color: '#3b82f6', isDone: false },
          { id: 'hold', name: '保留', color: '#f59e0b', isDone: false },
          { id: 'done', name: '完了', color: '#10b981', isDone: true },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = ((await createRes.json()) as { project: ProjectDetail }).project;

    // Add ToDos in Tokyo (13)
    const putRes = await app.request(`/api/projects/${created.id}/areas/13`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-14',
        memo: '',
        isTarget: true,
        todos: [
          { id: 'r1', title: '資料作成', completed: false, kanbanColumnId: 'todo' },
          { id: 'r2', title: 'API実装', completed: false, kanbanColumnId: 'in_progress' },
          { id: 'r3', title: '仕様確認待ち', completed: false, kanbanColumnId: 'hold' },
          { id: 'r4', title: '環境構築', completed: true, kanbanColumnId: 'done' },
        ],
      }),
    });
    expect(putRes.status).toBe(200);
    const afterPut = ((await putRes.json()) as { project: ProjectDetail }).project;
    const todos = afterPut.records['13'].todos;
    expect(todos.find((t) => t.id === 'r4')?.completedAt).toBeTruthy();
    expect(todos.find((t) => t.id === 'r1')?.completedAt).toBeUndefined();

    // Move r1 to done -> completedAt set; move r4 back to todo -> completedAt cleared
    await app.request(`/api/projects/${created.id}/kanban/move`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ todoId: 'r1', targetColumnId: 'done', targetIndex: 0 }),
    });
    const moveBackRes = await app.request(`/api/projects/${created.id}/kanban/move`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ todoId: 'r4', targetColumnId: 'todo', targetIndex: 0 }),
    });
    expect(moveBackRes.status).toBe(200);
    const afterMoves = ((await moveBackRes.json()) as { project: ProjectDetail }).project;
    expect(afterMoves.records['13'].todos.find((t) => t.id === 'r1')?.completedAt).toBeTruthy();
    expect(afterMoves.records['13'].todos.find((t) => t.id === 'r4')?.completedAt).toBeUndefined();

    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    const report = generateKanbanMarkdownReport(afterMoves, now);
    expect(report).toContain(`# 週次レポートテスト タスク進捗レポート （${y}/${m}/${d}）`);
    expect(report).toContain('- **完了 (Done) :** 1 件 (先週比 +1件）');
    expect(report).toContain('- **進行中 (Doing) :** 1 件');
    expect(report).toContain('- **未着手 (ToDo) :** 1 件');
    expect(report).toContain('- **保留・その他 :** 1 件');
    expect(report).toContain('- [東京都] 資料作成');
    expect(report).toContain('- [東京都] API実装');
    expect(report).toContain('- [東京都] 仕様確認待ち');
    expect(report).toContain('- [東京都] 環境構築');
  });

  it('creates a new project from an existing project template with reset ToDos and remapped GIS layers', async () => {
    const srcRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'テンプレート元',
        mapType: 'japan',
        targetAreaCodes: ['13', '27'],
      }),
    });
    expect(srcRes.status).toBe(201);
    const srcProject = ((await srcRes.json()) as { project: ProjectDetail }).project;

    // Add completed ToDo + GIS layer linked to that ToDo ID
    await app.request(`/api/projects/${srcProject.id}/areas/13`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-14',
        memo: '',
        isTarget: true,
        todos: [
          { id: 'orig-todo-1', title: '東京タワー', completed: true, memo: 'メモ1' },
        ],
      }),
    });
    await app.request(`/api/projects/${srcProject.id}/gis-layers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '拠点レイヤー',
        todoSyncEnabled: true,
        features: [
          {
            id: 'f-tower',
            geometry: { type: 'Point', coordinates: [139.7454, 35.6586] },
            properties: { name: '東京タワー', todoId: 'orig-todo-1' },
          },
        ],
      }),
    });

    // Clone into new project
    const cloneRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '複製プロジェクト',
        sourceProjectId: srcProject.id,
        includeGisLayers: true,
      }),
    });
    expect(cloneRes.status).toBe(201);
    const cloned = ((await cloneRes.json()) as { project: ProjectDetail }).project;

    expect(cloned.id).not.toBe(srcProject.id);
    expect(cloned.name).toBe('複製プロジェクト');
    expect(cloned.targetAreaCodes).toEqual(['13', '27']);
    expect(cloned.records['13'].todos).toHaveLength(1);
    const clonedTodo = cloned.records['13'].todos[0];
    expect(clonedTodo.title).toBe('東京タワー');
    expect(clonedTodo.memo).toBe('メモ1');
    expect(clonedTodo.completed).toBe(false);
    expect(clonedTodo.completedAt).toBeUndefined();
    expect(clonedTodo.id).not.toBe('orig-todo-1');

    // GIS layer cloned with todoId remapped to the new todo ID
    expect(cloned.gisLayers).toHaveLength(1);
    expect(cloned.gisLayers[0].features).toHaveLength(1);
    expect(cloned.gisLayers[0].features[0].properties.todoId).toBe(clonedTodo.id);

    // Unknown sourceProjectId -> 404
    const badRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '存在しない元',
        sourceProjectId: 'non-existent-id',
      }),
    });
    expect(badRes.status).toBe(404);
  });

  it('links generated GIS ToDos to source features via todoId and custom match properties', () => {
    const { areaSettings, addedCount, featureTodoLinks } =
      buildMergedAreaSettingsForGisTodos(
        [
          {
            featureId: 'feat-mt-1',
            areaCode: '13',
            title: '高尾山',
            memo: '標高599m',
          },
        ],
        {}
      );
    expect(addedCount).toBe(1);
    expect(featureTodoLinks).toHaveLength(1);
    expect(featureTodoLinks[0].featureId).toBe('feat-mt-1');
    const generatedTodoId = featureTodoLinks[0].todoId;
    expect(areaSettings['13'].todos?.[0].id).toBe(generatedTodoId);

    // Even if ToDo title is later renamed, todoId link still matches the feature
    const recordsAfterRename: Record<string, ProjectDetail['records'][string]> = {
      '13': {
        areaCode: '13',
        areaName: '東京都',
        isCompleted: false,
        manualCompleted: false,
        isTarget: true,
        targetDate: null,
        color: null,
        updatedAt: '2026-12-15T00:00:00Z',
        memo: '',
        todos: [
          {
            id: generatedTodoId,
            title: '高尾山（更新後タイトル）',
            completed: true,
            memo: '',
            kanbanColumnId: 'done',
            kanbanOrder: 0,
          },
        ],
      },
    };
    const todoIndex = buildTodoIndexByTitle(recordsAfterRename);
    const linkedFeature: GisFeature = {
      id: 'feat-mt-1',
      geometry: { type: 'Point', coordinates: [139.2436, 35.6253] },
      properties: { mountain: '高尾山', todoId: generatedTodoId },
    };
    const layer = {
      id: 'l-mt',
      name: '百名山',
      color: '#ef4444',
      opacity: 0.8,
      visible: true,
      showLabels: true,
      labelProperty: 'mountain',
      todoSyncEnabled: true,
      completedColor: '#22c55e',
      todoMatchProperty: 'mountain',
      storageType: 'sqlite' as const,
      featureCount: 1,
      bbox: null,
      features: [linkedFeature],
      createdAt: '2026-12-15T00:00:00Z',
    };

    const matchById = resolveGisFeatureTodoMatch(linkedFeature, layer, todoIndex);
    expect(matchById.status).toBe('completed');
    expect(matchById.matchedTodos).toHaveLength(1);

    const foundById = findTodoGisFeature(
      [layer],
      generatedTodoId,
      '高尾山（更新後タイトル）'
    );
    expect(foundById?.feature.id).toBe('feat-mt-1');

    // Fallback when feature has no todoId property yet but matches custom todoMatchProperty
    const legacyFeature: GisFeature = {
      id: 'feat-mt-legacy',
      geometry: { type: 'Point', coordinates: [139.0, 35.8] },
      properties: { mountain: '雲取山' },
    };
    const foundByCustomProp = findTodoGisFeature(
      [{ ...layer, features: [legacyFeature] }],
      'other-todo-id',
      '雲取山'
    );
    expect(foundByCustomProp?.feature.id).toBe('feat-mt-legacy');
  });

  it('fetches and caches LOA town block polygons via /api/loa/towns', async () => {
    let fetchCount = 0;
    const mockApp = createApp(tempDir, {
      loaFetcher: async (url) => {
        fetchCount++;
        const decoded = decodeURIComponent(url);
        if (decoded.endsWith('/東京都千代田区.json')) {
          return new Response(
            JSON.stringify({
              'https://uedayou.net/loa/東京都千代田区': {
                'http://purl.org/dc/terms/hasPart': [
                  { type: 'uri', value: 'https://uedayou.net/loa/東京都千代田区丸の内' },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (decoded.endsWith('/東京都千代田区丸の内.json')) {
          return new Response(
            JSON.stringify({
              'https://uedayou.net/loa/東京都千代田区丸の内': {
                'http://imi.go.jp/ns/core/rdf#表記': [
                  { type: 'literal', value: '東京都千代田区丸の内' },
                ],
                'http://purl.org/dc/terms/hasPart': [
                  { type: 'uri', value: 'https://uedayou.net/loa/東京都千代田区丸の内1丁目' },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (decoded.endsWith('/東京都千代田区丸の内1丁目.geojson')) {
          return new Response(
            JSON.stringify({
              type: 'Feature',
              geometry: {
                type: 'Polygon',
                coordinates: [
                  [
                    [139.76, 35.68],
                    [139.77, 35.68],
                    [139.77, 35.69],
                    [139.76, 35.69],
                    [139.76, 35.68],
                  ],
                ],
              },
              properties: {},
            }),
            { status: 200 }
          );
        }
        return new Response('Not found', { status: 404 });
      },
    });

    // Missing query params -> 400
    const badRes = await mockApp.request('/api/loa/towns?prefName=東京都');
    expect(badRes.status).toBe(400);

    // First fetch hits mock LOA fetcher and caches result
    const res1 = await mockApp.request('/api/loa/towns?prefName=東京都&muniName=千代田区');
    expect(res1.status).toBe(200);
    const data1 = (await res1.json()) as {
      source: string;
      features: GisFeature[];
    };
    expect(data1.source).toBe('loa');
    expect(data1.features).toHaveLength(1);
    expect(data1.features[0].properties.name).toBe('丸の内1丁目');
    expect(fetchCount).toBe(3);

    // Second fetch reads from disk cache without calling LOA fetcher
    const res2 = await mockApp.request('/api/loa/towns?prefName=東京都&muniName=千代田区');
    expect(res2.status).toBe(200);
    const data2 = (await res2.json()) as {
      source: string;
      features: GisFeature[];
    };
    expect(data2.source).toBe('cache');
    expect(data2.features).toHaveLength(1);
    expect(fetchCount).toBe(3);
  });

  it('identifies and filters town-block GIS layers per municipality', () => {
    const chiyodaTownLayer = {
      id: 'layer-town-chiyoda',
      name: '東京都千代田区（町丁目）',
      color: '#3b82f6',
      opacity: 0.65,
      visible: true,
      showLabels: true,
      labelProperty: 'name',
      todoSyncEnabled: true,
      completedColor: '#22c55e',
      todoMatchProperty: 'name',
      storageType: 'sqlite' as const,
      featureCount: 1,
      bbox: null,
      createdAt: '2026-12-15T00:00:00Z',
      features: [
        {
          id: 'loa-1',
          geometry: {
            type: 'Polygon' as const,
            coordinates: [
              [
                [139.76, 35.68],
                [139.77, 35.68],
                [139.77, 35.69],
                [139.76, 35.69],
                [139.76, 35.68],
              ],
            ],
          },
          properties: {
            name: '丸の内1丁目',
            prefName: '東京都',
            muniName: '千代田区',
            loaUri: 'https://uedayou.net/loa/東京都千代田区丸の内1丁目',
          },
        },
      ],
    };

    const pointPinLayer = {
      ...chiyodaTownLayer,
      id: 'layer-pins',
      name: 'ToDo位置情報',
      features: [
        {
          id: 'pin-1',
          geometry: { type: 'Point' as const, coordinates: [139.7671, 35.6812] },
          properties: { name: '東京駅', prefName: '東京都', muniName: '千代田区' },
        },
      ],
    };

    const airportPolygonLayer = {
      ...chiyodaTownLayer,
      id: 'layer-airport',
      name: 'C28-21_Airport',
      features: [
        {
          id: 'ap-1',
          geometry: chiyodaTownLayer.features[0].geometry,
          properties: { C28_005: '東京国際空港' },
        },
      ],
    };

    expect(isTownBlockGisLayer(chiyodaTownLayer)).toBe(true);
    expect(getTownBlockLayerScope(chiyodaTownLayer)).toEqual({
      prefName: '東京都',
      muniName: '千代田区',
    });

    expect(isTownBlockGisLayer(pointPinLayer)).toBe(false);
    expect(isTownBlockGisLayer(airportPolygonLayer)).toBe(false);

    const allLayers = [chiyodaTownLayer, pointPinLayer, airportPolygonLayer];
    expect(filterOutTownBlockLayers(allLayers).map((l) => l.id)).toEqual([
      'layer-pins',
      'layer-airport',
    ]);
    expect(
      findTownBlockLayersForMunicipality(allLayers, '東京都', '千代田区').map(
        (l) => l.id
      )
    ).toEqual(['layer-town-chiyoda']);
    expect(
      findTownBlockLayersForMunicipality(allLayers, '東京都', '新宿区')
    ).toEqual([]);
  });

  it('builds Mercator projections for bbox and aligns surrounding background transforms accurately', () => {
    const bbox: [number, number, number, number] = [139.73, 35.67, 139.78, 35.70];
    const width = 800;
    const height = 560;
    const padding = 56;
    const townProj = buildMercatorProjectionForBBox(bbox, width, height, padding);

    const corners: [number, number][] = [
      [bbox[0], bbox[1]],
      [bbox[0], bbox[3]],
      [bbox[2], bbox[1]],
      [bbox[2], bbox[3]],
    ];
    for (const corner of corners) {
      const [px, py] = projectMunicipalityPoint(corner, townProj);
      expect(px).toBeGreaterThanOrEqual(padding - 1e-6);
      expect(px).toBeLessThanOrEqual(width - padding + 1e-6);
      expect(py).toBeGreaterThanOrEqual(padding - 1e-6);
      expect(py).toBeLessThanOrEqual(height - padding + 1e-6);
    }

    const tokyoStation: [number, number] = [139.7671, 35.6812];
    const [japanX, japanY] = projectJapanPoint(tokyoStation);
    const [directX, directY] = projectMunicipalityPoint(tokyoStation, townProj);
    const transform = computeMercatorToMercatorTransform(
      JAPAN_MAP_MAINLAND_PROJECTION,
      townProj
    );
    const transformedX = japanX * transform.scale + transform.translateX;
    const transformedY = japanY * transform.scale + transform.translateY;

    expect(transformedX).toBeCloseTo(directX, 6);
    expect(transformedY).toBeCloseTo(directY, 6);
  });

  it('computes visible label placements inside viewBox for partially clipped surrounding polygons', () => {
    const bounds = parseSvgViewBox('0 0 800 600');
    expect(bounds).toEqual({ minX: 0, minY: 0, maxX: 800, maxY: 600 });

    const identity = { translateX: 0, translateY: 0, scale: 1 };

    // Polygon whose overall centroid is outside y < 0, partially overlapping [0..800, 0..160]
    const clippedTop = computeVisibleLabelPointForSvgPaths(
      ['M100,-500 L500,-500 L500,160 L100,160 Z'],
      identity,
      bounds,
      { edgeMargin: 28, minVisibleArea: 600 }
    );
    expect(clippedTop).not.toBeNull();
    expect(clippedTop!.x).toBeGreaterThanOrEqual(28);
    expect(clippedTop!.x).toBeLessThanOrEqual(772);
    expect(clippedTop!.y).toBeGreaterThanOrEqual(28);
    expect(clippedTop!.y).toBeLessThanOrEqual(572);

    // Completely off-screen polygon -> null
    expect(
      computeVisibleLabelPointForSvgPaths(
        ['M900,100 L1200,100 L1200,400 L900,400 Z'],
        identity,
        bounds
      )
    ).toBeNull();

    // Polygon with visible area smaller than minVisibleArea -> null
    expect(
      computeVisibleLabelPointForSvgPaths(
        ['M100,100 L110,100 L110,110 L100,110 Z'],
        identity,
        bounds,
        { minVisibleArea: 600 }
      )
    ).toBeNull();

    // preferredPoint inside margin is prioritized; outside falls back to clipped interior
    const poly = ['M100,100 L400,100 L400,300 L100,300 Z'];
    expect(
      computeVisibleLabelPointForSvgPaths(poly, identity, bounds, {
        preferredPoint: [220, 180],
        edgeMargin: 28,
      })
    ).toMatchObject({ x: 220, y: 180 });

    const fallback = computeVisibleLabelPointForSvgPaths(poly, identity, bounds, {
      preferredPoint: [-50, -50],
      edgeMargin: 28,
    });
    expect(fallback).not.toBeNull();
    expect(fallback!.x).toBeCloseTo(250, 4);
    expect(fallback!.y).toBeCloseTo(200, 4);

    // Real data test: Tokyo mainland view with bordering prefectures (Saitama 11, Chiba 12, Kanagawa 14) vs Hokkaido (1)
    const tokyoJson = JSON.parse(
      fs.readFileSync(path.resolve('src/data/municipalities/13.json'), 'utf8')
    ) as {
      views?: Array<{
        id: string;
        viewBox: string;
        projection: {
          minX: number;
          minY: number;
          scale: number;
          offsetX: number;
          offsetY: number;
        };
      }>;
    };
    const mainlandView = tokyoJson.views?.find((v) => v.id === 'mainland')!;
    const tokyoBounds = parseSvgViewBox(mainlandView.viewBox);
    const prefTransform = computeMercatorToMercatorTransform(
      JAPAN_MAP_MAINLAND_PROJECTION,
      mainlandView.projection
    );

    for (const neighborCode of [11, 12, 14]) {
      const prefShape = JAPAN_MAP_PREFECTURES.find((p) => p.code === neighborCode)!;
      const placement = computeVisibleLabelPointForSvgPaths(
        prefShape.paths,
        prefTransform,
        tokyoBounds,
        { edgeMargin: 32, minVisibleArea: 1200 }
      );
      expect(placement).not.toBeNull();
      expect(placement!.x).toBeGreaterThanOrEqual(32);
      expect(placement!.x).toBeLessThanOrEqual(tokyoBounds.maxX - 32);
      expect(placement!.y).toBeGreaterThanOrEqual(32);
      expect(placement!.y).toBeLessThanOrEqual(tokyoBounds.maxY - 32);
    }

    const hokkaidoShape = JAPAN_MAP_PREFECTURES.find((p) => p.code === 1)!;
    expect(
      computeVisibleLabelPointForSvgPaths(
        hokkaidoShape.paths,
        prefTransform,
        tokyoBounds,
        { edgeMargin: 32, minVisibleArea: 1200 }
      )
    ).toBeNull();
  });

  it('caps visual polygon stroke width when zoom increases', () => {
    const baseWidth = 0.8;
    expect(computeZoomCappedStrokeWidth(baseWidth, 1)).toBeCloseTo(baseWidth, 6);

    for (const z of [2, 4, 10, 24]) {
      const svgWidth = computeZoomCappedStrokeWidth(baseWidth, z, 1.5);
      const visualWidth = svgWidth * z;
      expect(visualWidth).toBeLessThanOrEqual(baseWidth * 1.5 + 1e-9);
      expect(visualWidth).toBeGreaterThanOrEqual(baseWidth - 1e-9);
    }

    for (const z of [4, 10, 24]) {
      const visualWidth = computeZoomCappedStrokeWidth(baseWidth, z, 1.5) * z;
      expect(visualWidth).toBeCloseTo(baseWidth * 1.5, 6);
    }

    expect(computeZoomCappedStrokeWidth(0, 4)).toBe(0);
    expect(computeZoomCappedStrokeWidth(-1, 4)).toBe(0);
    expect(computeZoomCappedStrokeWidth(baseWidth, 0)).toBeCloseTo(baseWidth, 6);
    expect(computeZoomCappedStrokeWidth(baseWidth, -3)).toBeCloseTo(baseWidth, 6);
  });

  it('caps visual polygon label font size when zoom increases', () => {
    const baseFontSize = 9;
    expect(computeZoomCappedFontSize(baseFontSize, 1)).toBeCloseTo(baseFontSize, 6);

    for (const z of [2, 4, 10, 24]) {
      const svgFontSize = computeZoomCappedFontSize(baseFontSize, z, 1.6);
      const visualFontSize = svgFontSize * z;
      expect(visualFontSize).toBeLessThanOrEqual(baseFontSize * 1.6 + 1e-9);
      expect(visualFontSize).toBeGreaterThanOrEqual(baseFontSize - 1e-9);
    }

    for (const z of [4, 10, 24]) {
      const visualFontSize = computeZoomCappedFontSize(baseFontSize, z, 1.6) * z;
      expect(visualFontSize).toBeCloseTo(baseFontSize * 1.6, 6);
    }

    expect(computeZoomCappedFontSize(0, 4)).toBe(0);
    expect(computeZoomCappedFontSize(-2, 4)).toBe(0);
  });

  it('culls off-screen surrounding background SVG paths outside viewBox bounds', () => {
    const tokyoJson = JSON.parse(
      fs.readFileSync(path.resolve('src/data/municipalities/13.json'), 'utf8')
    ) as {
      views?: Array<{
        id: string;
        viewBox: string;
        projection: {
          minX: number;
          minY: number;
          scale: number;
          offsetX: number;
          offsetY: number;
        };
      }>;
    };
    const mainlandView = tokyoJson.views?.find((v) => v.id === 'mainland')!;
    const tokyoBounds = parseSvgViewBox(mainlandView.viewBox);
    const prefTransform = computeMercatorToMercatorTransform(
      JAPAN_MAP_MAINLAND_PROJECTION,
      mainlandView.projection
    );

    for (const neighborCode of [11, 12, 14]) {
      const prefShape = JAPAN_MAP_PREFECTURES.find((p) => p.code === neighborCode)!;
      expect(
        doesTransformedSvgPathsIntersectBounds(
          prefShape.paths,
          prefTransform,
          tokyoBounds,
          200
        )
      ).toBe(true);
    }

    for (const farCode of [1, 40]) {
      const prefShape = JAPAN_MAP_PREFECTURES.find((p) => p.code === farCode)!;
      expect(
        doesTransformedSvgPathsIntersectBounds(
          prefShape.paths,
          prefTransform,
          tokyoBounds,
          200
        )
      ).toBe(false);
    }
  });

  it('computes SVG viewBox string for zoom and pan offsets', () => {
    expect(computeZoomedViewBox('0 0 800 600', 1, { x: 0, y: 0 })).toBe(
      '0 0 800 600'
    );
    expect(computeZoomedViewBox('0 0 800 600', 2, { x: 0, y: 0 })).toBe(
      '200 150 400 300'
    );
    expect(computeZoomedViewBox('0 0 800 600', 4, { x: 50, y: -25 })).toBe(
      '250 250 200 150'
    );
  });

  it('resolves coordinate picker base map ids and builds OSM/GSI styles', () => {
    expect(resolvePickerBaseMapId(undefined)).toBe(DEFAULT_PICKER_BASE_MAP);
    expect(resolvePickerBaseMapId('invalid-id')).toBe('osm');
    expect(resolvePickerBaseMapId('gsi_std')).toBe('gsi_std');
    expect(resolvePickerBaseMapId('gsi_pale')).toBe('gsi_pale');
    expect(resolvePickerBaseMapId('gsi_seamlessphoto')).toBe('gsi_seamlessphoto');

    expect(PICKER_BASE_MAP_OPTIONS.map((o) => o.id)).toEqual([
      'osm',
      'gsi_std',
      'gsi_pale',
      'gsi_seamlessphoto',
    ]);

    const stdStyle = buildCoordinatePickerMapStyle('gsi_std');
    expect(stdStyle.sources.basemap).toMatchObject({
      type: 'raster',
      tiles: ['https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png'],
      maxzoom: 18,
    });

    const paleStyle = buildCoordinatePickerMapStyle('gsi_pale');
    expect(paleStyle.sources.basemap).toMatchObject({
      tiles: ['https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png'],
    });

    const photoStyle = buildCoordinatePickerMapStyle('gsi_seamlessphoto');
    expect(photoStyle.sources.basemap).toMatchObject({
      tiles: [
        'https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg',
      ],
    });
  });

  it('supports per-todo targetDate persistence, area fallback, validation, and agent API', async () => {
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '個別目標日テスト',
        mapType: 'japan',
        areaSettings: {
          '13': {
            isTarget: true,
            targetDate: '2099-12-31',
            todos: [
              { title: '個別期限あり', targetDate: '2000-01-10' },
              { title: 'エリア継承タスク' },
            ],
          },
        },
      }),
    });
    expect(createRes.status).toBe(201);
    const { project } = (await createRes.json()) as { project: ProjectDetail };
    const tokyoTodos = project.records['13'].todos;
    expect(tokyoTodos.find((t) => t.title === '個別期限あり')?.targetDate).toBe(
      '2000-01-10'
    );
    expect(
      tokyoTodos.find((t) => t.title === 'エリア継承タスク')?.targetDate
    ).toBeUndefined();

    // Invalid todo targetDate -> 400
    const badRes = await app.request(`/api/projects/${project.id}/areas/13`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-16 10:00',
        memo: '',
        todos: [
          { title: '不正日付', completed: false, targetDate: '2026-02-30' },
        ],
      }),
    });
    expect(badRes.status).toBe(400);

    // Agent API: overdueOnly respects per-todo targetDate over area targetDate
    const overdueRes = await app.request(
      `/api/agent/projects/${project.id}/todos/remaining?overdueOnly=true`
    );
    expect(overdueRes.status).toBe(200);
    const overdueData = (await overdueRes.json()) as {
      remainingTodos: Array<{ title: string; targetDate: string | null }>;
    };
    expect(overdueData.remainingTodos.map((t) => t.title)).toEqual([
      '個別期限あり',
    ]);
    expect(overdueData.remainingTodos[0].targetDate).toBe('2000-01-10');

    // All remaining: 個別期限あり (2000-01-10) sorts before エリア継承タスク (2099-12-31)
    const allRemRes = await app.request(
      `/api/agent/projects/${project.id}/todos/remaining`
    );
    const allRemData = (await allRemRes.json()) as {
      remainingTodos: Array<{ title: string; targetDate: string | null }>;
    };
    expect(allRemData.remainingTodos).toHaveLength(2);
    expect(allRemData.remainingTodos[0]).toMatchObject({
      title: '個別期限あり',
      targetDate: '2000-01-10',
    });
    expect(allRemData.remainingTodos[1]).toMatchObject({
      title: 'エリア継承タスク',
      targetDate: '2099-12-31',
    });

    // Update todo targetDate via PUT area record
    const updateRes = await app.request(`/api/projects/${project.id}/areas/13`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-16 10:05',
        memo: '',
        isTarget: true,
        targetDate: '2099-12-31',
        todos: tokyoTodos.map((t) => ({
          id: t.id,
          title: t.title,
          completed: t.completed,
          memo: t.memo,
          targetDate: t.title === '個別期限あり' ? '2099-06-01' : null,
        })),
      }),
    });
    expect(updateRes.status).toBe(200);
    const updatedData = (await updateRes.json()) as { project: ProjectDetail };
    expect(
      updatedData.project.records['13'].todos.find((t) => t.title === '個別期限あり')
        ?.targetDate
    ).toBe('2099-06-01');
  });

  it('supports bulk deleting selected todos and all todos while preserving area metadata and GIS features', async () => {
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '一括削除テスト',
        mapType: 'japan',
        areaSettings: {
          '13': {
            color: '#ef4444',
            isTarget: true,
            targetDate: '2099-05-01',
            todos: [{ title: '東京A' }, { title: '東京B' }],
          },
          '27': {
            color: '#3b82f6',
            todos: [{ title: '大阪A' }],
          },
        },
      }),
    });
    expect(createRes.status).toBe(201);
    const { project } = (await createRes.json()) as { project: ProjectDetail };

    const tokyoA = project.records['13'].todos.find((t) => t.title === '東京A')!;
    const osakaA = project.records['27'].todos.find((t) => t.title === '大阪A')!;

    // Add a GIS layer with a feature linked to 東京A via todoId
    const layerRes = await app.request(`/api/projects/${project.id}/gis-layers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'テストスポット',
        features: [
          {
            id: 'feat-1',
            geometry: { type: 'Point', coordinates: [139.7671, 35.6812] },
            properties: { name: '東京A', todoId: tokyoA.id },
          },
        ],
      }),
    });
    expect(layerRes.status).toBe(201);

    // 1. Bulk delete selected todos across areas (東京A + 大阪A)
    const delSelectedRes = await app.request(
      `/api/projects/${project.id}/todos/bulk-delete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ todoIds: [tokyoA.id, osakaA.id] }),
      }
    );
    expect(delSelectedRes.status).toBe(200);
    const delSelectedData = (await delSelectedRes.json()) as {
      project: ProjectDetail;
      deletedCount: number;
    };
    expect(delSelectedData.deletedCount).toBe(2);
    expect(delSelectedData.project.records['13'].todos.map((t) => t.title)).toEqual([
      '東京B',
    ]);
    expect(delSelectedData.project.records['27'].todos).toEqual([]);
    // Area color/targetDate & GIS feature are preserved, todoId link cleared
    expect(delSelectedData.project.records['13'].color).toBe('#ef4444');
    expect(delSelectedData.project.records['13'].targetDate).toBe('2099-05-01');
    expect(delSelectedData.project.records['27'].color).toBe('#3b82f6');
    expect(delSelectedData.project.gisLayers[0].features).toHaveLength(1);
    expect(delSelectedData.project.gisLayers[0].features[0].properties.todoId).toBeUndefined();

    // 2. Bulk delete all remaining todos
    const delAllRes = await app.request(
      `/api/projects/${project.id}/todos/bulk-delete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deleteAll: true }),
      }
    );
    expect(delAllRes.status).toBe(200);
    const delAllData = (await delAllRes.json()) as {
      project: ProjectDetail;
      deletedCount: number;
    };
    expect(delAllData.deletedCount).toBe(1);
    expect(delAllData.project.records['13'].todos).toEqual([]);
    expect(delAllData.project.records['13'].targetDate).toBe('2099-05-01');
  });

  it('normalizes virtual subAreaPath hierarchies, matches municipalities/towns, and extracts paths from GIS properties', () => {
    expect(
      normalizeSubAreaPath(' 北海道 ／ 江別市 / ゆめみの南町 ', '北海道', '北海道')
    ).toBe('江別市/ゆめみの南町');
    expect(
      normalizeSubAreaPath('東京 / 千代田区 / 丸の内1丁目', '東京都', '東京')
    ).toBe('千代田区/丸の内1丁目');
    expect(normalizeSubAreaPath('  /  /  ', '北海道')).toBe('');

    expect(formatFullAreaPath('北海道', '江別市/ゆめみの南町')).toBe(
      '北海道/江別市/ゆめみの南町'
    );
    expect(formatAreaBreadcrumb('北海道', '江別市/ゆめみの南町')).toBe(
      '北海道 / 江別市 / ゆめみの南町'
    );
    expect(formatAreaBreadcrumb('北海道', '')).toBe('北海道');

    expect(doesSubAreaPathMatchFilter('江別市/ゆめみの南町', '江別市')).toBe(true);
    expect(
      doesSubAreaPathMatchFilter('江別市/ゆめみの南町', '江別市/ゆめみの南町')
    ).toBe(true);
    expect(doesSubAreaPathMatchFilter('江別市/ゆめみの南町', '江別')).toBe(false);
    expect(doesSubAreaPathMatchFilter('', '江別市')).toBe(false);

    expect(
      doesTodoMatchMunicipality(
        { title: '別のタイトル', subAreaPath: '江別市/ゆめみの南町' },
        '江別市'
      )
    ).toBe(true);
    expect(doesTodoMatchMunicipality({ title: '江別市' }, '江別市')).toBe(true);
    expect(
      doesTodoMatchMunicipality(
        { title: '江別市観光', subAreaPath: '札幌市' },
        '江別市'
      )
    ).toBe(false);

    expect(
      doesTodoMatchTown(
        { title: '丸の内調査', subAreaPath: '千代田区/丸の内1丁目' },
        '千代田区',
        '丸の内1丁目'
      )
    ).toBe(true);
    expect(
      doesTodoMatchTown({ title: '千代田区丸の内1丁目' }, '千代田区', '丸の内1丁目')
    ).toBe(true);

    expect(
      extractSubAreaPathFromProperties(
        { prefName: '北海道', muniName: '江別市', townName: 'ゆめみの南町' },
        '北海道',
        '北海道'
      )
    ).toBe('江別市/ゆめみの南町');
    expect(
      extractSubAreaPathFromProperties(
        { areaPath: '東京都/渋谷区/道玄坂' },
        '東京都',
        '東京'
      )
    ).toBe('渋谷区/道玄坂');
  });

  it('persists subAreaPath on area todos, preserves on template clone, validates length, and merges GIS subAreaPath', async () => {
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'サブエリアテスト',
        mapType: 'japan',
        areaSettings: {
          '1': {
            todos: [
              { title: '公園調査', subAreaPath: '北海道/江別市/ゆめみの南町' },
              { title: 'パス未指定' },
            ],
          },
        },
      }),
    });
    expect(createRes.status).toBe(201);
    const { project } = (await createRes.json()) as { project: ProjectDetail };
    const hokkaidoTodos = project.records['1'].todos;
    expect(hokkaidoTodos.find((t) => t.title === '公園調査')?.subAreaPath).toBe(
      '江別市/ゆめみの南町'
    );
    expect(hokkaidoTodos.find((t) => t.title === 'パス未指定')?.subAreaPath).toBeUndefined();

    // areaPath alias & empty clear via PUT /areas/:areaCode
    const putRes = await app.request(`/api/projects/${project.id}/areas/1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-16 20:10',
        memo: '',
        todos: [
          {
            id: hokkaidoTodos[0].id,
            title: '公園調査',
            completed: false,
            areaPath: '北海道/札幌市/中央区',
          },
          {
            id: hokkaidoTodos[1].id,
            title: 'パス未指定',
            completed: false,
            subAreaPath: '',
          },
        ],
      }),
    });
    expect(putRes.status).toBe(200);
    const putData = (await putRes.json()) as { project: ProjectDetail };
    expect(putData.project.records['1'].todos[0].subAreaPath).toBe('札幌市/中央区');
    expect(putData.project.records['1'].todos[1].subAreaPath).toBeUndefined();

    // >200 chars -> 400
    const badRes = await app.request(`/api/projects/${project.id}/areas/1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-16 20:11',
        memo: '',
        todos: [
          {
            title: '長すぎるパス',
            completed: false,
            subAreaPath: 'あ'.repeat(201),
          },
        ],
      }),
    });
    expect(badRes.status).toBe(400);

    // Template clone preserves subAreaPath
    const cloneRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'サブエリア複製',
        sourceProjectId: project.id,
      }),
    });
    expect(cloneRes.status).toBe(201);
    const cloned = ((await cloneRes.json()) as { project: ProjectDetail }).project;
    expect(cloned.records['1'].todos.find((t) => t.title === '公園調査')?.subAreaPath).toBe(
      '札幌市/中央区'
    );

    // buildMergedAreaSettingsForGisTodos carries subAreaPath
    const merged = buildMergedAreaSettingsForGisTodos(
      [
        {
          areaCode: '13',
          title: '渋谷カフェ',
          memo: '',
          subAreaPath: '渋谷区/神南',
        },
      ],
      putData.project.records
    );
    expect(merged.areaSettings['13'].todos?.[0]).toMatchObject({
      title: '渋谷カフェ',
      subAreaPath: '渋谷区/神南',
    });
  });

  it('reverse-projects prefecture, Okinawa, country, and municipality SVG paths into valid GeoJSON polygons', () => {
    const tokyoGeom = buildPrefectureGeoJsonGeometry('13');
    expect(tokyoGeom).not.toBeNull();
    expect(tokyoGeom?.type === 'Polygon' || tokyoGeom?.type === 'MultiPolygon').toBe(true);
    const tokyoBBox = tokyoGeom ? computeGeometryBBox(tokyoGeom) : null;
    expect(tokyoBBox).not.toBeNull();
    // 東京駅 [139.7671, 35.6812]
    expect(tokyoBBox![0]).toBeLessThanOrEqual(139.7671);
    expect(tokyoBBox![2]).toBeGreaterThanOrEqual(139.7671);
    expect(tokyoBBox![1]).toBeLessThanOrEqual(35.6812);
    expect(tokyoBBox![3]).toBeGreaterThanOrEqual(35.6812);
    expect(
      isGeometryContainedInPolygon(
        { type: 'Point', coordinates: [139.7671, 35.6812] },
        tokyoGeom!
      )
    ).toBe(true);

    // 沖縄 (inset projection)
    const okinawaGeom = buildPrefectureGeoJsonGeometry('47');
    expect(okinawaGeom).not.toBeNull();
    const okinawaBBox = okinawaGeom ? computeGeometryBBox(okinawaGeom) : null;
    expect(okinawaBBox).not.toBeNull();
    // 那覇市付近 [127.6792, 26.2124]
    expect(okinawaBBox![0]).toBeLessThanOrEqual(127.6792);
    expect(okinawaBBox![2]).toBeGreaterThanOrEqual(127.6792);
    expect(okinawaBBox![1]).toBeLessThanOrEqual(26.2124);
    expect(okinawaBBox![3]).toBeGreaterThanOrEqual(26.2124);

    // 世界地図 (Natural Earth I inverse)
    const japanGeom = buildCountryGeoJsonGeometry('JPN');
    expect(japanGeom).not.toBeNull();
    const japanBBox = japanGeom ? computeGeometryBBox(japanGeom) : null;
    expect(japanBBox).not.toBeNull();
    expect(japanBBox![0]).toBeLessThanOrEqual(139.7671);
    expect(japanBBox![2]).toBeGreaterThanOrEqual(139.7671);
    expect(japanBBox![1]).toBeLessThanOrEqual(35.6812);
    expect(japanBBox![3]).toBeGreaterThanOrEqual(35.6812);

    // 市区町村 (東京都渋谷区)
    const tokyoMuniJson = JSON.parse(
      fs.readFileSync(
        path.resolve(process.cwd(), 'src/data/municipalities/13.json'),
        'utf8'
      )
    ) as {
      projection: {
        minX: number;
        minY: number;
        scale: number;
        offsetX: number;
        offsetY: number;
      };
      municipalities: Array<{ name: string; paths: string[] }>;
    };
    const shibuya = tokyoMuniJson.municipalities.find((m) => m.name === '渋谷区');
    expect(shibuya).toBeDefined();
    const shibuyaGeom = buildMunicipalityGeoJsonGeometry(
      shibuya!.paths,
      tokyoMuniJson.projection
    );
    expect(shibuyaGeom).not.toBeNull();
    const shibuyaBBox = shibuyaGeom ? computeGeometryBBox(shibuyaGeom) : null;
    expect(shibuyaBBox).not.toBeNull();
    // 渋谷駅 [139.7016, 35.6580]
    expect(shibuyaBBox![0]).toBeLessThanOrEqual(139.7016);
    expect(shibuyaBBox![2]).toBeGreaterThanOrEqual(139.7016);
    expect(shibuyaBBox![1]).toBeLessThanOrEqual(35.658);
    expect(shibuyaBBox![3]).toBeGreaterThanOrEqual(35.658);
    expect(
      isGeometryContainedInPolygon(
        { type: 'Point', coordinates: [139.7016, 35.658] },
        shibuyaGeom!
      )
    ).toBe(true);
  });

  it('resolves spatial containment with smallest-area priority, polygon holes, layer filters, and feature check status', () => {
    const largeGeom = {
      type: 'Polygon' as const,
      coordinates: [
        [
          [139.6, 35.6],
          [139.9, 35.6],
          [139.9, 35.8],
          [139.6, 35.8],
          [139.6, 35.6],
        ],
      ],
    };
    const smallGeom = {
      type: 'Polygon' as const,
      coordinates: [
        [
          [139.68, 35.64],
          [139.73, 35.64],
          [139.73, 35.68],
          [139.68, 35.68],
          [139.68, 35.64],
        ],
      ],
    };
    const largeTodo = {
      id: 'todo-pref',
      title: '東京都広域タスク',
      completed: false,
      memo: '',
      kanbanColumnId: 'todo',
      kanbanOrder: 0,
      geometry: largeGeom,
      geometrySource: 'prefecture' as const,
      geometryBBox: computeGeometryBBox(largeGeom),
    };
    const smallDoneTodo = {
      id: 'todo-muni',
      title: '渋谷区スポット',
      completed: true,
      memo: '',
      kanbanColumnId: 'done',
      kanbanOrder: 0,
      geometry: smallGeom,
      geometrySource: 'municipality' as const,
      geometryBBox: computeGeometryBBox(smallGeom),
    };

    const records: ProjectDetail['records'] = {
      '13': {
        areaCode: '13',
        areaName: '東京都',
        isCompleted: false,
        manualCompleted: false,
        isTarget: true,
        targetDate: null,
        color: null,
        updatedAt: '2026-12-17 00:00',
        memo: '',
        todos: [largeTodo, smallDoneTodo],
      },
    };

    const todoIndex = buildTodoIndexByTitle(records);
    const polygonTodos = buildPolygonTodoIndex(records);
    expect(polygonTodos.map((e) => e.todo.id)).toEqual(['todo-muni', 'todo-pref']);

    const innerFeature: GisFeature = {
      id: 'pt-inner',
      geometry: { type: 'Point', coordinates: [139.7, 35.66] },
      properties: { name: '渋谷カフェ' },
    };
    const syncLayer = {
      id: 'layer-sync',
      name: 'カフェ',
      color: '#3b82f6',
      completedColor: '#22c55e',
      opacity: 0.8,
      visible: true,
      showLabels: false,
      labelProperty: 'name',
      todoSyncEnabled: true,
      todoMatchProperty: 'name',
      storageType: 'sqlite' as const,
      featureCount: 1,
      bbox: null,
      createdAt: '2026-12-17T00:00:00.000Z',
      features: [innerFeature],
    };
    const noSyncLayer = {
      ...syncLayer,
      id: 'layer-nosync',
      todoSyncEnabled: false,
    };
    const hiddenLayer = {
      ...syncLayer,
      id: 'layer-hidden',
      visible: false,
    };
    const townBlockLayer = {
      ...syncLayer,
      id: '__town_block__13113',
      name: '街区:13113',
      features: [
        {
          id: 'town-1',
          geometry: smallGeom,
          properties: {
            name: '神南1丁目',
            prefName: '東京都',
            muniName: '渋谷区',
            loaTownBlock: true,
          },
        },
      ],
    };

    // 最小面積の渋谷区ToDo（完了）が primary となり、allMatchedTodos は大小両方を含む
    const match = resolveGisFeatureTodoMatch(
      innerFeature,
      syncLayer,
      todoIndex,
      undefined,
      {
        layerId: syncLayer.id,
        polygonTodos,
      }
    );
    expect(match.matchedVia).toBe('polygon');
    expect(match.matchedTodos.map((m) => m.todo.id)).toEqual(['todo-muni']);
    expect(match.allMatchedTodos?.map((m) => m.todo.id)).toEqual([
      'todo-muni',
      'todo-pref',
    ]);
    expect(match.status).toBe('completed');
    const style = resolveGisFeatureVisualStyle(syncLayer, match.status, {
      matchedTodos: match.matchedTodos,
      kanbanColumns: [
        { id: 'todo', name: 'ToDo', color: '#3b82f6', isDone: false, sortOrder: 0 },
        { id: 'done', name: 'Done', color: '#10b981', isDone: true, sortOrder: 1 },
      ],
    });
    expect(style.color).toBe('#10b981');

    // 個別チェック完了が resolveGisFeatureTodoMatch の completed 判定に反映されること
    const outerFeature: GisFeature = {
      id: 'pt-outer',
      geometry: { type: 'Point', coordinates: [139.8, 35.7] },
      properties: { name: '都内ポイント' },
    };
    const beforeCheck = resolveGisFeatureTodoMatch(
      outerFeature,
      syncLayer,
      todoIndex,
      undefined,
      {
        layerId: syncLayer.id,
        polygonTodos,
        completedCheckKeys: new Set(),
      }
    );
    expect(beforeCheck.status).toBe('incomplete');
    const afterCheck = resolveGisFeatureTodoMatch(
      outerFeature,
      syncLayer,
      todoIndex,
      undefined,
      {
        layerId: syncLayer.id,
        polygonTodos,
        completedCheckKeys: buildTodoFeatureCheckSet([
          {
            todoId: 'todo-pref',
            layerId: 'layer-sync',
            featureId: 'pt-outer',
            completed: true,
            completedAt: '2026-12-17T00:00:00.000Z',
          },
        ]),
      }
    );
    expect(afterCheck.status).toBe('completed');

    // 穴 (interior ring) 内側の点は非包含
    const donutPolygon = {
      type: 'Polygon' as const,
      coordinates: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
        [
          [3, 3],
          [7, 3],
          [7, 7],
          [3, 7],
          [3, 3],
        ],
      ],
    };
    expect(
      isGeometryContainedInPolygon(
        { type: 'Point', coordinates: [5, 5] },
        donutPolygon
      )
    ).toBe(false);
    expect(
      isGeometryContainedInPolygon(
        { type: 'Point', coordinates: [1, 1] },
        donutPolygon
      )
    ).toBe(true);

    // getContainedSyncFeaturesForTodo は visible && todoSyncEnabled && 非街区のみ返す
    const contained = getContainedSyncFeaturesForTodo(
      largeTodo,
      [syncLayer, noSyncLayer, hiddenLayer, townBlockLayer]
    );
    expect(contained).toHaveLength(1);
    expect(contained[0].layer.id).toBe('layer-sync');
    expect(contained[0].feature.id).toBe('pt-inner');
  });

  it('persists explicit Todo geometries without auto-assigning on plain creation, syncs feature checks bidirectionally, preserves checks across area edits, and clones geometry without checks', async () => {
    const customPoly = {
      type: 'Polygon' as const,
      coordinates: [
        [
          [139.69, 35.65],
          [139.72, 35.65],
          [139.72, 35.68],
          [139.69, 35.68],
          [139.69, 35.65],
        ],
      ],
    };

    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'ジオメトリ同期テスト',
        mapType: 'japan',
        areaSettings: {
          '13': {
            todos: [
              { id: 't-muni', title: '渋谷の調査', subAreaPath: '渋谷区/神南' },
              { id: 't-pref', title: '都内全般' },
              { id: 't-cleared', title: '領域なし', geometry: null },
              {
                id: 't-custom',
                title: 'カスタム矩形',
                geometry: customPoly,
                geometrySource: 'custom',
              },
            ],
          },
        },
      }),
    });
    expect(createRes.status).toBe(201);
    const { project: created } = (await createRes.json()) as {
      project: ProjectDetail;
    };
    const todos = created.records['13'].todos;
    const muniTodo = todos.find((t) => t.id === 't-muni');
    const prefTodo = todos.find((t) => t.id === 't-pref');
    const clearedTodo = todos.find((t) => t.id === 't-cleared');
    const customTodo = todos.find((t) => t.id === 't-custom');

    expect(muniTodo?.geometry).toBeUndefined();
    expect(muniTodo?.geometrySource).toBeUndefined();
    expect(prefTodo?.geometry).toBeUndefined();
    expect(prefTodo?.geometrySource).toBeUndefined();
    expect(clearedTodo?.geometry).toBeUndefined();
    expect(clearedTodo?.geometrySource).toBeUndefined();
    expect(customTodo?.geometrySource).toBe('custom');
    expect(customTodo?.geometry?.type).toBe('Polygon');

    // Add GIS sync layer with 2 points inside customPoly and 1 point outside
    const layerRes = await app.request(`/api/projects/${created.id}/gis-layers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '点検ポイント',
        todoSyncEnabled: true,
        visible: true,
        labelProperty: 'name',
        features: [
          {
            id: 'p1',
            geometry: { type: 'Point', coordinates: [139.7, 35.66] },
            properties: { name: '地点A' },
          },
          {
            id: 'p2',
            geometry: { type: 'Point', coordinates: [139.71, 35.67] },
            properties: { name: '地点B' },
          },
          {
            id: 'p3',
            geometry: { type: 'Point', coordinates: [139.85, 35.75] },
            properties: { name: '矩形外C' },
          },
        ],
      }),
    });
    expect(layerRes.status).toBe(201);
    const afterLayer = ((await layerRes.json()) as { project: ProjectDetail }).project;
    const layerId = afterLayer.gisLayers[0].id;

    // 1) Check p1 -> parent t-custom stays incomplete
    const check1Res = await app.request(
      `/api/projects/${created.id}/todos/t-custom/feature-checks`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ layerId, featureId: 'p1', completed: true }),
      }
    );
    expect(check1Res.status).toBe(200);
    const afterCheck1 = ((await check1Res.json()) as { project: ProjectDetail }).project;
    expect(
      afterCheck1.todoFeatureChecks?.some(
        (c) => c.todoId === 't-custom' && c.featureId === 'p1' && c.completed
      )
    ).toBe(true);
    expect(
      afterCheck1.records['13'].todos.find((t) => t.id === 't-custom')?.completed
    ).toBe(false);

    // 2) Check p2 -> all contained features checked -> parent auto-moves to done
    const check2Res = await app.request(
      `/api/projects/${created.id}/todos/t-custom/feature-checks`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ layerId, featureId: 'p2', completed: true }),
      }
    );
    expect(check2Res.status).toBe(200);
    const afterCheck2 = ((await check2Res.json()) as { project: ProjectDetail }).project;
    const doneCustom = afterCheck2.records['13'].todos.find((t) => t.id === 't-custom');
    expect(doneCustom?.completed).toBe(true);
    expect(doneCustom?.kanbanColumnId).toBe('done');
    expect(doneCustom?.completedAt).toBeTruthy();

    // 3) Uncheck p1 -> parent reverts to incomplete column ('in_progress' since p2 still checked)
    const uncheck1Res = await app.request(
      `/api/projects/${created.id}/todos/t-custom/feature-checks`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ layerId, featureId: 'p1', completed: false }),
      }
    );
    expect(uncheck1Res.status).toBe(200);
    const afterUncheck1 = ((await uncheck1Res.json()) as { project: ProjectDetail })
      .project;
    const revertedCustom = afterUncheck1.records['13'].todos.find(
      (t) => t.id === 't-custom'
    );
    expect(revertedCustom?.completed).toBe(false);
    expect(revertedCustom?.kanbanColumnId).toBe('in_progress');
    expect(revertedCustom?.completedAt).toBeUndefined();

    // 4) Area edit via PUT preserves geometry and existing p2 feature check (ON DELETE CASCADE regression)
    const putAreaRes = await app.request(`/api/projects/${created.id}/areas/13`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-17 09:30',
        memo: '更新メモ',
        todos: afterUncheck1.records['13'].todos.map((t) =>
          t.id === 't-custom'
            ? {
                id: t.id,
                title: 'カスタム矩形(編集後)',
                completed: t.completed,
                kanbanColumnId: t.kanbanColumnId,
                memo: 'メモ追記',
              }
            : {
                id: t.id,
                title: t.title,
                completed: t.completed,
                kanbanColumnId: t.kanbanColumnId,
              }
        ),
      }),
    });
    expect(putAreaRes.status).toBe(200);
    const afterPutArea = ((await putAreaRes.json()) as { project: ProjectDetail })
      .project;
    const editedCustom = afterPutArea.records['13'].todos.find(
      (t) => t.id === 't-custom'
    );
    expect(editedCustom?.title).toBe('カスタム矩形(編集後)');
    expect(editedCustom?.geometrySource).toBe('custom');
    expect(editedCustom?.geometry?.type).toBe('Polygon');
    expect(
      afterPutArea.todoFeatureChecks?.some(
        (c) => c.todoId === 't-custom' && c.featureId === 'p2' && c.completed
      )
    ).toBe(true);

    // 5) Move parent ToDo to 'done' via kanban/move -> marks contained p1 & p2 (not p3)
    const moveDoneRes = await app.request(
      `/api/projects/${created.id}/kanban/move`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          todoId: 't-custom',
          targetColumnId: 'done',
          targetIndex: 0,
        }),
      }
    );
    expect(moveDoneRes.status).toBe(200);
    const afterMoveDone = ((await moveDoneRes.json()) as { project: ProjectDetail })
      .project;
    const customChecks = (afterMoveDone.todoFeatureChecks ?? []).filter(
      (c) => c.todoId === 't-custom' && c.completed
    );
    expect(customChecks.map((c) => c.featureId).sort()).toEqual(['p1', 'p2']);

    // 6) Template clone preserves geometry & geometrySource, resets todoFeatureChecks
    const cloneRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'ジオメトリ複製テスト',
        sourceProjectId: created.id,
      }),
    });
    expect(cloneRes.status).toBe(201);
    const cloned = ((await cloneRes.json()) as { project: ProjectDetail }).project;
    const clonedCustom = cloned.records['13'].todos.find(
      (t) => t.title === 'カスタム矩形(編集後)'
    );
    expect(clonedCustom?.geometrySource).toBe('custom');
    expect(clonedCustom?.geometry?.type).toBe('Polygon');
    expect(clonedCustom?.completed).toBe(false);
    expect(cloned.todoFeatureChecks ?? []).toEqual([]);
  });

  it('supports custom subTodos CRUD, bidirectional completion sync with GIS features, cascade protection, and template cloning', async () => {
    const customPoly = {
      type: 'Polygon' as const,
      coordinates: [
        [
          [139.69, 35.65],
          [139.72, 35.65],
          [139.72, 35.68],
          [139.69, 35.68],
          [139.69, 35.65],
        ],
      ],
    };

    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '子ToDoテスト',
        mapType: 'japan',
        areaSettings: {
          '13': {
            todos: [
              {
                id: 't-sub-only',
                title: '書類準備',
                subTodos: [{ title: '申請書作成' }, { title: '確認印取得' }],
              },
              {
                id: 't-mixed',
                title: '現地＋事務',
                geometry: customPoly,
                geometrySource: 'custom',
                subTodos: [{ title: '報告書提出' }],
              },
            ],
          },
        },
      }),
    });
    expect(createRes.status).toBe(201);
    const { project: created } = (await createRes.json()) as {
      project: ProjectDetail;
    };
    const subOnly = created.records['13'].todos.find(
      (t) => t.id === 't-sub-only'
    )!;
    expect(subOnly.subTodos?.map((s) => s.title)).toEqual([
      '申請書作成',
      '確認印取得',
    ]);
    expect(subOnly.subTodos?.every((s) => !s.completed)).toBe(true);

    // Add a 3rd subTodo via POST endpoint
    const addRes = await app.request(
      `/api/projects/${created.id}/todos/t-sub-only/subtodos`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '郵送手配' }),
      }
    );
    expect(addRes.status).toBe(201);
    const afterAdd = ((await addRes.json()) as { project: ProjectDetail }).project;
    const subList = afterAdd.records['13'].todos.find(
      (t) => t.id === 't-sub-only'
    )!.subTodos!;
    expect(subList).toHaveLength(3);

    // Complete all 3 subTodos -> parent moves to 'done'
    for (const s of subList) {
      const patchRes = await app.request(
        `/api/projects/${created.id}/todos/t-sub-only/subtodos/${s.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ completed: true }),
        }
      );
      expect(patchRes.status).toBe(200);
    }
    const getAfterAllDone = await app.request(`/api/projects/${created.id}`);
    const afterAllDone = (
      (await getAfterAllDone.json()) as { project: ProjectDetail }
    ).project;
    const doneParent = afterAllDone.records['13'].todos.find(
      (t) => t.id === 't-sub-only'
    )!;
    expect(doneParent.completed).toBe(true);
    expect(doneParent.kanbanColumnId).toBe('done');

    // Uncheck one subTodo -> parent reverts to 'in_progress'
    const uncheckRes = await app.request(
      `/api/projects/${created.id}/todos/t-sub-only/subtodos/${subList[0].id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ completed: false }),
      }
    );
    expect(uncheckRes.status).toBe(200);
    const afterUncheck = ((await uncheckRes.json()) as { project: ProjectDetail })
      .project;
    const revertedParent = afterUncheck.records['13'].todos.find(
      (t) => t.id === 't-sub-only'
    )!;
    expect(revertedParent.completed).toBe(false);
    expect(revertedParent.kanbanColumnId).toBe('in_progress');

    // Delete the unchecked subTodo -> remaining 2 are checked -> parent becomes 'done' again
    const delRes = await app.request(
      `/api/projects/${created.id}/todos/t-sub-only/subtodos/${subList[0].id}`,
      { method: 'DELETE' }
    );
    expect(delRes.status).toBe(200);
    const afterDel = ((await delRes.json()) as { project: ProjectDetail }).project;
    const reDoneParent = afterDel.records['13'].todos.find(
      (t) => t.id === 't-sub-only'
    )!;
    expect(reDoneParent.completed).toBe(true);
    expect(reDoneParent.subTodos).toHaveLength(2);

    // Mixed GIS feature + subTodo: GIS check alone does not complete parent if subTodo is unchecked
    const layerRes = await app.request(`/api/projects/${created.id}/gis-layers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '混在レイヤー',
        todoSyncEnabled: true,
        visible: true,
        labelProperty: 'name',
        features: [
          {
            id: 'mp1',
            geometry: { type: 'Point', coordinates: [139.7, 35.66] },
            properties: { name: '地点M1' },
          },
        ],
      }),
    });
    expect(layerRes.status).toBe(201);
    const layerId = ((await layerRes.json()) as { project: ProjectDetail }).project
      .gisLayers[0].id;

    const featCheckRes = await app.request(
      `/api/projects/${created.id}/todos/t-mixed/feature-checks`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ layerId, featureId: 'mp1', completed: true }),
      }
    );
    expect(featCheckRes.status).toBe(200);
    const afterFeatCheck = (
      (await featCheckRes.json()) as { project: ProjectDetail }
    ).project;
    expect(
      afterFeatCheck.records['13'].todos.find((t) => t.id === 't-mixed')?.completed
    ).toBe(false);

    // Area edit omitting subTodos preserves existing subTodos (ON DELETE CASCADE protection)
    const putAreaRes = await app.request(`/api/projects/${created.id}/areas/13`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updatedAt: '2026-12-17 11:20',
        memo: 'メモ更新',
        todos: afterFeatCheck.records['13'].todos.map((t) => ({
          id: t.id,
          title: t.id === 't-mixed' ? '現地＋事務(更新)' : t.title,
          completed: t.completed,
          kanbanColumnId: t.kanbanColumnId,
        })),
      }),
    });
    expect(putAreaRes.status).toBe(200);
    const afterAreaEdit = ((await putAreaRes.json()) as { project: ProjectDetail })
      .project;
    const mixedAfterEdit = afterAreaEdit.records['13'].todos.find(
      (t) => t.id === 't-mixed'
    )!;
    expect(mixedAfterEdit.subTodos?.map((s) => s.title)).toEqual(['報告書提出']);

    // Moving t-mixed to 'done' marks its subTodos completed
    const moveDoneRes = await app.request(
      `/api/projects/${created.id}/kanban/move`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          todoId: 't-mixed',
          targetColumnId: 'done',
          targetIndex: 0,
        }),
      }
    );
    expect(moveDoneRes.status).toBe(200);
    const afterMoveDone = ((await moveDoneRes.json()) as { project: ProjectDetail })
      .project;
    expect(
      afterMoveDone.records['13'].todos
        .find((t) => t.id === 't-mixed')
        ?.subTodos?.every((s) => s.completed)
    ).toBe(true);

    // Template clone preserves subTodo titles/order and resets completed to false
    const cloneRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '子ToDo複製テスト',
        sourceProjectId: created.id,
      }),
    });
    expect(cloneRes.status).toBe(201);
    const cloned = ((await cloneRes.json()) as { project: ProjectDetail }).project;
    const clonedSubOnly = cloned.records['13'].todos.find(
      (t) => t.title === '書類準備'
    );
    expect(clonedSubOnly?.subTodos?.map((s) => s.title)).toEqual([
      '確認印取得',
      '郵送手配',
    ]);
    expect(clonedSubOnly?.subTodos?.every((s) => !s.completed)).toBe(true);
  });
});
