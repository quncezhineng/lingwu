import { randomUUID } from "node:crypto";
import { localDateTime } from "../../../packages/domain/src/date-time.ts";
import type {
  ActionProposal,
  ActivityEntry,
  Artifact,
  BrowserSession,
  CalendarEvent,
  CapabilityInstall,
  Deliverable,
  GoogleActionInput,
  Mail,
  ResearchSpace,
  Workspace,
} from "../../../packages/domain/src/index.ts";
import { GoogleClient } from "../../../packages/integrations/src/google.ts";
import { createSamplePdf } from "../../../packages/integrations/src/pdf.ts";
import type { ActionService } from "./actions.ts";
import { agentConfigured } from "./agent.ts";
import type { Config } from "./config.ts";
import type { Store } from "./db.ts";
import { AppError } from "./errors.ts";
import type { Files } from "./files.ts";
import type { GoogleAuth } from "./google-auth.ts";
import { ModelSettingsService } from "./model-settings.ts";

export class WorkspaceService {
  readonly models: ModelSettingsService;
  private seeding = new Map<string, Promise<void>>();
  constructor(
    private readonly db: Store,
    private readonly config: Config,
    private readonly files: Files,
    private readonly googleAuth: GoogleAuth,
  ) {
    this.models = new ModelSettingsService(db, config);
  }
  google(owner: string, connectionId?: string) {
    return new GoogleClient({
      getAccessToken: () => this.googleAuth.accessToken(owner, connectionId),
    });
  }
  async connection(owner: string) {
    if (this.config.mode === "sample") {
      const value = await this.db.get<{ enabled: boolean; connectionId?: string }>(
        owner,
        "settings",
        "google",
      );
      return value?.enabled === false
        ? null
        : { id: value?.connectionId ?? "sample-google", account: "alex@example.com" };
    }
    const tokens = await this.googleAuth.tokens(owner);
    return tokens ? { id: tokens.connectionId, account: tokens.account } : null;
  }
  async connected(owner: string) {
    return this.config.mode === "sample"
      ? (await this.db.get<{ enabled: boolean }>(owner, "settings", "google"))?.enabled !== false
      : Boolean(await this.googleAuth.tokens(owner));
  }
  installedCapabilities(owner: string) {
    return this.db.list<CapabilityInstall>(owner, "capability-installs");
  }
  /**
   * Persist a user's marketplace choice independently from whether the
   * connector is currently reachable. Reinstalling is idempotent.
   */
  async setCapabilityInstalled(
    owner: string,
    id: string,
    type: CapabilityInstall["type"],
    installed: boolean,
  ): Promise<CapabilityInstall[]> {
    if (installed) {
      const current = await this.db.get<CapabilityInstall>(owner, "capability-installs", id);
      if (!current || current.type !== type)
        await this.db.put(owner, "capability-installs", {
          id,
          type,
          installedAt: current?.installedAt ?? new Date().toISOString(),
        });
    } else {
      await this.db.remove(owner, "capability-installs", id);
    }
    return this.installedCapabilities(owner);
  }
  async calendars(owner: string) {
    const connection = await this.connection(owner);
    if (!connection) return [];
    if (this.config.mode === "sample")
      return [
        {
          id: "primary",
          name: "Personal",
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          accessRole: "owner",
        },
      ];
    return this.google(owner, connection.id).listCalendars();
  }
  async events(
    owner: string,
    options: { calendarId?: string; timeMin?: string; timeMax?: string } = {},
  ) {
    return (await this.eventsPage(owner, options))?.events ?? [];
  }
  /** A missing connection is distinct from a connected calendar with no events. */
  async eventsPage(
    owner: string,
    options: { calendarId?: string; timeMin?: string; timeMax?: string } = {},
  ) {
    const connection = await this.connection(owner);
    if (!connection) return null;
    if (this.config.mode === "live")
      return this.google(owner, connection.id).listEventsPage(options);
    const lastIncluded = options.timeMax
      ? new Date(Date.parse(options.timeMax) - 1).toISOString()
      : undefined;
    const events = (await this.db.list<CalendarEvent>(owner, "events"))
      .filter((event) => event.calendarId === (options.calendarId ?? "primary"))
      .filter((event) => {
        // All-day events cover local dates, including days whose midnight is skipped.
        // Inspect the last included instant for the exclusive upper boundary.
        // Numeric civil-date keys also preserve ordering across expanded ISO years.
        if (event.allDay)
          return (
            (!lastIncluded ||
              Date.parse(event.start) <=
                Date.parse(localDateTime(lastIncluded, event.timeZone).date)) &&
            (!options.timeMin ||
              Date.parse(event.end) >
                Date.parse(localDateTime(options.timeMin, event.timeZone).date))
          );
        return (
          (!options.timeMax || Date.parse(event.start) < Date.parse(options.timeMax)) &&
          (!options.timeMin || Date.parse(event.end) > Date.parse(options.timeMin))
        );
      })
      .sort((a, b) => a.start.localeCompare(b.start));
    return { events, truncated: false };
  }
  private async cacheMail(owner: string, mail: Mail[], connectionId: string) {
    const imports = await this.db.list<{ id: string; artifactId: string; connectionId?: string }>(
      owner,
      "imports",
    );
    const result = mail.map((message) => ({
      ...message,
      attachments: message.attachments.map(
        (ref) =>
          imports.find((i) => i.id === ref && i.connectionId === connectionId)?.artifactId ?? ref,
      ),
    }));
    for (const message of result) await this.db.put(owner, "mail", { ...message, connectionId });
    return result;
  }
  async thread(owner: string, id: string) {
    const connection = await this.connection(owner);
    if (!connection) throw new AppError("Google is disconnected", 409);
    const mail =
      this.config.mode === "sample"
        ? (await this.db.list<Mail>(owner, "mail")).filter((m) => m.threadId === id)
        : await this.cacheMail(
            owner,
            await this.google(owner, connection.id).getThread(id),
            connection.id,
          );
    if (!mail.length) throw new AppError("Mail thread not found", 404);
    return mail.sort((a, b) => a.date.localeCompare(b.date));
  }
  async searchMail(owner: string, query: string) {
    const connection = await this.connection(owner);
    if (!connection) throw new AppError("Google is disconnected", 409);
    if (this.config.mode === "live")
      return this.cacheMail(
        owner,
        await this.google(owner, connection.id).listMail(query || "in:inbox"),
        connection.id,
      );
    const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
    return (await this.db.list<Mail>(owner, "mail"))
      .filter(
        (message) =>
          !/^Sent\b/i.test(message.label) &&
          words.every((word) =>
            `${message.sender} ${message.from} ${message.subject} ${message.body}`
              .toLowerCase()
              .includes(word),
          ),
      )
      .sort((a, b) => b.date.localeCompare(a.date));
  }
  async ensureSample(owner: string, actions: ActionService) {
    if (this.config.mode !== "sample") return;
    const active = this.seeding.get(owner);
    if (active) return active;
    const task = this.seed(owner, actions).finally(() => this.seeding.delete(owner));
    this.seeding.set(owner, task);
    await task;
  }
  private async seed(owner: string, actions: ActionService) {
    if (await this.db.get(owner, "settings", "seeded")) return;
    const file = await this.files.import(
      owner,
      "Field trip permission slip.pdf",
      await createSamplePdf(),
      "Gmail · Lincoln Middle School",
    );
    const now = new Date();
    const at = (h: number, m = 0) => {
      const d = new Date(now);
      d.setHours(h, m, 0, 0);
      return d.toISOString();
    };
    const mails: Mail[] = [
      {
        id: "mail-fieldtrip",
        threadId: "trip-thread",
        sender: "Lincoln Middle School",
        from: "office@lincoln.example",
        to: ["alex@example.com"],
        subject: "A little reminder: permission slips are due Friday",
        body: "Hi Alex,\n\nOur class is heading to the aquarium this Friday. Please complete the attached permission slip and send it back when you have a moment.\n\nWe’ll leave school at 8:15 AM and return by 4:30 PM. Please pack lunch and a water bottle.\n\nThank you!\nMs. Rivera\n\nThis message is included with your local workspace.",
        date: at(8, 42),
        unread: true,
        label: "School",
        attachments: [file.id],
      },
      {
        id: "mail-design",
        threadId: "design-thread",
        sender: "Jamie Chen",
        from: "jamie@example.com",
        to: ["alex@example.com"],
        subject: "Coffee and a catch-up?",
        body: "Hey Alex,\n\nWould love to catch up this week. I’m free Thursday afternoon. How does 3 PM at Bluebird Coffee sound?\n\nJamie\n\nThis invitation is part of your local workspace.",
        date: at(8, 15),
        unread: true,
        label: "Personal",
        attachments: [],
      },
      {
        id: "mail-stay",
        threadId: "stay-thread",
        sender: "The Seabird",
        from: "stay@seabird.example",
        to: ["alex@example.com"],
        subject: "Your weekend, all sorted",
        body: "Your reservation is confirmed.\n\nCheck-in: Friday, 3 PM\nCheck-out: Sunday, 11 AM\n\nThis fictional reservation demonstrates how LingWu can organize travel details.",
        date: at(7, 30),
        unread: false,
        label: "Travel",
        attachments: [],
      },
      {
        id: "mail-studio",
        threadId: "studio-thread",
        sender: "Studio North",
        from: "hello@studionorth.example",
        to: ["alex@example.com"],
        subject: "Notes from our last conversation",
        body: "Thanks for a thoughtful conversation yesterday. Let’s use our next session to review the prototype and pick the three flows for testing.\n\nThis project is part of your local workspace.",
        date: new Date(now.getTime() - 86400000).toISOString(),
        unread: false,
        label: "Work",
        attachments: [],
      },
    ];
    for (const mail of mails) await this.db.put(owner, "mail", mail);
    const base = {
      calendarId: "primary",
      allDay: false,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      description: "A little time to catch up",
      attendees: [],
    };
    for (const event of [
      {
        ...base,
        id: "event-standup",
        title: "A slow start · morning walk",
        start: at(9),
        end: at(9, 30),
        location: "Neighborhood",
      },
      {
        ...base,
        id: "event-review",
        title: "Design catch-up",
        start: at(11),
        end: at(11, 45),
        location: "Studio North",
      },
      {
        ...base,
        id: "event-lunch",
        title: "Lunch with Maya",
        start: at(13),
        end: at(14),
        location: "Little Saint",
      },
    ])
      await this.db.put(owner, "events", event);
    await actions.propose(owner, {
      kind: "calendar.create",
      data: {
        ...base,
        title: "Coffee with Jamie",
        start: at(15),
        end: at(16),
        location: "Bluebird Coffee",
        description: "Catch up over coffee",
        attendees: ["jamie@example.com"],
      },
    });
    await this.db.put(owner, "settings", { id: "google", enabled: true });
    await this.db.put(owner, "settings", { id: "seeded", value: true });
  }
  private async sourceSections(
    owner: string,
    wantMail: boolean,
    wantEvents: boolean,
    query?: string,
    /** 预先算好的「是否已连 Google」。首页快照会先并发取一次，避免这里再查一次库。 */
    connectedOverride?: Promise<boolean>,
  ): Promise<{ mail: Mail[]; events: CalendarEvent[]; connected: boolean }> {
    let mail: Mail[] = [];
    let events: CalendarEvent[] = [];
    const connected = connectedOverride ? await connectedOverride : await this.connected(owner);
    if (this.config.mode === "live" && connected) {
      const connection = await this.connection(owner);
      if (!connection) throw new AppError("Google is disconnected", 409);
      const google = this.google(owner, connection.id);
      const [mailResult, eventResult] = await Promise.all([
        wantMail ? google.listMail(query) : Promise.resolve([] as Mail[]),
        wantEvents ? google.listEvents() : Promise.resolve([] as CalendarEvent[]),
      ]);
      mail = mailResult;
      events = eventResult;
      if (wantMail) mail = await this.cacheMail(owner, mail, connection.id);
      for (const event of events) await this.db.put(owner, "events", event);
    } else if (this.config.mode === "sample" && connected) {
      if (wantMail) {
        mail = await this.db.list<Mail>(owner, "mail");
        if (query)
          mail = mail.filter((m) =>
            `${m.sender} ${m.subject} ${m.body}`.toLowerCase().includes(query.toLowerCase()),
          );
      }
      if (wantEvents) events = await this.db.list<CalendarEvent>(owner, "events");
    }
    return { mail, events, connected };
  }

