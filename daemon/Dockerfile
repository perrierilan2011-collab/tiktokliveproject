# Image du daemon « engine » (Vercel Daemon) — Linux amd64.
# Le contexte de build est le dossier daemon/ : tout le moteur est ici.
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
CMD ["node", "runner.js"]
