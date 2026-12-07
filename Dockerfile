# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

FROM base AS dependencies
COPY package.json package-lock.json prisma.config.ts ./
# `npm ci` runs `prisma generate` (postinstall), which needs the schema.
COPY prisma ./prisma
RUN npm ci

FROM dependencies AS build
COPY . .
# lib/auth.ts and lib/prisma.ts validate their configuration on import. These
# placeholders exist only for this build step (no layer ENV) and are not secrets;
# real values are provided at runtime via compose. No database is contacted.
RUN BETTER_AUTH_SECRET=build-only-placeholder-not-a-real-secret-000 \
    BETTER_AUTH_URL=http://localhost:3000 \
    DATABASE_URL=postgresql://build:build@localhost:5432/build \
    npm run build

# Dedicated image for schema deployment; never run dev migrations on the server.
FROM dependencies AS migrate
# prisma/seed.ts shares its insert logic with the app.
COPY lib/standard-chart-of-accounts.ts ./lib/
USER node
# The seed only fills an empty template table, so it is safe on every deploy.
CMD ["sh", "-c", "./node_modules/.bin/prisma migrate deploy && ./node_modules/.bin/prisma db seed"]

FROM base AS runner
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
USER node
EXPOSE 3000
CMD ["node", "server.js"]
