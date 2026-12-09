import { execSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";

const appRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(appRoot, "../..");
const appDist = path.join(appRoot, "dist");
const serverDir = path.join(appDist, "server");

function run(command, cwd = repoRoot) {
  console.log(`\n$ ${command}`);
  execSync(command, { cwd, stdio: "inherit" });
}

// 0) 图标从母版重置。electron-builder 的图标转换可能原地改写 build/icon.png
//    （曾缩到 480x480 导致下次 macOS 打包报 "Icon must be at least 512x512"）。
cpSync(path.join(repoRoot, "apps/mobile/assets/icon.png"), path.join(appRoot, "build/icon.png"));
// 1) Web 前端静态导出（Expo）→ apps/mobile/dist/web
run("pnpm --dir apps/mobile build:web");
// 2) 服务端编译 → 仓库根 dist/
run("pnpm build:server");
// 3) 自包含的服务端目录：npm 在目标目录生成扁平 node_modules。
//    pnpm deploy 的符号链接树在 Windows 打包链路上不可靠，这里不用。
rmSync(serverDir, { recursive: true, force: true });
mkdirSync(serverDir, { recursive: true });
cpSync(path.join(repoRoot, "package.json"), path.join(serverDir, "package.json"));
cpSync(path.join(repoRoot, "dist"), path.join(serverDir, "dist"), { recursive: true });
run("npm install --omit=dev --ignore-scripts --no-audit --no-fund", serverDir);
// 4) Web 产物并入 bundle，由服务端同源托管
rmSync(path.join(appDist, "web"), { recursive: true, force: true });
cpSync(path.join(repoRoot, "apps/mobile/dist/web"), path.join(appDist, "web"), {
  recursive: true,
});
console.log("\nDesktop bundle ready: apps/desktop/dist");
