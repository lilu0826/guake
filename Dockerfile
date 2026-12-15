# 使用官方的 Node.js 镜像作为基础镜像
FROM node:22.12.0-alpine3.20

# 截图使用系统 Chromium，并安装中文字体。
RUN apk add --no-cache ca-certificates chromium font-noto-cjk tini && update-ca-certificates
ENV PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium-browser \
    PUPPETEER_NO_SANDBOX=true

# 设置时区
RUN apk add --no-cache tzdata \
    && cp /usr/share/zoneinfo/Asia/Shanghai /etc/localtime \
    && echo "Asia/Shanghai" > /etc/timezone \
    && apk del tzdata

# 创建工作目录
WORKDIR /app

# 拷贝依赖文件并安装
COPY package*.json ./
RUN npm install

# 拷贝源代码
COPY . .

# 进入web目录
WORKDIR /app/web

# 安装依赖
RUN npm install

# 构建web
RUN npm run build

# 暴露端口（如果你使用 8081 端口）
EXPOSE 8081

WORKDIR /app

# 启动应用
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "index.js"]
