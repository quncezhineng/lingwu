import { useState } from "react";
import { Pressable, View } from "react-native";
import Markdown from "react-native-markdown-renderer";
import { useAgentSpace } from "./agent-space";
import type { AgentSkill } from "./agent-space-model";
import { Text, TextInput } from "./app-text";
import { assistantMarkdown } from "./assistant-markdown";
import { useTranslation } from "./i18n";
import { Upload } from "./icons";
import { instructionsMarkdownStyle } from "./instructions-markdown";
import { pickSkillFile, uploadSkillPackage } from "./skill-file";
import { Toggle } from "./toggle";
import { Button, colors, Field, s } from "./ui";
import { useWorkspace } from "./workspace";

function formatSkillFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function skillFileKindLabel(
  locale: string,
  kind: NonNullable<AgentSkill["files"]>[number]["kind"],
) {
  const zh = locale === "zh-Hans";
  switch (kind) {
    case "reference":
      return zh ? "参考资料" : "Reference";
    case "script":
      return zh ? "脚本" : "Script";
    case "asset":
      return zh ? "资源" : "Asset";
    default:
      return kind;
  }
}

function skillHasScripts(files: AgentSkill["files"]) {
  return files?.some((file) => file.kind === "script") === true;
}

/**
 * 工作提示词字段：默认编辑 Markdown 源码，可切到预览查看渲染结果。
 *
 * 复用 `s.input` 的描边与内边距，让预览框与输入框尺寸一致，切换时不跳版。
 */
function InstructionsField({
  label,
  value,
  onChangeText,
  maxLength,
}: {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  maxLength: number;
}) {
  const { t } = useTranslation();
  const [previewing, setPreviewing] = useState(false);
  const [focused, setFocused] = useState(false);
  return (
    <View style={s.field}>
      <View style={s.between}>
        <Text style={s.fieldLabel}>{label}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={{ selected: previewing }}
          hitSlop={8}
          onPress={() => setPreviewing((on) => !on)}
          style={({ pressed }) => ({ opacity: pressed ? 0.55 : 1 })}
        >
          <Text style={[s.small, { color: colors.link }]}>
            {t(
              previewing
                ? "agentSpace.skillInstructionsEdit"
                : "agentSpace.skillInstructionsPreview",
            )}
          </Text>
        </Pressable>
      </View>
      {/* 说明这段是 Markdown 源码，而不是纯文本，避免用户以为只能写一段白话。 */}
      <Text style={[s.small, { color: colors.faint }]}>
        {t("agentSpace.skillInstructionsMarkdownHint")}
      </Text>
      {previewing ? (
        <View style={[s.input, { minHeight: 120 }]}>
          {value.trim() ? (
            <Markdown markdownit={assistantMarkdown} style={instructionsMarkdownStyle}>
              {value}
            </Markdown>
          ) : (
            <Text style={s.small}>{t("agentSpace.skillInstructionsPreviewEmpty")}</Text>
          )}
        </View>
      ) : (
        <TextInput
          value={value}
          onChangeText={onChangeText}
          maxLength={maxLength}
          multiline
          placeholderTextColor={colors.faint}
          accessibilityLabel={label}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          style={[
            s.input,
            focused && { borderColor: colors.primary },
            { minHeight: 120, textAlignVertical: "top" },
          ]}
        />
      )}
    </View>
  );
}

/**
 * 自建技能的创建 / 编辑表单。
 *
 * `library` 模式写进账户级技能库（「应用与能力 → 我的技能」的创建与编辑）：
 * 技能只入库，不会自动挂到任何 Agent，需要用户在详情里「添加到智能体」。
 * 默认模式写进当前选中 Agent 的 customSkills，用于 Agent 详情技能页编辑已有副本。
 * `onSaved` 仅在保存成功后触发，关闭动作仍由 `onClose` 负责。
 */
