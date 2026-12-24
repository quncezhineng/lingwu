import { Button, Text, View } from "@tarojs/components";
import Taro, { useLoad } from "@tarojs/taro";
import { useCallback, useState } from "react";
import { authConfig, loginErrorMessage, me, wechatLogin } from "../../api/auth";
import { clearToken, readToken } from "../../api/session";
import "./index.scss";

type Phase = "checking" | "ready" | "disabled" | "unreachable";

function enterChat() {
  void Taro.reLaunch({ url: "/pages/chat/index" });
}

export default function LoginPage() {
  const [phase, setPhase] = useState<Phase>("checking");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const bootstrap = useCallback(async () => {
    setPhase("checking");
    setError(null);
    try {
      const config = await authConfig();
      if (!config.wechatLogin) {
        setPhase("disabled");
        return;
      }
      if (readToken()) {
        try {
          await me({ skipAuthRedirect: true });
          enterChat();
          return;
        } catch {
          clearToken();
        }
      }
      setPhase("ready");
    } catch {
      setPhase("unreachable");
    }
  }, []);

  useLoad(() => {
    void bootstrap();
  });

  const handleLogin = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await wechatLogin();
      enterChat();
    } catch (cause) {
      setError(loginErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View className="login">
      <View className="login__hero">
        <View className="login__logo">
          <Text className="login__logo-text">灵</Text>
        </View>
        <Text className="login__title">灵悟</Text>
        <Text className="login__subtitle">你的 AI 投研搭档</Text>
      </View>

      <View className="login__panel">
        {phase === "checking" ? <Text className="login__hint">正在检查登录状态…</Text> : null}
        {phase === "ready" ? (
          <>
            <Button
              className="login__button"
              loading={busy}
              disabled={busy}
              onClick={() => void handleLogin()}
            >
              微信一键登录
            </Button>
            {error ? <Text className="login__error">{error}</Text> : null}
            <Text className="login__note">使用微信身份进入你的灵悟工作区</Text>
          </>
        ) : null}
        {phase === "disabled" ? (
          <Text className="login__hint">
            当前服务未开启微信登录，请在部署端配置 WECHAT_APP_ID 与 WECHAT_APP_SECRET。
          </Text>
        ) : null}
        {phase === "unreachable" ? (
          <>
            <Text className="login__hint">无法连接服务，请检查网络后重试。</Text>
            <Button className="login__button login__button--ghost" onClick={() => void bootstrap()}>
              重试
            </Button>
          </>
        ) : null}
      </View>

      <Text className="login__footer">灵悟 · 连接数据与智能体</Text>
    </View>
  );
}
