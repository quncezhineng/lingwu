import { CopilotKitProvider } from "@copilotkit/react-native/headless";
import * as AppleAuthentication from "expo-apple-authentication";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Platform,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import type { Section, Workspace } from "../../packages/domain/src";
import { AccountScreen } from "./src/account";
import { AgentMailHubScreen } from "./src/agent-mail-hub";
import { AgentProductShell } from "./src/agent-product";
import { AgentSpaceProvider } from "./src/agent-space";
import { AgentStatus, IdeasScreen } from "./src/agent-ui";
import { AgentWorkspaceProvider, useAgentWorkspace } from "./src/agent-workspace";
import {
  type AccountProfile,
  API_URL,
  type AuthMode,
  appleVerify,
  authConfig,
  createSession,
  LingWuApi,
  phoneRequest,
  phoneVerify,
  requestOtp,
  verifyOtp,
  wechatAuthorizeUrl,
} from "./src/api";
import { Text } from "./src/app-text";
import { checkForAppUpdate } from "./src/app-update";
import { CapabilityHubScreen } from "./src/capability-hub";
import { ChannelsProvider } from "./src/channels";
import { ChatScreen, WorkspaceTools } from "./src/chat";
import { ComputerDraftProvider } from "./src/computer-drafts";
import { Details, SettingsScreen } from "./src/details";
import { I18nProvider, useTranslation } from "./src/i18n";
import type { TranslationKey } from "./src/i18n/locales/en";
import { clearStorage, readStorage, writeStorage } from "./src/i18n/storage";
import { Bell, Menu, Search, Settings2 } from "./src/icons";
import { goBack, navigateTo, ROOT_NAVIGATION, type SectionNavigation } from "./src/navigation";
import { OrchestrationProvider } from "./src/orchestration";
import { PageHeader } from "./src/page-header";
import { PreferencesScreen } from "./src/preferences-screen";
import { BrowserScreen, CalendarScreen, FilesScreen, MailScreen } from "./src/screens";
import { GlobalSearchSheet } from "./src/search-sheet";
import { parseSharePath } from "./src/share-page-path";
import SharePageView from "./src/share-page-view";
import { ACCOUNT_NAV, BrandMark, ChatsColumn, MOBILE_NAV, Rail } from "./src/shell";
import { TaskHubScreen } from "./src/task-hub";
import { breakpoints, layout } from "./src/theme";
import { ThemeProvider, useTheme } from "./src/theme-provider";
import { ThreadsProvider, ThreadsSheet, useLingWuThread } from "./src/threads";
import { Toast, type ToastState } from "./src/toast";
import {
  Button,
  Card,
  colors,
  ErrorNotice,
  Field,
  fonts,
  IconButton,
  iconStroke,
  Mascot,
  radius,
  s,
  space,
  textScale,
  typography,
} from "./src/ui";
import { WatchlistHubScreen } from "./src/watchlist-hub";
import { WorkbenchScreen } from "./src/workbench";
import {
  type CapabilityHubIntent,
  type ComposerPrompt,
  type Detail,
  type PriceReminderIntent,
  useWorkspace,
  WorkspaceContext,
} from "./src/workspace";

/**
 * Web 端全局兜底：去掉浏览器输入控件默认的黄色 focus 边框（outline）。
 * 各输入框已在代码里按需单独关闭 outline；这里是最终保险，
 * 保证任何遗漏的 input/textarea 被鼠标点击聚焦时也不会出现默认黄框。
 */
if (Platform.OS === "web" && typeof document !== "undefined") {
  const noOutline = document.createElement("style");
  noOutline.textContent = "input:focus, textarea:focus, select:focus { outline: none; }";
  document.head.appendChild(noOutline);
}

/** 登录会话在本地持久化的键，刷新网页后据此恢复登录状态。 */
const SESSION_KEY = "lingwu.session";

// 移动端底部保留四个主入口，「我的」固定在最后。
const nav = [...MOBILE_NAV, ACCOUNT_NAV];
const titles: Partial<Record<Section, { titleKey: TranslationKey; subtitleKey: TranslationKey }>> =
  {
    today: { titleKey: "app.titleToday", subtitleKey: "app.subtitleToday" },
    watchlist: { titleKey: "app.titleWatchlist", subtitleKey: "app.subtitleWatchlist" },
    portfolio: { titleKey: "app.titlePortfolio", subtitleKey: "app.subtitlePortfolio" },
    notes: { titleKey: "app.titleNotes", subtitleKey: "app.subtitleNotes" },
    activity: { titleKey: "app.titleActivity", subtitleKey: "app.subtitleActivity" },
    ideas: { titleKey: "app.titleIdeas", subtitleKey: "app.subtitleIdeas" },
    goals: { titleKey: "app.titleGoals", subtitleKey: "app.subtitleGoals" },
    memories: { titleKey: "app.titleMemories", subtitleKey: "app.subtitleMemories" },
    apps: { titleKey: "app.titleApps", subtitleKey: "app.subtitleApps" },
    account: { titleKey: "app.titleAccount", subtitleKey: "app.subtitleAccount" },
    settings: { titleKey: "details.settingsTitle", subtitleKey: "details.settingsSubtitle" },
    connections: { titleKey: "app.titleConnections", subtitleKey: "app.subtitleConnections" },
    mail: { titleKey: "app.titleMail", subtitleKey: "app.subtitleMail" },
    "agent-mail": { titleKey: "agentMail.hubTitle", subtitleKey: "agentMail.hubDetail" },
    calendar: { titleKey: "app.titleCalendar", subtitleKey: "app.subtitleCalendar" },
    browser: { titleKey: "app.titleBrowser", subtitleKey: "app.subtitleBrowser" },
    files: { titleKey: "app.titleFiles", subtitleKey: "app.subtitleFiles" },
  };

