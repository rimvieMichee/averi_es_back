# ========== Image de production de l'API Averi (multi-étapes, utilisateur non-root) ==========
FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npx prisma generate && npm run build

FROM node:24-alpine AS run
ENV NODE_ENV=production
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/prisma.config.ts ./
COPY --from=build /app/src/generated ./src/generated
USER node
EXPOSE 3000
# ========== Migrations appliquées avant le démarrage (prisma migrate deploy) ==========
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/main"]
