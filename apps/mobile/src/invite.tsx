/**
 * 头像菜单「邀请好友」浮层：展示我的专属邀请码与邀请链接，并汇总邀请战绩。
 *
 * 数据全部来自 `GET /api/invite`（服务端惰性生成邀请码 + 统计）。
 * 好友通过邀请链接进入并首次注册后，邀请人自动获得积分（见服务端 `invite.ts`）；
 * 本页只负责展示与「复制 / 分享」，复制能力复用 `message-share.ts`，
 * 与消息操作栏共享同一套 Web / 原生降级逻辑。
 */
import { useEffect, useState } from "react";
import { View } from "react-native";
import { Text } from "./app-text";
import { useTranslation } from "./i18n";
import { Copy, Share2 } from "./icons";
import { copyText, shareText } from "./message-share";
import { formatCredits } from "./subscription";
import { Button, Card, colors, ErrorNotice, Sheet, s } from "./ui";
import { useWorkspace } from "./workspace";

/** 与服务端 `InviteService.view` 对齐的响应结构。 */
interface InviteView {
  code: string;
  link: string;
  /** 每成功邀请一位新用户可得的积分（由服务端下发，避免前后端各写一份）。 */
  reward: number;
  invited: number;
  credits: number;
}

/** 每成功邀请一位新用户的积分兜底值，仅在接口返回前用于文案占位。 */
const FALLBACK_REWARD = 500;

export function InviteSheet() {
  const { t } = useTranslation();
  const { api, close, notify } = useWorkspace();
  const [view, setView] = useState<InviteView>();
  const [error, setError] = useState("");
  /** 进行中的动作（"code" | "link" | "share"），用于按钮防重与加载态。 */
  const [busy, setBusy] = useState("");

  useEffect(() => {
    let alive = true;
    api
      .request<InviteView>("/api/invite")
      .then((payload) => {
        if (alive) setView(payload);
      })
      .catch(() => {
        // 接口失败只影响本浮层，不影响账号菜单；提示用户稍后再试即可。
        if (alive) setError(t("subscription.inviteError"));
      });
    return () => {
      alive = false;
    };
  }, [api, t]);

  /** 复制一段文本，成功弹「已复制」，失败提示手动复制。 */
  const copy = async (text: string, action: string) => {
    if (busy) return;
    setBusy(action);
    setError("");
    try {
      await copyText(text);
      notify(t("subscription.inviteCopied"));
    } catch {
      setError(t("subscription.inviteCopyFailed"));
    } finally {
      setBusy("");
    }
  };

  /** 分享邀请链接；Web 不支持系统分享面板时降级为复制并提示。 */
  const share = async () => {
    if (busy || !view) return;
    setBusy("share");
    setError("");
    try {
      const result = await shareText(view.link);
      if (result === "copied") notify(t("subscription.inviteCopied"));
    } catch {
      setError(t("subscription.inviteCopyFailed"));
    } finally {
      setBusy("");
    }
  };

  const reward = view?.reward ?? FALLBACK_REWARD;

  return (
    <Sheet
      title={t("subscription.inviteTitle")}
      subtitle={t("subscription.inviteSubtitle", { count: reward })}
      onClose={close}
    >
      <View style={{ gap: 16 }}>
        <ErrorNotice error={error} />

        {/* 邀请码：大号可读 + 一键复制 */}
        <Card style={{ gap: 12 }}>
          <Text style={s.label}>{t("subscription.inviteCodeLabel")}</Text>
          <View style={[s.between, { gap: 12 }]}>
            <Text
              selectable
              style={{ fontSize: 22, fontWeight: "600", letterSpacing: 2, color: colors.heading }}
            >
              {view?.code ?? "——"}
            </Text>
            <Button
              icon={Copy}
              disabled={!view}
              busy={busy === "code"}
              onPress={() => view && copy(view.code, "code")}
            >
              {t("subscription.inviteCopyCode")}
            </Button>
          </View>
        </Card>

        {/* 邀请链接：展示 + 复制 / 分享 */}
        <Card style={{ gap: 12 }}>
          <Text style={s.label}>{t("subscription.inviteLinkLabel")}</Text>
          <Text numberOfLines={1} style={[s.small, { color: colors.text }]}>
            {view?.link ?? "——"}
          </Text>
          <View style={[s.row, { gap: 10, flexWrap: "wrap" }]}>
            <Button
              variant="outline"
              icon={Copy}
              disabled={!view}
              busy={busy === "link"}
              onPress={() => view && copy(view.link, "link")}
            >
              {t("subscription.inviteCopyLink")}
            </Button>
            <Button icon={Share2} disabled={!view} busy={busy === "share"} onPress={share}>
              {t("subscription.inviteShare")}
            </Button>
          </View>
        </Card>

        {/* 邀请战绩：已邀请人数 + 累计获得积分 */}
        <Card style={{ gap: 14 }}>
          <View style={[s.row, { gap: 24 }]}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={s.label}>{t("subscription.inviteStatInvited")}</Text>
              <Text style={{ fontSize: 22, fontWeight: "600", color: colors.heading }}>
                {view ? String(view.invited) : "—"}
              </Text>
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={s.label}>{t("subscription.inviteStatCredits")}</Text>
              <Text style={{ fontSize: 22, fontWeight: "600", color: colors.heading }}>
                {view ? formatCredits(view.credits) : "—"}
              </Text>
            </View>
          </View>
          {view && view.invited === 0 && (
            <Text style={s.small}>{t("subscription.inviteStatsEmpty")}</Text>
          )}
        </Card>

        <Text style={s.small}>{t("subscription.inviteRule")}</Text>
      </View>
    </Sheet>
  );
}
