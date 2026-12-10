import type { ScreenshotRecord } from '../storage/db';

export function getPresentationBlob(frame: ScreenshotRecord): Blob {
  if (frame.annotated) return frame.annotated;
  // Preserve legacy v2 user annotation records whose redaction lived in `compressed`.
  if ((frame.annotationOf || frame.generatedKeyframe === false) && frame.compressed && !frame.cleanWebp) {
    return frame.compressed;
  }
  return frame.cleanWebp ?? frame.original ?? frame.compressed!;
}

export function getAiPayloadBlob(frame: ScreenshotRecord): Blob {
  // Always honor user mosaic/redaction annotations before falling back to compressed AI payload.
  if (frame.annotated) return frame.annotated;
  return frame.compressed ?? frame.cleanWebp ?? frame.original;
}

export interface ScreenshotPresentation {
  record: ScreenshotRecord;
  canonical?: ScreenshotRecord;
  aliases: string[];
}

export function screenshotMediaKey(frame: ScreenshotRecord): string {
  return JSON.stringify([frame.sessionId, frame.timestampMs, frame.width, frame.height]);
}

function legacySourceKey(frame: ScreenshotRecord): string {
  return JSON.stringify([screenshotMediaKey(frame), frame.frameNumber, frame.original.type, frame.original.size]);
}

function annotationParents(records: ScreenshotRecord[]): Map<string, string> {
  const generatedByMetadata = new Map<string, string | null>();
  const editedByMedia = new Map<string, ScreenshotRecord>();
  for (const record of records) {
    if (!record.generatedKeyframe) continue;
    if (!record.annotationOf && (record.annotationEdited || record.annotated)) {
      const mediaKey = screenshotMediaKey(record);
      const prior = editedByMedia.get(mediaKey);
      if (!prior || (prior.annotationSavedAt ?? 0) < (record.annotationSavedAt ?? 0)) {
        editedByMedia.set(mediaKey, record);
      }
    }
    if (record.frameNumber === undefined) continue;
    const key = legacySourceKey(record);
    generatedByMetadata.set(key, generatedByMetadata.has(key) ? null : record.id);
  }

  const parents = new Map<string, string>();
  for (const record of records) {
    const inferred = record.generatedKeyframe === false && record.compressed
      ? generatedByMetadata.get(legacySourceKey(record))
      : undefined;
    const replacement = record.generatedKeyframe && !record.annotationEdited && !record.annotated
      ? editedByMedia.get(screenshotMediaKey(record))?.id
      : undefined;
    const parent = record.annotationOf ?? inferred ?? replacement;
    if (parent && parent !== record.id) parents.set(record.id, parent);
  }
  return parents;
}

function annotationRoot(id: string, parents: Map<string, string>): string {
  const path: string[] = [];
  let current = id;
  for (let parent = parents.get(current); parent; parent = parents.get(current)) {
    const cycleStart = path.indexOf(current);
    if (cycleStart !== -1) return path.slice(cycleStart).sort()[0] ?? current;
    path.push(current);
    current = parent;
  }
  return current;
}

export function resolveScreenshotPresentation(records: ScreenshotRecord[]): ScreenshotPresentation[] {
  const parents = annotationParents(records);
  const replaced = new Set(parents.values());
  const groups = new Map<string, ScreenshotRecord[]>();
  for (const record of records) {
    const root = annotationRoot(record.id, parents);
    const members = groups.get(root);
    if (members) members.push(record);
    else groups.set(root, [record]);
  }
  const chosen = [...groups].map(([root, members]) => {
    const canonical = members.find((member) => member.id === root);
    const leaves = members.filter((member) => !replaced.has(member.id));
    const candidates = leaves.length > 0 ? leaves : members;
    const previous = candidates.sort((left, right) =>
      (right.annotationSavedAt ?? 0) - (left.annotationSavedAt ?? 0) ||
      right.id.localeCompare(left.id),
    )[0]!;
    const edited = members.filter((member) => member.annotationEdited)
      .sort((left, right) => (right.annotationSavedAt ?? 0) - (left.annotationSavedAt ?? 0))[0];
    const record = canonical?.annotationEdited || canonical?.annotated ? canonical : edited ?? previous;
    const aliases = [...new Set([root, ...members.map(({ id }) => id)])]
      .filter((id) => id !== record.id)
      .sort();
    return { record, canonical, aliases };
  });
  return chosen.sort((left, right) =>
    left.record.timestampMs - right.record.timestampMs || left.record.id.localeCompare(right.record.id),
  );
}

export function findScreenshotPresentation(
  records: ScreenshotRecord[],
  id: string,
): ScreenshotRecord | undefined {
  const group = resolveScreenshotPresentation(records).find(
    ({ record, aliases }) => record.id === id || aliases.includes(id),
  );
  if (!group) return undefined;
  if (!group.canonical) {
    return group.record.annotationOf && !group.record.annotationEdited && !group.record.annotationOps
      ? { ...group.record, annotated: getPresentationBlob(group.record), annotationBase: getPresentationBlob(group.record) }
      : group.record;
  }
  if (group.canonical === group.record) return group.record;
  const annotationBase = getPresentationBlob(group.record);
  return { ...group.canonical, annotated: annotationBase, annotationBase };
}