/**
 * 从地址栏读取邀请码（`?invite=CODE`），仅在网页端有效。
 * 好友经邀请链接进入时地址栏会带上它，登录 / 注册请求透传给服务端，
 * 由服务端在「首次建档」时给邀请人发奖（见 apps/server/src/invite.ts）。
 */
function readInviteCode(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const code = new URLSearchParams(window.location.search).get("invite");
  return code?.trim() || undefined;
}

/** 应用入口：先挂载语言上下文，保证包含登录页在内的所有界面都可被翻译。 */
export default function App() {
  useEffect(() => {
    void checkForAppUpdate();
  }, []);
  // 分享链接（/s/:id）指向前端域名，浏览器直开时命中这里：跳过登录与工作区，
  // 直接渲染分享内容；原生端无 URL，识别结果恒为 none，不受影响。
  const sharePath =
    typeof window === "undefined"
      ? ({ kind: "none" } as const)
      : parseSharePath(window.location.pathname);
  // 分享页同样挂语言上下文：正文里的表格、图片占位等组件按当前语言取文案。
  if (sharePath.kind === "share")
    return (
      <ThemeProvider>
        <I18nProvider>
          <SharePageView id={sharePath.id} />
        </I18nProvider>
      </ThemeProvider>
    );
  // 链接被复制坏了：给一句明确提示，而不是退回工作区/登录页让人以为「链接点不开」。
  if (sharePath.kind === "broken")
    return (
      <ThemeProvider>
        <I18nProvider>
          <SharePageView id="" broken />
        </I18nProvider>
      </ThemeProvider>
    );
  return (
    <ThemeProvider>
      <I18nProvider>
        <Root />
      </I18nProvider>
    </ThemeProvider>
  );
}

const AUTH_CONCEPT_POINTS = [
  { number: "01", titleKey: "app.authPointWorkspace" },
  { number: "02", titleKey: "app.authPointFocus" },
  { number: "03", titleKey: "app.authPointWorkflow" },
] as const;

/**
 * 登录前的品牌叙事：桌面展开完整三点，移动端只保留精简开场。
 *
 * 排版按 TDesign 字阶 + 4px 栅格：字号与行高成 28/36、40/48 的规整阶梯，
 * 眉标—标题—说明—要点列表的区块间距收敛到 12 / 16 / 24 / 48 四档。
 */
