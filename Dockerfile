FROM node:20-alpine

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY cloud.js ./
COPY server.js ./
COPY daemon/lib ./daemon/lib
COPY public ./public

# Les réglages, classements, sons et logos personnalisés vivent dans /app/data
RUN mkdir -p /app/data
VOLUME ["/app/data"]

EXPOSE 3000

CMD ["node", "server.js"]
