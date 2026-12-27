# Build from stdin on the worker. No project files or host credentials are copied.
FROM node:24-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-liberation \
    && apt-get clean
ENV CHROME_BIN=/usr/bin/chromium
USER node
