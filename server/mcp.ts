import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  agentCompleteTodos,
  agentCreateProject,
  agentGetRemainingTodos,
  agentMoveKanbanTodo,
  agentPrepareAreaTodos,
  agentSetTodoLocation,
  agentUpdateKanbanColumns,
} from './agentService.ts';
import { getDefaultDataDir, getProjectAsync, isValidProjectId, listProjects } from './db.ts';
import { geocodeJapaneseAddress, type GeocodeAddressFn } from './geocoder.ts';

function jsonResult(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errorResult(message: string) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
  };
}

const areaInputSchema = z.object({
  area: z.string().describe('都道府県名・略称・コード（例: "東京都", "東京", "13"）または国名・ISO3コード（例: "日本", "JPN"）'),
  isTarget: z.boolean().optional().describe('目標対象エリアに指定するか'),
  targetDate: z.string().nullable().optional().describe('達成目標日（YYYY-MM-DD形式、解除時はnull）'),
  color: z.string().nullable().optional().describe('エリア個別色（#rrggbb形式、解除時はnull）'),
  todos: z
    .array(
      z.object({
        title: z.string().describe('ToDoタイトル'),
        memo: z.string().optional().describe('ToDoメモ'),
        targetDate: z
          .string()
          .nullable()
          .optional()
          .describe('ToDo個別の達成目標日（YYYY-MM-DD形式、解除時はnull）'),
      })
    )
    .optional()
    .describe('設定するToDoリスト'),
});

