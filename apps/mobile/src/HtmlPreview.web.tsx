import { View } from "react-native";
import { useTranslation } from "./i18n";
import { lightThemeDocument } from "./open-html-document";
import { colors } from "./ui";

/**
 * 研究产物 HTML 网页的 Web 渲染：把构建好的 HTML 字符串通过 `srcDoc`
 * 注入 iframe；文件页可开启脚本，但始终不授予同源权限。
 * 渲染前统一套一层亮色兜底（见 `lightThemeDocument`），保证智能体产出、
 * 对话分析产出的报告都以亮色主题呈现。
 * 外层 View 用 `flex: 1` 撑满「全屏详情弹窗」的剩余空间，
 * iframe 再用 `height: 100%` 填满自身容器。
 */
export default function HtmlPreview({
  html,
  title,
  interactive = false,
}: {
  html: string;
  title?: string;
  interactive?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <iframe
        title={title ?? t("agent.artifactPreview")}
        srcDoc={lightThemeDocument(html)}
        sandbox={interactive ? "allow-scripts allow-popups allow-forms allow-modals" : ""}
        referrerPolicy="no-referrer"
        style={{
          height: "100%",
          width: "100%",
          border: 0,
          borderRadius: 9,
          background: colors.paper,
        }}
      />
    </View>
  );
}
