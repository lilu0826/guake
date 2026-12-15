import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import test from "node:test";
import express from "express";
import ejs from "ejs";
import puppeteer from "puppeteer";
import sharp from "sharp";
import { captureUserScreenshot, createScreenshotHandler, ScreenshotError } from "../utils/screenshot.js";

const user = { username: "test-teacher", realName: "测试老师", token: "test-token&with=symbols" };

async function fixtureLaunch(authCode = 200) {
    const browser = await puppeteer.launch({ headless: true });
    const newPage = browser.newPage.bind(browser);
    browser.newPage = async () => {
        const page = await newPage();
        await page.setRequestInterception(true);
        page.on("request", (request) => {
            const url = new URL(request.url());
            if (url.pathname === "/prod/getLogin") {
                void request.respond({
                    contentType: "application/json",
                    headers: {
                        "Access-Control-Allow-Origin": "https://www.cdsjxjy.cn",
                        "Access-Control-Allow-Headers": "token",
                    },
                    body: request.method() === "OPTIONS" ? "" :
                        JSON.stringify({ code: authCode, data: authCode === 200 ? { username: user.username } : null }),
                });
            } else if (request.isNavigationRequest()) {
                void request.respond({
                    contentType: "text/html; charset=utf-8",
                    body: `<!doctype html><style>body{margin:0}</style>
                        <div id="app"><div class="app-loader-page">加载中</div></div>
                        <script>
                            const token = new URLSearchParams(location.hash.split('?')[1]).get('token');
                            fetch('https://api.cdsjxjy.cn/prod/getLogin', {headers: {token}}).then(r => r.json()).then(data => {
                                location.hash = data.code === 200 ? '/user/center' : '/login';
                                setTimeout(() => {
                                    document.querySelector('#app').innerHTML =
                                        '<main style="height:2200px;background:rgb(0,255,0)">个人中心</main>' +
                                        '<div class="el-message" style="position:fixed;inset:0;background:red">临时提示</div>';
                                    setTimeout(() => document.querySelector('.el-message').remove(), 1500);
                                }, 300);
                            });
                        </script>`,
                });
            } else {
                void request.respond({ status: 404, body: "" });
            }
        });
        return page;
    };
    return browser;
}

