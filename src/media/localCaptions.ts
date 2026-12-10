interface RecognitionResult {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

export interface LocalRecognition {
  lang: string;
  processLocally: boolean;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: RecognitionResult) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(track: MediaStreamTrack): void;
  abort(): void;
}

interface LocalRecognitionConstructor {
  new (): LocalRecognition;
  available?(options: { langs: string[]; processLocally: true }): Promise<string>;
}

/** Start recognition only when the browser confirms that the language is ready for local use. */
export function startLocalCaptionRecognition(
  constructor: LocalRecognitionConstructor | undefined,
  track: MediaStreamTrack,
  language: string,
  onCaption: (text: string) => void,
): () => void {
  if (!constructor?.available || track.kind !== 'audio' || track.readyState !== 'live') {
    return () => undefined;
  }
  let recognition: LocalRecognition | undefined;
  let stopped = false;
  let caption = '';
  const show = (text: string) => {
    if (caption === text) return;
    caption = text;
    onCaption(text);
  };

  void Promise.resolve().then(async () => {
    const status = await constructor.available?.({ langs: [language], processLocally: true });
    if (stopped || status !== 'available' || track.readyState !== 'live') return;
    const instance = new constructor();
    if (!('processLocally' in instance)) return;
    instance.lang = language;
    instance.processLocally = true;
    instance.continuous = true;
    instance.interimResults = true;
    instance.onresult = ({ results }) => {
      const latest = results[results.length - 1]?.[0]?.transcript.trim();
      if (!stopped && latest) show(latest.slice(0, 280));
    };
    instance.onerror = instance.onend = () => show('');
    recognition = instance;
    instance.start(track);
  }).catch(() => show(''));

  return () => {
    stopped = true;
    if (recognition) {
      recognition.onresult = recognition.onerror = recognition.onend = null;
      try { recognition.abort(); } catch { /* The browser already stopped recognition. */ }
    }
    show('');
  };
}

export function browserLocalCaptionRecognizer(window: Window): LocalRecognitionConstructor | undefined {
  const speech = window as Window & {
    SpeechRecognition?: LocalRecognitionConstructor;
    webkitSpeechRecognition?: LocalRecognitionConstructor;
  };
  return speech.SpeechRecognition ?? speech.webkitSpeechRecognition;
}
