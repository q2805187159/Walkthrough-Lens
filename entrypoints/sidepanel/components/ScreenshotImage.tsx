import type { ScreenshotRecord } from '../../../src/storage/db';
import { getPresentationBlob } from '../../../src/shared/screenshotPresentation';
import { useBlobUrl } from '../hooks/useBlobUrl';

export function ScreenshotImage({ frame, className, alt }: { frame: ScreenshotRecord; className?: string; alt: string }) {
  const url = useBlobUrl(getPresentationBlob(frame));
  return <img className={className} src={url} alt={alt} width={frame.width} height={frame.height} />;
}
