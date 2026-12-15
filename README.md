# guake
挂课脚本

## 大模型密钥配置

本地使用 Node.js 20.12+（建议与 Docker 一样使用 Node.js 22），将根目录的 `.env.example` 复制为 `.env`，填写新密钥：

```dotenv
DASHSCOPE_API_KEY=你的阿里云百炼APIKey
```

`utils/write.js` 和 `utils/continueEducationClient.js` 统一读取此变量。修改后重启服务。未配置时不会请求大模型接口；日志中的 `MISSING_DASHSCOPE_API_KEY` 表示缺少配置。

程序通过 [Node.js 的 loadEnvFile](https://nodejs.org/docs/latest-v20.x/api/process.html#processloadenvfilepath) 加载根目录的 `.env`，服务器已设置的环境变量优先。`.env` 已被 Git 和 Docker 构建忽略，只提交留空的 `.env.example`。

Docker 部署时在服务器创建 `/etc/guake/.env` 并填写密钥，通过下方的 `--env-file` 参数在运行时注入，不将密钥写入镜像。更新服务器的 `.env` 后需重新创建容器，使新配置生效。

## 自动截图

后台 `/java` 的每位老师操作栏中点击“截图”，会在无头 Chromium 中登录一次，依次访问下面三个页面。每页等待数据、图片和字体加载完成后，截取顶部一屏，生成固定 **1920 × 360 像素**的 PNG：

- 网上学习：`https://www.cdsjxjy.cn/cdcte/#/onlineLearn/myLearn`
- 读书笔记：`https://www.cdsjxjy.cn/cdcte/#/onlineLearn/comment`
- 反思周记：`https://www.cdsjxjy.cn/cdcte/#/onlineLearn/weeklyReport`

三张截图全部成功后，自动下载一个 ZIP 压缩包。压缩包文件名包含老师姓名和时间，内部图片按 `老师姓名-01-网上学习.png`、`老师姓名-02-读书笔记.png`、`老师姓名-03-反思周记.png` 命名。中途失败会返回错误，不下载缺少图片的压缩包。图片和压缩包都在内存中生成，不保存到服务器目录。

本地首次使用：

```bash
npm install
npm start
```

Puppeteer 安装时会下载浏览器；如果之前跳过了下载，可运行 `npx puppeteer browsers install chrome`。也可以通过 `PUPPETEER_EXECUTABLE_PATH` 指定已安装的 Chrome/Chromium 可执行文件路径。详见 [Puppeteer 安装说明](https://pptr.dev/guides/installation)。

Dockerfile 已包含 Chromium、中文字体和进程回收工具，更新代码后需重新构建镜像。容器以 root 运行，因此仅容器中设置 `PUPPETEER_NO_SANDBOX=true`；本地默认保留浏览器沙箱。

Debian 直接通过 Node.js / PM2 运行时，需要安装简体中文字体（root 用户可去掉 `sudo`）：

```bash
sudo apt update
sudo apt install -y fonts-noto-cjk fontconfig
fc-cache -f
fc-match 'Noto Sans CJK SC'
```

最后一条输出的字体家族应为 `Noto Sans CJK SC`。安装后重启项目，再生成截图。截图浏览器和页面语言设为 `zh-CN`，正文优先使用 `Noto Sans CJK SC`，避免通用 CJK 回退选择日文字形；保留图标的专用字体。Debian 的 [fonts-noto-cjk 包](https://packages.debian.org/bookworm/fonts-noto-cjk) 同时包含 SC、JP 等地区版本，仅安装字体而不明确指定地区仍可能出现字形差异。

接口：`GET /screenshot?username=老师账号`，返回 `application/zip`。后端从数据库读取 token；登录失效时需要重新扫码，接口返回错误提示而不会下载登录页。每个 Node.js 进程最多同时执行 10 位老师的截图任务，每位老师依次截取三个页面；同一老师不能重复提交，超过上限会提示稍后重试。若前面有反向代理，建议将该接口的读取超时设为至少 240 秒。

# docker运行
```bash
docker run --name=guake \
  -d \
  -p 8081:8081 \
  --restart=always \
  --env-file /etc/guake/.env \
  -v /etc/guake/data:/app/data \
  ghcr.io/lilu0826/guake:latest
```
