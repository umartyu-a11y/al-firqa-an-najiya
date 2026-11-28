# Audio segment transcription setup

This function captures a short A–B selection in the browser, sends the resulting clip to OpenAI's Audio Transcriptions API, and returns the text to the lecture note. OpenAI's current guide recommends `gpt-transcribe`; legacy `whisper-1` is scheduled to shut down on February 26, 2027. Audio upload size is limited to 25 MB. The client caps each selected segment at three minutes.

## Configure Supabase

1. Run `supabase/migrations/003_audio_transcription_limits.sql` in the Supabase SQL Editor. It creates a service-role-only quota table and limits each user to 12 requests per hour and 40 per day.
2. In Supabase Dashboard, add `OPENAI_API_KEY` under Edge Function secrets. Do not put the key in the website, GitHub Pages variables, or this repository.
3. Install the Supabase CLI, authenticate with `supabase login`, and link the repository with `supabase link --project-ref <project-ref>`.
4. Deploy this function from the repository root with `supabase functions deploy transcribe-audio`. `supabase/config.toml` disables gateway JWT validation for the audio proxy GET route; POST actions validate the user's access token in the function itself.
5. Ensure the app has `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` configured in its GitHub Actions build secrets. The transcription UI requires a signed-in Supabase session.

The proxy only permits MP3 files served from `files.manuscdn.com` and `files.abuyahya.net`, preserves HTTP Range requests, and signs proxy URLs with the server-side OpenAI key for ten minutes. No OpenAI secret is returned to the browser.

## Official API references

- [OpenAI file transcription guide](https://developers.openai.com/api/docs/guides/speech-to-text)
- [OpenAI transcription endpoint reference](https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create)
- [OpenAI model deprecations](https://developers.openai.com/api/docs/deprecations)
