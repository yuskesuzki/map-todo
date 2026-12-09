# 別IPの機器からMCP経由で map-todo を利用する方法（メモ）

現在の `server/mcp.ts` はローカル向けの **`StdioServerTransport`（標準入出力）のみ** に対応しています。
IPアドレスが分かれている別の機器からMCPクライアント経由で利用する場合は、以下のいずれかの構成が必要です。

---

## 方法1：コード変更なしで利用する（SSH経由で `stdio` 実行）

既存の `server/mcp.ts` をそのまま使い、別機器からSSH越しにコマンドを起動する方式です。

### サーバー側（このマシン）の設定
- SSHサーバー（`sshd`）を起動し、別機器からのTCP 22番接続を許可する。
- 公開鍵認証（`ssh-agent` またはパスフレーズなしの専用鍵）を設定し、対話入力なしでログインできるようにする。

### クライアント側（別機器）の設定例（`mcp_config.json` 等）
```json
{
  "mcpServers": {
    "map-todo": {
      "command": "ssh",
      "args": [
        "-T",
        "<ユーザー名>@<サーバーIP>",
        "/path/to/map-todo/node_modules/.bin/tsx",
        "/path/to/map-todo/server/mcp.ts"
      ]
    }
  }
}
```
- `npm run mcp` を指定すると起動時の標準出力に余計なログが混ざる場合があるため、`tsx` バイナリと `server/mcp.ts` を直接指定する方が安全です。
- SQLiteデータ保存先を変更している場合は、`DATA_DIR=/path/to/data/projects` を引数側またはサーバー側の環境変数として渡します。

---

## 方法2：HTTP（Streamable HTTP）で公開して接続する（将来拡張向け）

クライアント側からURL（`http(s)://<サーバーIP>:3001/mcp` など）で直接接続したい場合は、アプリ側の拡張とネットワーク設定が必要です。

### 1. アプリ側の実装（現状未実装）
- `@modelcontextprotocol/sdk` に同梱されている `WebStandardStreamableHTTPServerTransport` を使用し、`server/app.ts`（Hono）に `/mcp` エンドポイントを追加して `createMcpServer()` と接続する。
- 別IPからの不正アクセスを防ぐため、既存の `/api/agent/*` と同様に環境変数 `API_TOKEN` による `Authorization: Bearer <API_TOKEN>` 認証を `/mcp` にも適用する。

### 2. サーバー側のネットワーク設定
- `server/index.ts`（デフォルト `PORT=3001`）を起動しておく。
- OSのファイアウォール（`ufw` / `firewalld` 等）で、別機器のIPから該当ポートへの通信を許可する。
- LAN外から接続する場合やクライアントがHTTPSを要求する場合は、Tailscale / WireGuard などのVPN経由にするか、Nginx / Caddy 等のリバースプロキシでHTTPS化する。

### 3. クライアント側の設定イメージ
- MCP設定で接続先URL（`http(s)://<サーバーIP>:3001/mcp`）と `Authorization: Bearer <API_TOKEN>` ヘッダーを指定する。
