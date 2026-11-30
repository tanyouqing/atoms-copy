# 生成应用的构建沙箱镜像（docs/17）。同一个镜像有两种用法：
#   1. runner 服务：node runner.mjs，挂载 Docker socket，负责创建 / 回收一次性构建容器；
#   2. 一次性构建容器：node build.mjs，由 runner 以无网络、只读、非 root、限内存 / CPU / 进程数的方式启动。
# 基础镜像与应用相同（服务器上已有缓存，不需要额外拉取）。
FROM node:22-bookworm-slim
ARG NPM_REGISTRY=""
WORKDIR /opt/sandbox
COPY package.json package-lock.json ./
RUN if [ -n "$NPM_REGISTRY" ]; then npm config set registry "$NPM_REGISTRY"; fi \
  && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY build.mjs runner.mjs ./
# 构建容器以 node 用户（uid 1000）运行；runner 服务在 compose 里单独指定 root 以访问 Docker socket
USER node
CMD ["node", "/opt/sandbox/build.mjs"]
