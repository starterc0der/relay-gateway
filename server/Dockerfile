FROM node:26-alpine
WORKDIR /app/server
COPY server/package*.json ./
RUN npm ci --omit=dev
COPY server/src ./src
COPY web/dist /app/web/dist
EXPOSE 4000
