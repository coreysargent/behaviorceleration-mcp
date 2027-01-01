# behaviorceleration-mcp — stdio MCP server.
#
# Build:  docker build -t behaviorceleration-mcp .
# Run:    docker run -i --rm behaviorceleration-mcp
#
# The server speaks MCP over stdin/stdout and stores no credentials.

FROM oven/bun:1 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
RUN bun run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json README.md LICENSE ./
COPY --from=build /app/dist ./dist
USER node
ENTRYPOINT ["node", "dist/index.js"]
