# NovaGift local development image (shared by the web and api services).
# Dependencies are baked into the image; source folders are bind-mounted
# read-only by docker-compose.yml so edits hot-reload without a rebuild.
FROM node:20-bookworm-slim

# Prisma's query engine needs OpenSSL.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund

COPY . .
RUN npx prisma generate --schema prisma/schema.prisma

ENV NODE_ENV=development
