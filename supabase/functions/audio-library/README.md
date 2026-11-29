# Offline audio downloads

The website cannot read lecture MP3 files directly because the audio hosts do not allow browser CORS access. This function verifies a signed-in Supabase user, creates a one-hour signed URL, and streams only MP3 files from `files.manuscdn.com` and `files.abuyahya.net`. It forwards byte-range requests to the original host. The Supabase service role secret is used only for HMAC signing and never leaves the Edge Function; this feature does not need an OpenAI key or a database migration.

## Deploy

From the repository root, with the Supabase CLI installed:

```sh
supabase login
supabase link --project-ref <project-ref>
supabase functions deploy audio-library
```

The project's `supabase/config.toml` sets `verify_jwt = false` for this function because it has two routes: POST verifies the signed-in user's token directly with Supabase Auth, while GET validates a short-lived HMAC ticket. Supabase injects the project service-role key into the Edge Function environment; do not add it to the website or GitHub Pages. The frontend must be built with the existing `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` repository secrets, and users must sign in once while online before downloading.

Downloaded MP3s are stored per browser/device in IndexedDB, not uploaded to the user's account. The app downloads one selected lecture at a time and can play saved copies from IndexedDB when offline. Clearing website data, uninstalling the PWA, or browser storage eviction removes local downloads.
