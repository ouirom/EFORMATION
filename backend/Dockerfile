# Build context: the repository root (npm workspaces share ONE root package-lock.json).
#   docker build -f backend/Dockerfile .
# --- Build stage ---
FROM node:26-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci -w backend

COPY backend backend
RUN npm run build -w backend

# --- Runtime stage ---
FROM node:26-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
# Command line tools for lesson cover previews: ffmpeg (video frame), pdftoppm (PDF page 1).
RUN apk add --no-cache ffmpeg poppler-utils

COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci --omit=dev -w backend

COPY --from=build /app/backend/dist backend/dist

WORKDIR /app/backend
RUN mkdir -p /app/backend/uploads
VOLUME ["/app/backend/uploads"]

EXPOSE 3001
CMD ["node", "dist/index.js"]
