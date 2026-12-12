# Build context: the repository root (npm workspaces share ONE root package-lock.json).
#   docker build -f frontend/Dockerfile .
# --- Build stage ---
FROM node:26-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci -w frontend

COPY frontend frontend
# VITE_API_URL is baked into the static bundle at build time -- point it at the
# backend's public URL (e.g. https://api.example.com/api/v1), not a container-internal one.
ARG VITE_API_URL=/api/v1
ENV VITE_API_URL=$VITE_API_URL
RUN npm run build -w frontend

# --- Runtime stage ---
FROM nginx:1.27-alpine AS runtime
COPY --from=build /app/frontend/dist /usr/share/nginx/html
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
