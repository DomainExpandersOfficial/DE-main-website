FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json* ./
COPY prisma ./prisma
RUN npm install

COPY tsconfig.json ./
COPY src ./src
RUN npx prisma generate && npm run build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

RUN addgroup -S appgroup && adduser -S appuser -G appgroup

COPY package.json package-lock.json* ./
COPY prisma ./prisma
RUN npm install --omit=dev && npx prisma generate && npm cache clean --force

COPY --from=build /app/dist ./dist

USER appuser
EXPOSE 3001

# Same image runs either process:
#   API:    node dist/app.js
#   Worker: node dist/worker.js
CMD ["node", "dist/app.js"]
