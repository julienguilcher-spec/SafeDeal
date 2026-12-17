FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
ENV NODE_ENV=production
ENV PORT=8787
ENV JARVIS_DATA_DIR=/data
VOLUME ["/data"]
EXPOSE 8787
CMD ["node", "server/server.js"]