  async snapshot(owner: string, query?: string): Promise<Workspace> {
    // 首屏性能的关键：把互不依赖的读取一次性并发发出去，并把多组「按 kind 读列表」
    // 合并成一条批量查询。记录库多在异地，往返一次几百毫秒；原来这里串行十几次，
    // 首屏就要等好几秒。现在并发成两三波、并成一条 SQL，链路长度大幅缩短。
    const tokensPromise =
      this.config.mode === "live" ? this.googleAuth.tokens(owner) : Promise.resolve(null);
    // Google 是否已连接只查一次：live 模式复用上面的 tokens，sample 模式读一次设置。
    const connectedPromise =
      this.config.mode === "sample"
        ? this.db
            .get<{ enabled: boolean }>(owner, "settings", "google")
            .then((value) => value?.enabled !== false)
        : tokensPromise.then((tokens) => Boolean(tokens));

    const [model, tokens, connected, files, batched, modelOptions, customLabels, sections] =
      await Promise.all([
        this.models.resolve(owner),
        tokensPromise,
        connectedPromise,
        this.files.list(owner),
        this.db.listKinds(owner, [
          "capability-installs",
          "research-spaces",
          "deliverables",
          "browsers",
          "actions",
          "activity",
        ]),
        this.models.choices(owner),
        this.models.customLabels(owner),
        this.sourceSections(owner, true, true, query, connectedPromise),
      ]);

    const { mail, events } = sections;
    // 批量读回来的都是 JSON 行，按各自的领域类型断言（与逐个 db.list<T> 语义一致）。
    const rows = batched as Record<string, unknown[]>;
    const installedCapabilities = rows["capability-installs"] as unknown as CapabilityInstall[];
    return {
      mode: this.config.mode,
      profile: {
        name: this.config.mode === "sample" ? "Alex" : "You",
        email: tokens?.account ?? (this.config.mode === "sample" ? "alex@example.com" : ""),
      },
      mail: mail.sort((a, b) => b.date.localeCompare(a.date)),
      events: events.sort((a, b) => a.start.localeCompare(b.start)),
      files,
      researchSpaces: rows["research-spaces"] as unknown as ResearchSpace[],
      deliverables: rows.deliverables as unknown as Deliverable[],
      browsers: rows.browsers as unknown as BrowserSession[],
      actions: rows.actions as unknown as ActionProposal[],
      activity: rows.activity as unknown as ActivityEntry[],
      installedCapabilities,
      connections: [
        {
          id: "google",
          name: "Google",
          status: connected
            ? this.config.mode === "sample"
              ? "sample"
              : "connected"
            : "disconnected",
          account:
            tokens?.account ?? (this.config.mode === "sample" ? "alex@example.com" : undefined),
          capabilities:
            this.config.mode === "sample" ? ["Gmail", "Calendar"] : (tokens?.scopes ?? []),
        },
        {
          id: "browser",
          name: "Browser",
          status: this.config.workerUrl && this.config.workerToken ? "connected" : "unconfigured",
          capabilities: ["Persistent sessions", "PDF downloads"],
        },
        {
          id: "openbot",
          name: "OpenBot",
          status: "unconfigured",
          capabilities: ["Integration adapter available"],
        },
      ],
      runtime: {
        provider: this.config.agentBackend === "sample" ? "sample" : "model",
        configured:
          this.config.agentBackend === "model" ? model.configured : agentConfigured(this.config),
        openbotConfigured: false,
        richThreads: true,
        model: model.model,
        modelSource: model.source,
        // 自定义模型的展示名按账号存，内置模型沿用厂商标签。
        modelLabels: { ...this.models.labels(), ...customLabels },
        // Only the model backend reads MODEL; sample and AG-UI runtimes are not switchable.
        modelOptions,
      },
    };
  }

