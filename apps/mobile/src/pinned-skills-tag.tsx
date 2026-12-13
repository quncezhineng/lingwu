import { useState } from "react";
import { Pressable, View } from "react-native";
import { useAgentSpace } from "./agent-space";
import { Text } from "./app-text";
import { useTranslation } from "./i18n";
import { skillCatalog } from "./skill-catalog";
import { colors, radius, space } from "./theme";
import { Button, Sheet, s } from "./ui";

/**
 * 「常驻技能 · n」入口：放在右侧栏的身份区（头像 / 名称下方）。
 *
 * 从悬浮顶栏搬过来，避免顶栏与身份胶囊抢注意力。有常驻技能时才渲染：
 * 点开是只读列表（这次回答会先按哪些技能做事），再由「管理」跳技能页
 * （Agent 技能页 / 频道设置的技能分区）。
 */
export function PinnedSkillsTag({
  pinnedIds,
  onManage,
}: {
  /** 当前身份（Agent 或频道）的常驻技能 id；为空时不渲染。 */
  pinnedIds?: readonly string[];
  /** 弹层里的「管理」：跳技能页。 */
  onManage: () => void;
}) {
  const { t, locale } = useTranslation();
  const { skillLibrary } = useAgentSpace();
  const [open, setOpen] = useState(false);
  const zh = locale === "zh-Hans";
  const pinnedSkills = (pinnedIds ?? []).map((id) => {
    const catalog = skillCatalog.find((skill) => skill.id === id);
    if (catalog) return { id, name: zh ? catalog.titleZh : catalog.titleEn };
    return { id, name: skillLibrary.find((skill) => skill.id === id)?.name ?? id };
  });
  if (pinnedSkills.length === 0) return null;
  return (
    <>
      <Pressable
        testID="pinned-skills-tag"
        accessibilityRole="button"
        accessibilityLabel={t("agent.skillPinnedTag", { n: pinnedSkills.length })}
        onPress={() => setOpen(true)}
        style={({ pressed }) => ({
          flexShrink: 0,
          paddingHorizontal: space.sm,
          paddingVertical: space.xxs,
          borderRadius: radius.circle,
          backgroundColor: pressed ? colors.surface : colors.sky,
        })}
      >
        <Text
          numberOfLines={1}
          style={{
            fontSize: 12,
            lineHeight: 16,
            fontWeight: "500",
            color: colors.primaryStrong,
          }}
        >
          {t("agent.skillPinnedTag", { n: pinnedSkills.length })}
        </Text>
      </Pressable>
      {open ? (
        <Sheet
          title={t("agent.skillPinnedTag", { n: pinnedSkills.length })}
          headerAction={
            <Button
              small
              variant="outline"
              onPress={() => {
                setOpen(false);
                onManage();
              }}
            >
              {t("agentSpace.manageAgent")}
            </Button>
          }
          onClose={() => setOpen(false)}
          narrow
        >
          <View style={{ gap: 6 }}>
            {pinnedSkills.map((skill) => (
              <Text key={skill.id} style={s.text}>
                {skill.name}
              </Text>
            ))}
          </View>
        </Sheet>
      ) : null}
    </>
  );
}
