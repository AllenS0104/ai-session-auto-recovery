import { readFile } from 'fs/promises';
import { join } from 'path';

export interface PlanData {
  content: string;
  sizeBytes: number;
}

export async function parsePlan(sessionDir: string): Promise<PlanData | null> {
  try {
    const content = await readFile(join(sessionDir, 'plan.md'), 'utf-8');
    return {
      content: content.trim(),
      sizeBytes: Buffer.byteLength(content, 'utf-8'),
    };
  } catch {
    return null;
  }
}
