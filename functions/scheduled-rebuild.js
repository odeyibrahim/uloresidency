// Runs once a day (00:05 Lagos time). Rebuilds the site so the sitemap lists promotions that have just started and drops the ones that ended.
import { triggerRebuild } from './lib/rebuild.js';

export default async () => new Response(JSON.stringify({ rebuild: await triggerRebuild() }), { status: 200 });
export const config = { schedule: '5 23 * * *' };
