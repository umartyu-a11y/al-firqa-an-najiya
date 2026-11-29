const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, range',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Range, Content-Length, Content-Type',
  'Cross-Origin-Resource-Policy': 'cross-origin'
};
const ALLOWED_AUDIO_HOSTS = new Set(['files.manuscdn.com', 'files.abuyahya.net']);
const TICKET_LIFETIME_MS = 60 * 60 * 1000;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' }
});

function validateAudioUrl(rawUrl: string) {
  const url = new URL(rawUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.port) throw new Error('Invalid audio source URL');
  if (!ALLOWED_AUDIO_HOSTS.has(url.hostname.toLowerCase()) || !url.pathname.toLowerCase().endsWith('.mp3')) {
    throw new Error('Audio source host is not allowed');
  }
  return url;
}

async function sign(value: string) {
  const secret = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!secret) throw new Error('Missing Supabase service role configuration');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function constantTimeEqual(left: string, right: string) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

async function requireUser(request: Request) {
  const token = request.headers.get('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  if (!token || !supabaseUrl || !anonKey) return null;
  const response = await fetch(`${supabaseUrl}/auth/v1/user`, { headers: { apikey: anonKey, Authorization: `Bearer ${token}` } });
  if (!response.ok) return null;
  const user = await response.json();
  return typeof user?.id === 'string' ? { id: user.id } : null;
}

async function fetchAudioSource(source: URL, range: string | null) {
  let current = source;
  for (let redirects = 0; redirects <= 3; redirects += 1) {
    const headers = new Headers();
    if (range) headers.set('Range', range);
    const response = await fetch(current, { headers, redirect: 'manual' });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('Location');
    if (!location || redirects === 3) throw new Error('Audio source redirect could not be followed safely');
    current = validateAudioUrl(new URL(location, current).href);
  }
  throw new Error('Audio source redirect limit reached');
}

async function proxyAudio(request: Request, requestUrl: URL) {
  const source = validateAudioUrl(requestUrl.searchParams.get('source') || '');
  const expires = Number(requestUrl.searchParams.get('expires'));
  const signature = requestUrl.searchParams.get('signature') || '';
  if (!Number.isSafeInteger(expires) || expires < Date.now() || expires > Date.now() + TICKET_LIFETIME_MS + 60_000) {
    return new Response('Audio proxy ticket expired', { status: 403, headers: corsHeaders });
  }
  if (!constantTimeEqual(signature, await sign(`${source.href}\n${expires}`))) {
    return new Response('Invalid audio proxy ticket', { status: 403, headers: corsHeaders });
  }

  const upstream = await fetchAudioSource(source, request.headers.get('Range'));
  if (!upstream.ok && upstream.status !== 206) return new Response('Audio source is unavailable', { status: 502, headers: corsHeaders });
  const headers = new Headers(corsHeaders);
  for (const name of ['Accept-Ranges', 'Content-Range', 'Content-Length', 'Content-Type', 'Last-Modified', 'ETag']) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set('Cache-Control', 'private, max-age=60');
  return new Response(upstream.body, { status: upstream.status, headers });
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const requestUrl = new URL(request.url);
  try {
    if (request.method === 'GET') return await proxyAudio(request, requestUrl);
    if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);

    const user = await requireUser(request);
    if (!user) return json({ error: 'Sign in to download audio.' }, 401);
    const body = await request.json().catch(() => null);
    if (body?.action !== 'create-proxy-ticket') return json({ error: 'Unknown audio request.' }, 400);
    const source = validateAudioUrl(String(body.audioUrl || ''));
    const expires = Date.now() + TICKET_LIFETIME_MS;
    const signature = await sign(`${source.href}\n${expires}`);
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    if (!supabaseUrl) return json({ error: 'Supabase configuration is incomplete.' }, 500);
    const proxyUrl = new URL(`${supabaseUrl}/functions/v1/audio-library`);
    proxyUrl.searchParams.set('source', source.href);
    proxyUrl.searchParams.set('expires', String(expires));
    proxyUrl.searchParams.set('signature', signature);
    return json({ proxyUrl: proxyUrl.href });
  } catch (error) {
    console.error('Audio library proxy error:', error instanceof Error ? error.message : 'unknown error');
    return json({ error: 'Could not prepare the audio download.' }, 400);
  }
});
