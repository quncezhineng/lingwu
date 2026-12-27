/**
 * 主题切换面板。
 *
 * 与 `LanguagePicker` 同一套交互与视觉：居中弹层 + 单选列表，
 * 选中任意主题后立即生效并写入本地存储，无需刷新页面。
 * 由设置页「外观」区块打开。
 */
import { useCallback } from "react";
import { Pressable, View } from "react-native";
import { Text } from "./app-text";
import { type TranslationKey, useTranslation } from "./i18n";
import { Check, type IconComponent, Moon, Sun, X } from "./icons";
import { ModalOverlay } from "./modal-overlay";
import { colors, shadow } from "./theme";
import { THEME_PREFERENCES, type ThemePreference, useTheme } from "./theme-provider";

/** 主题 → 展示元信息（图标 + 文案 key）。 */
const THEME_META: Record<ThemePreference, { icon: IconComponent; labelKey: TranslationKey }> = {
  light: { icon: Sun, labelKey: "common.themeLight" },
  dark: { icon: Moon, labelKey: "common.themeDark" },
};

export function ThemePicker({
  visible,
  onClose,
  centered = false,
}: {
  visible: boolean;
  onClose: () => void;
  centered?: boolean;
}) {
  const { theme, setTheme } = useTheme();
  const { t } = useTranslation();

  const choose = useCallback(
    (next: ThemePreference) => {
      setTheme(next);
      onClose();
    },
    [onClose, setTheme],
  );

  return (
    <ModalOverlay visible={visible} onRequestClose={onClose}>
      <View
        style={{
          flex: 1,
          justifyContent: centered ? "center" : "flex-start",
          alignItems: centered ? "center" : "stretch",
          padding: centered ? 20 : 0,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("common.close")}
          onPress={onClose}
          style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}
        />
        <View
          accessibilityViewIsModal
          style={[
            {
              minWidth: 144,
              paddingVertical: 8,
              backgroundColor: colors.paper,
              borderRadius: 16,
              borderWidth: 1,
              borderColor: colors.line,
              ...shadow.card,
            },
            centered ? { width: "100%", maxWidth: 320 } : { position: "absolute" },
          ]}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              paddingLeft: 14,
              paddingRight: 10,
              paddingTop: 8,
              paddingBottom: 6,
            }}
          >
            <Text
              style={{
                flex: 1,
                fontSize: 10,
                fontWeight: "700",
                letterSpacing: 1.2,
                textTransform: "uppercase",
                color: colors.muted,
              }}
            >
              {t("common.theme")}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("common.close")}
              hitSlop={8}
              onPress={onClose}
              style={({ pressed }) => ({
                width: 28,
                height: 28,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 8,
                backgroundColor: pressed ? colors.overlay1 : "transparent",
              })}
            >
              <X size={14} color={colors.muted} />
            </Pressable>
          </View>
          {THEME_PREFERENCES.map((item) => {
            const meta = THEME_META[item];
            const Icon = meta.icon;
            const selected = item === theme;
            return (
              <Pressable
                key={item}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                accessibilityLabel={t(meta.labelKey)}
                onPress={() => choose(item)}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 10,
                  marginHorizontal: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 11,
                  borderRadius: 10,
                  backgroundColor: selected ? colors.sky : pressed ? colors.surface : "transparent",
                })}
              >
                <Icon size={16} color={selected ? colors.primary : colors.muted} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text
                    style={{
                      fontSize: 14,
                      fontWeight: selected ? "600" : "500",
                      color: colors.text,
                    }}
                  >
                    {t(meta.labelKey)}
                  </Text>
                </View>
                {selected && <Check size={15} color={colors.primary} />}
              </Pressable>
            );
          })}
        </View>
      </View>
    </ModalOverlay>
  );
}
