/**
 * 内置模型「积分不足」时的两个出路按钮：去充值、配置自己的模型。
 *
 * 单聊（`RUN_ERROR`）与后台任务（`waiting_input` 提问）两个入口复用同一个组件，
 * 保证两处提示的文案、图标、跳转目标完全一致；调用方只负责在识别到
 * `CREDITS_EXHAUSTED_MARKER` 时决定是否渲染。
 */
import { View, type ViewStyle } from "react-native";
import { useTranslation } from "./i18n";
import { CircleDollarSign, Settings2 } from "./icons";
import { Button } from "./ui";
import { useWorkspace } from "./workspace";

export function CreditsExhaustedActions({ style }: { style?: ViewStyle }) {
  const { t } = useTranslation();
  const { open } = useWorkspace();
  return (
    <View style={[{ flexDirection: "row", flexWrap: "wrap", gap: 8 }, style]}>
      <Button
        style={{ alignSelf: "flex-start" }}
        icon={CircleDollarSign}
        variant="default"
        onPress={() => open({ type: "subscription" })}
      >
        {t("chat.creditsTopUp")}
      </Button>
      <Button
        style={{ alignSelf: "flex-start" }}
        icon={Settings2}
        onPress={() => open({ type: "model-settings" })}
      >
        {t("chat.creditsConfigureModel")}
      </Button>
    </View>
  );
}
