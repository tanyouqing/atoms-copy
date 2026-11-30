# 生成应用的构建沙箱镜像（docs/19、docs/20）。同一个镜像有三种用法：
#   1. docker-gate 服务：node docker-gate.mjs，唯一挂载 Docker socket 的进程，按策略放行少数几个 API；
#   2. runner 服务：node runner.mjs，非 root，经 gate 创建 / 回收一次性构建容器；
#   3. 一次性构建容器：node build.mjs，由 runner 以无网络、只读、非 root、限内存 / CPU / 进程数的方式启动。
# 基础镜像与应用相同（服务器上已有缓存，不需要额外拉取）。
FROM node:22-bookworm-slim
ARG NPM_REGISTRY=""
WORKDIR /opt/sandbox
COPY package.json package-lock.json ./
RUN if [ -n "$NPM_REGISTRY" ]; then npm config set registry "$NPM_REGISTRY"; fi \
  && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY build.mjs runner.mjs docker.mjs docker-gate.mjs spec.mjs ./
# 构建容器与 runner 以 node 用户（uid 1000）运行；只有 docker-gate 在 compose 里指定 root 以访问 Docker socket
USER node
CMD ["node", "/opt/sandbox/build.mjs"]