test("captures the loaded top viewport at 1920 x 600 and closes Chromium", async () => {
    let browser;
    const png = await captureUserScreenshot(user, {
        launch: async () => (browser = await fixtureLaunch()),
    });
    assert.equal(browser.connected, false);
    assert.equal(png.subarray(1, 4).toString(), "PNG");
    const metadata = await sharp(png).metadata();
    assert.equal(metadata.width, 1920);
    assert.equal(metadata.height, 600);
    const pixel = await sharp(png).extract({ left: 20, top: 500, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
    assert.deepEqual([...pixel], [0, 255, 0]);
});

test("rejects expired login instead of downloading a login page and releases the browser", async () => {
    let browser;
    await assert.rejects(captureUserScreenshot(user, {
        launch: async () => (browser = await fixtureLaunch(401)),
    }), (error) => error.status === 401);
    assert.equal(browser.connected, false);
});

test("missing credentials never launch a browser", async () => {
    await assert.rejects(captureUserScreenshot({ ...user, token: "" }, {
        launch: () => assert.fail("browser must not launch"),
    }), (error) => error.status === 401);
});

test("limits concurrent captures and releases slots when launch fails", async () => {
    const releases = [];
    const launch = () => new Promise((resolve, reject) => releases.push(() => reject(new Error("launch failed"))));
    const first = captureUserScreenshot(user, { launch });
    const second = captureUserScreenshot({ ...user, username: "second" }, { launch });
    await assert.rejects(captureUserScreenshot(user, { launch }), (error) => error.status === 429);
    await assert.rejects(captureUserScreenshot({ ...user, username: "third" }, { launch }), (error) => error.status === 429);
    const results = Promise.allSettled([first, second]);
    releases.forEach((release) => release());
    for (const result of await results) assert.equal(result.reason.status, 503);
    await assert.rejects(captureUserScreenshot(user, { launch: async () => { throw new Error("failed"); } }),
        (error) => error.status === 503);
});

test("download route validates input, uses stored credentials and returns a PNG attachment", async (t) => {
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "white" } }).png().toBuffer();
    const app = express();
    let captured;
    app.get("/screenshot", createScreenshotHandler({
        getUser: async (username) => username === user.username ? user : null,
        capture: async (record) => { captured = record; return png; },
    }));
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}/screenshot`;
    assert.equal((await fetch(base)).status, 400);
    assert.equal((await fetch(`${base}?username[a]=bad`)).status, 400);
    assert.equal((await fetch(`${base}?username=missing`)).status, 404);
    const response = await fetch(`${base}?username=${user.username}&token=untrusted`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.match(response.headers.get("content-type"), /^image\/png/);
    assert.match(response.headers.get("content-disposition"), /^attachment;/);
    assert.ok(decodeURIComponent(response.headers.get("content-disposition")).includes(user.realName));
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
    assert.equal(captured.token, user.token);
});

test("route returns useful errors without leaking internal URLs or tokens", async (t) => {
    const app = express();
    app.get("/screenshot", createScreenshotHandler({
        getUser: async () => user,
        capture: async () => { throw new ScreenshotError("登录已失效", 401); },
    }));
    app.get("/internal-error", createScreenshotHandler({
        getUser: async () => { throw new Error(user.token); },
    }));
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}`;
    const expired = await fetch(`${base}/screenshot?username=test`);
    assert.equal(expired.status, 401);
    assert.equal((await expired.json()).message, "登录已失效");
    const failure = await fetch(`${base}/internal-error?username=test`);
    assert.equal(failure.status, 500);
    assert.ok(!(await failure.text()).includes(user.token));
});

test("admin button downloads PNG, prevents duplicate clicks and recovers from errors", async (t) => {
    const browser = await puppeteer.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const template = await readFile(new URL("../views/index.ejs", import.meta.url), "utf8");
    const script = await readFile(new URL("../public/screenshot.js", import.meta.url), "utf8");
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "white" } }).png().toBuffer();
    const html = ejs.render(template, { total: 1, data: [user] });
    let fail = false;
    let requests = 0;
    await page.setRequestInterception(true);
    page.on("request", async (request) => {
        const url = new URL(request.url());
        if (url.pathname === "/screenshot") {
            requests++;
            await new Promise((resolve) => setTimeout(resolve, 150));
            await request.respond(fail
                ? { status: 401, contentType: "application/json", body: JSON.stringify({ message: "登录已失效" }) }
                : { contentType: "image/png", body: png,
                    headers: { "Content-Disposition": "attachment; filename*=UTF-8''test.png" } });
        } else if (url.pathname === "/public/screenshot.js") {
            await request.respond({ contentType: "application/javascript", body: script });
        } else {
            await request.respond({ contentType: "text/html", body: html });
        }
    });
    await page.goto("http://localhost/java");
    await page.evaluate(() => {
        window.downloads = [];
        HTMLAnchorElement.prototype.click = function () { window.downloads.push({ href: this.href, name: this.download }); };
        const button = document.querySelector(".screenshot-button");
        button.click();
        button.click();
    });
    await page.waitForFunction(() => document.querySelector("#screenshotStatus").textContent.includes("已开始下载"));
    assert.equal(requests, 1);
    assert.deepEqual(await page.evaluate(() => window.downloads.map((item) => item.name)), ["test.png"]);
    assert.equal(await page.$eval(".screenshot-button", (button) => button.disabled), false);
    fail = true;
    await page.click(".screenshot-button");
    await page.waitForFunction(() => document.querySelector("#screenshotStatus").dataset.error === "true");
    assert.match(await page.$eval("#screenshotStatus", (el) => el.textContent), /登录已失效/);
    assert.equal(await page.$eval(".screenshot-button", (button) => button.disabled), false);
    assert.equal(await page.evaluate(() => window.downloads.length), 1);
});
