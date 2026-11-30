FROM node:24-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates ffmpeg python3-venv \
    && python3 -m venv /opt/ytdlp \
    && /opt/ytdlp/bin/pip install --no-cache-dir "yt-dlp[default]" \
    && rm -rf /var/lib/apt/lists/*
ENV PATH="/opt/ytdlp/bin:${PATH}" DATA_DIR=/data PORT=8888 HOST=0.0.0.0
WORKDIR /app
COPY server.mjs media.mjs auth.mjs batch_zip.py ./
COPY public ./public
RUN mkdir -p /data && chown node:node /data \
    && yt-dlp --version && ffmpeg -version > /dev/null
USER node
EXPOSE 8888
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
    CMD node -e "fetch('http://127.0.0.1:8888/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node","server.mjs"]
