import type { TranscriptSegment, WordTiming } from '../types/schema';

export function groupTimedWords(
  words: WordTiming[],
): Array<Pick<TranscriptSegment, 'startMs' | 'endMs' | 'text' | 'words'>> {
  const groups: WordTiming[][] = [];
  for (const word of [...words].sort((a, b) => a.startMs - b.startMs)) {
    const group = groups.at(-1);
    const previous = group?.at(-1);
    const endsSentence = previous && /[.!?。！？]$/u.test(previous.word.trimEnd());
    const afterPause = previous && word.startMs - previous.endMs > 1200;
    const longSegment = group?.[0] && word.endMs - group[0].startMs > 14_000;
    if (!group || endsSentence || afterPause || longSegment) groups.push([word]);
    else group.push(word);
  }

  return groups.map((group) => ({
    startMs: group[0]!.startMs,
    endMs: group.reduce((end, word) => Math.max(end, word.endMs), 0),
    text: group.reduce((text, { word }) => {
      const part = word.trim();
      const punctuation = /^[\p{P}]/u.test(part);
      const joinsHan = /\p{Script=Han}$/u.test(text) && /^\p{Script=Han}/u.test(part);
      return !text || punctuation || joinsHan ? text + part : text + ' ' + part;
    }, ''),
    words: group,
  }));
}
