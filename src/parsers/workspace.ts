import { readFile } from 'fs/promises';
import { join } from 'path';
import YAML from 'yaml';

export interface WorkspaceData {
  id: string;
  cwd: string;
  summary: string;
  summaryCount: number;
  createdAt: string;
  updatedAt: string;
}

export async function parseWorkspace(sessionDir: string): Promise<WorkspaceData | null> {
  try {
    const content = await readFile(join(sessionDir, 'workspace.yaml'), 'utf-8');
    const data = YAML.parse(content);
    return {
      id: data.id || '',
      cwd: data.cwd || '',
      summary: data.summary || '',
      summaryCount: data.summary_count || 0,
      createdAt: data.created_at || '',
      updatedAt: data.updated_at || '',
    };
  } catch {
    return null;
  }
}
