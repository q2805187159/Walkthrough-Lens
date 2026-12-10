import type {
  CapturedEvent,
  ChatMessage,
  GeneratedDocument,
  TranscriptSegment,
  StructuredItem,
  WalkthroughSession,
} from '../types/schema';
import type { ReportDocument } from '../report/schema';
import type { ScreenshotVisualAnchor } from '../storage/db';

export type ScreenshotLinkMode = 'files' | 'data' | 'handoff';

export interface ExportScreenshotMetadata {
  id: string;
  aliases?: string[];
  fileName: string;
  timestampMs: number;
  width: number;
  height: number;
  visualAnchor?: ScreenshotVisualAnchor;
}

export interface ExportScreenshot extends ExportScreenshotMetadata {
  blob: Blob;
  dataUrl: string;
}

export interface SessionExportData {
  session: WalkthroughSession;
  events: CapturedEvent[];
  transcripts: TranscriptSegment[];
  items: StructuredItem[];
  messages?: ChatMessage[];
  document?: GeneratedDocument;
  report?: ReportDocument;
  includeAllRawScreenshots?: boolean;
  screenshots: ExportScreenshot[];
}
