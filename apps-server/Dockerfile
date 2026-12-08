FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY gui/package.json gui/package.json
COPY apps/package.json apps/package.json
COPY apps-host/package.json apps-host/package.json
COPY apps-react/package.json apps-react/package.json
COPY apps-server/package.json apps-server/package.json
COPY apps-cli/package.json apps-cli/package.json
COPY apps-examples/package.json apps-examples/package.json
RUN npm ci --workspace @jubbio/apps-server --include-workspace-root=false --omit=dev --ignore-scripts --no-audit --no-fund
COPY apps-server/src apps-server/src
COPY apps-server/examples apps-server/examples
USER node
EXPOSE 5020
CMD ["node", "apps-server/examples/serve.cjs"]
