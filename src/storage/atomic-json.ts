// Atomic JSON write and safe JSON read helpers.
// Input: file path (filePath) and data to serialize (data).
// Output: writeAtomicJson writes data atomically; readJsonFile reads data
//        and returns an optional default value if the file is missing.
// Role: prevents verified current views such as entities.json and relations.json
//      from being corrupted by partial writes.

import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * Atomic JSON write: first writes to a temporary .tmp file,
 * then moves it over the target with an OS-level atomic `rename`.
 */
export async function writeAtomicJson<T>(filePath: string, data: T): Promise<void> {
  // Create the target directory first if missing.
  await mkdir(dirname(filePath), { recursive: true });
  // Generate a unique temp file name for concurrently running processes.
  // A random suffix is added for concurrent writes within the same millisecond.
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${randomUUID().slice(0, 8)}.tmp`;
  // Serialize the data readably (2-space indentation).
  const content = JSON.stringify(data, null, 2) + '\n';
  try {
    await writeFile(tempPath, content, 'utf-8');
    // Atomically move the temp file over the target.
    await rename(tempPath, filePath);
  } catch (err: unknown) {
    // If write/move fails, no orphaned .tmp file is left behind.
    await unlink(tempPath).catch(() => undefined);
    throw err;
  }
}

/**
 * Safely reads a JSON file; returns the default value if the file is missing.
 */
export async function readJsonFile<T>(filePath: string, defaultValue?: T): Promise<T> {
  try {
    // Read the file and parse it as JSON.
    const raw = await readFile(filePath, 'utf-8');
    return JSON.parse(raw) as T;
  } catch (err: unknown) {
    // If the file is not found and a default was given, return it.
    if (typeof err === 'object' && err !== null && 'code' in err && (err as { code: string }).code === 'ENOENT') {
      if (defaultValue !== undefined) {
        return defaultValue;
      }
    }
    // If there is no default or it is another error, rethrow.
    throw err;
  }
}
