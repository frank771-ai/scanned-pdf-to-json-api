FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY src ./src
COPY web ./web
COPY examples/mixed.pdf ./examples/mixed.pdf

USER node
EXPOSE 8080
CMD ["node", "src/server.js"]
