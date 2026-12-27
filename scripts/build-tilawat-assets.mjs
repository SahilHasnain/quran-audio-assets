#!/usr/bin/env node
/**
 * Builds the GitHub fallback assets for Live Quran Tilawat mode.
 *
 * Uses yt-dlp to read the Tilawat YouTube playlist, download low-size m4a audio,
 * and write manifest.json in the shape expected by live-quran/services/githubAudio.ts.
 *
 * Usage:
 *   node scripts/build-tilawat-assets.mjs [--limit=5] [--concurrency=3]
 *
 * Safe to rerun: existing audio files are skipped and manifest.json is rebuilt
 * from whatever audio is present on disk.
 */

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const AUDIO_DIR = path.join(ROOT, "tilawat", "audio");
const MANIFEST_PATH = path.join(ROOT, "manifest.json");

const PLAYLIST_URL =
  process.env.TILAWAT_PLAYLIST_URL ||
  "https://www.youtube.com/playlist?list=PLbZtyDqUZ5hnj-XG9ys_30un1gvZl9oAv";
const REPO = process.env.GITHUB_ASSETS_REPO || "SahilHasnain/quran-audio-assets";
const BRANCH = process.env.GITHUB_ASSETS_BRANCH || "main";
// jsDelivr does not serve GitHub files larger than 20 MB; raw.githubusercontent.com
// serves the compressed ~32k mono m4a files without that limit.
const AUDIO_BASE_URL =
  process.env.AUDIO_BASE_URL ||
  `https://raw.githubusercontent.com/${REPO}/${BRANCH}/tilawat/audio`;
const AUDIO_EXTENSION = "m4a";
const TARGET_BITRATE = "32K";

// Download the best available audio source and transcode to small 32k mono m4a
// so the whole playlist stays comfortably under GitHub's size limits.
const AUDIO_FORMAT = "bestaudio[ext=m4a]/bestaudio";

const args = process.argv.slice(2);
const limitArg = args.find((arg) => arg.startsWith("--limit="));
const limit = limitArg ? Number(limitArg.split("=")[1]) : null;
const concurrencyArg = args.find((arg) => arg.startsWith("--concurrency="));
const concurrency = concurrencyArg
  ? Math.max(1, Number(concurrencyArg.split("=")[1]))
  : 2;

function runYtDlp(ytdlpArgs) {
  return new Promise((resolve, reject) => {
    const child = spawn("yt-dlp", ytdlpArgs, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk) => (stderr += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`yt-dlp exited ${code}: ${stderr.trim()}`));
    });
  });
}

function audioPath(id) {
  return path.join(AUDIO_DIR, `${id}.${AUDIO_EXTENSION}`);
}

function hasAudio(id) {
  try {
    return fs.statSync(audioPath(id)).size > 1024;
  } catch {
    return false;
  }
}

function formatUploadDate(value) {
  if (!value || !/^\d{8}$/.test(String(value))) return null;
  const raw = String(value);
  return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
}

function getAudioBitrate(filePath) {
  try {
    const output = spawnSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=bit_rate",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        filePath,
      ],
      { encoding: "utf8" },
    );
    return Number(output.stdout.trim()) || 0;
  } catch {
    return 0;
  }
}

async function recompressExisting(id, index, total) {
  const filePath = audioPath(id);
  const tempPath = `${filePath}.tmp.m4a`;
  console.log(`[${index}/${total}] recompress ${id}`);
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(
        "ffmpeg",
        [
          "-y",
          "-loglevel",
          "error",
          "-i",
          filePath,
          "-vn",
          "-ac",
          "1",
          "-b:a",
          TARGET_BITRATE,
          "-c:a",
          "aac",
          tempPath,
        ],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      let stderr = "";
      child.stderr.on("data", (chunk) => (stderr += chunk.toString()));
      child.on("error", reject);
      child.on("close", (code) =>
        code === 0
          ? resolve()
          : reject(new Error(`ffmpeg exited ${code}: ${stderr.trim()}`)),
      );
    });
    fs.renameSync(tempPath, filePath);
    return true;
  } catch (error) {
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    console.error(`[${index}/${total}] RECOMPRESS FAILED ${id}: ${error.message}`);
    return false;
  }
}

async function downloadEntry(entry, index, total) {
  const id = entry.id;
  if (hasAudio(id)) {
    if (getAudioBitrate(audioPath(id)) > 45000) {
      await recompressExisting(id, index, total);
    } else {
      console.log(`[${index}/${total}] skip (exists) ${id} - ${entry.title}`);
    }
    return hasAudio(id);
  }

  console.log(`[${index}/${total}] download ${id} - ${entry.title}`);
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await runYtDlp([
        "--no-playlist",
        "--no-part",
        "--no-overwrites",
        "--continue",
        "--socket-timeout",
        "20",
        "--retries",
        "5",
        "--fragment-retries",
        "5",
        "-f",
        AUDIO_FORMAT,
        "--extract-audio",
        "--audio-format",
        AUDIO_EXTENSION,
        "--audio-quality",
        TARGET_BITRATE,
        "--postprocessor-args",
        "ffmpeg:-ac 1",
        "--max-filesize",
        "200M",
        "-o",
        audioPath(id),
        `https://www.youtube.com/watch?v=${id}`,
      ]);
      if (hasAudio(id)) return true;
    } catch (error) {
      console.error(`[${index}/${total}] attempt ${attempt} failed ${id}: ${error.message}`);
      if (attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
      }
    }
  }
  return false;
}

async function main() {
  fs.mkdirSync(AUDIO_DIR, { recursive: true });

  console.log(`Fetching playlist metadata: ${PLAYLIST_URL}`);
  const { stdout } = await runYtDlp([
    "--flat-playlist",
    "--dump-single-json",
    ...(limit ? ["--playlist-end", String(limit)] : []),
    PLAYLIST_URL,
  ]);

  const playlist = JSON.parse(stdout);
  const entries = (playlist.entries || []).filter((entry) => entry && entry.id);
  console.log(`Found ${entries.length} videos\n`);

  const queue = entries.map((entry, index) => ({ entry, index: index + 1 }));
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (cursor < queue.length) {
      const job = queue[cursor++];
      await downloadEntry(job.entry, job.index, queue.length);
    }
  });
  await Promise.all(workers);

  const documents = [];
  entries.forEach((entry, index) => {
    if (!hasAudio(entry.id)) return;
    documents.push({
      $id: entry.id,
      title: entry.title,
      fileId: `${entry.id}.${AUDIO_EXTENSION}`,
      duration: Number(entry.duration) || 0,
      youtubeId: entry.id,
      thumbnail: `https://i.ytimg.com/vi/${entry.id}/hqdefault.jpg`,
      uploader: entry.uploader || playlist.uploader || null,
      uploadDate: formatUploadDate(entry.upload_date),
      order: index + 1,
    });
  });

  const manifest = {
    version: new Date().toISOString().slice(0, 10),
    mode: "tilawat",
    source: PLAYLIST_URL,
    audioBaseUrl: AUDIO_BASE_URL,
    audioExtension: AUDIO_EXTENSION,
    count: documents.length,
    documents,
  };

  fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  const totalBytes = documents.reduce(
    (sum, doc) => sum + fs.statSync(audioPath(doc.youtubeId)).size,
    0,
  );
  console.log(`\nWrote ${MANIFEST_PATH}`);
  console.log(`Audio files: ${documents.length}/${entries.length}`);
  console.log(`Total audio size: ${(totalBytes / 1024 / 1024).toFixed(1)} MB`);

  if (documents.length < entries.length) {
    console.log("Rerun this script to retry any failed downloads.");
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
