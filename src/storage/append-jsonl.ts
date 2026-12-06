// JSONL append and read helpers.
// Appends exactly one valid JSON object per line to append-only JSONL files;
// never deletes or silently modifies existing lines.
// Input: file path (filePath) and the JSON object to write (record).
// Output: appendJsonlRecord appends one line; readJsonlRecords parses the lines and
//        returns them as an array of T.
// Role: safe storage of append-only logs such as events.jsonl, candidates.jsonl and
//      feedback.jsonl.

import { appendFile, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { mkdir } from 'node:fs/promises';

/**
 * Appends exactly one valid JSON object per line to append-only JSONL files.
 * Never deletes or silently modifies existing lines.
 */
export async function appendJsonlRecord<T extends object>(filePath: string, record: T): Promise<void> {
  // Create the target directory first if missing; recursive also creates intermediate dirs.
  await mkdir(dirname(filePath), { recursive: true });
  // The record becomes a single-line JSON terminated by a newline.
  const line = JSON.stringify(record) + '\n';
  // Append to the end of the file; existing lines are untouched.
  await appendFile(filePath, line, 'utf-8');
}

/**
 * Reads and parses all lines of a JSONL file in order.
 */
export async function readJsonlRecords<T>(filePath: string): Promise<T[]> {
  try {
    const content = await readFile(filePath, 'utf-8');
    // Skip empty lines and parse the rest.
    const lines = content.split('\n').filter((l) => l.trim().length > 0);
    return lines.map((l) => JSON.parse(l) as T);
  } catch (err: unknown) {
    // If the file is not found (ENOENT), there are no records; return an empty array.
    if (typeof err === 'object' && err !== null && 'code' in err && (err as { code: string }).code === 'ENOENT') {
      return [];
    }
    // Other errors are rethrown.
    throw err;
  }
}
