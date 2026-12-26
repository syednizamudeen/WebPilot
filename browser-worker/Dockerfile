# Isolated website-audit browser. The Playwright base image version MUST match the
# "playwright" version pinned in package.json (browsers are baked into the image).
FROM mcr.microsoft.com/playwright:v1.66.1-noble

ENV NODE_ENV=production \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    PORT=4100

# tini as PID 1 reaps Chrome's helper processes (otherwise they pile up as zombies).
RUN apt-get update && apt-get install -y --no-install-recommends tini && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
# No dependency needs an install script; --ignore-scripts makes sure none runs.
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY src ./src

# Run as the image's unprivileged user. Chrome's temp profiles live in /tmp.
USER pwuser
EXPOSE 4100
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4100/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "src/server.js"]
