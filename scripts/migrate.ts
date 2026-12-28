import { readFile } from 'node:fs/promises';
import { db } from '../src/server/db';
const sql = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
try {
  await db().query(sql);
  await db().query(await readFile(new URL('./google.sql', import.meta.url), 'utf8'));
  console.log('IGbot database is ready.');
} finally {
  await db().end();
}
