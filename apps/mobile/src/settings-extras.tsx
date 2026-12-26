/**
 * 设置页的「关于与支持」三个浮层：意见反馈、联系我们、关于我们。
 *
 * 三者都是设置页里的独立入口，点开后各自弹一个浮层（`Sheet`），由
 * `Details` 依 `Detail` 类型分发到这里。抽到同一个文件的理由：
 * 它们同属「应用信息 / 用户支持」这一簇，文案与样式高度一致，改品牌信息时一处即可。
 *
 * 意见反馈会真正落到后端（`POST /api/feedback`）；附图走统一的文件导入接口，
 * 只把导入后的文件 id 作为引用随反馈一起保存，不重复上传图片本体。
 */
import { useState } from "react";
import { Image, Linking, Pressable, View } from "react-native";
import appJson from "../app.json";
import { Text, TextInput } from "./app-text";
import { pickAndUploadImage } from "./file-upload";
import { useTranslation } from "./i18n";
import { ArrowUpRight, Info, MessageCircle, MessageCircleQuestion, Plus, X } from "./icons";
import { Button, Card, colors, ErrorNotice, radius, Sheet, s, space, typography } from "./ui";
import { useWorkspace } from "./workspace";

/** 应用版本号直接读 app.json，避免为此新增运行时依赖（tsconfig 已开启 resolveJsonModule）。 */
const APP_VERSION = appJson.expo.version;

/**
 * 「协议与隐私」的目标地址。当前项目还没有对外发布的协议页，这里先用一个占位地址，
 * 等正式的协议页上线后替换即可（与群二维码占位图同属待替换项）。
 */
const LEGAL_URL = "https://lingwu.xyz/legal";

/** 与后端 `createFeedbackSchema` 保持一致的字数与附图上限。 */
const MIN_CONTENT = 10;
const MAX_CONTENT = 500;
const MAX_IMAGES = 9;

const FEEDBACK_CATEGORIES = [
  { id: "feature", labelKey: "support.feedbackCategoryFeature" },
  { id: "bug", labelKey: "support.feedbackCategoryBug" },
  { id: "other", labelKey: "support.feedbackCategoryOther" },
] as const;

type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number]["id"];

/** 已上传的附图：`id` 用于随反馈提交，`url` 是带签名的读图地址，用于渲染缩略图。 */
type AttachedImage = { id: string; url: string };

