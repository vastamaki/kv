# syntax=docker/dockerfile:1
# The bundle is plain JavaScript, the same on every architecture, so it's built
# once on the runner's own and only copied into each image.
FROM --platform=$BUILDPLATFORM oven/bun:1.5-alpine@sha256:7e147893b5d516a55e86dddb9e2613c9ff255533f43d88ae870f5fc86e897645 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY tsconfig.json ./
COPY src src
# Not minified: that breaks some of the validation Elysia generates.
RUN bun run build

FROM oven/bun:1.5-alpine@sha256:7e147893b5d516a55e86dddb9e2613c9ff255533f43d88ae870f5fc86e897645
WORKDIR /app
ENV NODE_ENV=production MIGRATIONS_DIR=/app/drizzle
COPY drizzle drizzle
COPY --from=build /app/dist dist
USER bun
EXPOSE 3000
CMD ["bun", "dist/index.js"]
