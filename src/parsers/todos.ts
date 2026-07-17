import { join } from 'path';
import { existsSync } from 'fs';

export interface TodoItem {
  id: string;
  title: string;
  description: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface TodoDep {
  todoId: string;
  dependsOn: string;
}

export interface TodosData {
  todos: TodoItem[];
  deps: TodoDep[];
  stats: {
    total: number;
    done: number;
    inProgress: number;
    pending: number;
    blocked: number;
  };
}

export async function parseTodos(sessionDir: string): Promise<TodosData | null> {
  const dbPath = join(sessionDir, 'session.db');
  if (!existsSync(dbPath)) return null;

  try {
    // Dynamic import for better-sqlite3
    const Database = (await import('better-sqlite3')).default;
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });

    let todos: TodoItem[] = [];
    let deps: TodoDep[] = [];

    try {
      todos = db.prepare('SELECT * FROM todos ORDER BY created_at').all() as TodoItem[];
    } catch { /* table might not exist */ }

    try {
      deps = db.prepare('SELECT * FROM todo_deps').all() as TodoDep[];
    } catch { /* table might not exist */ }

    db.close();

    const stats = {
      total: todos.length,
      done: todos.filter(t => t.status === 'done').length,
      inProgress: todos.filter(t => t.status === 'in_progress').length,
      pending: todos.filter(t => t.status === 'pending').length,
      blocked: todos.filter(t => t.status === 'blocked').length,
    };

    return { todos, deps, stats };
  } catch {
    return null;
  }
}
