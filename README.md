# map-todo（白地図ToDo・作業記録マップ）

都道府県や国・地域をまたがった作業・訪問・調査などを行う際に、白地図へチェック（塗りつぶし）することで完了や進捗を管理できるToDoリストアプリです。

## 主な特徴

- **日本地図・世界地図に対応**
  - 日本地図（47都道府県）および世界地図（197の国と地域）の白地図に対応しています。
  - 地図のズーム・ドラッグ移動や、エリア一覧からの検索・フィルタリング（すべて／未／済）が可能です。
- **複数プロジェクトの管理と柔軟な目標設定**
  - 目的ごとにプロジェクトを作成して、複数の白地図ToDoリストを並行管理できます。
  - 目標設定は「達成数のみを指定」だけでなく、**「特定の都道府県・国を任意の数だけ指定」**する方式にも対応しています。
  - 国・都道府県ごとに**達成目標日**を設定でき、目標日までの残日数カウントダウン（目標日超過時は赤字のマイナス日数表記、完了時は「達成済」表示）を確認できます。
- **エリアごとのToDoリストと段階的な塗りつぶし**
  - プロジェクト設定から、エリアごとに個別の配色やToDoリストを設定できます。
  - ToDoを設定したエリアは、完了割合に応じて色が段階的に濃くなり（未着手: 白、進行中: 30%〜80%、全件完了: 100%塗りつぶし）、すべてのToDoを完了するとエリアが完了済みとして塗りつぶされます。
  - ToDoを設定していないエリアは、記録を保存することで即完了として塗りつぶせます。
- **日本の市区町村インポート機能**
  - 日本地図プロジェクトでは、各都道府県の市区町村名をToDoリストとしてインポートできます（全市区町村の一括追加、市・特別区のみの追加、検索による個別追加に対応）。
- **作業メモ・更新日時・利用者の記録**
  - エリアごとの作業メモ・更新日時に加え、各ToDo項目ごとのメモや作業者（利用者マスタ）も記録できます。
- **GeoJSON GISレイヤー連携**
  - 任意の GeoJSON（Point / LineString / Polygon 等）を取り込み、日本地図・世界地図・市区町村マップの上に重ねて表示できます。
  - レイヤーごとの色・透過度・表示ON/OFF・ラベル表示・地物クリック時の属性ポップアップに対応し、取り込んだGISデータから都道府県・国別のToDoリストを一括生成できます。
  - **ToDo状態連動**: レイヤーごとに「ToDo状態連動」を有効にすると、地物のプロパティ（照合項目）とToDoタイトルを自動照合し、完了済み（カスタマイズ可能な完了色）／未完了（レイヤー基本色）／ToDo未登録（グレー・低透過度）で地図上の地物を色分けします。地物ポップアップでも一致したToDoの完了状態を確認できます。
- **AIエージェント連携（MCPサーバー & REST API）**
  - Model Context Protocol（MCP）サーバー（`server/mcp.ts`）およびエージェント向け REST API（`/api/agent/*`）を備えており、AIエージェントからプロジェクト作成・ToDoの用意・完了更新・残ToDo取得が可能です。
  - ブラウザ画面はウィンドウのフォーカス復帰時に最新状態へ自動同期します。
- **SQLiteによるデータ永続化**
  - 登録したデータはプロジェクトごとに SQLite データベースファイル（`data/projects/<project-id>.sqlite`）へ保存されます。

## 技術スタック

- **言語**: TypeScript
- **ランタイム / データベース**: Node.js（`node:sqlite` / SQLite）
- **フロントエンド**: React, React Router, Tailwind CSS, Vite
- **バックエンド**: Hono (`@hono/node-server`)
- **テスト**: Vitest

## セットアップ・使い方

### 1. 依存パッケージのインストール

```bash
npm install
```

### 2. 開発サーバーの起動

APIサーバー（ポート `3001`）と Vite 開発サーバー（ポート `5173`）を同時に起動します。

```bash
npm run dev
```

ブラウザで `http://localhost:5173` を開いて利用できます。

### 3. ビルド・本番起動

```bash
npm run build
npm start
```

### 4. テストの実行

```bash
npm test
```

### 5. MCPサーバーの起動（AIエージェント連携）

Antigravity や Claude Desktop などの MCP 対応クライアントから `stdio` 接続で利用できます。

```bash
npm run mcp
```

`~/.gemini/config/mcp_config.json` などの設定例：

```json
{
  "mcpServers": {
    "map-todo": {
      "command": "/path/to/map-todo/node_modules/.bin/tsx",
      "args": ["/path/to/map-todo/server/mcp.ts"],
      "env": {
        "DATA_DIR": "/path/to/map-todo/data/projects"
      }
    }
  }
}
```

- 提供ツール: `list_projects` / `get_project` / `create_project` / `prepare_area_todos` / `complete_todos` / `get_remaining_todos`
- REST API（`/api/agent/*`）を利用する場合、環境変数 `API_TOKEN` を設定すると `Authorization: Bearer <API_TOKEN>` による認証が有効になります。
- 別IPの機器からMCP経由で利用する際の構成メモは [docs/remote-mcp-memo.md](docs/remote-mcp-memo.md) を参照してください。
