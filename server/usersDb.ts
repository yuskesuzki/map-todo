import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isValidHexColor } from '../src/shared/colors.ts';
import type {
  CreateUserInput,
  MasterUser,
  UpdateUserInput,
} from '../src/shared/types.ts';
import { DEFAULT_USER_COLOR, DEFAULT_USER_ICON } from '../src/shared/users.ts';

interface UserRow {
  id: string;
  name: string;
  icon: string;
  color: string;
  created_at: string;
  updated_at: string;
}

export function getUsersDbPath(dataDir: string): string {
  if (process.env.USERS_DB_PATH) {
    return path.resolve(process.env.USERS_DB_PATH);
  }
  const resolved = path.resolve(dataDir);
  if (path.basename(resolved) === 'projects') {
    return path.join(path.dirname(resolved), 'users.sqlite');
  }
  return path.join(resolved, '_users.sqlite');
}

function withUsersDb<T>(dataDir: string, fn: (db: DatabaseSync) => T): T {
  const dbPath = getUsersDbPath(dataDir);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = DELETE;
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        icon TEXT NOT NULL,
        color TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    return fn(db);
  } finally {
    db.close();
  }
}

function mapUserRow(row: UserRow): MasterUser {
  return {
    id: row.id,
    name: row.name,
    icon: row.icon,
    color: row.color,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listUsers(dataDir: string): MasterUser[] {
  return withUsersDb(dataDir, (db) => {
    const rows = db
      .prepare(
        'SELECT id, name, icon, color, created_at, updated_at FROM users ORDER BY created_at ASC, name ASC'
      )
      .all() as unknown as UserRow[];
    return rows.map(mapUserRow);
  });
}

export function createUser(dataDir: string, input: CreateUserInput): MasterUser {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const name = input.name.trim();
  const icon = input.icon.trim() || DEFAULT_USER_ICON;
  const color = isValidHexColor(input.color) ? input.color : DEFAULT_USER_COLOR;

  return withUsersDb(dataDir, (db) => {
    db.prepare(
      `INSERT INTO users (id, name, icon, color, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(id, name, icon, color, now, now);

    return {
      id,
      name,
      icon,
      color,
      createdAt: now,
      updatedAt: now,
    };
  });
}

export function updateUser(
  dataDir: string,
  userId: string,
  input: UpdateUserInput
): MasterUser | null {
  return withUsersDb(dataDir, (db) => {
    const current = db
      .prepare(
        'SELECT id, name, icon, color, created_at, updated_at FROM users WHERE id = ?'
      )
      .get(userId) as UserRow | undefined;

    if (!current) {
      return null;
    }

    const nextName =
      input.name !== undefined ? input.name.trim() : current.name;
    const nextIcon =
      input.icon !== undefined && input.icon.trim()
        ? input.icon.trim()
        : current.icon;
    const nextColor =
      input.color !== undefined && isValidHexColor(input.color)
        ? input.color
        : current.color;
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE users
       SET name = ?, icon = ?, color = ?, updated_at = ?
       WHERE id = ?`
    ).run(nextName, nextIcon, nextColor, now, userId);

    return {
      id: current.id,
      name: nextName,
      icon: nextIcon,
      color: nextColor,
      createdAt: current.created_at,
      updatedAt: now,
    };
  });
}

export function deleteUser(dataDir: string, userId: string): boolean {
  return withUsersDb(dataDir, (db) => {
    const result = db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    return Number(result.changes ?? 0) > 0;
  });
}
