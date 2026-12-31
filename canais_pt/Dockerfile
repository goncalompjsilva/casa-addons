FROM node:22-alpine
RUN mkdir /app && cd /app && npm init -y >/dev/null && npm install --omit=dev --no-audit --no-fund sharp@0.34.5
COPY server.js canais.json ordem.json /app/
CMD ["node", "/app/server.js"]
