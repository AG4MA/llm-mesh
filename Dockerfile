FROM node:24-alpine

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY scripts ./scripts
RUN mkdir -p /app/data && chown -R node:node /app

USER node
ENV LLM_MESH_HOST=0.0.0.0
ENV LLM_MESH_PORT=8787
ENV LLM_MESH_DATABASE=/app/data/mesh.db
EXPOSE 8787

CMD ["node", "src/server.js"]
