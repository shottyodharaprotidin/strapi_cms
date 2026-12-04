FROM node:20-bullseye-slim

WORKDIR /app

# Build and run as the image's built-in non-root `node` user (uid 1000), so a
# compromise of Strapi does not give root inside the container. /app and every
# copied file belong to `node`, because Strapi writes to /app at runtime
# (public/uploads, .strapi-updater.json, .tmp).
RUN chown node:node /app
USER node

COPY --chown=node:node package.json package-lock.json ./
# Copy scripts before npm ci so postinstall (patch-bangla-locale.js) can run
COPY --chown=node:node scripts/ ./scripts/
RUN npm ci

# Copy full project
COPY --chown=node:node . .

ENV NODE_ENV=production
RUN npm run build && npm prune --omit=dev && npm cache clean --force

EXPOSE 1337

CMD ["npm", "start"]
