FROM node:26-slim
WORKDIR /app
ENV NODE_ENV=production
# OpenSSL is required by Prisma; fonts for PDFKit are bundled with the package.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --include=optional && npm cache clean --force
COPY prisma ./prisma
COPY prisma.config.mjs ./
RUN DATABASE_URL=postgresql://build:build@localhost:5432/build npx prisma generate
COPY src ./src
COPY public ./public
COPY scripts ./scripts
RUN mkdir -p /app/storage && chown -R node:node /app/storage
USER node
EXPOSE 4000
CMD ["node", "src/server.js"]
