# Production Dockerfile for VectraForge Node.js API Gateway
FROM node:22.14-alpine

LABEL org.opencontainers.image.source="https://github.com/rencelibrando/VectraForge" \
      org.opencontainers.image.description="VectraForge Node.js API Gateway"

RUN apk add --no-cache postgresql17-client

WORKDIR /app

COPY --chown=node:node package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --chown=node:node . .

ENV NODE_ENV=production
ENV PORT=4000

USER node
EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:4000/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "index.js"]
