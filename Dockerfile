# 灵悟 · lingwu-api 部署镜像
#
# 用途：把 API 服务容器化，便于部署到 Zeabur / 腾讯云 CloudBase 云托管等
#       「连 Git 仓库 → 自动构建 → 上线」的平台（流程对标 Render）。
#       与 Render 的关键差异：构建时要做的事（装 Python/akshare/poppler、编译后端）
#       全部固化进镜像，运行时不依赖任何外部 build 脚本。
#
# 构建（在仓库根目录执行）：
#   docker build -t lingwu-api -f Dockerfile .
#
# 平台侧配置建议：
#   - 构建上下文 Context：仓库根目录
#   - Dockerfile 路径：/Dockerfile
#   - 端口 Port：8787（平台注入 $PORT 时代码会优先读 $PORT）
#   - 健康检查路径：/api/health
#   - 需要挂持久卷到 DATA_DIR（默认 /var/data/lingwu）

FROM node:22-bookworm-slim

# 一次性装齐运行时依赖：
#   python3 + venv/pip     —— AKShare 实时行情（A 股）
#   poppler-utils          —— pdftotext，解析用户上传的财报 PDF
#   build-essential/python3-dev —— 少数 Python 包没有预编译 wheel 时回退源码编译
#   curl / ca-certificates —— 健康检查、容器内调试、HTTPS 证书
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        python3 python3-venv python3-pip \
        poppler-utils \
        build-essential python3-dev \
        curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# 安装与 package.json 中 packageManager 一致的 pnpm 版本
RUN npm install -g pnpm@11.19.0

# AKShare 虚拟环境：固定版本，避免上游变动导致 A 股链路失效
# （对应 Render 上 scripts/render-build-api.sh 做的事）
ENV AKSHARE_VENV=/opt/lingwu/py
RUN python3 -m venv "$AKSHARE_VENV" \
    && "$AKSHARE_VENV/bin/python" -m pip install --no-cache-dir --upgrade pip \
    && "$AKSHARE_VENV/bin/python" -m pip install --no-cache-dir akshare==1.18.91

WORKDIR /app

# 先只拷依赖清单单独安装：源码变动时这一层可复用缓存
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY patches ./patches
COPY apps/mobile/package.json ./apps/mobile/
COPY apps/worker/package.json ./apps/worker/
RUN pnpm install --frozen-lockfile

# 再拷全部源码并编译后端（tsc -p tsconfig.build.json → dist/）
# 注意：运行时需要仓库资源，必须一起拷进来：
#   skills/                —— 内置技能目录（服务端读取其中的 SKILL.md）
#   apps/computer/files.py —— 云端「电脑」沙箱辅助脚本
COPY . .
RUN pnpm build:server

# 运行时默认值（部署平台的环境变量会覆盖同名项）
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    DATA_DIR=/var/data/lingwu \
    AKSHARE_PYTHON=/opt/lingwu/py/bin/python \
    LANG=C.UTF-8

# 服务端口（默认 8787；平台注入 $PORT 时以 $PORT 为准）
EXPOSE 8787

# 启动后端。若要「API + 独立 worker」拆分部署，worker 容器改用：pnpm start:worker
CMD ["node", "dist/apps/server/src/index.js"]
