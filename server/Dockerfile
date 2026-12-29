FROM node:20-alpine
WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY src ./src

ENV NODE_ENV=production
EXPOSE 5000

# Run as the unprivileged "node" user that ships with the image
USER node
CMD ["node", "src/index.js"]
