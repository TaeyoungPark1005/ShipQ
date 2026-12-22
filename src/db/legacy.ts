import { existsSync, linkSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export function copyDatabaseConsistently(sourcePath: string, targetPath: string): boolean {
  if (existsSync(targetPath) || !existsSync(sourcePath)) return false;
  const temporary = `${targetPath}.migration-${process.pid}`;
  let source: DatabaseSync | undefined;
  try {
    source = new DatabaseSync(sourcePath, { timeout: 5000 });
    source.exec(`VACUUM INTO ${sqlLiteral(resolve(temporary))}`);
    source.close();
    source = undefined;
    try {
      linkSync(temporary, targetPath);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw error;
    }
  } finally {
    source?.close();
    rmSync(temporary, { force: true });
  }
}
