// Where the swarm's coordinator is. By default the API sits beside these
// pages, as it does when the Node coordinator serves them. A page published
// somewhere else (GitHub Pages) names the coordinator in its <head>:
//
//   <meta name="swarm-coordinator" content="(the coordinator's address)">
//
// For testing, ?coordinator=http://localhost:8787/ points a page at a
// coordinator on this machine. Only local addresses are taken from the link,
// so a link from someone else cannot send this browser's account key elsewhere.

const local = (address) => {
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(address).hostname);
  } catch {
    return false;
  }
};

const fromLink = new URLSearchParams(location.search).get('coordinator');
const fromPage = document.querySelector('meta[name="swarm-coordinator"]')?.content;
const chosen = fromLink && local(fromLink) ? fromLink : fromPage || './';

export const apiBase = new URL(chosen.endsWith('/') ? chosen : `${chosen}/`, location.href);

// The address of an API path such as 'api/config'.
export const api = (path) => new URL(path, apiBase).href;

// The WebSocket address for a path the coordinator gave in /api/config.
export function socketUrl(path) {
  const url = new URL(path, apiBase);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.href;
}
