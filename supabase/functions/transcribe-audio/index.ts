const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, range',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Range, Content-Length, Content-Type',
  'Cross-Origin-Resource-Policy': 'cross-origin'
};
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_CLIP_SECONDS = 180;
const ALLOWED_AUDIO_HOSTS = new Set(['files.manuscdn.com', 'files.abuyahya.net']);

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' }
});

function getOpenAiKey() {
  const key = Deno.env.get('OPENAI_API_KEY');
  if (!key) throw new Error('Missing OPENAI_API_KEY secret');
  return key;
}

function validateAudioUrl(rawUrl: string) {
  const url = new URL(rawUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) {
    throw new Error('Invalid audio source URL');
  }
  if (!ALLOWED_AUDIO_HOSTS.has(url.hostname.toLowerCase()) || !url.pathname.toLowerCase().endsWith('.mp3')) {
    throw new Error('Audio source host is not allowed');
  }
  return url;
}

async function sign(value: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(getOpenAiKey()), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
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
  const authorization = request.headers.get('Authorization') || '';
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  if (!token || !supabaseUrl || !anonKey) return null;
  const response = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: anonKey, Authorization: `Bearer ${token}` }
  });
  if (!response.ok) return null;
  const user = await response.json();
  return typeof user?.id === 'string' ? user as { id: string } : null;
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
  const sourceValue = requestUrl.searchParams.get('source') || '';
  const expires = Number(requestUrl.searchParams.get('expires'));
  const signature = requestUrl.searchParams.get('signature') || '';
  const source = validateAudioUrl(sourceValue);
  if (!Number.isSafeInteger(expires) || expires < Date.now() || expires > Date.now() + 10 * 60 * 1000) {
    return new Response('Audio proxy ticket expired', { status: 403, headers: corsHeaders });
  }
  const expectedSignature = await sign(`${source.href}\n${expires}`);
  if (!constantTimeEqual(signature, expectedSignature)) return new Response('Invalid audio proxy ticket', { status: 403, headers: corsHeaders });

  const upstream = await fetchAudioSource(source, request.headers.get('Range'));
  if (!upstream.ok && upstream.status !== 206) {
    return new Response('Audio source is unavailable', { status: 502, headers: corsHeaders });
  }
  const headers = new Headers(corsHeaders);
  for (const name of ['Accept-Ranges', 'Content-Range', 'Content-Length', 'Content-Type', 'Last-Modified', 'ETag']) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set('Cache-Control', 'private, max-age=60');
  return new Response(upstream.body, { status: upstream.status, headers });
}

async function transcribe(request: Request) {
  const user = await requireUser(request);
  if (!user) return json({ error: 'Sign in to transcribe audio.' }, 401);

  const form = await request.formData();
  const file = form.get('file');
  const start = Number(form.get('startSeconds'));
  const end = Number(form.get('endSeconds'));
  const duration = end - start;
  if (!(file instanceof File) || !file.size || file.size > MAX_AUDIO_BYTES) {
    return json({ error: 'Audio segment must be a non-empty file no larger than 25 MiB.' }, 413);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || duration < 2 || duration > MAX_CLIP_SECONDS) {
    return json({ error: 'Audio segment must be between 2 seconds and 3 minutes.' }, 400);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) return json({ error: 'Supabase service configuration is incomplete.' }, 500);
  const quotaResponse = await fetch(`${supabaseUrl}/rest/v1/rpc/claim_audio_transcription_slot`, {
    method: 'POST',
    headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_user_id: user.id })
  });
  if (!quotaResponse.ok) return json({ error: 'Transcription quota is not configured. Apply the audio transcription SQL migration first.' }, 503);
  if (await quotaResponse.json() !== true) return json({ error: 'Transcription limit reached. Try again later.' }, 429);

  const openAiForm = new FormData();
  openAiForm.set('file', file, file.name || 'lecture-segment.webm');
  openAiForm.set('model', 'gpt-transcribe');
  openAiForm.set('prompt', 'Transcribe the speech exactly in its original language. Preserve Arabic words and Islamic terms as spoken. Do not translate, summarize, or add commentary.');
  const openAiResponse = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${getOpenAiKey()}` },
    body: openAiForm
  });
  const payload = await openAiResponse.json().catch(() => ({}));
  if (!openAiResponse.ok) {
    console.error('OpenAI transcription request failed with status', openAiResponse.status);
    return json({ error: openAiResponse.status === 429 ? 'OpenAI usage limit reached. Check the API account billing and try again later.' : 'OpenAI could not transcribe this audio segment.' }, openAiResponse.status === 429 ? 429 : 502);
  }
  return json({ text: typeof payload?.text === 'string' ? payload.text : '' });
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const requestUrl = new URL(request.url);

  try {
    if (request.method === 'GET') return await proxyAudio(request, requestUrl);
    if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);

    const body = await request.clone().json().catch(() => null);
    if (body?.action === 'create-proxy-ticket') {
      const user = await requireUser(request);
      if (!user) return json({ error: 'Sign in to transcribe audio.' }, 401);
      const source = validateAudioUrl(String(body.audioUrl || ''));
      const expires = Date.now() + 10 * 60 * 1000;
      const signature = await sign(`${source.href}\n${expires}`);
      const proxyUrl = new URL(`${Deno.env.get('SUPABASE_URL')}/functions/v1/transcribe-audio`);
      proxyUrl.searchParams.set('source', source.href);
      proxyUrl.searchParams.set('expires', String(expires));
      proxyUrl.searchParams.set('signature', signature);
      return json({ proxyUrl: proxyUrl.href });
    }
    if (request.headers.get('content-type')?.includes('multipart/form-data')) return await transcribe(request);
    return json({ error: 'Unknown transcription request.' }, 400);
  } catch (error) {
    console.error('Audio transcription handler error:', error instanceof Error ? error.message : 'unknown error');
    return json({ error: 'Could not prepare or transcribe this audio segment.' }, 500);
  }
});
