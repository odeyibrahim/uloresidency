// Reads the repo's content/site.json from inside a function (netlify.toml bundles it with included_files).
import fs from 'node:fs';
import path from 'node:path';
import { mergeContent } from './content.js';

export function baseContent() {
  const roots = [process.env.LAMBDA_TASK_ROOT, process.cwd(), path.resolve(process.cwd(), '..')].filter(Boolean);
  for (const r of roots) {
    const f = path.join(r, 'content', 'site.json');
    if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  }
  throw new Error('content/site.json is not bundled with this function');
}

// Base content plus any edits saved in the admin. Never throws: falls back to the repo version.
export async function currentContent(db) {
  const base = baseContent();
  try {
    const { data } = await db.from('site_content').select('value').eq('key', 'site').maybeSingle();
    const m = data?.value ? mergeContent(base, data.value) : null;
    return m?.ok ? m.content : base;
  } catch { return base; }
}
