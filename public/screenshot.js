document.querySelectorAll(".screenshot-button").forEach((button) => {
    button.addEventListener("click", async () => {
        if (button.disabled) return;
        const status = document.querySelector("#screenshotStatus");
        const name = button.dataset.name || "该老师";
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 225_000);
        button.disabled = true;
        button.textContent = "截图中…";
        button.setAttribute("aria-busy", "true");
        status.dataset.error = "false";
        status.textContent = `正在生成${name}的3张截图（网上学习、读书笔记、反思周记），请稍候…`;
        try {
            const response = await fetch(`/screenshot?username=${encodeURIComponent(button.dataset.username)}`, {
                signal: controller.signal,
                cache: "no-store",
            });
            if (!response.ok) {
                const error = await response.json().catch(() => ({}));
                throw new Error(error.message || "截图失败，请稍后重试。");
            }
            if (!response.headers.get("Content-Type")?.startsWith("application/zip")) {
                throw new Error("未收到截图压缩包，请稍后重试。");
            }
            const disposition = response.headers.get("Content-Disposition") || "";
            const encodedName = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
            const filename = encodedName ? decodeURIComponent(encodedName) : "学习截图.zip";
            const url = URL.createObjectURL(await response.blob());
            const link = document.createElement("a");
            link.href = url;
            link.download = filename;
            document.body.append(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 60_000);
            status.dataset.error = "false";
            status.textContent = `${name}的3张截图已生成，ZIP压缩包已开始下载。`;
        } catch (error) {
            status.dataset.error = "true";
            status.textContent = error.name === "AbortError"
                ? `${name}的截图请求超时，请稍后重试。`
                : `${name}：${error.message || "截图失败，请稍后重试。"}`;
        } finally {
            clearTimeout(timeout);
            button.disabled = false;
            button.textContent = "截图";
            button.removeAttribute("aria-busy");
        }
    });
});