  async sectionSnapshot(
    owner: string,
    section: "mail" | "calendar" | "files" | "all",
  ): Promise<{ mail?: Mail[]; events?: CalendarEvent[]; files?: Omit<Artifact, "url">[] }> {
    const wantMail = section === "mail" || section === "all";
    const wantEvents = section === "calendar" || section === "all";
    const wantFiles = section === "files" || section === "all";
    const { mail, events } =
      wantMail || wantEvents
        ? await this.sourceSections(owner, wantMail, wantEvents)
        : { mail: [], events: [] };
    const files = wantFiles
      ? (await this.files.list(owner)).map(({ url: _url, ...file }) => file)
      : undefined;
    return {
      mail: wantMail ? mail.sort((a, b) => b.date.localeCompare(a.date)) : undefined,
      events: wantEvents ? events.sort((a, b) => a.start.localeCompare(b.start)) : undefined,
      files,
    };
  }
  async prepare(owner: string, input: GoogleActionInput, connectionId?: string) {
    if (input.kind === "email.send") {
      for (const id of input.data.attachmentIds) await this.files.get(owner, id);
      return { input };
    }
    if (input.kind === "calendar.create" || this.config.mode === "sample") return { input };
    const reviewed = await this.google(owner, connectionId).reviewEvent(
      input.data.calendarId,
      input.data.eventId,
    );
    return {
      input:
        input.kind === "calendar.delete"
          ? { ...input, data: { ...input.data, title: reviewed.event.title } }
          : input,
      target: reviewed.event,
      targetVersion: reviewed.version,
    };
  }
  async execute(
    owner: string,
    input: GoogleActionInput,
    connectionId?: string,
    targetVersion?: string,
  ): Promise<string> {
    if (this.config.mode === "sample") {
      if (input.kind === "email.send") {
        const id = randomUUID();
        await this.db.put(owner, "mail", {
          id,
          threadId: input.data.threadId ?? id,
          sender: "You",
          from: "alex@example.com",
          to: input.data.to,
          subject: input.data.subject,
          body: input.data.body,
          date: new Date().toISOString(),
          unread: false,
          label: "Sent · local",
          attachments: input.data.attachmentIds,
        });
        return `Saved to local sent mail · ${id}`;
      }
      if (input.kind === "calendar.delete") {
        await this.db.remove(owner, "events", input.data.eventId);
        return "Removed from local calendar";
      }
      const id = input.kind === "calendar.update" ? input.data.eventId : randomUUID();
      await this.db.put(owner, "events", { ...input.data, id });
      return `Saved to local calendar · ${id}`;
    }
    const tokens = await this.googleAuth.tokens(owner);
    if (!tokens) throw new AppError("Google is disconnected", 409);
    const capability = input.kind === "email.send" ? "gmail.send" : "calendar.events";
    if (!tokens.scopes.includes(`https://www.googleapis.com/auth/${capability}`))
      throw new AppError("Enable Google write access in Connections before approving", 403);
    if (tokens.connectionId !== connectionId)
      throw new AppError("Google account or connection changed. Prepare a new action.", 409);
    const google = this.google(owner, connectionId);
    if ((input.kind === "calendar.update" || input.kind === "calendar.delete") && !targetVersion)
      throw new AppError(
        "This calendar review predates target-version checks. Prepare a new review.",
        409,
      );
    if (input.kind === "email.send") {
      const attachments = await Promise.all(
        input.data.attachmentIds.map(async (id) => {
          const file = await this.files.get(owner, id);
          return {
            name: file.name,
            mimeType: file.mimeType,
            bytes: await this.files.bytes(owner, id),
          };
        }),
      );
      const receipt = await google.sendEmail(input.data, attachments);
      return `Gmail sent message · ${receipt.id}`;
    }
    if (input.kind === "calendar.delete") {
      await google.deleteEvent(input.data.calendarId, input.data.eventId, targetVersion);
      await this.db.remove(owner, "events", input.data.eventId);
      return `Deleted Google Calendar event · ${input.data.eventId}`;
    }
    const event =
      input.kind === "calendar.create"
        ? await google.createEvent(input.data)
        : await google.updateEvent(input.data.eventId, input.data, targetVersion);
    await this.db.put(owner, "events", event);
    return `Google Calendar event · ${event.id}`;
  }
  async importAttachment(owner: string, reference: string): Promise<Artifact> {
    const connection = await this.connection(owner);
    if (!connection) throw new AppError("Google is disconnected", 409);
    const cached = await this.db.get<{ artifactId: string; connectionId?: string }>(
      owner,
      "imports",
      reference,
    );
    if (cached && cached.connectionId === connection.id)
      return this.files.signed(owner, await this.files.get(owner, cached.artifactId));
    const [messageId, attachmentId, filename] = reference.split(":");
    if (!messageId || !attachmentId || !filename)
      throw new AppError("Attachment reference is invalid");
    const message = await this.db.get<Mail & { connectionId?: string }>(owner, "mail", messageId);
    if (!message?.attachments.includes(reference) || message.connectionId !== connection.id)
      throw new AppError("Attachment not found. Refresh the current account's inbox.", 404);
    const file = await this.files.import(
      owner,
      decodeURIComponent(filename),
      await this.google(owner, connection.id).getAttachment(messageId, attachmentId),
      `Gmail · ${message.subject}`,
      undefined,
      JSON.stringify(["attachment", connection.id, reference]),
    );
    await this.db.put(owner, "imports", {
      id: reference,
      artifactId: file.id,
      connectionId: connection.id,
    });
    return file;
  }
}
