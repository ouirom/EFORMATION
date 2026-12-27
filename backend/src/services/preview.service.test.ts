import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { PreviewService } from './preview.service';
import { config } from '../config';
import { logger } from '../utils/logger';

jest.mock('child_process', () => ({ execFile: jest.fn() }));
jest.mock('sharp', () => jest.fn());
jest.mock('../utils/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const mockedExecFile = execFile as unknown as jest.Mock;
const mockedSharp = sharp as unknown as jest.Mock;

type ExecCallback = (error: (Error & { code?: string | number }) | null, stdout: string, stderr: string) => void;

/**
 * Fake execFile: `behaviour(tool, args)` decides the outcome. On success the last argument is
 * treated as the output file (ffmpeg's frame file, pdftoppm's prefix + .png), which is written.
 */
function fakeTools(behaviour: (tool: string, args: string[]) => 'ok' | 'fail' | 'missing' | 'silent') {
  mockedExecFile.mockImplementation((tool: string, args: string[], _opts: unknown, cb: ExecCallback) => {
    const outcome = behaviour(tool, args);
    if (outcome === 'missing') {
      const error = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' });
      cb(error, '', '');
      return;
    }
    if (outcome === 'fail') {
      cb(Object.assign(new Error('exit 1'), { code: 1 }), '', 'bad input');
      return;
    }
    if (outcome === 'ok') {
      const out = String(args[args.length - 1]);
      const file = out.endsWith('.png') ? out : `${out}.png`;
      fs.writeFileSync(file, 'png-bytes');
    }
    cb(null, '', '');
  });
}

function fakeSharp() {
  const chain: Record<string, jest.Mock> = {};
  chain.resize = jest.fn(() => chain);
  chain.jpeg = jest.fn(() => chain);
  chain.toBuffer = jest.fn(async () => Buffer.from('jpeg-bytes'));
  mockedSharp.mockImplementation(() => chain);
  return chain;
}

const originalUploadDir = config.uploadDir;
let uploadRoot: string;

beforeEach(() => {
  mockedExecFile.mockReset();
  mockedSharp.mockReset();
  (logger.warn as jest.Mock).mockClear();
  uploadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-test-uploads-'));
  config.uploadDir = uploadRoot;
  fakeSharp();
});

afterEach(() => {
  config.uploadDir = originalUploadDir;
  fs.rmSync(uploadRoot, { recursive: true, force: true });
});

describe('PreviewService.videoFrameJpeg', () => {
  it('runs ffmpeg with execFile, a file-only protocol whitelist, and a seek to 1s', async () => {
    fakeTools((tool) => (tool === config.ffmpegPath ? 'ok' : 'fail'));

    const jpeg = await PreviewService.videoFrameJpeg(path.join(uploadRoot, 'video.mp4'));

    expect(jpeg).toEqual(Buffer.from('jpeg-bytes'));
    const [tool, args, options] = mockedExecFile.mock.calls[0];
    expect(tool).toBe(config.ffmpegPath);
    expect(args).toEqual(expect.arrayContaining(['-protocol_whitelist', 'file,pipe', '-ss', '1']));
    expect(args.indexOf('-protocol_whitelist')).toBeLessThan(args.indexOf('-i'));
    expect(options).toEqual(expect.objectContaining({ timeout: expect.any(Number), maxBuffer: expect.any(Number) }));
  });

  it('falls back to the first frame when the seek produces nothing (video shorter than 1s)', async () => {
    let calls = 0;
    fakeTools(() => {
      calls++;
      return calls === 1 ? 'silent' : 'ok';
    });

    await expect(PreviewService.videoFrameJpeg(path.join(uploadRoot, 'short.mp4'))).resolves.not.toBeNull();

    expect(mockedExecFile).toHaveBeenCalledTimes(2);
    const secondArgs: string[] = mockedExecFile.mock.calls[1][1];
    expect(secondArgs).not.toContain('-ss');
  });

  it('returns null and warns once when ffmpeg is missing', async () => {
    fakeTools(() => 'missing');
    const input = path.join(uploadRoot, 'video.mp4');

    await expect(PreviewService.videoFrameJpeg(input)).resolves.toBeNull();
    await expect(PreviewService.videoFrameJpeg(input)).resolves.toBeNull();

    const missingWarnings = (logger.warn as jest.Mock).mock.calls.filter(([msg]) => String(msg).includes('not found'));
    expect(missingWarnings).toHaveLength(1);
  });

  it('removes its temporary directory even when the tool fails', async () => {
    const created: string[] = [];
    const realMkdtemp = fs.promises.mkdtemp;
    const spy = jest.spyOn(fs.promises, 'mkdtemp').mockImplementation(async (prefix: any) => {
      const dir = await realMkdtemp(prefix);
      created.push(dir);
      return dir;
    });
    fakeTools(() => 'fail');

    try {
      await expect(PreviewService.videoFrameJpeg(path.join(uploadRoot, 'broken.mp4'))).resolves.toBeNull();
    } finally {
      spy.mockRestore();
    }

    expect(created).toHaveLength(1);
    expect(fs.existsSync(created[0])).toBe(false);
  });
});

describe('PreviewService.pdfFirstPageJpeg', () => {
  it('renders page 1 only, scaled to 960px, with execFile and no shell', async () => {
    fakeTools((tool) => (tool === config.pdftoppmPath ? 'ok' : 'fail'));

    const jpeg = await PreviewService.pdfFirstPageJpeg(path.join(uploadRoot, 'doc.pdf'));

    expect(jpeg).toEqual(Buffer.from('jpeg-bytes'));
    const [tool, args] = mockedExecFile.mock.calls[0];
    expect(tool).toBe(config.pdftoppmPath);
    expect(args).toEqual(expect.arrayContaining(['-f', '1', '-l', '1', '-singlefile', '-scale-to', '960']));
  });

  it('passes the resized PNG to sharp with a 960px maximum width and writes a JPEG', async () => {
    const chain = fakeSharp();
    fakeTools(() => 'ok');

    await PreviewService.pdfFirstPageJpeg(path.join(uploadRoot, 'doc.pdf'));

    expect(mockedSharp).toHaveBeenCalledWith(expect.stringMatching(/frame\.png$/));
    expect(chain.resize).toHaveBeenCalledWith({ width: 960, withoutEnlargement: true });
    expect(chain.jpeg).toHaveBeenCalled();
  });
});

describe('PreviewService.resolveUploadPath', () => {
  it('resolves an existing file inside the upload root', () => {
    fs.mkdirSync(path.join(uploadRoot, '2026', '12'), { recursive: true });
    fs.writeFileSync(path.join(uploadRoot, '2026', '12', 'video.mp4'), 'x');

    expect(PreviewService.resolveUploadPath('2026/12/video.mp4')).toBe(path.join(uploadRoot, '2026', '12', 'video.mp4'));
  });

  it('refuses traversal, absolute paths outside the root, and missing files', () => {
    fs.writeFileSync(path.join(path.dirname(uploadRoot), 'secret.txt'), 'x');

    expect(PreviewService.resolveUploadPath('../secret.txt')).toBeNull();
    expect(PreviewService.resolveUploadPath(path.join(path.dirname(uploadRoot), 'secret.txt'))).toBeNull();
    expect(PreviewService.resolveUploadPath('missing.pdf')).toBeNull();
    expect(PreviewService.resolveUploadPath('')).toBeNull();
    fs.rmSync(path.join(path.dirname(uploadRoot), 'secret.txt'));
  });
});

describe('PreviewService.writeJpeg', () => {
  it('writes the JPEG under the upload root and returns its storage key', async () => {
    const key = await PreviewService.writeJpeg(Buffer.from('jpeg'), 9);

    expect(key).toMatch(/^\d{4}\/\d{2}\/lesson-preview-9-.+\.jpg$/);
    expect(fs.readFileSync(path.join(uploadRoot, key)).toString()).toBe('jpeg');
  });
});

describe('PreviewService.enqueue', () => {
  it('runs tasks one at a time, in order, and skips a key that is already pending', async () => {
    const events: string[] = [];
    const slow = (name: string) => async () => {
      events.push(`start ${name}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
      events.push(`end ${name}`);
    };

    expect(PreviewService.enqueue('a', slow('a'))).toBe(true);
    expect(PreviewService.enqueue('a', slow('a-again'))).toBe(false);
    expect(PreviewService.enqueue('b', slow('b'))).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 80));

    expect(events).toEqual(['start a', 'end a', 'start b', 'end b']);
  });

  it('logs a failing task and keeps running the next one', async () => {
    const ran = jest.fn();
    PreviewService.enqueue('broken', async () => {
      throw new Error('boom');
    });
    PreviewService.enqueue('next', async () => ran());

    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(logger.error).toHaveBeenCalledWith('Lesson cover preview job failed', expect.objectContaining({ key: 'broken' }));
    expect(ran).toHaveBeenCalled();
  });
});
