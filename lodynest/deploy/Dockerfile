# Single-container image for LodyNest Server (zero external DB / S3 required).
# Includes the HTTPS gateway, private PKI, SQLite Durable Streams, Blob Edge,
# Tailscale bridge, and (when pre-built before docker build) the bundled Web SPA (`web-dist/`)
# and upstream CLI (`packages/cli/vendor-cli/`).
#
# Build from `lodynest/` directory:
#   docker build -f deploy/Dockerfile -t lodynest:latest .
FROM node:26-slim

WORKDIR /opt/lodynest

# Copy runtime packages, deploy templates, and optional pre-built `web-dist/`, `web-mesh-dist/` + `vendor-cli/`
# (controlled by `lodynest/.dockerignore` so dev/test/desktop files stay excluded).
COPY . /opt/lodynest

RUN chmod +x /opt/lodynest/packages/cli/bin/lodynest.mjs

ENV LODYNEST_SERVER_DIR=/var/lib/lodynest \
    NODE_ENV=production
VOLUME ["/var/lib/lodynest"]

# Single-origin HTTPS gateway (8443), Mesh single-port HTTPS/WSS (8787), + optional private DERP (3443/tcp, 3478/udp)
EXPOSE 8443/tcp 8787/tcp 3443/tcp 3478/udp

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "const https = require('node:https'); const port = process.env.LODYNEST_PORT || 8443; const req = https.get({ host: '127.0.0.1', port, path: '/health', rejectUnauthorized: false }, (res) => process.exit(res.statusCode === 200 ? 0 : 1)); req.on('error', () => process.exit(1));"

ENTRYPOINT ["node", "/opt/lodynest/packages/cli/bin/lodynest.mjs"]
CMD ["server", "start", "--data-dir", "/var/lib/lodynest"]
