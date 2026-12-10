// Asks Netlify to rebuild the site (so saved content becomes static HTML). Needs NETLIFY_BUILD_HOOK.
export async function triggerRebuild() {
  const u = process.env.NETLIFY_BUILD_HOOK || '';
  if (!/^https:\/\/api\.netlify\.com\/build_hooks\/[\w-]+/.test(u)) return 'not_configured';
  try {
    const r = await fetch(u, { method: 'POST', signal: AbortSignal.timeout(8000) });
    return r.ok ? 'started' : 'failed';
  } catch { return 'failed'; }
}
