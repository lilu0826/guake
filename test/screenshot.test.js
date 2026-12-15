import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import test from "node:test";
import express from "express";
import ejs from "ejs";
import puppeteer from "puppeteer";
import sharp from "sharp";
import { zipSync, unzipSync } from "fflate";
import { captureUserScreenshot, createScreenshotHandler, ScreenshotError } from "../utils/screenshot.js";

const user = { username: "test-teacher", realName: "测试老师", token: "test-token&with=symbols" };

async function fixtureLaunch(authCode = 200, failRoute = "") {
    const browser = await puppeteer.launch({ headless: true });
    browser.fixtureStats = { loginRequests: 0, pages: 0, capturedRoutes: [] };
    const newPage = browser.newPage.bind(browser);
    browser.newPage = async () => {
        const page = await newPage();
        browser.fixtureStats.pages++;
        const screenshot = page.screenshot.bind(page);
        page.screenshot = async (...args) => {
            browser.fixtureStats.capturedRoutes.push(new URL(page.url()).hash);
            const typography = await page.evaluate(() => ({
                lang: document.documentElement.lang,
                bodyFont: getComputedStyle(document.body).fontFamily,
                iconFont: getComputedStyle(document.querySelector(".el-icon-test")).fontFamily,
            }));
            assert.equal(typography.lang, "zh-CN");
            assert.ok(typography.bodyFont.startsWith('"Noto Sans CJK SC"'));
            assert.equal(typography.iconFont, "element-icons");
            return screenshot(...args);
        };
        await page.setRequestInterception(true);
        page.on("request", (request) => {
            const url = new URL(request.url());
            if (url.pathname === "/prod/getLogin") {
                if (request.method() === "GET") browser.fixtureStats.loginRequests++;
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
                    body: `<!doctype html><html lang="ja"><style>
                        body{margin:0;font-family:"Noto Sans CJK JP"}
                        .el-icon-test{font-family:element-icons!important}
                        </style>
                        <div id="app"><div class="app-loader-page">加载中</div></div>
                        <script>
                            const failRoute = ${JSON.stringify(failRoute)};
                            const routes = {
                                '#/onlineLearn/myLearn': ['我的学习', 'rgb(0,255,0)'],
                                '#/onlineLearn/comment': ['读书评价', 'rgb(0,0,255)'],
                                '#/onlineLearn/weeklyReport': ['反思周记', 'rgb(255,255,0)'],
                            };
                            function render() {
                                const route = location.hash;
                                if (failRoute && route === '#' + failRoute) {
                                    location.hash = '/login';
                                    return;
                                }
                                // 第三页延迟渲染，期间 hash 已变化但仍显示上一页且无加载遮罩。
                                if (route !== '#/onlineLearn/weeklyReport') {
                                    document.querySelector('#app').innerHTML = '<div class="el-loading-mask">加载中</div>';
                                }
                                setTimeout(() => {
                                    if (route !== location.hash) return;
                                    const [title, color] = routes[route] || ['个人中心', 'white'];
                                    document.querySelector('#app').innerHTML =
                                        '<main style="height:2200px;background:' + color + '">' +
                                        '<nav class="el-breadcrumb"><span class="el-breadcrumb__item">' + title + '</span></nav>' +
                                        '<i class="el-icon-test">图标</i></main>' +
                                        '<div class="el-message" style="position:fixed;inset:0;background:red">临时提示</div>';
                                    setTimeout(() => {
                                        if (route === location.hash) document.querySelector('.el-message')?.remove();
                                    }, 1200);
                                }, route === '#/onlineLearn/weeklyReport' ? 1800 : 300);
                            }
                            window.addEventListener('hashchange', render);
                            const token = new URLSearchParams(location.hash.split('?')[1]).get('token');
                            fetch('https://api.cdsjxjy.cn/prod/getLogin', {headers: {token}}).then(r => r.json()).then(data => {
                                location.hash = data.code === 200 ? '/user/center' : '/login';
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

test("logs in once and downloads three distinct loaded 1920 x 360 screenshots in a ZIP", async () => {
    let browser;
    const archive = await captureUserScreenshot(user, {
        launch: async (options) => {
            assert.ok(options.args.includes("--lang=zh-CN"));
            return (browser = await fixtureLaunch());
        },
    });
    assert.equal(browser.connected, false);
    assert.equal(browser.fixtureStats.loginRequests, 1);
    assert.equal(browser.fixtureStats.pages, 1);
    assert.deepEqual(browser.fixtureStats.capturedRoutes, [
        "#/onlineLearn/myLearn", "#/onlineLearn/comment", "#/onlineLearn/weeklyReport",
    ]);
    const files = unzipSync(archive);
    assert.deepEqual(Object.keys(files), [
        "测试老师-01-网上学习.png", "测试老师-02-读书笔记.png", "测试老师-03-反思周记.png",
    ]);
    const expectedColors = [[0, 255, 0], [0, 0, 255], [255, 255, 0]];
    for (const [index, bytes] of Object.values(files).entries()) {
        const png = Buffer.from(bytes);
        assert.equal(png.subarray(1, 4).toString(), "PNG");
        const metadata = await sharp(png).metadata();
        assert.equal(metadata.width, 1920);
        assert.equal(metadata.height, 360);
        const pixel = await sharp(png).extract({ left: 20, top: 300, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
        assert.deepEqual([...pixel], expectedColors[index]);
    }
});

test("does not return a partial ZIP if login expires on the second page", async () => {
    let browser;
    await assert.rejects(captureUserScreenshot(user, {
        launch: async () => (browser = await fixtureLaunch(200, "/onlineLearn/comment")),
    }), (error) => error.status === 401);
    assert.equal(browser.connected, false);
    assert.deepEqual(browser.fixtureStats.capturedRoutes, ["#/onlineLearn/myLearn"]);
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

test("allows 10 concurrent teachers, rejects duplicates and the 11th, and releases failed slots", async () => {
    const releases = [];
    const launch = () => new Promise((resolve, reject) => releases.push(() => reject(new Error("launch failed"))));
    const captures = Array.from({ length: 10 }, (_, index) =>
        captureUserScreenshot({ ...user, username: `teacher-${index}` }, { launch }));
    const results = Promise.allSettled(captures);
    assert.equal(releases.length, 10);
    await assert.rejects(captureUserScreenshot({ ...user, username: "teacher-0" }, { launch }), (error) => error.status === 429);
    await assert.rejects(captureUserScreenshot({ ...user, username: "teacher-10" }, { launch }), (error) => error.status === 429);
    releases.forEach((release) => release());
    for (const result of await results) assert.equal(result.reason.status, 503);
    await assert.rejects(captureUserScreenshot({ ...user, username: "teacher-0" }, { launch: async () => { throw new Error("failed"); } }),
        (error) => error.status === 503);
});

test("download route validates input, uses stored credentials and returns a ZIP attachment", async (t) => {
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "white" } }).png().toBuffer();
    const archive = Buffer.from(zipSync({ "01.png": png, "02.png": png, "03.png": png }));
    const app = express();
    let captured;
    app.get("/screenshot", createScreenshotHandler({
        getUser: async (username) => username === user.username ? user : null,
        capture: async (record) => { captured = record; return archive; },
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
    assert.match(response.headers.get("content-type"), /^application\/zip/);
    assert.match(response.headers.get("content-disposition"), /^attachment;/);
    assert.ok(decodeURIComponent(response.headers.get("content-disposition")).includes(user.realName));
    assert.match(response.headers.get("content-disposition"), /\.zip/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), archive);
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

test("admin button downloads one ZIP, prevents duplicate clicks and recovers from errors", async (t) => {
    const browser = await puppeteer.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const template = await readFile(new URL("../views/index.ejs", import.meta.url), "utf8");
    const script = await readFile(new URL("../public/screenshot.js", import.meta.url), "utf8");
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "white" } }).png().toBuffer();
    const archive = Buffer.from(zipSync({ "01.png": png, "02.png": png, "03.png": png }));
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
                : { contentType: "application/zip", body: archive,
                    headers: { "Content-Disposition": "attachment; filename*=UTF-8''test.zip" } });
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
    assert.deepEqual(await page.evaluate(() => window.downloads.map((item) => item.name)), ["test.zip"]);
    assert.match(await page.$eval("#screenshotStatus", (el) => el.textContent), /3张截图/);
    assert.equal(await page.$eval(".screenshot-button", (button) => button.disabled), false);
    fail = true;
    await page.click(".screenshot-button");
    await page.waitForFunction(() => document.querySelector("#screenshotStatus").dataset.error === "true");
    assert.match(await page.$eval("#screenshotStatus", (el) => el.textContent), /登录已失效/);
    assert.equal(await page.$eval(".screenshot-button", (button) => button.disabled), false);
    assert.equal(await page.evaluate(() => window.downloads.length), 1);
});
