import type { APIRoute } from 'astro';
import { isIP } from 'node:net';
import { serverApiOrigin } from '../../lib/api-origin.server';

export const prerender = false;

const privateCache = { 'Cache-Control': 'private, no-store' };
const forwardedHeaders = ['accept', 'content-length', 'content-type', 'cookie', 'origin', 'sec-fetch-site'];

export const ALL: APIRoute = async ({ request, url }) => {
  const path = url.pathname.slice('/api'.length);
  if (!/^\/(auth\/|me(?:\/|$))/.test(path)) {
    return Response.json({ ok: false, error: 'not found' }, { status: 404, headers: privateCache });
  }

  const headers = new Headers();
  for (const name of forwardedHeaders) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }

  // Only the verified server-to-server hop can supply the browser IP to the API.
  const secret = process.env.API_PROXY_SECRET;
  const ip = request.headers.get('x-vercel-forwarded-for') ?? '';
  if (secret && isIP(ip)) {
    headers.set('x-discovery-proxy-secret', secret);
    headers.set('x-discovery-client-ip', ip);
  }

  const upstream = new URL(serverApiOrigin);
  upstream.pathname = upstream.pathname.replace(/\/$/, '') + path;
  upstream.search = url.search;

  const timeout = AbortSignal.timeout(10_000);
  let response: Response;
  try {
    const init: RequestInit & { duplex: 'half' } = {
      method: request.method,
      headers,
      body: request.body,
      duplex: 'half',
      signal: AbortSignal.any([request.signal, timeout]),
      redirect: 'error',
    };
    response = await fetch(upstream, init);
  } catch {
    return Response.json({ ok: false, error: 'Account service unavailable. Please try again.' }, {
      status: timeout.aborted ? 504 : 502,
      headers: privateCache,
    });
  }

  const responseHeaders = new Headers(privateCache);
  for (const name of ['content-type', 'retry-after']) {
    const value = response.headers.get(name);
    if (value !== null) responseHeaders.set(name, value);
  }
  for (const cookie of response.headers.getSetCookie()) {
    // Store and clear host-only cookies under /api, away from cached public pages.
    responseHeaders.append('Set-Cookie', cookie.replace(/;\s*Path=\/(?=;|$)/i, '; Path=/api')
      .replace(/;\s*SameSite=None(?=;|$)/i, '; SameSite=Lax'));
  }
  return new Response(response.body, { status: response.status, headers: responseHeaders });
};
