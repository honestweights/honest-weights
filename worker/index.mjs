// The swarm's coordinator on Cloudflare Workers. The pages stay on GitHub
// Pages; this answers their API calls from another origin, so it adds CORS
// headers for the origins listed in ALLOWED_ORIGINS. Every /api/ request and
// every node's WebSocket goes to the one Durable Object that holds the swarm.

export { SwarmObject } from './swarm-object.mjs';

const EXPOSED = 'x-embedding-dim, x-embedding-count, content-disposition';
const ALLOWED_HEADERS = 'authorization, content-type, x-account-key, x-node-id, x-node-kinds, x-compute-ms';

function corsHeaders(request, env) {
  const origin = request.headers.get('origin');
  const allowed = String(env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((each) => each.trim())
    .filter(Boolean);
  if (!origin || !allowed.includes(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-expose-headers': EXPOSED,
    vary: 'origin',
  };
}

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = corsHeaders(request, env);

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers': ALLOWED_HEADERS,
          // A day, so a browser asks once rather than before every call.
          'access-control-max-age': '86400',
        },
      });
    }

    if (url.pathname === '/') {
      return json(200, {
        name: 'Honest Weights coordinator',
        api: '/api/config',
        source: env.SOURCE_URL || 'https://github.com/honestweights/honest-weights',
      }, cors);
    }
    if (!url.pathname.startsWith('/api/') && url.pathname !== '/source') return json(404, { error: 'not found' }, cors);

    const swarm = env.SWARM.get(env.SWARM.idFromName('swarm'));
    const response = await swarm.fetch(request);
    if (response.status === 101) return response;
    const withCors = new Response(response.body, response);
    for (const [name, value] of Object.entries(cors)) withCors.headers.set(name, value);
    return withCors;
  },
};
