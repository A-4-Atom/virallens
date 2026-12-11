FROM node:22-slim AS builder
WORKDIR /app

ARG NEXT_PUBLIC_API_URL=http://localhost:4000
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}

COPY package.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY tsconfig.base.json ./

RUN npm install --workspace=apps/web --include-workspace-root

COPY apps/web ./apps/web
RUN npm --workspace=apps/web run build

FROM node:22-slim AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY package.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
RUN npm install --workspace=apps/web --omit=dev --include-workspace-root

COPY --from=builder /app/apps/web/.next ./apps/web/.next
COPY --from=builder /app/apps/web/next.config.ts ./apps/web/next.config.ts

EXPOSE 3000
CMD ["npm", "--workspace=apps/web", "run", "start"]
