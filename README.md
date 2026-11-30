# Cutroom

Cutroom is a video downloader and clip editor. Choose a video from your computer or import a YouTube video you own or have permission to download. The browser previews the full video and exported clips. FFmpeg runs on the server and produces H.264 MP4 with AAC audio when the source has an audio track.

## Run with Docker

Install Docker with the Compose v2 plugin. On Windows or macOS, start Docker Desktop and use Linux containers. The first build needs internet access to install the base image, FFmpeg and yt-dlp.

## Configure Google sign-in

In Google Cloud's Google Auth Platform, configure Branding and Audience, add your email as a test user if the app is in testing, and create a Web application client under Clients. Register the exact authorized redirect URI, such as `https://clips.example.com/auth/google/callback`. For local development register `http://localhost:8888/auth/google/callback` and use `http://localhost:8888` as the public origin. Public deployments require HTTPS. [Google setup guide](https://developers.google.com/identity/openid-connect/openid-connect)

On the VPS, edit `.env` beside `compose.yaml`. Replace the examples with your actual hostname and credentials. Keep an existing port or proxy setting if it matches your deployment.

```dotenv
PUBLIC_ORIGIN=https://clips.example.com
GOOGLE_CLIENT_ID=your-web-client-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your-web-client-secret
BIND_ADDRESS=127.0.0.1
```

With a reverse proxy on the VPS, forward your HTTPS hostname to `127.0.0.1:8888`. Start the service from the project directory.

```sh
chmod 600 .env
docker compose up -d --build
docker compose ps
```

Open your configured address and choose **Continue with Google**. The first sign-in opens your workspace. Only that Google account can list, preview, download or further trim its clips. Pre-upgrade clips have no recorded owner and expire on their existing schedule. Sessions last 24 hours and restarting Cutroom requires signing in again. One running instance owns the named `videos` volume. To change the host port, set `WEB_PORT` and update your proxy or local callback accordingly.

## YouTube asks for sign-in verification on the VPS

Google sign-in identifies a Cutroom user. YouTube separately evaluates the media request coming from the VPS. To use your own authorized YouTube session for your jobs:

