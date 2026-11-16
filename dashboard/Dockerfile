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
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 3000