export function SkillEditor({
  skill,
  onClose,
  onSaved,
  library = false,
}: {
  skill?: AgentSkill;
  onClose: () => void;
  /** 保存成功后的回调。 */
  onSaved?: () => void;
  /** 写入账户级技能库（创建技能）；不传则写入当前 Agent 的技能副本。 */
  library?: boolean;
}) {
  const { t, locale } = useTranslation();
  const { api, notify } = useWorkspace();
  const { current, saveSkill, saveLibrarySkill } = useAgentSpace();
  const [name, setName] = useState(() => skill?.name ?? t("agentSpace.skillSampleName"));
  const [purpose, setPurpose] = useState(
    () => skill?.purpose ?? t("agentSpace.skillSamplePurpose"),
  );
  const [instructions, setInstructions] = useState(
    () => skill?.instructions ?? t("agentSpace.skillSampleInstructions"),
  );
  const [outputFormat, setOutputFormat] = useState(
    () => skill?.outputFormat ?? t("agentSpace.skillSampleOutput"),
  );
  const [files, setFiles] = useState<AgentSkill["files"]>(() => skill?.files);
  const [scriptsAllowed, setScriptsAllowed] = useState(() => skill?.scriptsAllowed === true);
  const [replacingPackage, setReplacingPackage] = useState(false);

  async function replaceSkillPackage() {
    if (replacingPackage) return;
    setReplacingPackage(true);
    try {
      const picked = await pickSkillFile();
      if (!picked) return;
      if (picked.kind !== "package") throw new Error(t("agentSpace.skillReplacePackageZipOnly"));
      const uploaded = await uploadSkillPackage(api, picked, locale);
      setName(uploaded.name);
      setPurpose(uploaded.purpose);
      setInstructions(uploaded.instructions);
      setOutputFormat(uploaded.outputFormat);
      setFiles(uploaded.files);
      notify(t("agentSpace.skillPackageReplacedToast", { title: uploaded.name }));
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    } finally {
      setReplacingPackage(false);
    }
  }

  return (
    <View style={{ gap: 2 }}>
      <Field label={t("agentSpace.skillName")} value={name} onChangeText={setName} maxLength={40} />
      <Field
        label={t("agentSpace.skillPurpose")}
        value={purpose}
        onChangeText={setPurpose}
        maxLength={120}
      />
      <InstructionsField
        label={t("agentSpace.skillInstructions")}
        value={instructions}
        onChangeText={setInstructions}
        maxLength={4000}
      />
      <Field
        label={t("agentSpace.skillOutput")}
        value={outputFormat}
        onChangeText={setOutputFormat}
        maxLength={800}
        multiline
      />
      <View style={s.field}>
        <View style={s.between}>
          <Text style={s.fieldLabel}>{t("agentSpace.skillFiles")}</Text>
          <Button
            small
            icon={Upload}
            busy={replacingPackage}
            onPress={() => void replaceSkillPackage()}
          >
            {t("agentSpace.skillReplacePackage")}
          </Button>
        </View>
        {files?.length ? (
          <View style={{ gap: 8 }}>
            {files.map((file) => (
              <View
                key={file.path}
                style={[
                  s.input,
                  {
                    minHeight: undefined,
                    gap: 4,
                    paddingVertical: 10,
                  },
                ]}
              >
                <Text selectable style={s.text}>
                  {file.path}
                </Text>
                <Text style={s.small}>
                  {skillFileKindLabel(locale, file.kind)} · {formatSkillFileSize(file.size)}
                </Text>
              </View>
            ))}
          </View>
        ) : (
          <View style={s.input}>
            <Text style={s.small}>{t("agentSpace.skillFilesEmpty")}</Text>
          </View>
        )}
      </View>
      {skillHasScripts(files) ? (
        <View style={[s.field, { gap: 8 }]}>
          <View style={s.between}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={s.fieldLabel}>{t("agentSpace.skillScriptsAllowedTitle")}</Text>
              <Text style={s.small}>{t("agentSpace.skillScriptsAllowedHint")}</Text>
            </View>
            <Toggle
              value={scriptsAllowed}
              label={t("agentSpace.skillScriptsAllowedTitle")}
              onValueChange={setScriptsAllowed}
            />
          </View>
        </View>
      ) : null}
      <Button
        primary
        disabled={!name.trim() || !instructions.trim()}
        onPress={() => {
          const input = { name, purpose, instructions, outputFormat, files, scriptsAllowed };
          if (library) saveLibrarySkill(input, skill?.id);
          else saveSkill(current.id, input, skill?.id);
          onSaved?.();
          onClose();
        }}
      >
        {t("agentSpace.saveSkill")}
      </Button>
    </View>
  );
}
