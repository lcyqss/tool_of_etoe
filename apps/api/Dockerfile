FROM node:24-alpine

RUN corepack enable
WORKDIR /repo

# 只装 api 的运行依赖；TypeScript 由 Node 24 直接运行，不需要编译
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --frozen-lockfile --prod --filter api

COPY apps/api apps/api

WORKDIR /repo/apps/api
ENV NODE_ENV=production
EXPOSE 3000

CMD ["node", "--disable-warning=ExperimentalWarning", "src/index.ts"]
