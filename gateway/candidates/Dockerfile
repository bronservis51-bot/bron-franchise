FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN node -e "const pkg=require('./package-lock.json').packages['node_modules/swagger-ui-dist']; require('fs').writeFileSync('package.json',JSON.stringify({private:true,dependencies:{'swagger-ui-dist':pkg.version}}));require('fs').writeFileSync('integrity',pkg.integrity)" \
    && npm install --ignore-scripts --no-audit --no-fund \
    && node -e "if(require('./package-lock.json').packages['node_modules/swagger-ui-dist'].integrity!==require('fs').readFileSync('integrity','utf8'))process.exit(1)"

FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
WORKDIR /app
COPY --from=deps /app/node_modules/swagger-ui-dist/ /app/node_modules/swagger-ui-dist/
COPY scripts/landing-api.mjs ./scripts/
COPY docs/landing-api/client.mjs docs/landing-api/synthetic.mjs docs/landing-api/openapi.json ./docs/landing-api/
COPY gateway/candidates/*.mjs gateway/candidates/docs.js gateway/candidates/index.html ./gateway/candidates/
USER node
HEALTHCHECK --interval=30s --timeout=4s --start-period=4s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:4188/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","--max-old-space-size=96","gateway/candidates/server.mjs"]
