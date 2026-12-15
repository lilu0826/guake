import puppeteer from "puppeteer";

const SITE_ORIGIN = "https://www.cdsjxjy.cn";
const API_ORIGINS = new Set([SITE_ORIGIN, "https://api.cdsjxjy.cn"]);
const CAPTURE_TIMEOUT = 90_000;
const activeUsers = new Set();

export class ScreenshotError extends Error {
    constructor(message, status = 500) {
        super(message);
        this.name = "ScreenshotError";
        this.status = status;
    }
}

export function screenshotFilename(user) {
    const name = String(user.realName || user.username || "老师")
        .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, "_")
        .slice(0, 60);
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    return `${name}-学习截图-${timestamp}.png`;
}

// 只访问现有登录按钮使用的平台地址，不接受客户端传入任意网址。
export async function captureUserScreenshot(user, { launch = puppeteer.launch.bind(puppeteer) } = {}) {
    if (typeof user.token !== "string" || !user.token.trim()) {
        throw new ScreenshotError("该老师没有有效的登录信息，请重新扫码登录。", 401);
    }
    if (activeUsers.has(user.username)) {
        throw new ScreenshotError("该老师正在截图，请稍候再试。", 429);
    }
    if (activeUsers.size >= 2) {
        throw new ScreenshotError("截图任务较多，请稍候再试。", 429);
    }

    activeUsers.add(user.username);
    let browser;
    let timer;
    let timedOut = false;
    try {
        const args = ["--disable-dev-shm-usage"];
        if (process.env.PUPPETEER_NO_SANDBOX === "true") {
            args.push("--no-sandbox", "--disable-setuid-sandbox");
        }
        try {
            browser = await launch({
                headless: true,
                executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
                args,
                timeout: 30_000,
                protocolTimeout: 30_000,
            });
        } catch {
            throw new ScreenshotError("截图浏览器启动失败，请检查 Chromium 是否安装及浏览器路径配置。", 503);
        }

        // 即使网页脚本或截图操作卡住，也会释放浏览器进程。
        timer = setTimeout(() => {
            timedOut = true;
            browser.process()?.kill();
        }, CAPTURE_TIMEOUT);
        timer.unref();

        const page = await browser.newPage();
        page.setDefaultTimeout(30_000);
        page.setDefaultNavigationTimeout(30_000);
        await page.setViewport({ width: 1920, height: 600, deviceScaleFactor: 1 });
        await page.setExtraHTTPHeaders({ "Accept-Language": "zh-CN,zh;q=0.9" });

        // 监听实际的 token 校验结果，避免失效 token 也跳到个人中心的情况。
        const loginResponse = page.waitForResponse((response) => {
            const url = new URL(response.url());
            return API_ORIGINS.has(url.origin) && url.pathname === "/prod/getLogin" &&
                response.request().method() === "GET";
        });
        // 导航先失败时，该等待也可能拒绝；提前注册处理器避免未处理的拒绝。
        loginResponse.catch(() => {});
        const response = await page.goto(
            `${SITE_ORIGIN}/cdcte/#/tokenLogin?token=${encodeURIComponent(user.token)}`,
            { waitUntil: "domcontentloaded" }
        );
        if (!response?.ok()) {
            throw new ScreenshotError("学习平台暂时无法打开，请稍后重试。", 502);
        }
        const authResponse = await loginResponse;
        if ([401, 403].includes(authResponse.status())) {
            throw new ScreenshotError("登录已失效，请重新扫码登录后再截图。", 401);
        }
        if (!authResponse.ok()) {
            throw new ScreenshotError("学习平台登录校验失败，请稍后重试。", 502);
        }
        const auth = await authResponse.json();
        if (Number(auth.code) !== 200 || !auth.data) {
            throw new ScreenshotError("登录已失效，请重新扫码登录后再截图。", 401);
        }

        await page.waitForFunction(() => {
            const route = window.location.hash.split("?")[0];
            return route === "#/user/center" || (/login/i.test(route) && route !== "#/tokenLogin");
        });
        if (new URL(page.url()).hash.split("?")[0] !== "#/user/center") {
            throw new ScreenshotError("登录已失效，请重新扫码登录后再截图。", 401);
        }
        await page.waitForNetworkIdle({ idleTime: 1000, timeout: 30_000 });
        await page.waitForFunction(() => {
            const visible = (element) => element.getClientRects().length > 0 &&
                getComputedStyle(element).visibility !== "hidden" &&
                getComputedStyle(element).display !== "none";
            const app = document.querySelector("#app");
            // 等短暂提示消失，避免消息浮层遮住个人中心。
            const loading = [...document.querySelectorAll(".el-loading-mask, .app-loader-page, .el-message")].some(visible);
            return window.location.hash.split("?")[0] === "#/user/center" &&
                app?.innerText.trim().length > 0 && !loading &&
                document.fonts.status === "loaded" &&
                [...document.images].every((img) => img.complete);
        });
        await page.evaluate(() => window.scrollTo(0, 0));
        return Buffer.from(await page.screenshot({ type: "png", fullPage: false }));
    } catch (error) {
        if (error instanceof ScreenshotError) throw error;
        if (timedOut || error.name === "TimeoutError") {
            throw new ScreenshotError("页面加载超时，未生成截图，请稍后重试。", 504);
        }
        // 浏览器原始异常可能包含带 token 的 URL，不能回传给前端或公共日志。
        throw new ScreenshotError("截图失败，请检查网络和该老师的登录状态后重试。", 502);
    } finally {
        clearTimeout(timer);
        if (browser) {
            const forceClose = setTimeout(() => browser.process()?.kill(), 5000);
            forceClose.unref();
            try {
                await browser.close();
            } catch {
                browser.process()?.kill();
            } finally {
                clearTimeout(forceClose);
            }
        }
        activeUsers.delete(user.username);
    }
}

export function createScreenshotHandler({ getUser, capture = captureUserScreenshot }) {
    return async (req, res) => {
        res.set("Cache-Control", "no-store");
        const { username } = req.query;
        if (typeof username !== "string" || !username.trim()) {
            return res.status(400).json({ message: "请指定要截图的老师。" });
        }
        try {
            const user = await getUser(username);
            if (!user) return res.status(404).json({ message: "未找到该老师。" });
            const png = await capture(user);
            res.attachment(screenshotFilename(user));
            res.type("png").send(png);
        } catch (error) {
            const known = error instanceof ScreenshotError;
            res.status(known ? error.status : 500).json({
                message: known ? error.message : "截图失败，请稍后重试。",
            });
        }
    };
}
