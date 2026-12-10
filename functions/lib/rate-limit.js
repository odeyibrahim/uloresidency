// Insert-only, IP-based limiter. Fails OPEN if the database is down so a guest is never blocked by our own outage.
export function getClientIp(event) {
  const h = event.headers || {};
  return h['x-nf-client-connection-ip'] || (h['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
}

export async function rateLimit(db, ip, endpoint, maxHits, windowMinutes) {
  const bucket = ip + ':' + endpoint;
  try {
    const since = new Date(Date.now() - windowMinutes * 60000).toISOString();
    const { count, error } = await db.from('rate_limits').select('id', { count: 'exact', head: true })
      .eq('bucket_key', bucket).gte('created_at', since);
    if (error) return true;
    if ((count || 0) >= maxHits) return false;
    await db.from('rate_limits').insert({ bucket_key: bucket });
    if (Math.random() < 0.02) {
      await db.from('rate_limits').delete().lt('created_at', new Date(Date.now() - 864e5).toISOString());
    }
    return true;
  } catch { return true; }
}
