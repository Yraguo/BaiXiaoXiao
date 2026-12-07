import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const SWIFT_SOURCE = `import Foundation
import Vision
import AppKit

guard CommandLine.arguments.count > 1 else {
    fputs("missing image path\\n", stderr)
    exit(1)
}
let path = CommandLine.arguments[1]
guard let img = NSImage(contentsOfFile: path),
      let tiff = img.tiffRepresentation,
      let rep = NSBitmapImageRep(data: tiff),
      let cg = rep.cgImage else {
    fputs("invalid image\\n", stderr)
    exit(2)
}

var lines: [String] = []
let req = VNRecognizeTextRequest { req, _ in
    let obs = (req.results as? [VNRecognizedTextObservation]) ?? []
    for o in obs {
        if let top = o.topCandidates(1).first {
            let trimmed = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { lines.append(trimmed) }
        }
    }
}
req.recognitionLevel = .accurate
req.recognitionLanguages = ["zh-Hans", "en-US"]
req.usesLanguageCorrection = true

let handler = VNImageRequestHandler(cgImage: cg, options: [:])
do {
    try handler.perform([req])
    let data = try JSONSerialization.data(withJSONObject: lines, options: [])
    if let json = String(data: data, encoding: .utf8) {
        print(json)
    }
} catch {
    fputs("\\(error)\\n", stderr)
    exit(3)
}
`;

const CACHE_DIR = join(tmpdir(), 'bxx-vision-ocr');
const SWIFT_FILE = join(CACHE_DIR, 'ocr.swift');
const BIN_FILE = join(CACHE_DIR, 'bxx_vision_ocr');

let compilePromise = null;

async function ensureVisionBinary() {
  if (existsSync(BIN_FILE)) return BIN_FILE;
  if (!compilePromise) {
    compilePromise = (async () => {
      mkdirSync(CACHE_DIR, { recursive: true });
      writeFileSync(SWIFT_FILE, SWIFT_SOURCE, 'utf8');
      await execFileAsync('swiftc', ['-O', SWIFT_FILE, '-o', BIN_FILE], { timeout: 30000 });
      return BIN_FILE;
    })().catch((err) => {
      compilePromise = null;
      throw err;
    });
  }
  return compilePromise;
}

/**
 * 使用 macOS Vision 框架对校园跑截图进行本地离线文字识别。
 * @param {string} imageDataUrl data:image/...;base64,...
 */
export async function recognizeCampusRunScreenshot(imageDataUrl) {
  if (typeof imageDataUrl !== 'string') {
    throw new Error('请上传有效的截图文件');
  }
  const match = imageDataUrl.match(/^data:image\/(png|jpeg|jpg|webp|bmp|heic);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    throw new Error('仅支持 PNG / JPG / WebP / HEIC 格式截图');
  }
  const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
  const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (!buf.length || buf.length > 10 * 1024 * 1024) {
    throw new Error('截图大小需在 10MB 以内');
  }

  mkdirSync(CACHE_DIR, { recursive: true });
  const tempImg = join(CACHE_DIR, `run-${randomUUID()}.${ext}`);
  writeFileSync(tempImg, buf);

  try {
    let stdout = '';
    try {
      const bin = await ensureVisionBinary();
      const res = await execFileAsync(bin, [tempImg], { timeout: 15000, maxBuffer: 2 * 1024 * 1024 });
      stdout = res.stdout;
    } catch {
      const res = await execFileAsync('swift', [SWIFT_FILE, tempImg], { timeout: 25000, maxBuffer: 2 * 1024 * 1024 });
      stdout = res.stdout;
    }
    const lines = JSON.parse(String(stdout || '[]'));
    return {
      ok: true,
      engine: 'macos-vision',
      lines: Array.isArray(lines) ? lines : [],
      rawText: Array.isArray(lines) ? lines.join('\n') : ''
    };
  } finally {
    try {
      if (existsSync(tempImg)) unlinkSync(tempImg);
    } catch {
      // ignore temp cleanup failure
    }
  }
}
