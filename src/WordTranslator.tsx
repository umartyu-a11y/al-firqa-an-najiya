import { useEffect, useMemo, useState } from 'react';

type TranslationSelection = {
  word: string;
  from: 'ru' | 'ar';
  to: 'ru' | 'ar';
  x: number;
  y: number;
};

type TranslationResult = {
  text: string;
  word: string;
  from: 'ru' | 'ar';
  status: 'loading' | 'ready' | 'error';
};

const cache = new Map<string, string>();
const WORD_PATTERN = /[\p{Script=Cyrillic}\p{Script=Arabic}\u0640\p{M}]+/gu;
const interactiveSelector = 'button,a,input,textarea,select,summary,[role="button"],[contenteditable="true"],[data-no-translate],audio,video';

function detectLanguage(word: string): 'ru' | 'ar' | null {
  if (/[\p{Script=Cyrillic}]/u.test(word)) return 'ru';
  if (/[\p{Script=Arabic}]/u.test(word)) return 'ar';
  return null;
}

function findClickedWord(event: MouseEvent): { word: string; x: number; y: number } | null {
  const target = event.target;
  if (!(target instanceof Element) || target.closest(interactiveSelector)) return null;
  const rect = target.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;

  let range: Range | null = null;
  const documentWithCaret = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  if (documentWithCaret.caretRangeFromPoint) {
    range = documentWithCaret.caretRangeFromPoint(event.clientX, event.clientY);
  } else if (documentWithCaret.caretPositionFromPoint) {
    const position = documentWithCaret.caretPositionFromPoint(event.clientX, event.clientY);
    if (position) {
      range = document.createRange();
      range.setStart(position.offsetNode, position.offset);
      range.collapse(true);
    }
  }

  if (!range || range.startContainer.nodeType !== Node.TEXT_NODE) return null;
  const textNode = range.startContainer as Text;
  const value = textNode.data;
  const offset = range.startOffset;
  WORD_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WORD_PATTERN.exec(value))) {
    const start = match.index;
    const end = start + match[0].length;
    const wordRange = document.createRange();
    wordRange.setStart(textNode, start);
    wordRange.setEnd(textNode, end);
    const pointIsOnWord = Array.from(wordRange.getClientRects()).some((wordRect) =>
      event.clientX >= wordRect.left && event.clientX <= wordRect.right
      && event.clientY >= wordRect.top && event.clientY <= wordRect.bottom
    );
    if (pointIsOnWord && offset >= start && offset <= end) {
      const language = detectLanguage(match[0]);
      if (!language) return null;
      return { word: match[0], x: event.clientX, y: event.clientY };
    }
  }
  return null;
}

async function translateWord(word: string, from: 'ru' | 'ar', to: 'ru' | 'ar', signal: AbortSignal): Promise<string> {
  const cacheKey = `${from}:${to}:${word.toLocaleLowerCase()}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const params = new URLSearchParams({ q: word, langpair: `${from}|${to}` });
  const response = await fetch(`https://api.mymemory.translated.net/get?${params.toString()}`, {
    signal,
    headers: { Accept: 'application/json' }
  });
  if (!response.ok) throw new Error('Translation service unavailable');
  const payload = await response.json() as {
    responseStatus?: number;
    responseDetails?: string;
    quotaFinished?: boolean;
    responseData?: { translatedText?: string };
  };
  const translated = payload.responseData?.translatedText?.trim();
  if (payload.quotaFinished || !translated || payload.responseStatus !== 200) {
    throw new Error(payload.responseDetails || 'No translation found');
  }

  // Keep only a bounded in-memory session cache; no translation is persisted to storage.
  if (cache.size >= 500) cache.delete(cache.keys().next().value as string);
  cache.set(cacheKey, translated);
  return translated;
}

export function WordTranslator() {
  const [selection, setSelection] = useState<TranslationSelection | null>(null);
  const [result, setResult] = useState<TranslationResult | null>(null);

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || !(event.target instanceof Element)) return;
      if (event.target.closest('.word-translation-popover')) {
        setSelection(null);
        return;
      }
      const clicked = findClickedWord(event);
      if (!clicked) {
        setSelection(null);
        return;
      }
      const from = detectLanguage(clicked.word);
      if (!from) return;
      setSelection({ ...clicked, from, to: from === 'ru' ? 'ar' : 'ru' });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelection(null);
    };
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  useEffect(() => {
    if (!selection) {
      setResult(null);
      return;
    }
    const controller = new AbortController();
    setResult({ text: '', word: selection.word, from: selection.from, status: 'loading' });
    void translateWord(selection.word, selection.from, selection.to, controller.signal)
      .then((text) => {
        if (!controller.signal.aborted) setResult({ text, word: selection.word, from: selection.from, status: 'ready' });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ text: '', word: selection.word, from: selection.from, status: 'error' });
      });
    return () => controller.abort();
  }, [selection]);

  const position = useMemo(() => {
    if (!selection) return null;
    return {
      left: Math.max(12, Math.min(selection.x, window.innerWidth - 284)),
      top: Math.max(12, Math.min(selection.y + 12, window.innerHeight - 132))
    };
  }, [selection]);

  if (!selection || !position || result?.status !== 'ready' || result.word !== selection.word || result.from !== selection.from) return null;

  return (
    <div
      className="word-translation-popover fixed z-[100] max-w-[calc(100vw-24px)] rounded-xl border border-[#B99647]/35 bg-white px-4 py-3 text-base font-semibold text-[#173D32] shadow-[0_12px_32px_rgba(16,38,29,0.2)] dark:border-[#D9BC69]/35 dark:bg-[#15221A] dark:text-[#F1EEE5]"
      style={position}
      role="status"
      aria-live="polite"
      lang={selection.to}
      dir={selection.to === 'ar' ? 'rtl' : 'ltr'}
    >
      {result.text}
    </div>
  );
}
