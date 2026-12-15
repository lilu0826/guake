import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";

// 使用项目根目录的 .env；服务器注入的环境变量优先，不受启动目录影响。
try {
    loadEnvFile(fileURLToPath(new URL("../.env", import.meta.url)));
} catch (error) {
    // Docker 等环境可以只注入环境变量，不提供 .env 文件。
    if (error.code !== "ENOENT") throw error;
}

export function getDashscopeApiKey() {
    const key = process.env.DASHSCOPE_API_KEY?.trim();
    if (!key) {
        const error = new Error("请在 .env 或环境变量中设置 DASHSCOPE_API_KEY。");
        error.code = "MISSING_DASHSCOPE_API_KEY";
        throw error;
    }
    return key;
}