/** 意见反馈浮层：分类 + 正文（10-500 字）+ 附图（最多 9 张）+ 联系方式。 */
export function FeedbackSheet() {
  const { t } = useTranslation();
  const { api, close, notify } = useWorkspace();
  const [category, setCategory] = useState<FeedbackCategory>("feature");
  const [content, setContent] = useState("");
  const [images, setImages] = useState<AttachedImage[]>([]);
  const [contact, setContact] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const trimmed = content.trim();
  const canSubmit = trimmed.length >= MIN_CONTENT && busy === "";

  /** 选一张图片并导入工作区，成功后记下文件 id 与签名读图地址；达到上限时给提示而不是静默忽略。 */
  const addImage = async () => {
    if (busy) return;
    if (images.length >= MAX_IMAGES) {
      setError(t("support.feedbackImageLimit"));
      return;
    }
    setBusy("image");
    setError("");
    try {
      const artifact = await pickAndUploadImage(api);
      if (artifact) setImages((current) => [...current, { id: artifact.id, url: artifact.url }]);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy("");
    }
  };

  const submit = async () => {
    if (busy || trimmed.length < MIN_CONTENT) return;
    setBusy("submit");
    setError("");
    try {
      await api.request(
        "/api/feedback",
        {
          category,
          content: trimmed,
          images: images.map((image) => image.id),
          ...(contact.trim() ? { contact: contact.trim() } : {}),
        },
        "POST",
      );
      notify(t("support.feedbackSubmitted"));
      close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy("");
    }
  };

  return (
    <Sheet
      title={t("support.feedbackTitle")}
      subtitle={t("support.feedbackSubtitle")}
      onClose={close}
    >
      <View style={{ gap: 20 }}>
        <View style={{ flexDirection: "row", gap: 8 }}>
          {FEEDBACK_CATEGORIES.map((item) => {
            const active = item.id === category;
            return (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => setCategory(item.id)}
                style={({ pressed }) => [
                  {
                    flex: 1,
                    minHeight: 38,
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: radius.default,
                    borderWidth: 1,
                    borderColor: active ? colors.primaryStrong : colors.line,
                    backgroundColor: active ? colors.overlay1 : colors.surface,
                  },
                  pressed && { opacity: 0.85 },
                ]}
              >
                <Text
                  style={[
                    s.text,
                    {
                      fontWeight: active ? "600" : "400",
                      color: active ? colors.text : colors.muted,
                    },
                  ]}
                >
                  {t(item.labelKey)}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={{ gap: 6 }}>
          <TextInput
            multiline
            value={content}
            onChangeText={setContent}
            maxLength={MAX_CONTENT}
            placeholder={t("support.feedbackPlaceholder")}
            placeholderTextColor={colors.muted}
            accessibilityLabel={t("support.feedbackPlaceholder")}
            style={{
              minHeight: 140,
              textAlignVertical: "top",
              borderWidth: 1,
              borderColor: colors.line,
              borderRadius: radius.default,
              paddingHorizontal: space.md,
              paddingVertical: space.sm,
              fontSize: 14,
              lineHeight: 22,
              color: colors.text,
              fontFamily: typography.body.fontFamily,
            }}
          />
          <Text style={[s.small, { alignSelf: "flex-end" }]}>
            {content.length}/{MAX_CONTENT}
          </Text>
        </View>

        <View style={{ gap: 10 }}>
          <Text style={s.label}>{t("support.feedbackImagesLabel")}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("support.feedbackImagesLabel")}
              onPress={() => void addImage()}
              disabled={busy !== ""}
              style={({ pressed }) => [
                {
                  width: 72,
                  height: 72,
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 2,
                  borderRadius: radius.default,
                  borderWidth: 1,
                  borderStyle: "dashed",
                  borderColor: colors.line,
                  backgroundColor: colors.surface,
                },
                pressed && { opacity: 0.85 },
              ]}
            >
              <Plus size={18} color={colors.muted} />
              <Text style={s.small}>
                {images.length}/{MAX_IMAGES}
              </Text>
            </Pressable>
            {images.map((image) => (
              <View key={image.id} style={{ width: 72, height: 72 }}>
                <Image
                  accessibilityLabel={t("support.feedbackImageThumbnail")}
                  source={{ uri: api.url(image.url) }}
                  resizeMode="cover"
                  style={{
                    width: 72,
                    height: 72,
                    borderRadius: radius.default,
                    borderWidth: 1,
                    borderColor: colors.line,
                    backgroundColor: colors.surface,
                  }}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("support.feedbackImageRemove")}
                  hitSlop={8}
                  onPress={() =>
                    setImages((current) => current.filter((item) => item.id !== image.id))
                  }
                  style={({ pressed }) => ({
                    position: "absolute",
                    top: -8,
                    right: -8,
                    width: 22,
                    height: 22,
                    borderRadius: 11,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: colors.text,
                    borderWidth: 2,
                    borderColor: colors.paper,
                    opacity: pressed ? 0.8 : 1,
                  })}
                >
                  <X size={12} strokeWidth={2.4} color={colors.paper} />
                </Pressable>
              </View>
            ))}
            {busy === "image" && <Text style={s.small}>{t("support.feedbackImageUploading")}</Text>}
          </View>
        </View>

        <View style={{ gap: 6 }}>
          <Text style={s.label}>{t("support.feedbackContactLabel")}</Text>
          <TextInput
            value={contact}
            onChangeText={setContact}
            placeholder={t("support.feedbackContactPlaceholder")}
            placeholderTextColor={colors.muted}
            accessibilityLabel={t("support.feedbackContactLabel")}
            autoCapitalize="none"
            autoCorrect={false}
            style={{
              minHeight: 44,
              borderWidth: 1,
              borderColor: colors.line,
              borderRadius: radius.default,
              paddingHorizontal: space.md,
              fontSize: 14,
              color: colors.text,
              fontFamily: typography.body.fontFamily,
            }}
          />
          <Text style={s.small}>{t("support.feedbackContactHint")}</Text>
        </View>

        {trimmed.length > 0 && trimmed.length < MIN_CONTENT && (
          <Text style={[s.small, { color: colors.danger }]}>{t("support.feedbackTooShort")}</Text>
        )}
        <ErrorNotice error={error} />

        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 10 }}>
          <Button variant="outline" disabled={busy !== ""} onPress={close}>
            {t("support.feedbackCancel")}
          </Button>
          <Button disabled={!canSubmit} busy={busy === "submit"} onPress={() => void submit()}>
            {t("support.feedbackSubmit")}
          </Button>
        </View>
      </View>
    </Sheet>
  );
}