function AuthWelcome({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  return (
    <View style={{ gap: compact ? space.md : space.xl }}>
      <View style={[s.row, { gap: space.xs }]}>
        <View
          style={{
            width: compact ? 14 : 18,
            height: 1,
            backgroundColor: colors.primary,
          }}
        />
        <Text
          style={[
            typography.eyebrow,
            {
              color: colors.primaryStrong,
              fontSize: textScale.markSmall.fontSize,
              lineHeight: compact ? 14 : 16,
            },
          ]}
        >
          {t("app.authConceptEyebrow")}
        </Text>
      </View>
      <View style={{ gap: compact ? space.xs : space.sm }}>
        <Text
          style={{
            color: colors.text,
            fontSize: compact ? textScale.headlineMedium.fontSize : 40,
            lineHeight: compact ? textScale.headlineMedium.lineHeight : 48,
            fontWeight: "500",
            letterSpacing: compact ? 0.2 : 0.5,
            fontFamily: fonts.serif,
            maxWidth: 540,
          }}
        >
          {t("app.authConceptTitleLead")}
          {"\n"}
          {t("app.authConceptTitle")}
        </Text>
        <Text
          style={[
            s.muted,
            {
              maxWidth: compact ? 360 : 500,
              fontSize: compact ? textScale.bodyMedium.fontSize : typography.body.fontSize,
              lineHeight: compact ? textScale.bodyMedium.lineHeight : typography.body.lineHeight,
            },
          ]}
        >
          {t("app.authConceptSubtitle")}
        </Text>
      </View>
      {!compact && (
        <View
          style={{
            gap: space.sm,
            maxWidth: 500,
            paddingTop: space.lg,
            borderTopWidth: 1,
            borderTopColor: colors.line,
          }}
        >
          {AUTH_CONCEPT_POINTS.map((point) => (
            <View key={point.number} style={{ flexDirection: "row", gap: space.sm }}>
              <Text
                style={[
                  typography.eyebrow,
                  textScale.markSmall,
                  {
                    minWidth: 24,
                    color: colors.faint,
                    lineHeight: textScale.bodySmall.lineHeight,
                    letterSpacing: 0,
                  },
                ]}
              >
                {point.number}
              </Text>
              <Text style={[typography.meta, { flex: 1, color: colors.text }]}>
                {t(point.titleKey)}
              </Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

/**
 * 登录入口。
 *
 * 服务端有两种登录方式：
 * - 账号模式（配置了 Supabase）：每个用户用邮箱注册/登录，各自的工作区数据互相隔离；
 * - 访问密钥模式（未配置 Supabase）：整个部署共用一个访问密钥，即单用户部署。
 * 具体用哪种由 /api/auth/config 决定，本地示例部署仍会直接打开工作区。
 */
function Root() {
  const { t } = useTranslation();
  const { theme } = useTheme();
  const { width } = useWindowDimensions();
  const [token, setToken] = useState(() => readStorage(SESSION_KEY) ?? "");
  const [authMode, setAuthMode] = useState<AuthMode | null>(null);
  const [accessKey, setAccessKey] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  /** 账号模式下的登录方式：邮箱验证码或手机验证码（后者需服务端启用短信）。 */
  const [loginMethod, setLoginMethod] = useState<"email" | "phone">("email");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  /** 邀请码：从地址栏 `?invite=` 读取一次，注册时透传给服务端用于给邀请人发奖。 */
  const [inviteCode] = useState(readInviteCode);
  /** 本部署开放的第三方登录入口，由 /api/auth/config 返回后决定渲染哪些按钮。 */
  const [providers, setProviders] = useState({
    wechatWebLogin: false,
    appleLogin: false,
    smsLogin: false,
  });
  /** 登录成功后持久化会话令牌，刷新网页后也能自动恢复登录状态。 */
  const applySession = useCallback((nextToken: string) => {
    writeStorage(SESSION_KEY, nextToken);
    setToken(nextToken);
  }, []);
  const connect = useCallback(
    async (key?: string) => {
      setBusy(true);
      setError("");
      try {
        const session = await createSession(key);
        applySession(session.token);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [applySession],
  );
  const signOut = useCallback(() => {
    clearStorage(SESSION_KEY);
    setToken("");
  }, []);
  /** 账号模式下请求发送验证码（邮箱走邮件、手机走短信）；成功后提示用户查收。 */
  const sendCode = useCallback(async () => {
    setSendingCode(true);
    setError("");
    try {
      if (loginMethod === "phone") await phoneRequest(phone);
      else await requestOtp(email);
      setCodeSent(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSendingCode(false);
    }
  }, [loginMethod, phone, email]);
  /** 账号模式下校验验证码登录，成功后 token 只属于当前用户。 */
  const submitAccount = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const session =
        loginMethod === "phone"
          ? await phoneVerify({ phone, code, ...(inviteCode ? { invite: inviteCode } : {}) })
          : await verifyOtp({ email, code, ...(inviteCode ? { invite: inviteCode } : {}) });
      applySession(session.token);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [loginMethod, phone, email, code, inviteCode, applySession]);
  /** Sign in with Apple：iOS 端唤起系统授权面板，拿到 identityToken 后交给服务端验签。 */
  const signInWithApple = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const credential = await AppleAuthentication.signInAsync({
        requestedScopes: [
          AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
          AppleAuthentication.AppleAuthenticationScope.EMAIL,
        ],
      });
      if (!credential.identityToken)
        throw new Error("Apple did not return an identity token. Try again.");
      const session = await appleVerify(credential.identityToken, inviteCode);
      applySession(session.token);
    } catch (e) {
      // 用户在系统面板点了取消：不是错误，静默返回即可。
      if ((e as { code?: string }).code === "ERR_REQUEST_CANCELED") return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [applySession, inviteCode]);
  /**
   * 微信扫码 / 公众号 H5 授权登录：向服务端换取授权地址后整页跳转，
   * 授权完成由服务端回调把令牌写进地址片段再跳回本站（仅网页端支持）。
   */
  const signInWithWeChat = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const redirect = `${window.location.origin}/`;
      const { url } = await wechatAuthorizeUrl("web", redirect, inviteCode);
      // 交给浏览器完成跳转，本页不再需要回到交互状态。
      window.location.assign(url);
    } catch (e) {
      setBusy(false);
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [inviteCode]);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const config = await authConfig();
        if (cancelled) return;
        setAuthMode(config.authMode);
        setProviders({
          wechatWebLogin: config.wechatWebLogin,
          appleLogin: config.appleLogin,
          smsLogin: config.smsLogin,
        });
        if (config.authMode === "access-key") await connect();
        else setBusy(false);
      } catch {
        if (cancelled) return;
        // 读不到配置时按访问密钥模式处理，保证本地开发仍能打开工作区。
        setAuthMode("access-key");
        await connect();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [connect]);
  // 网页端微信回调会带着 #token=... 跳回本站；在这里把令牌收下并清掉地址片段。
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    const next = params.get("token");
    if (!next) return;
    applySession(next);
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }, [applySession]);
  const accountMode = authMode === "supabase";
  const wideAuth = width >= 900;
  return (
    <SafeAreaProvider>
      <StatusBar style={theme === "dark" ? "light" : "dark"} />
      {token ? (
        <CopilotKitProvider
          runtimeUrl={`${API_URL}/api/copilotkit`}
          headers={{ Authorization: `Bearer ${token}` }}
        >
          <WorkspaceApp key={token} token={token} onSignOut={signOut} />
        </CopilotKitProvider>
      ) : (
        <SafeAreaView style={{ flex: 1, backgroundColor: colors.canvas }}>
          <ScrollView
            style={{ flex: 1, width: "100%" }}
            contentContainerStyle={{
              flexGrow: 1,
              justifyContent: "center",
              alignItems: "center",
              paddingHorizontal: wideAuth ? space.page : space.xl,
              paddingVertical: space.xxl,
            }}
            keyboardShouldPersistTaps="handled"
          >
            <View
              style={{
                width: "100%",
                maxWidth: wideAuth ? 1020 : 440,
                flexDirection: wideAuth ? "row" : "column",
                alignItems: "stretch",
                justifyContent: "center",
                gap: wideAuth ? space.hero : space.xl,
              }}
            >
              {wideAuth && (
                <View
                  style={{
                    flex: 1,
                    minWidth: 0,
                    paddingVertical: space.xxxl,
                    paddingRight: space.section,
                    borderRightWidth: 1,
                    borderRightColor: colors.line,
                    justifyContent: "space-between",
                    gap: space.section,
                  }}
                >
                  <View style={[s.row, { gap: space.tight }]}>
                    <BrandMark size={32} />
                    <Text
                      style={{
                        fontSize: typography.h1.fontSize,
                        lineHeight: typography.h1.lineHeight,
                        fontWeight: "600",
                        color: colors.text,
                        letterSpacing: 2.4,
                        fontFamily: fonts.serif,
                      }}
                    >
                      {t("common.agentName")}
                    </Text>
                  </View>
                  <AuthWelcome />
                </View>
              )}
              <View
                style={{
                  width: wideAuth ? 390 : "100%",
                  maxWidth: 440,
                  alignSelf: wideAuth ? "center" : "auto",
                  gap: space.xl,
                  alignItems: "stretch",
                }}
              >
                {!wideAuth && (
                  <View style={{ gap: space.md, marginBottom: space.hairline }}>
                    <View style={[s.row, { justifyContent: "center", gap: space.tight }]}>
                      <BrandMark size={29} />
                      <Text
                        style={{
                          fontSize: 20,
                          fontWeight: "600",
                          letterSpacing: 2.2,
                          color: colors.text,
                          fontFamily: fonts.serif,
                        }}
                      >
                        {t("common.agentName")}
                      </Text>
                    </View>
                    <AuthWelcome compact />
                  </View>
                )}
                <Card style={{ padding: space.xl, borderRadius: radius.medium }}>
                  <View
                    style={{
                      alignItems: "center",
                      gap: space.xs,
                      marginBottom: space.lg,
                    }}
                  >
                    <Mascot size={wideAuth ? 52 : 60} />
                    <Text
                      style={{
                        fontSize: 18,
                        lineHeight: 26,
                        fontWeight: "600",
                        color: colors.text,
                        textAlign: "center",
                        fontFamily: fonts.serif,
                      }}
                    >
                      {t(accountMode ? "app.signIn" : "app.openWorkspace")}
                    </Text>
                    <Text style={[s.small, { textAlign: "center", maxWidth: 300 }]}>
                      {t("app.welcomeSubtitle")}
                    </Text>
                  </View>
                  {authMode === null ? (
                    <ActivityIndicator color={colors.primary} />
                  ) : (
                    <>
                      <ErrorNotice error={error} />
                      {accountMode ? (
                        <>
                          {providers.smsLogin && (
                            <View style={[s.row, { gap: space.md }]}>
                              <Button
                                primary={loginMethod === "email"}
                                style={{ flex: 1 }}
                                onPress={() => {
                                  setLoginMethod("email");
                                  setCodeSent(false);
                                  setCode("");
                                }}
                              >
                                {t("app.signInWithEmail")}
                              </Button>
                              <Button
                                primary={loginMethod === "phone"}
                                style={{ flex: 1 }}
                                onPress={() => {
                                  setLoginMethod("phone");
                                  setCodeSent(false);
                                  setCode("");
                                }}
                              >
                                {t("app.signInWithPhone")}
                              </Button>
                            </View>
                          )}
                          {loginMethod === "phone" ? (
                            <Field
                              label={t("app.phoneLabel")}
                              value={phone}
                              onChangeText={setPhone}
                              autoCapitalize="none"
                              autoCorrect={false}
                              keyboardType="phone-pad"
                              placeholder={t("app.phonePlaceholder")}
                              nativeID="auth-phone"
                            />
                          ) : (
                            <Field
                              label={t("app.emailLabel")}
                              value={email}
                              onChangeText={setEmail}
                              autoCapitalize="none"
                              autoCorrect={false}
                              keyboardType="email-address"
                              placeholder={t("app.emailPlaceholder")}
                              nativeID="auth-email"
                            />
                          )}
                          <Button busy={sendingCode} onPress={() => void sendCode()}>
                            {t("app.sendCode")}
                          </Button>
                          {codeSent && (
                            <Text
                              style={[s.small, { textAlign: "center", marginTop: space.tight }]}
                            >
                              {t(
                                loginMethod === "phone" ? "app.phoneCodeSent" : "app.sendCodeSent",
                              )}
                            </Text>
                          )}
                          <View style={{ marginTop: space.md }}>
                            <Field
                              label={t("app.codeLabel")}
                              value={code}
                              onChangeText={setCode}
                              autoCapitalize="none"
                              autoCorrect={false}
                              keyboardType="number-pad"
                              placeholder={t("app.codePlaceholder")}
                              nativeID="auth-code"
                            />
                          </View>
                          <Button
                            primary
                            busy={busy}
                            disabled={!code}
                            onPress={() => void submitAccount()}
                          >
                            {t("app.signIn")}
                          </Button>
                          {(Platform.OS === "web" && providers.wechatWebLogin) ||
                          (Platform.OS === "ios" && providers.appleLogin) ? (
                            <View style={{ marginTop: space.xl, gap: space.md }}>
                              <View style={[s.row, { alignItems: "center", gap: space.md }]}>
                                <View
                                  style={{ flex: 1, height: 1, backgroundColor: colors.line }}
                                />
                                <Text style={s.small}>{t("app.orContinueWith")}</Text>
                                <View
                                  style={{ flex: 1, height: 1, backgroundColor: colors.line }}
                                />
                              </View>
                              {Platform.OS === "web" && providers.wechatWebLogin && (
                                <Button busy={busy} onPress={() => void signInWithWeChat()}>
                                  {t("app.signInWithWeChat")}
                                </Button>
                              )}
                              {Platform.OS === "ios" && providers.appleLogin && (
                                <AppleAuthentication.AppleAuthenticationButton
                                  buttonType={
                                    AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN
                                  }
                                  buttonStyle={
                                    AppleAuthentication.AppleAuthenticationButtonStyle.BLACK
                                  }
                                  cornerRadius={radius.medium}
                                  style={{ width: "100%", height: 44 }}
                                  onPress={() => void signInWithApple()}
                                />
                              )}
                            </View>
                          ) : null}
                        </>
                      ) : (
                        <>
                          <Field
                            label={t("app.accessKeyLabel")}
                            value={accessKey}
                            onChangeText={setAccessKey}
                            secureTextEntry
                            placeholder={t("app.accessKeyPlaceholder")}
                            nativeID="auth-access-key"
                          />
                          <Button
                            primary
                            busy={busy}
                            onPress={() => void connect(accessKey || undefined)}
                          >
                            {t("app.openWorkspace")}
                          </Button>
                          <Text style={[s.small, { marginTop: space.md, textAlign: "center" }]}>
                            {t("app.localWorkspaceHint", { url: API_URL })}
                          </Text>
                        </>
                      )}
                    </>
                  )}
                </Card>
              </View>
            </View>
          </ScrollView>
        </SafeAreaView>
      )}
    </SafeAreaProvider>
  );
}
function WorkspaceApp({ token, onSignOut }: { token: string; onSignOut: () => void }) {
  const { t } = useTranslation();
  const api = useMemo(() => new LingWuApi(token), [token]);
  const [workspace, setWorkspace] = useState<Workspace>();
  // 页面层级：section 为当前页，stack 记录进入当前页之前依次经过的页面，
  // 顶部「返回」据此回到上一级页面；对话页是根页面，栈空。
  const [{ section }, setNavigation] = useState<SectionNavigation>(ROOT_NAVIGATION);
  const [detail, setDetail] = useState<Detail>();
  const [reminderIntent, setReminderIntent] = useState<PriceReminderIntent>();
  const [capabilityHubIntent, setCapabilityHubIntent] = useState<CapabilityHubIntent>();
  const [toast, setToast] = useState<ToastState>();
  const [error, setError] = useState("");
  const [prompt, setPrompt] = useState<ComposerPrompt>();
  const refresh = useCallback(async () => {
    // 首屏只等 /api/workspace：它决定了整个界面能不能画出来。
    const snapshot = await api.request<Workspace>("/api/workspace");
    setWorkspace(snapshot);
    setError("");
    // 头像/昵称/邮箱是展示信息，单独再取一次。它要读远程用户档案（跨区网络往返），
    // 慢的时候会把首屏拖住，所以放到渲染之后再异步补，回来时只覆盖 profile 三个字段。
    void api
      .request<AccountProfile>("/api/auth/me")
      .then((account) => {
        const accountName =
          account?.displayName?.trim() || account?.email?.split("@")[0]?.trim() || undefined;
        setWorkspace((current) =>
          current
            ? {
                ...current,
                profile: {
                  name: accountName || current.profile.name,
                  email: account?.email?.trim() || current.profile.email,
                  avatarUrl: account?.avatarUrl ?? undefined,
                },
              }
            : current,
        );
      })
      .catch(() => undefined);
  }, [api]);
  /** 统一处理刷新失败：令牌过期/无效（401）时退回登录页，其余错误提示重试。 */
  const runRefresh = useCallback(() => {
    void refresh().catch((e) => {
      if ((e as { status?: number }).status === 401) onSignOut();
      else setError(String(e));
    });
  }, [refresh, onSignOut]);
  useEffect(() => {
    runRefresh();
  }, [runRefresh]);
  useEffect(() => {
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "active") runRefresh();
    });
    return () => listener.remove();
  }, [runRefresh]);
  useEffect(() => {
    if (!toast) return;
    // P2-3：统一 3.2s 自动消失
    const timer = setTimeout(() => setToast(undefined), 3200);
    return () => clearTimeout(timer);
  }, [toast]);
  const notify = useCallback(
    (message: string, action?: { label: string; onPress: () => void }) =>
      setToast({ text: message, action }),
    [],
  );
  /** 进入下一级页面：把当前页压栈，作为「返回」的目标。 */
  const navigate = useCallback(
    (next: Section) => setNavigation((state) => navigateTo(state, next)),
    [],
  );
  /** 返回上一级页面：回栈顶；没有上级时回到对话页（根页面）。 */
  const back = useCallback(() => setNavigation(goBack), []);
  /** 回到对话页并清空层级：用于「在对话里继续」这类明确的回家动作。 */
  const goHome = useCallback(() => setNavigation(ROOT_NAVIGATION), []);
  const open = useCallback((next: Detail) => setDetail(next), []);
  const close = useCallback(() => setDetail(undefined), []);
  const clearReminderIntent = useCallback(() => setReminderIntent(undefined), []);
  const requestPriceReminder = useCallback(
    (symbol: PriceReminderIntent["symbol"], quote?: PriceReminderIntent["quote"]) => {
      setDetail(undefined);
      setReminderIntent({ id: Date.now(), kind: "price", symbol, quote });
      navigate("goals");
    },
    [navigate],
  );
  const clearCapabilityHubIntent = useCallback(() => setCapabilityHubIntent(undefined), []);
  /** 从对话 / 频道的「管理连接器」等处跳转到「能力与市场」，并指定要打开的页签。 */
  const requestCapabilityHub = useCallback(
    (tab: CapabilityHubIntent["tab"]) => {
      setDetail(undefined);
      setCapabilityHubIntent({ id: Date.now(), tab });
      navigate("connections");
    },
    [navigate],
  );
  /** 退出登录：先让服务端作废令牌，再清空本地会话回到登录页。 */
  const signOut = useCallback(() => {
    void api.request("/api/auth/signout", {}).catch(() => undefined);
    onSignOut();
  }, [api, onSignOut]);
  const ask = useCallback(
    (text: string, attachmentIds?: readonly string[]) => {
      setPrompt({ id: Date.now(), text, attachmentIds });
      goHome();
    },
    [goHome],
  );
  /** 语义与 ask 相反：只预填输入框（含附件与技能预选），是否发送交由用户决定。 */
  const prefillPrompt = useCallback(
    (text: string, attachmentIds?: readonly string[], skillIds?: readonly string[]) => {
      setPrompt({ id: Date.now(), text, attachmentIds, skillIds, draft: true });
      // 预填后立刻切到对话：先关掉可能盖在上面的详情浮层，避免用户看不到输入框。
      setDetail(undefined);
      goHome();
    },
    [goHome],
  );
  if (!workspace)
    return (
      <SafeAreaView
        style={{
          flex: 1,
          backgroundColor: colors.canvas,
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          gap: 18,
        }}
      >
        <Mascot size={56} />
        {error ? (
          <>
            <ErrorNotice error={error} />
            <Button onPress={runRefresh}>{t("common.tryAgain")}</Button>
          </>
        ) : (
          <>
            <ActivityIndicator color={colors.primary} />
            <Text style={s.muted}>{t("app.openingWorkspace")}</Text>
          </>
        )}
      </SafeAreaView>
    );
  return (
    <WorkspaceContext.Provider
      value={{
        workspace,
        api,
        section,
        reminderIntent,
        navigate,
        back,
        refresh,
        open,
        close,
        requestPriceReminder,
        clearReminderIntent,
        capabilityHubIntent,
        requestCapabilityHub,
        clearCapabilityHubIntent,
        notify,
        ask,
        prefillPrompt,
      }}
    >
      <AgentWorkspaceProvider>
        <ComputerDraftProvider key={token}>
          <ThreadsProvider>
            <AgentSpaceProvider accountScope={token}>
              <ChannelsProvider>
                <OrchestrationProvider>
                  <AgentProductShell
                    detail={detail}
                    toast={toast}
                    clearToast={() => setToast(undefined)}
                    error={error}
                    prompt={prompt}
                    onSignOut={signOut}
                  />
                </OrchestrationProvider>
              </ChannelsProvider>
            </AgentSpaceProvider>
          </ThreadsProvider>
        </ComputerDraftProvider>
      </AgentWorkspaceProvider>
    </WorkspaceContext.Provider>
  );
}
// biome-ignore lint/correctness/noUnusedVariables: kept while native-only legacy surfaces migrate.
function WorkspaceShell({
  detail,
  toast,
  clearToast,
  error,
  prompt,
  onSignOut,
}: {
  detail?: Detail;
  toast?: ToastState;
  clearToast: () => void;
  error: string;
  prompt?: ComposerPrompt;
  onSignOut: () => void;
}) {
  const { workspace, section, navigate, open, close } = useWorkspace();
  const { t } = useTranslation();
  const { data } = useAgentWorkspace();
  const {
    selection,
    visited,
    loading: threadsLoading,
    error: threadsError,
    retry: retryThreads,
    enabled: richThreads,
  } = useLingWuThread();
  const [threadsOpen, setThreadsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const { width } = useWindowDimensions();
  const desktop = width >= breakpoints.desktop;

  // P2-1 快捷键（仅 Web）：⌘J 新分析、⌘K 全局搜索、Esc 关闭浮层。
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if (mod && key === "k") {
        event.preventDefault();
        setSearchOpen((value) => !value);
        return;
      }
      if (mod && key === "j") {
        event.preventDefault();
        navigate("chat");
        // 对话页监听该事件并聚焦输入框；输入法组合输入不受影响（仅带修饰键触发）。
        window.dispatchEvent(new Event("lingwu:focus-composer"));
        return;
      }
      if (event.key === "Escape") {
        if (searchOpen) {
          setSearchOpen(false);
          return;
        }
        if (threadsOpen) {
          setThreadsOpen(false);
          return;
        }
        if (detail) close();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [searchOpen, threadsOpen, detail, close, navigate]);
  // 工作台采用宽幅编辑画布，右侧信息轨由页面内部负责。
  const contentMax = desktop ? layout.contentMax : 760;
  const pending =
    (data?.notifications.filter((n) => !n.read).length || 0) +
    workspace.actions.filter((a) => a.status === "awaiting_review").length;
  const title = titles[section] || titles.apps;
  const Screen =
    section === "today"
      ? WorkbenchScreen
      : section === "watchlist" || section === "portfolio"
        ? WatchlistHubScreen
        : section === "mail"
          ? MailScreen
          : section === "agent-mail"
            ? AgentMailHubScreen
            : section === "calendar"
              ? CalendarScreen
              : section === "browser"
                ? BrowserScreen
                : section === "activity" || section === "goals"
                  ? TaskHubScreen
                  : section === "ideas"
                    ? IdeasScreen
                    : section === "memories"
                      ? PreferencesScreen
                      : section === "settings"
                        ? SettingsScreen
                        : CapabilityHubScreen;
  return (
    <>
      <WorkspaceTools />
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.canvas }} edges={["top", "bottom"]}>
        {/* 宽屏是「文本侧栏 + 工作区」，窄屏是单列加底部标签栏。 */}
        <View style={{ flex: 1, flexDirection: desktop ? "row" : "column" }}>
          {desktop && <Rail />}
          {desktop && section === "chat" && <ChatsColumn />}
          <View style={{ flex: 1, minWidth: 0 }}>
            <View
              style={{
                flex: 1,
                width: "100%",
                maxWidth: contentMax,
                alignSelf: "center",
              }}
            >
              {!desktop && (
                <View
                  style={{
                    height: layout.topBarMobile,
                    paddingTop: space.xxs,
                    marginHorizontal: space.lg,
                  }}
                >
                  <View style={{ position: "absolute", left: 0, top: 4 }}>
                    <View style={[s.row, { alignItems: "center", gap: 4 }]}>
                      <IconButton
                        icon={Menu}
                        label={t("app.openConversations")}
                        onPress={() => setThreadsOpen(true)}
                      />
                      {/* 移动端顶部搜索入口：紧跟左侧栏按钮。 */}
                      <IconButton
                        icon={Search}
                        label={t("search.title")}
                        onPress={() => setSearchOpen(true)}
                      />
                    </View>
                  </View>
                  <View
                    style={{
                      position: "absolute",
                      right: 0,
                      top: 4,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                    }}
                  >
                    {/* 移动端的「设置」入口：始终在顶栏显示，与通知按钮同级。 */}
                    <IconButton
                      icon={Settings2}
                      label={t("details.settingsTitle")}
                      onPress={() => navigate("settings")}
                    />
                    <View>
                      <IconButton
                        icon={Bell}
                        label={t("app.notificationsLabel", { count: pending })}
                        onPress={() => open({ type: "notifications" })}
                      />
                      {pending > 0 && (
                        <View
                          pointerEvents="none"
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: radius.full,
                            position: "absolute",
                            top: 8,
                            right: 9,
                            backgroundColor: colors.primary,
                          }}
                        />
                      )}
                    </View>
                  </View>
                </View>
              )}
              {desktop && (
                <View
                  style={{
                    height: layout.topBarDesktop,
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: space.xxxl,
                    backgroundColor: colors.canvas,
                  }}
                >
                  <View style={[s.row, { gap: 10, flex: 1 }]}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("app.goHome")}
                      onPress={() => navigate("today")}
                      hitSlop={6}
                      style={({ pressed }) => ({
                        minHeight: 32,
                        justifyContent: "center",
                        paddingHorizontal: 4,
                        marginHorizontal: -4,
                        borderRadius: radius.control,
                        backgroundColor: pressed ? colors.overlay1 : "transparent",
                      })}
                    >
                      <Text style={{ fontSize: 11, color: colors.muted }}>
                        {t("common.agentName")}
                      </Text>
                    </Pressable>
                    <Text style={{ fontSize: 11, color: colors.lineStrong }}>/</Text>
                    <Text style={{ fontSize: 11, color: colors.muted, fontWeight: "500" }}>
                      {section === "chat"
                        ? t("app.navChat")
                        : section === "watchlist" || section === "portfolio"
                          ? t("app.navWatchlist")
                          : section === "notes"
                            ? `${t("app.navFiles")} / ${t("app.titleNotes")}`
                            : title
                              ? t(title.titleKey)
                              : t("app.navApps")}
                    </Text>
                  </View>
                  <View style={[s.row, { gap: 8 }]}>
                    <View
                      style={[
                        s.row,
                        {
                          gap: 6,
                          marginRight: 7,
                          paddingHorizontal: 8,
                          height: 24,
                          borderRadius: radius.full,
                          borderWidth: 1,
                          borderColor: colors.line,
                          backgroundColor: colors.paper,
                        },
                      ]}
                    >
                      <View
                        style={{
                          width: 5,
                          height: 5,
                          borderRadius: radius.full,
                          backgroundColor: colors.success,
                        }}
                      />
                      <Text style={{ fontSize: 9, color: colors.faint }}>
                        {t("workbench.synced")}
                      </Text>
                    </View>
                    <IconButton
                      icon={Search}
                      label={t("search.title")}
                      onPress={() => setSearchOpen(true)}
                    />
                    <View>
                      <IconButton
                        icon={Bell}
                        label={t("app.notificationsLabel", { count: pending })}
                        onPress={() => open({ type: "notifications" })}
                      />
                      {pending > 0 && (
                        <View
                          pointerEvents="none"
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: radius.full,
                            position: "absolute",
                            top: 8,
                            right: 9,
                            backgroundColor: colors.primary,
                          }}
                        />
                      )}
                    </View>
                  </View>
                </View>
              )}
              <View style={{ flex: 1, minHeight: 0 }}>
                {section !== "chat" && (
                  <ScrollView
                    key={section}
                    showsVerticalScrollIndicator={false}
                    contentContainerStyle={{
                      paddingHorizontal: desktop ? space.page : space.pageMobile,
                      paddingTop: desktop ? space.lg : space.md,
                      paddingBottom: desktop ? space.section : space.xxl,
                    }}
                    keyboardShouldPersistTaps="handled"
                  >
                    {section !== "today" &&
                      section !== "activity" &&
                      section !== "files" &&
                      section !== "notes" &&
                      section !== "goals" && (
                        <PageHeader
                          title={title ? t(title.titleKey) : ""}
                          description={title ? t(title.subtitleKey) : undefined}
                          compact={!desktop}
                        />
                      )}
                    <ErrorNotice error={error} />
                    {section === "account" ? (
                      <AccountScreen onSignOut={onSignOut} />
                    ) : section === "files" || section === "notes" ? (
                      <FilesScreen initialSection={section === "notes" ? "notes" : "files"} />
                    ) : (
                      <Screen />
                    )}
                  </ScrollView>
                )}
                <View
                  style={{
                    display: section === "chat" ? "flex" : "none",
                    flex: 1,
                    paddingHorizontal: desktop ? space.page : space.md,
                  }}
                >
                  <AgentStatus />
                  {richThreads ? (
                    <>
                      <ErrorNotice error={threadsError} />
                      {threadsError ? (
                        <Button onPress={retryThreads}>{t("app.retryMainChat")}</Button>
                      ) : threadsLoading ? (
                        <ActivityIndicator color={colors.primary} />
                      ) : null}
                      {/* visited 由 ThreadsProvider 维护（去重追加），但并发/重试下仍会
                          出现瞬时重复 id，这里按 id 先去重再渲染，避免 React 重复 key 告警。 */}
                      {[...new Map(visited.map((t) => [t.id, t])).values()].map((thread) => (
                        <View
                          key={thread.id}
                          style={{ display: selection.id === thread.id ? "flex" : "none", flex: 1 }}
                        >
                          <ChatScreen
                            thread={thread}
                            active={section === "chat" && selection.id === thread.id}
                            prompt={selection.id === thread.id ? prompt : undefined}
                          />
                        </View>
                      ))}
                    </>
                  ) : (
                    <ChatScreen prompt={prompt} active={section === "chat"} />
                  )}
                </View>
              </View>
              {!desktop && (
                <View
                  style={{
                    paddingHorizontal: 10,
                    paddingTop: 5,
                    paddingBottom: 7,
                    alignItems: "center",
                    borderTopWidth: 1,
                    borderTopColor: colors.line,
                    backgroundColor: colors.paper,
                  }}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      width: "100%",
                      maxWidth: 560,
                    }}
                  >
                    {nav.map((item) => {
                      const active =
                        section === item.id ||
                        (item.id === "watchlist" && section === "portfolio") ||
                        (item.id === "activity" && section === "goals") ||
                        (item.id === "today" && ["watchlist", "portfolio"].includes(section)) ||
                        (item.id === "files" && section === "notes") ||
                        (item.id === "account" &&
                          ["memories", "apps", "connections"].includes(section));
                      return (
                        <Pressable
                          key={item.id}
                          accessibilityRole="tab"
                          accessibilityLabel={t(item.labelKey)}
                          accessibilityState={{ selected: active }}
                          onPress={() => navigate(item.id)}
                          style={({ pressed }) => ({
                            position: "relative",
                            flex: 1,
                            minHeight: layout.bottomNav - 12,
                            alignItems: "center",
                            justifyContent: "center",
                            gap: 4,
                            backgroundColor: pressed ? colors.surface : "transparent",
                          })}
                        >
                          {active && (
                            <View
                              pointerEvents="none"
                              style={{
                                position: "absolute",
                                top: -1,
                                width: 18,
                                height: 2,
                                borderRadius: radius.full,
                                backgroundColor: colors.primary,
                              }}
                            />
                          )}
                          <item.icon
                            size={20}
                            strokeWidth={active ? iconStroke.nav : iconStroke.tab}
                            color={active ? colors.primary : colors.faint}
                          />
                          <Text
                            numberOfLines={1}
                            style={{
                              fontSize: typography.eyebrow.fontSize,
                              fontWeight: active ? "600" : "500",
                              color: active ? colors.primaryStrong : colors.faint,
                            }}
                          >
                            {t(item.labelKey)}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              )}
            </View>
          </View>
        </View>
        <Toast toast={toast} onDismiss={clearToast} />
        {threadsOpen && <ThreadsSheet onClose={() => setThreadsOpen(false)} />}
        {searchOpen && <GlobalSearchSheet onClose={() => setSearchOpen(false)} />}
        {detail && (
          <Details
            key={
              detail.type === "task"
                ? detail.taskId
                : detail.type === "goal"
                  ? detail.goalId
                  : detail.type === "file"
                    ? detail.file.id
                    : detail.type === "browser"
                      ? detail.browser.id
                      : detail.type === "mail"
                        ? detail.mail.id
                        : detail.type === "review"
                          ? detail.action.id
                          : detail.type === "email"
                            ? JSON.stringify(detail.draft)
                            : detail.type === "event"
                              ? detail.event?.id || "event-new"
                              : detail.type === "artifact"
                                ? detail.artifact.id
                                : detail.type
            }
            detail={detail}
          />
        )}
      </SafeAreaView>
    </>
  );
}
