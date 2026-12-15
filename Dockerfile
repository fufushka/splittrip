# Образ застосунку для стейджу й prod (architecture.md лаби 4, розд. 5.1; ADR-0025).
# Збірка: docker build --platform linux/amd64 --build-arg APP_VERSION=<повний SHA> -t splittrip .

# Стадія збірки: devDependencies потрібні лише для tsc.
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
# Workspace-пакет (ADR-0033): npm ci лінкує його з packages/ за package.json.
COPY packages/trip-store/package.json packages/trip-store/
# --ignore-scripts: інакше `prepare: husky` валить збірку (розд. 5.1).
RUN npm ci --ignore-scripts
COPY tsconfig*.json ./
COPY packages/trip-store/tsconfig.json packages/trip-store/
COPY packages/trip-store/src packages/trip-store/src
COPY src ./src
# Спершу пакет (dist/ з .d.ts), потім застосунок (C7).
RUN npm run build

# Runtime: лише dist/ (і пакетів), db/ і prod node_modules — без squawk-cli, supabase, Stryker.
FROM node:24-slim
LABEL org.opencontainers.image.source=https://github.com/fufushka/splittrip
# Render вимагає 0.0.0.0; PORT дає платформа (розд. 5.1, 6).
ENV HOST=0.0.0.0
WORKDIR /app
# package.json потрібен і під час виконання: "type": "module" для dist/*.js.
COPY package.json package-lock.json ./
# exports пакета потрібні й під час виконання: умова @splittrip/dist → його dist/ (ADR-0033).
COPY packages/trip-store/package.json packages/trip-store/
RUN npm ci --omit=dev --ignore-scripts
COPY --from=build /app/dist ./dist
COPY --from=build /app/packages/trip-store/dist ./packages/trip-store/dist
# Міграції шукаються в `db` відносно cwd (розд. 7.2), тож db/ — поруч із WORKDIR.
COPY db ./db
USER node
# Наприкінці, щоб новий SHA не скидав кеш шарів; без arg — `unknown` (розд. 5.1).
ARG APP_VERSION=unknown
ENV APP_VERSION=$APP_VERSION
# Без умови Node шукав би src/ пакета, якого в образі немає (ADR-0033; C16).
CMD ["node", "--conditions=@splittrip/dist", "dist/main.js"]
