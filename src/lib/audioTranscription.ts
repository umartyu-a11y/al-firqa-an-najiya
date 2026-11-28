import { isSupabaseConfigured } from './supabaseConfig';

export const MAX_TRANSCRIPTION_SECONDS = 180;

type TranscriptionPhase = 'preparing' | 'recording' | 'transcribing';
type TranscriptionTicket = { proxyUrl?: string; error?: string };
type TranscriptionResult = { text?: string; error?: string };

const getClient = async () => {
  if (!isSupabaseConfigured) throw new Error('Для расшифровки не настроено подключение к Supabase.');
  const { supabase } = await import('./supabase');
  if (!supabase) throw new Error('Для расшифровки не настроено подключение к Supabase.');
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error('Войдите в аккаунт, чтобы пользоваться расшифровкой аудио.');
  return supabase;
};

const waitForEvent = (element: HTMLMediaElement, eventName: string) => new Promise<void>((resolve, reject) => {
  const cleanup = () => {
    element.removeEventListener(eventName, onSuccess);
    element.removeEventListener('error', onError);
  };
  const onSuccess = () => { cleanup(); resolve(); };
  const onError = () => { cleanup(); reject(new Error('Не удалось загрузить выбранный аудиофрагмент.')); };
  element.addEventListener(eventName, onSuccess, { once: true });
  element.addEventListener('error', onError, { once: true });
});

const recordAudioRange = async (proxyUrl: string, start: number, end: number): Promise<File> => {
  if (typeof MediaRecorder === 'undefined' || !('AudioContext' in window)) {
    throw new Error('Этот браузер не поддерживает запись выбранного аудиофрагмента.');
  }

  const AudioContextConstructor = window.AudioContext;
  const context = new AudioContextConstructor();
  const audio = new Audio();
  audio.crossOrigin = 'anonymous';
  audio.preload = 'auto';
  audio.setAttribute('playsinline', '');

  try {
    const destination = context.createMediaStreamDestination();
    const source = context.createMediaElementSource(audio);
    source.connect(destination);
    await context.resume();

    const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm']
      .find((candidate) => MediaRecorder.isTypeSupported(candidate));
    const recorder = new MediaRecorder(destination.stream, mimeType ? { mimeType } : undefined);
    const chunks: BlobPart[] = [];
    recorder.addEventListener('dataavailable', (event) => {
      if (event.data.size) chunks.push(event.data);
    });

    audio.src = proxyUrl;
    audio.load();
    if (audio.readyState < HTMLMediaElement.HAVE_METADATA) await waitForEvent(audio, 'loadedmetadata');
    if (!Number.isFinite(audio.duration) || end > audio.duration + 0.25) {
      throw new Error('Конец выделенного отрывка выходит за длительность аудио.');
    }

    const seeked = audio.currentTime === start ? Promise.resolve() : waitForEvent(audio, 'seeked');
    audio.currentTime = start;
    await seeked;

    const recorded = new Promise<Blob>((resolve, reject) => {
      let timer = 0;
      const cleanup = () => {
        window.clearTimeout(timer);
        audio.removeEventListener('timeupdate', onTimeUpdate);
        audio.removeEventListener('error', onAudioError);
        recorder.removeEventListener('stop', onStop);
        recorder.removeEventListener('error', onRecorderError);
      };
      const stop = () => {
        audio.pause();
        if (recorder.state === 'recording') recorder.stop();
      };
      const onTimeUpdate = () => { if (audio.currentTime >= end) stop(); };
      const onAudioError = () => { cleanup(); stop(); reject(new Error('Не удалось воспроизвести аудио через защищённый прокси.')); };
      const onStop = () => { cleanup(); resolve(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' })); };
      const onRecorderError = () => { cleanup(); reject(new Error('Браузер не смог записать аудиофрагмент.')); };

      audio.addEventListener('timeupdate', onTimeUpdate);
      audio.addEventListener('error', onAudioError);
      recorder.addEventListener('stop', onStop);
      recorder.addEventListener('error', onRecorderError);
      timer = window.setTimeout(() => {
        stop();
        reject(new Error('Воспроизведение аудиофрагмента не завершилось вовремя.'));
      }, (end - start + 20) * 1000);
      recorder.start(250);
      audio.play().catch(() => {
        cleanup();
        if (recorder.state === 'recording') recorder.stop();
        reject(new Error('Браузер заблокировал воспроизведение для записи. Нажмите кнопку ещё раз.'));
      });
    });

    const blob = await recorded;
    if (!blob.size) throw new Error('Не удалось получить аудиоданные для расшифровки.');
    const extension = blob.type.includes('mp4') ? 'mp4' : 'webm';
    return new File([blob], `lecture-segment.${extension}`, { type: blob.type });
  } finally {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    await context.close().catch(() => undefined);
  }
};

export async function transcribeAudioRange(
  audioUrl: string,
  startSeconds: number,
  endSeconds: number,
  onPhase: (phase: TranscriptionPhase) => void
): Promise<string> {
  const duration = endSeconds - startSeconds;
  if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || startSeconds < 0 || duration < 2 || duration > MAX_TRANSCRIPTION_SECONDS) {
    throw new Error('Выберите фрагмент длительностью от 2 секунд до 3 минут с помощью отметок A и B.');
  }

  const supabase = await getClient();
  onPhase('preparing');
  const { data: ticket, error: ticketError } = await supabase.functions.invoke<TranscriptionTicket>('transcribe-audio', {
    body: { action: 'create-proxy-ticket', audioUrl }
  });
  if (ticketError) throw new Error(ticketError.message || 'Не удалось подготовить аудио для расшифровки.');
  if (!ticket?.proxyUrl) throw new Error(ticket?.error || 'Не удалось подготовить аудио для расшифровки.');

  onPhase('recording');
  const file = await recordAudioRange(ticket.proxyUrl, startSeconds, endSeconds);
  onPhase('transcribing');
  const form = new FormData();
  form.set('action', 'transcribe');
  form.set('startSeconds', String(startSeconds));
  form.set('endSeconds', String(endSeconds));
  form.set('file', file, file.name);
  const { data, error } = await supabase.functions.invoke<TranscriptionResult>('transcribe-audio', { body: form });
  if (error) throw new Error(error.message || 'Сервис не смог расшифровать этот фрагмент.');
  const text = data?.text?.trim();
  if (!text) throw new Error(data?.error || 'В выбранном фрагменте не удалось распознать речь.');
  return text;
}