export function createMcpServer(
  dataDir: string = getDefaultDataDir(),
  options: { geocodeFn?: GeocodeAddressFn } = {}
): McpServer {
  const geocodeFn = options.geocodeFn ?? geocodeJapaneseAddress;
  const server = new McpServer({
    name: 'map-todo',
    version: '1.0.0',
  });

  server.registerTool(
    'list_projects',
    {
      description: '白地図プロジェクトの一覧と達成状況を取得します。',
    },
    async () => {
      const projects = listProjects(dataDir);
      return jsonResult({ projects });
    }
  );

  server.registerTool(
    'get_project',
    {
      description: '指定したプロジェクトの詳細（エリア進捗・ToDo・目標日・GISレイヤー）を取得します。',
      inputSchema: {
        projectId: z.string().describe('プロジェクトID'),
      },
    },
    async ({ projectId }) => {
      if (!isValidProjectId(projectId)) {
        return errorResult('プロジェクトが見つかりません');
      }
      const project = await getProjectAsync(dataDir, projectId);
      if (!project) {
        return errorResult('プロジェクトが見つかりません');
      }
      return jsonResult({ project });
    }
  );

  server.registerTool(
    'create_project',
    {
      description:
        '新しい白地図プロジェクトを作成します。目標エリアの指定や、初期ToDo・達成目標日の同時設定も可能です。',
      inputSchema: {
        name: z.string().describe('プロジェクト名（1〜100文字）'),
        mapType: z.enum(['japan', 'world']).optional().describe('地図の種類（japan または world、デフォルト japan）'),
        description: z.string().optional().describe('プロジェクトの説明'),
        color: z.string().optional().describe('基本の塗りつぶし色（#rrggbb）'),
        targetCount: z.number().int().optional().describe('目標達成数（targetAreas未指定時）'),
        targetAreas: z
          .array(z.string())
          .optional()
          .describe('目標にする都道府県・国のリスト（例: ["東京", "大阪", "福岡"]）'),
        areas: z.array(areaInputSchema).optional().describe('初期設定するエリア別の目標・ToDoリスト'),
      },
    },
    async (args) => {
      const result = agentCreateProject(dataDir, args);
      if (!result.ok) {
        return errorResult(result.error);
      }
      return jsonResult(result.data);
    }
  );

  server.registerTool(
    'prepare_area_todos',
    {
      description:
        '指定したエリア（複数可）にToDoや目標設定を用意します。デフォルトでは既存ToDoを保持したまま末尾に追記し、同名タイトルはスキップします。',
      inputSchema: {
        projectId: z.string().describe('プロジェクトID'),
        mode: z
          .enum(['append', 'replace'])
          .optional()
          .describe('append（既存ToDoへ追記・重複スキップ、デフォルト）または replace（上書き）'),
        areas: z.array(areaInputSchema).min(1).describe('ToDoや目標を設定するエリア配列'),
      },
    },
    async ({ projectId, mode, areas }) => {
      if (!isValidProjectId(projectId)) {
        return errorResult('プロジェクトが見つかりません');
      }
      const result = agentPrepareAreaTodos(dataDir, projectId, { mode, areas });
      if (!result.ok) {
        return errorResult(result.error);
      }
      return jsonResult(result.data);
    }
  );

  server.registerTool(
    'complete_todos',
    {
      description:
        'ToDo項目（todoId または area+title）を完了/未完了に更新、またはToDo未設定のエリア自体を完了にします。複数件の一括更新やメモ追記にも対応します。',
      inputSchema: {
        projectId: z.string().describe('プロジェクトID'),
        actor: z
          .string()
          .nullable()
          .optional()
          .describe('記録者（省略時は 🤖 AIエージェント、nullで未指定、または利用者マスタのID/名前）'),
        items: z
          .array(
            z.union([
              z.object({
                area: z.string().describe('エリア名・コード（ToDo未設定エリアの完了時）'),
                completeArea: z.literal(true).describe('ToDo未設定のエリア自体を完了する場合は true'),
                completed: z.boolean().optional().describe('完了状態（デフォルト true）'),
                memo: z.string().optional().describe('エリアメモ'),
                appendMemo: z.boolean().optional().describe('trueで既存メモへ追記'),
              }),
              z.object({
                todoId: z.string().optional().describe('ToDoのID（todoId または area+title で指定）'),
                area: z.string().optional().describe('エリア名・コード（titleで指定する場合は必須）'),
                title: z.string().optional().describe('ToDoタイトル（完全一致）'),
                completed: z.boolean().optional().describe('完了状態（デフォルト true、falseで未完了に戻す）'),
                memo: z.string().optional().describe('ToDoメモ'),
                appendMemo: z.boolean().optional().describe('trueで既存メモへ追記'),
              }),
            ])
          )
          .min(1)
          .describe('完了/更新するToDoまたはエリアの配列'),
      },
    },
    async ({ projectId, actor, items }) => {
      if (!isValidProjectId(projectId)) {
        return errorResult('プロジェクトが見つかりません');
      }
      const result = agentCompleteTodos(dataDir, projectId, { actor, items });
      if (!result.ok) {
        return errorResult(result.error);
      }
      return jsonResult(result.data);
    }
  );

  server.registerTool(
    'get_remaining_todos',
    {
      description:
        '残っている未完了ToDo一覧（目標日順）と、ToDo未設定のまま未完了の目標エリア一覧を取得します。',
      inputSchema: {
        projectId: z.string().describe('プロジェクトID'),
        area: z.string().optional().describe('特定エリアで絞り込む場合の名前またはコード'),
        targetOnly: z.boolean().optional().describe('trueの場合、目標対象エリアのみに絞り込み'),
        overdueOnly: z.boolean().optional().describe('trueの場合、目標日を超過した項目のみに絞り込み'),
      },
    },
    async ({ projectId, area, targetOnly, overdueOnly }) => {
      if (!isValidProjectId(projectId)) {
        return errorResult('プロジェクトが見つかりません');
      }
      const result = agentGetRemainingTodos(dataDir, projectId, {
        area,
        targetOnly,
        overdueOnly,
      });
      if (!result.ok) {
        return errorResult(result.error);
      }
      return jsonResult(result.data);
    }
  );

  server.registerTool(
    'update_kanban_columns',
    {
      description:
        'プロジェクトのカンバン列（名前・色・完了扱い・並び順）をカスタマイズします。既存の列が削除された場合、その列のToDoは自動的に別の列へ移動します。',
      inputSchema: {
        projectId: z.string().describe('プロジェクトID'),
        columns: z
          .array(
            z.object({
              id: z.string().optional().describe('既存列のID（更新時に指定、新規は省略）'),
              name: z.string().describe('列名（1〜40文字）'),
              color: z.string().optional().describe('列カラー（#rrggbb）'),
              isDone: z.boolean().optional().describe('完了扱いの列にする場合は true'),
            })
          )
          .min(1)
          .max(20)
          .describe('設定するカンバン列の配列（並び順どおり）'),
      },
    },
    async ({ projectId, columns }) => {
      if (!isValidProjectId(projectId)) {
        return errorResult('プロジェクトが見つかりません');
      }
      const result = agentUpdateKanbanColumns(dataDir, projectId, columns);
      if (!result.ok) {
        return errorResult(result.error);
      }
      return jsonResult(result.data);
    }
  );

  server.registerTool(
    'move_kanban_todo',
    {
      description:
        'ToDoを指定したカンバン列（状態）と表示位置（優先順位）へ移動します。完了扱いの列へ移動すると自動で完了状態になります。',
      inputSchema: {
        projectId: z.string().describe('プロジェクトID'),
        todoId: z.string().optional().describe('ToDoのID（todoId または area+title で指定）'),
        area: z.string().optional().describe('エリア名・コード（titleで指定する場合は必須）'),
        title: z.string().optional().describe('ToDoタイトル（完全一致）'),
        targetColumn: z.string().describe('移動先のカンバン列IDまたは列名（例: "進行中", "done"）'),
        targetIndex: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('移動先列内での表示順（0が最優先。省略時は末尾に追加）'),
        actor: z
          .string()
          .nullable()
          .optional()
          .describe('記録者（完了列への移動時、省略時は 🤖 AIエージェント）'),
      },
    },
    async ({ projectId, todoId, area, title, targetColumn, targetIndex, actor }) => {
      if (!isValidProjectId(projectId)) {
        return errorResult('プロジェクトが見つかりません');
      }
      const result = agentMoveKanbanTodo(dataDir, projectId, {
        todoId,
        area,
        title,
        targetColumn,
        targetIndex,
        actor,
      });
      if (!result.ok) {
        return errorResult(result.error);
      }
      return jsonResult(result.data);
    }
  );

  server.registerTool(
    'geocode_address',
    {
      description:
        '日本の住所文字列から緯度・経度および正規化済み住所を取得します（Geolonia住所正規化エンジン使用）。',
      inputSchema: {
        address: z.string().describe('検索する日本の住所（例: "東京都港区芝公園4-2-8"）'),
      },
    },
    async ({ address }) => {
      try {
        const result = await geocodeFn(address);
        return jsonResult(result);
      } catch (err) {
        return errorResult(
          err instanceof Error ? err.message : '住所から位置情報を取得できませんでした'
        );
      }
    }
  );

  server.registerTool(
    'set_todo_location',
    {
      description:
        '指定したToDoに対して住所（または緯度・経度）からGISレイヤーへPoint地物を追加・更新します。既存レイヤーがなければToDo連動レイヤーを自動作成します。',
      inputSchema: {
        projectId: z.string().describe('プロジェクトID'),
        todoId: z.string().optional().describe('ToDoのID（todoId または area+title で指定）'),
        area: z.string().optional().describe('エリア名・コード（titleで指定する場合は必須）'),
        title: z.string().optional().describe('ToDoタイトル（完全一致）'),
        address: z.string().optional().describe('日本の住所文字列（lat/lng未指定時にジオコーディングして座標を取得）'),
        lat: z.number().optional().describe('緯度（直接指定する場合）'),
        lng: z.number().optional().describe('経度（直接指定する場合）'),
        layerId: z.string().optional().describe('追加先の既存GISレイヤーID'),
        layerName: z.string().optional().describe('追加先または新規作成するGISレイヤー名（デフォルト: "ToDo位置情報"）'),
        layerColor: z.string().optional().describe('新規レイヤー作成時の配色（#rrggbb）'),
      },
    },
    async ({ projectId, todoId, area, title, address, lat, lng, layerId, layerName, layerColor }) => {
      if (!isValidProjectId(projectId)) {
        return errorResult('プロジェクトが見つかりません');
      }
      const result = await agentSetTodoLocation(
        dataDir,
        projectId,
        { todoId, area, title, address, lat, lng, layerId, layerName, layerColor },
        geocodeFn
      );
      if (!result.ok) {
        return errorResult(result.error);
      }
      return jsonResult(result.data);
    }
  );

  return server;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