/** 联系我们浮层：一张卡片展示用户群名称与入群二维码。 */
export function ContactSheet() {
  const { t } = useTranslation();
  const { close } = useWorkspace();
  return (
    <Sheet
      title={t("support.contactTitle")}
      subtitle={t("support.contactSubtitle")}
      onClose={close}
    >
      <View style={{ gap: 16 }}>
        <Card style={{ alignItems: "center", gap: 16, paddingVertical: 24 }}>
          <Text style={[s.text, { fontWeight: "600" }]}>{t("support.contactGroupName")}</Text>
          <Image
            accessibilityLabel={t("support.contactGroupName")}
            // 占位图：正式的群二维码上线后替换 assets/wechat-group-qr.png 即可，无需改代码。
            source={require("../assets/wechat-group-qr.png")}
            resizeMode="contain"
            style={{ width: 220, height: 220 }}
          />
        </Card>
        <Text style={[s.small, { textAlign: "center" }]}>{t("support.contactScanHint")}</Text>
      </View>
    </Sheet>
  );
}

/** 关于我们浮层：品牌信息 + 版本号 + 协议与隐私入口。 */
export function AboutSheet() {
  const { t } = useTranslation();
  const { close } = useWorkspace();
  const openLegal = () => {
    void Linking.openURL(LEGAL_URL).catch(() => {});
  };
  return (
    <Sheet title={t("support.aboutTitle")} onClose={close}>
      <View style={{ gap: 20 }}>
        <View style={{ alignItems: "center", gap: 8, paddingVertical: 8 }}>
          <Image
            accessibilityLabel={t("common.agentName")}
            source={require("../assets/logo.png")}
            resizeMode="contain"
            style={{ width: 72, height: 72 }}
          />
          <Text style={s.heading}>{t("common.agentName")}</Text>
          <Text style={s.small}>{t("support.aboutTagline")}</Text>
        </View>

        <Card style={{ paddingVertical: 18 }}>
          <View style={[s.between, { gap: 12 }]}>
            <Text style={s.text}>{t("support.aboutVersion")}</Text>
            <Text style={[s.text, { color: colors.muted }]}>{APP_VERSION}</Text>
          </View>
        </Card>

        <Card style={{ paddingVertical: 18 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("support.aboutLegal")}
            onPress={openLegal}
            style={({ pressed }) => [s.between, { gap: 12 }, pressed && { opacity: 0.7 }]}
          >
            <Text style={s.text}>{t("support.aboutLegal")}</Text>
            <View style={[s.row, { gap: 6 }]}>
              <Text style={[s.text, { color: colors.primaryStrong }]}>
                {t("support.aboutLegalAction")}
              </Text>
              <ArrowUpRight size={15} color={colors.primaryStrong} />
            </View>
          </Pressable>
        </Card>
      </View>
    </Sheet>
  );
}

/** 供设置页入口行复用的图标，集中在这里避免与其它文件的图标导入耦合。 */
export const SUPPORT_ICONS = {
  feedback: MessageCircleQuestion,
  contact: MessageCircle,
  about: Info,
} as const;
