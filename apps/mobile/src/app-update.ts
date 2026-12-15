import { Alert, Linking, Platform } from "react-native";
import appConfig from "../app.json";

/** 与桌面端共用同一份 GitHub Release 资产（latest 自动指向最新 release）。 */
const UPDATE_MANIFEST_URL =
  "https://github.com/quncezhineng/lingwu/releases/latest/download/update.json";

type UpdateInfo = { version?: string; url?: string; notes?: string };
type UpdateManifest = { android?: UpdateInfo; ios?: UpdateInfo };

function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

let checked = false;

/** 启动时检查 GitHub Release 是否有新版本；有则弹窗引导下载新安装包（系统浏览器下载后覆盖安装）。 */
export async function checkForAppUpdate(): Promise<void> {
  if (Platform.OS === "web" || checked) return;
  checked = true;
  try {
    const response = await fetch(UPDATE_MANIFEST_URL, { cache: "no-store" });
    if (!response.ok) return;
    const manifest = (await response.json()) as UpdateManifest;
    const info = Platform.OS === "android" ? manifest.android : manifest.ios;
    if (!info?.version || !info.url) return;
    if (compareVersions(info.version, appConfig.expo.version) <= 0) return;
    const url = info.url;
    Alert.alert(
      `发现新版本 ${info.version}`,
      info.notes?.trim() || "点击「立即更新」下载新安装包，安装后即可使用新版本。",
      [
        { text: "稍后", style: "cancel" },
        { text: "立即更新", onPress: () => void Linking.openURL(url) },
      ],
      { cancelable: true },
    );
  } catch {
    // 网络不可用或 GitHub 不可达时静默跳过，不影响正常使用。
  }
}
