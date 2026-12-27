# Live Quran — Audio Assets (GitHub Fallback)

Fallback metadata and audio for **Tilawat** mode when Appwrite is unavailable.

## Layout

- `manifest.json` — playlist-ordered metadata for downloaded Tilawat audio
- `tilawat/audio/<youtubeId>.m4a` — low-size (~49–64 kbps) audio extracted from the Tilawat YouTube playlist

The live-quran app fetches `manifest.json` via jsDelivr and resolves each
`fileId` against `audioBaseUrl`. Every `fileId` in the app becomes a full CDN
URL, so playback, history, and downloads work without Appwrite.

## Rebuild / update assets

Requires `yt-dlp` (and `ffmpeg` for formats needing transcoding).

```bash
node scripts/build-tilawat-assets.mjs
```

Options:

- `--limit=5` — process only the first N playlist videos
- `--concurrency=3` — parallel downloads

The script skips existing audio files and only includes videos whose audio file
is present when generating `manifest.json`, so it is safe to rerun.

To use a different playlist:

```bash
TILAWAT_PLAYLIST_URL="https://www.youtube.com/playlist?list=..." node scripts/build-tilawat-assets.mjs
```
