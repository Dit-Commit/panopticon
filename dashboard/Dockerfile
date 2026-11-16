# Build stage: compile the React app. Debian (glibc) image, so npm ci picks the same native
# binaries (rolldown, tailwind, lightningcss) as a Linux laptop.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# Run stage: nginx serves the app and forwards /api/ to the Go server (prefix kept).
FROM nginx:1.27-alpine
# The image's entrypoint renders templates/*.template into conf.d/ at start. It fills
# NGINX_LOCAL_RESOLVERS from the container's /etc/resolv.conf: 127.0.0.11 under Docker, the
# network gateway under podman. The filter keeps nginx's own $variables untouched.
ENV NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1 NGINX_ENVSUBST_FILTER=NGINX_
COPY nginx.conf /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 3000
