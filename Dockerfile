# Sky has no runtime dependencies, so the image is just Node + the source.
FROM node:22-alpine

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    SKY_WORKSPACE=/data/workspace

WORKDIR /app
COPY package.json ./
COPY server ./server
COPY public ./public

RUN mkdir -p /data/workspace && chown -R node:node /data /app
USER node

VOLUME /data
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:${PORT}/api/health || exit 1

# Refuses to start on 0.0.0.0 unless SKY_ACCESS_TOKEN is set (see server/exposure.js).
CMD ["node", "server/index.js"]
