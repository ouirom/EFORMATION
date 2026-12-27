import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { v4 as uuidv4 } from 'uuid';
import { config } from '../config';
import { logger } from '../utils/logger';

// Command line tools that turn an uploaded file into a still image for a lesson cover:
// ffmpeg (one frame of a video) and pdftoppm from poppler-utils (page 1 of a PDF).
// Every tool is started with execFile (never a shell), with a timeout and capped output.
// Nothing here throws to the caller: a missing or failing tool means "no preview".

const TOOL_TIMEOUT_MS = 30_000;
const MAX_TOOL_OUTPUT_BYTES = 1024 * 1024;
const MAX_FRAME_BYTES = 50 * 1024 * 1024;
const MAX_PREVIEW_WIDTH = 960;
const JPEG_QUALITY = 82;

const warnedKeys = new Set<string>();

/** Logs a warning the first time `key` happens in this process, then stays quiet. */
function warnOnce(key: string, message: string, meta: Record<string, unknown>): void {
  if (warnedKeys.has(key)) return;
  warnedKeys.add(key);
  logger.warn(message, meta);
}

/**
 * Runs one tool with execFile and resolves (never rejects) with whether it succeeded.
 * A tool that is not installed is logged once, with the setting that fixes it.
 */
function runTool(tool: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      tool,
      args,
      { timeout: TOOL_TIMEOUT_MS, maxBuffer: MAX_TOOL_OUTPUT_BYTES, windowsHide: true },
      (error, _stdout, stderr) => {
        if (!error) {
          resolve(true);
          return;
        }
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          warnOnce(`missing:${tool}`, 'Lesson cover preview tool not found; set FFMPEG_PATH / PDFTOPPM_PATH or install it', { tool });
        } else {
          logger.debug('Lesson cover preview tool exited with an error', { tool, stderr: String(stderr || '').slice(0, 300) });
        }
        resolve(false);
      }
    );
  });
}

/** True when `file` exists, is a regular file, and is non-empty and not oversized. */
async function isUsableOutput(file: string): Promise<boolean> {
  try {
    const stat = await fs.promises.stat(file);
    return stat.isFile() && stat.size > 0 && stat.size <= MAX_FRAME_BYTES;
  } catch {
    return false;
  }
}

export class PreviewService {
  /**
   * Absolute path of an upload's storage_key, only when it resolves to a regular file
   * strictly inside config.uploadDir. Anything else (traversal, missing file) gives null.
   */
  static resolveUploadPath(storageKey: string | null | undefined): string | null {
    if (!storageKey) return null;
    const root = path.resolve(config.uploadDir);
    const resolved = path.resolve(root, storageKey);
    if (!resolved.startsWith(root + path.sep)) return null;
    try {
      return fs.statSync(resolved).isFile() ? resolved : null;
    } catch {
      return null;
    }
  }

  /** One frame of a video at about 1s (the first frame for videos shorter than that), as a JPEG. */
  static async videoFrameJpeg(inputPath: string): Promise<Buffer | null> {
    return PreviewService.renderJpeg('ffmpeg', async (frameFile) => {
      // file,pipe is the only protocol allowed for inputs: a crafted upload cannot make ffmpeg
      // fetch a URL or read another local file through an HLS/concat playlist.
      const base = ['-nostdin', '-y', '-v', 'error', '-protocol_whitelist', 'file,pipe'];
      // Seek to 1s first. A video shorter than that yields no frame, so retry without seeking.
      const seeked = await runTool(config.ffmpegPath, [...base, '-ss', '1', '-i', inputPath, '-frames:v', '1', '-an', frameFile]);
      if (seeked && (await isUsableOutput(frameFile))) return true;
      const first = await runTool(config.ffmpegPath, [...base, '-i', inputPath, '-frames:v', '1', '-an', frameFile]);
      return first && (await isUsableOutput(frameFile));
    });
  }

  /** Page 1 of a PDF as a JPEG, scaled so it fits in MAX_PREVIEW_WIDTH. */
  static async pdfFirstPageJpeg(inputPath: string): Promise<Buffer | null> {
    return PreviewService.renderJpeg('pdftoppm', async (frameFile) => {
      // pdftoppm writes <prefix>.png with -singlefile; the prefix is the frame file without extension.
      const prefix = frameFile.replace(/\.png$/, '');
      const ok = await runTool(config.pdftoppmPath, [
        '-png',
        '-singlefile',
        '-f', '1',
        '-l', '1',
        '-scale-to', String(MAX_PREVIEW_WIDTH),
        inputPath,
        prefix,
      ]);
      return ok && (await isUsableOutput(frameFile));
    });
  }

  /**
   * Shared frame pipeline: a temp directory is created, the tool writes a PNG into it, the PNG
   * is converted to a JPEG at most MAX_PREVIEW_WIDTH wide, and the directory is always removed.
   * `produce` returns true when the PNG exists.
   */
  private static async renderJpeg(
    tool: 'ffmpeg' | 'pdftoppm',
    produce: (frameFile: string) => Promise<boolean>
  ): Promise<Buffer | null> {
    let dir: string | null = null;
    try {
      dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'lesson-preview-'));
      const frameFile = path.join(dir, 'frame.png');
      const produced = await produce(frameFile);
      if (!produced) {
        warnOnce(`failed:${tool}`, 'Lesson cover preview could not be produced', { tool });
        return null;
      }
      return await sharp(frameFile)
        .resize({ width: MAX_PREVIEW_WIDTH, withoutEnlargement: true })
        .jpeg({ quality: JPEG_QUALITY })
        .toBuffer();
    } catch (error) {
      warnOnce(`error:${tool}`, 'Lesson cover preview failed', { tool, error });
      return null;
    } finally {
      if (dir) {
        await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  /** Writes a generated JPEG under the upload root (YYYY/MM, like uploads) and returns its storage_key. */
  static async writeJpeg(jpeg: Buffer, sourceFileId: number): Promise<string> {
    const folder = new Date().toISOString().slice(0, 7).replace('-', '/');
    const storageKey = `${folder}/lesson-preview-${sourceFileId}-${uuidv4()}.jpg`;
    const target = path.join(config.uploadDir, storageKey);
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.writeFile(target, jpeg);
    return storageKey;
  }

  // ---- One-at-a-time background queue ----------------------------------------------------

  private static chain: Promise<void> = Promise.resolve();
  private static readonly pending = new Set<string>();

  /**
   * Runs `task` after the current queue, one at a time, without the caller waiting for it.
   * A key already queued or running is not queued twice. Errors are logged, never thrown.
   * Returns false when the key was already pending.
   */
  static enqueue(key: string, task: () => Promise<unknown>): boolean {
    if (PreviewService.pending.has(key)) return false;
    PreviewService.pending.add(key);
    PreviewService.chain = PreviewService.chain
      // Yield first so the request that scheduled the task has finished its own work.
      .then(() => new Promise<void>((resolve) => setImmediate(resolve)))
      .then(() => task())
      .then(
        () => undefined,
        (error) => logger.error('Lesson cover preview job failed', { key, error })
      )
      .finally(() => {
        PreviewService.pending.delete(key);
      });
    return true;
  }
}
