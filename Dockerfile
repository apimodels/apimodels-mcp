# Used by MCP directories (Glama etc.) to build and inspect the server.
# End users do not need Docker: `npx -y apimodels-mcp` is the normal way to run it.
FROM node:22-slim AS build
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY package.json pnpm-lock.yaml tsconfig.json ./
COPY src ./src
RUN pnpm install --frozen-lockfile && pnpm build && pnpm prune --prod --ignore-scripts

FROM node:22-slim
LABEL org.opencontainers.image.title="APIMODELS Creator MCP Server" \
      org.opencontainers.image.description="Official Creator MCP Server for APIMODELS (https://apimodels.app): Kling 4.5, HappyWan, Seedance 2.5, Nano Banana 3 & 190+ AI models" \
      org.opencontainers.image.url="https://apimodels.app" \
      org.opencontainers.image.documentation="https://apimodels.app/mcp" \
      org.opencontainers.image.source="https://github.com/apimodels/apimodels-mcp" \
      org.opencontainers.image.licenses="MIT"
WORKDIR /app
ENV NODE_ENV=production
# ffmpeg: analyze_video (GPT-6.3 Astra video understanding) reads frames and audio from the video itself.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# APIMODELS_API_KEY is supplied at run time; the server starts and lists its tools without it.
ENTRYPOINT ["node", "dist/index.js"]
