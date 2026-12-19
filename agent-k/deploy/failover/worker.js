async function probe(origin, name) {
  try {
    const response = await fetch(new URL('/health', origin), {
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(2000),
    });
    const healthy = response.ok && response.headers.get('X-Agent-K-Origin') === name;
    await response.body?.cancel();
    return healthy;
  } catch {
    return false;
  }
}

export default {
  async fetch(request, env) {
    const target = new URL(request.url);
    const origin = await probe(env.PRIMARY_ORIGIN, 'pc') ? env.PRIMARY_ORIGIN
      : await probe(env.STANDBY_ORIGIN, 'tierhive') ? env.STANDBY_ORIGIN : null;
    if (!origin) {
      return Response.json({ detail: 'Agent K is temporarily unavailable' }, { status: 503 });
    }

    const headers = new Headers(request.headers);
    headers.delete('host');
    const url = new URL(origin);
    url.pathname = target.pathname;
    url.search = target.search;
    try {
      const response = await fetch(url, {
        method: request.method,
        body: request.body,
        headers,
        redirect: 'manual',
        cache: 'no-store',
      });
      if (target.pathname !== '/health') {
        return response;
      }
      const health = new Response(response.body, response);
      health.headers.set('X-Agent-K-Failover', 'enabled');
      return health;
    } catch {
      // The upstream might have accepted the write before the connection failed.
      return Response.json({ detail: 'Agent K connection interrupted' }, { status: 503 });
    }
  },
};
