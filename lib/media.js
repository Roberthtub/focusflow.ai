// 以 ffmpeg 取得影片長度、抽出音訊並切成小段(供 Gemini 轉逐字稿)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';

function run(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, args);
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(err) : reject(new Error(err.slice(-400)))));
  });
}

export function getDuration(file) {
  return new Promise((resolve) => {
    const p = spawn(ffmpegPath, ['-hide_banner', '-i', file]);
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', () => resolve(0));
    p.on('close', () => {
      const m = err.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
      resolve(m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + parseFloat(m[3]) : 0);
    });
  });
}

export async function extractChunks(input, outDir, chunkSec = 480) {
  fs.mkdirSync(outDir, { recursive: true });
  try {
    await run(['-y', '-i', input, '-vn', '-af', 'dynaudnorm=f=200:g=15', '-ac', '1', '-ar', '16000', '-b:a', '32k', // dynaudnorm:自動拉高小聲的部分
      '-f', 'segment', '-segment_time', String(chunkSec), '-reset_timestamps', '1',
      path.join(outDir, 'chunk%03d.mp3')]);
  } catch (e) {
    if (/does not contain any stream|Output file is empty|no audio/i.test(e.message)) {
      throw new Error('這個檔案沒有聲音,無法產生逐字稿');
    }
    throw new Error('無法讀取這個檔案,請確認是有效的影片或音訊檔');
  }
  const files = fs.readdirSync(outDir).filter((f) => f.startsWith('chunk')).sort().map((f) => path.join(outDir, f));
  if (!files.length) throw new Error('這個檔案沒有聲音,無法產生逐字稿');
  return files;
}
