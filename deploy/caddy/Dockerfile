# Production Caddy reverse proxy image with VectraForge Caddyfile baked in
FROM caddy:2.9-alpine

LABEL org.opencontainers.image.source="https://github.com/rencelibrando/VectraForge" \
      org.opencontainers.image.description="VectraForge Caddy Reverse Proxy"

COPY deploy/Caddyfile /etc/caddy/Caddyfile
