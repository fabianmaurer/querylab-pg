FROM node:24-alpine
RUN apk add --no-cache python3 py3-psycopg2 postgresql17-client postgresql17-contrib nano && npm install --prefix /opt/clients pg@8.23.1 --no-audit --no-fund --ignore-scripts && which psql pgbench
ENV NODE_PATH=/opt/clients/node_modules
WORKDIR /work
RUN chown node:node /work
USER node
