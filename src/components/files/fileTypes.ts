import { formatBytes, t } from '../../i18n';
import { errorMessage } from '../../utils/errors';
import { IS_ANDROID } from '../../utils/platform';

export interface FsRoot {
  name: string;
  path: string;
}

export interface FsEntry {
  name: string;
  path: string;
  size: number;
  isDirectory: boolean;
  mtime?: number;
}

export type SortKey = 'name' | 'size' | 'date';
export type SortOrder = 'asc' | 'desc';
export type ViewMode = 'list' | 'grid';

// Raster formats thumbnails can be decoded from. SVG is excluded (it needs a vector renderer),
// and HEIC/TIFF/RAW are excluded because Chromium cannot decode them.
export const IMAGE_RE = /\.(jpe?g|png|gif|webp|bmp|ico|avif)$/i;
// Formats the thumbnail action converts to JPEG (IMAGE_EXTENSIONS in LinkFsServer.java; on a PC,
// photos.rs decodes HEIC/HEIF through Windows' HEIF extension). HEIC/HEIF previews work from both
// even though Chromium cannot decode the originals.
export const DEVICE_THUMB_RE = /\.(jpe?g|png|gif|webp|bmp|heic|heif)$/i;
// Folders are listed in pages of this many entries: the first page shows at once, the rest stream in.
export const READDIR_PAGE = 500;
// What the in-app viewer steps through on desktop instead of handing the file to an external app:
// formats an <img> can show directly, plus HEIC/HEIF, which the browser cannot decode but the
// device can turn into a preview (see wantsPreview).
export const VIEWER_IMAGE_RE = /\.(jpe?g|png|gif|webp|bmp|ico|avif|svg|heic|heif)$/i;
// Media streamed to the system player rather than downloaded. Broader than what a browser can
// play because desktop players handle far more containers and codecs; nothing is transcoded.
export const VIDEO_RE = /\.(mp4|m4v|mkv|webm|mov|avi|wmv|flv|mpe?g|3gp|ts|m2ts|mts|ogv|vob|asf|f4v|divx)$/i;
// Documents are fetched to a read-only temp copy and opened from disk, never streamed
// (see fs_open_document in src-tauri/src/core/fs_transfer.rs).
export const DOCUMENT_RE = /\.(pdf|epub|rtf|docx?|xlsx?|pptx?|odt|ods|odp|txt|md|csv)$/i;
// What a browser can play. Other formats download instead when the browser is the fallback,
// which warrants a warning.
export const BROWSER_VIDEO_RE = /\.(mp4|m4v|webm)$/i;
// Audio is streamed to the system player the same way as video.
export const AUDIO_RE = /\.(mp3|flac|wav|aac|m4a|ogg|oga|opus|wma|aif|aiff|ape|alac|mka|amr|mid|midi)$/i;
export const BROWSER_AUDIO_RE = /\.(mp3|wav|ogg|oga|opus|m4a|aac|flac)$/i;
// Where to send someone with no player for a media file: the Play Store on a phone, the website on a PC.
export const VLC_PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=org.videolan.vlc';
export const VLC_WEBSITE_URL = 'https://www.videolan.org/vlc/';
// Chromium cannot decode these, so the device's preview is the only way to show them in the viewer.
export const DEVICE_DECODE_RE = /\.(heic|heif)$/i;

/** "1.5 MB", formatted for the user's locale (see i18n). */
export const formatSize = formatBytes;

// Windowing for large directories (a camera folder can hold thousands of entries, each with
// several SVGs and buttons). Smaller directories render every row. Row geometry is fixed rather
// than measured, and files.css gives rows the same heights (filesCss.test.ts checks), so the spacer math cannot drift.
export const VIRTUALIZE_THRESHOLD = 120;
export const LIST_HEADER_H = 38;
export const LIST_ROW_H = 41;
export const GRID_CELL_H = 145;
export const GRID_GAP = 16;
export const GRID_PAD = 20;
export const GRID_MIN_W = 130;
export const OVERSCAN_ROWS = 6;

// A phone has no room for four buttons per row: one "more" button opens ItemActionSheet instead.
export const COMPACT_ACTIONS = IS_ANDROID;

/** A failure's reason for a notice, in the user's language when the error itself carries none. */
export const errorText = (err: unknown): string => errorMessage(err, t('files.unknownError'));