1. Sign in to Cutroom. Open **Account** and copy **Account ID**. Add `YOUTUBE_OWNER_SUB=your-numeric-account-id` to the VPS `.env`. Only this exact Google account can submit jobs using the mounted session. Other accounts can use public videos when YouTube accepts the anonymous request.
2. In your browser, sign in to YouTube, complete any verification it presents and confirm you can play the video. Follow [yt-dlp’s YouTube cookie export guide](https://github.com/yt-dlp/yt-dlp/wiki/Extractors#exporting-youtube-cookies) to export only youtube.com cookies in Netscape format. The file grants access to your session. Keep it out of Git, chat and the web root. yt-dlp documents account suspension risk when using an account for downloads.
3. From the VPS project directory, run `install -d -m 700 secrets`. Transfer the file over SSH/SFTP to `secrets/youtube-cookies.txt`. From your computer, for example, use `scp youtube-cookies.txt root@YOUR_VPS:/home/video-cutter/secrets/youtube-cookies.txt`. On the VPS give the container user read access and start with the optional secret mounted:

```sh
cd /home/video-cutter
chown 1000:1000 secrets/youtube-cookies.txt
chmod 400 secrets/youtube-cookies.txt
docker compose -f compose.yaml -f compose.youtube.yaml up -d --build
docker compose exec cutroom sh -c 'test -r /run/secrets/youtube_cookies && echo "Session file readable"'
```

4. Sign back in to Cutroom with the designated account and request a short clip. Try an authorized five-second interval first. If YouTube still requests verification, reopen the video on YouTube and refresh the export. After replacing the file, use `docker compose -f compose.yaml -f compose.youtube.yaml up -d --force-recreate` to remount it. A valid session can still receive HTTP 403. If YouTube continues to reject the VPS, use your original video or download your own upload from YouTube Studio. Cutroom cannot complete a human check on the server.

Keep both Compose filenames in future deploy commands while this feature is enabled. To disconnect the YouTube session, recreate with only the base Compose file and revoke that browser session in Google account settings. Signed-in downloads use a private working copy per job, removed after the download. Cutroom stores no Google OAuth access tokens on disk.

## Use the editor

**HTTPS through Caddy.** When accessing Cutroom through a reverse proxy, add `PUBLIC_ORIGIN=https://your-cutroom-hostname` to the `.env` file beside `compose.yaml`. Use the Cutroom address from your browser, including any nonstandard public port. If Caddy runs directly on the VPS and proxies to `127.0.0.1:8888`, you can also set `BIND_ADDRESS=127.0.0.1`. Rebuild with `docker compose up -d --build` after updating the source and configuration. The server checks browser submissions against the configured public origin.

1. Paste a YouTube video URL and choose **Download quality**. The default is up to 1080p. Choose **Best available** for the highest source resolution, or select a cap from 144p to 2160p. The cap applies to both clips and entire videos. Play or scrub the embedded YouTube player, click **Mark start** at the first cut point and **Mark end** at the last, then confirm permission and click **Get clip**. Both timestamps are editable and use `HH:MM:SS:mmm`. For example, `00:01:20:250` means 1 minute, 20 seconds and 250 milliseconds. Preview playback streams directly from YouTube. The server requests the selected section when you submit. Choose **Entire video** under **What to import** for a full download.
2. When the clip appears, preview it or click **Download MP4**. The preview begins at 00:00 of the imported section. You can close the tab after the server accepts a job and reopen it to see the result.
3. Enter a **Start time** and **End time**, or pause the preview and click **Set to playhead** under either field. For example, `00:12.500` through `00:18.000` selects 5.5 seconds. Plain seconds and `HH:MM:SS.mmm` also work. End must be later than start and within the source duration.
4. Click **Export clip** to trim the selected item further. To get another section of the original, mark new start and end times in the YouTube player and click **Get clip** again. If the video owner disables embedding or your browser blocks YouTube, you can enter the times manually.

FFmpeg re-encodes each cut so it can start between source keyframes. Playback duration can differ slightly from the requested interval due to frame boundaries and audio padding. The downloaded full video and all clips are MP4 conversions.

### Process multiple clips

The **Media bin** groups each import or trim run under its creation date and time in your browser's local time zone. Check individual finished videos, or click **Select all** under a run header to select its currently finished videos. Click **Download selected ZIP** to download exactly the checked items, in their displayed order. This also works while other clips in a YouTube or uploaded-video batch are processing.

Click **Cancel** beside a processing or queued clip in the media bin to stop that clip. The rest of its batch continues. When the batch finishes, select any member and click **Download batch ZIP**. Each multi-clip submission has its own archive, containing its completed, unexpired MP4s in the order entered. Canceled and failed clips are omitted. A single-clip submission offers only its MP4. The ZIP streams on demand using Python 3 (included in Docker). Native installs can set `ZIP_PYTHON` to their Python executable.

For a file on your PC, choose **From computer**, select a video up to 512 MiB, and click **Upload to editor**. Keep the tab open until the upload finishes. Cutroom then prepares a playable MP4 in your private media bin. In the clip editor, set start and end times or mark them during playback, then click **Export clip**. To cut several parts from the same upload, choose **Multiple clips** in the editor, paste your ranges and click **Proceed with clips**. You can select the uploaded source again for more cuts. Uploads and clips expire four hours after each MP4 is ready. Your original file stays on your computer.

Paste the source YouTube URL, choose a quality, and select **Multiple clips** under **What to import**. Enter one range per line:

```text
4:25 – 5:15
1:02:10 - 1:03:00
1 hr 10 min 2.250 sec to 1 hr 11 min
```

Two clock fields mean minutes and seconds. Three mean hours, minutes and seconds. Fractional seconds and the editor’s `HH:MM:SS:mmm` format also work. Confirm permission and click **Proceed with clips**. Cutroom validates all lines before starting and identifies the line if you need to fix one.

The server processes the ranges in the order pasted, one at a time, even after you close the tab. Each range gets its own entry in the media bin and each successful clip has its own MP4 and four-hour expiration. If a range fails, its error stays in the bin and the next starts. A server restart interrupts unfinished jobs.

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

Run `node --test test/access.test.mjs` with Node 24 to check sign-in, cross-account access controls and owner-only download credentials using simulated external services.

Paste an authorized YouTube video over ten seconds long. Select **Up to 720p**, mark a five-second section, and click **Get clip**. Download the resulting MP4 and check its duration and dimensions in a media player. A lower-resolution source produces a lower-resolution clip.

## Troubleshooting

**YouTube import fails.** Check the URL and confirm the video is available from the server's network. For sign-in verification, use the owner session setup above. Active live streams are unsupported. To refresh yt-dlp after an upstream change, rebuild and restart.

```sh
docker compose build --pull --no-cache
docker compose up -d
```

**Export fails.** Open the failed item in the media bin for its message. Check free disk space and run `docker compose logs --tail=80 cutroom` for FFmpeg diagnostics.

**Run the server directly for development.** With Node.js 24, FFmpeg with libx264/AAC, and a current yt-dlp installation with its default extras on PATH, set PUBLIC_ORIGIN to the registered localhost origin in .env and run `node --env-file=.env server.mjs`. Open that localhost address. Override `FFMPEG_BIN` or `YTDLP_BIN` for nonstandard executable locations. Native runs bind to 127.0.0.1 and store media in `./data` by default. Use `DATA_DIR` to select a dedicated application data directory and `PORT` to select a port.

