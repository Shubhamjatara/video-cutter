# Cutroom

Cutroom is a local video downloader and clip editor. Import a single YouTube video you own or have permission to download. The browser previews the full video and exported clips. FFmpeg runs on the server and produces H.264 MP4 with AAC audio when the source has an audio track.

## Run with Docker

Install Docker with the Compose v2 plugin. On Windows or macOS, start Docker Desktop and use Linux containers. The first build needs internet access to install the base image, FFmpeg and yt-dlp.

From the folder containing `compose.yaml`, run

```sh
docker compose up --build -d
```

On a VPS, open `http://YOUR_VPS_IP:8888` using its public IPv4 address. Compose publishes TCP port 8888 on all IPv4 interfaces. For private use, set the provider firewall to allow inbound TCP 8888 from your own public IP. Anyone who can reach the app can view saved clips and submit jobs. On the same machine you can open [http://localhost:8888](http://localhost:8888). To check startup or stop the service, run

```sh
docker compose ps
docker compose logs --tail=80 cutroom
docker compose down
```

The named `videos` volume preserves each item's four-hour expiration deadline across stops and rebuilds. To change the host port, add `WEB_PORT=8090` to a `.env` file beside `compose.yaml`, run `docker compose up -d` again, and open port 8090. For local-only access or an SSH tunnel, set `BIND_ADDRESS=127.0.0.1` in that file. The app is designed for one user and one running instance per volume.

## Use the editor

**HTTPS through Caddy.** When accessing Cutroom through a reverse proxy, add `PUBLIC_ORIGIN=https://your-cutroom-hostname` to the `.env` file beside `compose.yaml`. Use the Cutroom address from your browser, including any nonstandard public port. If Caddy runs directly on the VPS and proxies to `127.0.0.1:8888`, you can also set `BIND_ADDRESS=127.0.0.1`. Rebuild with `docker compose up -d --build` after updating the source and configuration. The server checks browser submissions against the configured public origin.

1. Paste a YouTube video URL and choose **Download quality**. The default is up to 1080p. Choose **Best available** for the highest source resolution, or select a cap from 144p to 2160p. The cap applies to both clips and entire videos. Play or scrub the embedded YouTube player, click **Mark start** at the first cut point and **Mark end** at the last, then confirm permission and click **Get clip**. Both timestamps are editable and use `HH:MM:SS:mmm`. For example, `00:01:20:250` means 1 minute, 20 seconds and 250 milliseconds. Preview playback streams directly from YouTube. The server requests the selected section when you submit. Select **Import entire video** for a full download.
2. When the clip appears, preview it or click **Download MP4**. The preview begins at 00:00 of the imported section. You can close the tab after the server accepts a job and reopen it to see the result.
3. Enter a **Start time** and **End time**, or pause the preview and click **Set to playhead** under either field. For example, `00:12.500` through `00:18.000` selects 5.5 seconds. Plain seconds and `HH:MM:SS.mmm` also work. End must be later than start and within the source duration.
4. Click **Export clip** to trim the selected item further. To get another section of the original, mark new start and end times in the YouTube player and click **Get clip** again. If the video owner disables embedding or your browser blocks YouTube, you can enter the times manually.

FFmpeg re-encodes each cut so it can start between source keyframes. Playback duration can differ slightly from the requested interval due to frame boundaries and audio padding. The downloaded full video and all clips are MP4 conversions.

## Request a section with yt-dlp

For example, this command requests the ten seconds from 1:20 through 1:30. Replace `YOUTUBE_URL` with your authorized video's URL. Run it on a system with yt-dlp, FFmpeg and Node installed.

```sh
yt-dlp --no-playlist --js-runtimes node --download-sections "*00:01:20-00:01:30" --force-keyframes-at-cuts -t mp4 -o "clip.%(ext)s" "YOUTUBE_URL"
```

The app passes the selected interval to yt-dlp before media transfer and converts the returned section into a browser-ready MP4. Section mode never retries as a full-video import. Network usage depends on the stream's seek support and segment boundaries.

## Processing and storage

- The Node.js server serves the UI and starts up to two media jobs at a time. When both slots are occupied, the UI asks you to retry.
- yt-dlp downloads a single on-demand YouTube video, selecting the best available resolution within the chosen cap. The image includes Node as its JavaScript runtime and installs yt-dlp's default dependencies, including the YouTube challenge scripts.
- The 512 MiB input limit applies to the downloaded section in clip mode or the downloaded source in full-video mode. Leave extra space for temporary streams, the normalized MP4 and exported clips. Each video or clip expires four hours after its MP4 is ready. Its countdown appears below the preview. The server removes the media and metadata at expiry. If a trim is using the source, new requests are blocked at expiry and cleanup follows the trim. When the app was stopped at expiry, cleanup happens on startup. Files from earlier versions use their saved metadata file time, so files already four hours old are removed on upgrade. Copies downloaded to your device stay there.
- Jobs write temporary files beneath `/data/work`. The server publishes each finished MP4 and its metadata together under `/data/media/<id>/`. If the server stops mid-job, restart it and resubmit that job. Completed assets remain available until their deadlines.
- The preview uses HTTP byte ranges for seeking. Downloads use a separate attachment response for the same MP4.
- Source files are `server.mjs` (HTTP, storage and job lifecycle), `media.mjs` (validation, yt-dlp and FFmpeg) and `public/` (HTML, CSS and browser JavaScript).

## Verify a clip

Paste an authorized YouTube video over ten seconds long. Select **Up to 720p**, mark a five-second section, and click **Get clip**. Download the resulting MP4 and check its duration and dimensions in a media player. A lower-resolution source produces a lower-resolution clip.

## Troubleshooting

**YouTube import fails.** Check the URL and confirm the video is available from the server's network. Private videos, active live streams and videos requiring account credentials are outside the supported workflow. To refresh yt-dlp after an upstream change, rebuild and restart.

```sh
docker compose build --pull --no-cache
docker compose up -d
```

**Export fails.** Open the failed item in the media bin for its message. Check free disk space and run `docker compose logs --tail=80 cutroom` for FFmpeg diagnostics.

**Run the server directly for development.** With Node.js 24, FFmpeg with libx264/AAC, and a current yt-dlp installation with its default extras on PATH, run `node server.mjs` and open the same URL. Override `FFMPEG_BIN` or `YTDLP_BIN` for nonstandard executable locations. Native runs bind to 127.0.0.1 and store media in `./data` by default. Use `DATA_DIR` to select a dedicated application data directory and `PORT` to select a port.

