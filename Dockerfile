FROM node:24-bookworm-slim

# TikTok Live Cloud : Node 24 LTS (node:sqlite intégré) + FFmpeg/ffprobe système.
ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/app/data

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates tini \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY server.js ./
COPY lib ./lib
COPY public ./public
COPY views ./views

# Réglages, SQLite, vidéos, sons et secrets vivent dans /app/data (volume).
RUN mkdir -p /app/data && chown -R node:node /app

USER node
VOLUME ["/app/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/cloud/health').then(r=>r.json()).then(j=>process.exit(j&&j.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["tini", "--"]
CMD ["node", "server.js"]
