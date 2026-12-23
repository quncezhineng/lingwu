import type { Dictionary } from "../../types";

/** 智能体活动 / 灵感 / 目标 / 应用界面文案（命名空间：agent）。 */
const agent = {
  "agent.notCheckedYet": "Not checked yet",
  "agent.updatesUnavailable": "Agent updates unavailable. {error}",
  "agent.reconnectAgent": "Reconnect agent",
  "agent.workerOffline": "Worker is offline. Saved work will continue when it reconnects.",
  "agent.openTaskLabel": "Open task: {title}",
  "agent.planStepsProgress": "{done}/{total} steps",
  "agent.reviewRequested": "Review requested",
  "agent.inputNeeded": "Your input is needed",
  "agent.filterAll": "All",
  "agent.taskScopeOther": "Account",
  "agent.filterInProgress": "In progress",
  "agent.filterWaiting": "Needs you",
  "agent.filterFinished": "Finished",
  "agent.filterPaused": "Paused",
  "agent.activityEmptyTitle": "No new activity yet",
  "agent.activityEmptyFiltered": "No activity in this view yet",
  "agent.activityEmptyDetail":
    "Start an analysis or a task in Chat. Progress and results will appear here.",
  "agent.reviewsReceipts": "Reviews & receipts",
  "agent.openSource": "Open source",
  "agent.viewEmail": "View email",
  "agent.viewFile": "View file",
  "agent.providedFields": "Provided the requested fields.",
  "agent.taskTitle": "Task",
  "agent.taskCenterDescription":
    "Manage tasks, progress and automations across every Agent, and handle anything that needs your review.",
  "agent.taskGoalContext": "Goal: {goal}",
  "agent.taskGoalMilestoneContext": "Goal: {goal} · Milestone: {milestone}",
  "agent.nextUpActionInput": "Add details",
  "agent.nextUpActionReview": "Review",
  "agent.nextUpActionRetry": "Review & retry",
  "agent.nextUpActionFixReminder": "Fix reminder",
  "agent.nextUpActionViewReminder": "View reminder",
  "agent.attentionTaskInput": "The task is waiting for your input",
  "agent.attentionTaskReview": "The task is ready for your review",
  "agent.attentionTaskFailed": "The task did not finish and can be retried",
  "agent.attentionTaskRunning": "The task is running",
  "agent.attentionMonitorError": "The reminder is paused and needs attention",
  "agent.attentionMonitorDue": "The reminder is due for its next check",
  "agent.attentionMonitorPaused": "The reminder is paused",
  "agent.attentionMonitorActive": "The reminder is checking on schedule",
  "agent.attentionGoalPlan": "No next step yet",
  "agent.attentionGoalMilestone": "Next milestone",
  "agent.attentionGoalReview": "Several milestones are waiting to move forward",
  "agent.goalTracksHeading": "Active goals",
  "agent.goalTracksResting": "Completed & paused",
  "agent.goalTracksShowResting": "Show {count}",
  "agent.goalTrackNextLabel": "Next step",
  "agent.goalTrackNoNext": "Set a next step for this goal",
  "agent.goalTrackNoMilestones": "No milestones yet",
  "agent.goalTrackRhythmLabel": "Cadence",
  "agent.goalTrackRecentLabel": "Last 7 days",
  "agent.goalTrackNoRecent": "No recent changes",
  "agent.goalTrackDailySummary":
    "Today: {tasks} task receipts · {reminders} reminder changes · {milestones} milestones completed",
  "agent.goalTrackNoReminder": "No linked reminders yet",
  "agent.goalTrackReminderMore": "{count} more",
  "agent.goalTrackPausedWithGoal": "Paused with goal",
  "agent.goalTrackRecentTask": "Task · {status}",
  "agent.goalTrackRecentReminder": "Reminder · {time}",
  "agent.goalTrackRecentMilestone": "Milestone completed · {time}",
  "agent.goalTrackAdjustReminder": "Adjust reminder",
  "agent.goalTrackCreateReminder": "Set reminder",
  "agent.goalTrackViewGoal": "View goal",
  "agent.standaloneRemindersHeading": "Standalone automations",
  "agent.completedGoalRemindersHeading": "Reminders for completed goals",
  "agent.completedGoalRemindersHint":
    "These reminders keep running on schedule. Pause each one if you no longer need it.",
  "agent.trackingRemindersHeading": "Reminders",
  "agent.trackingNoActiveGoals": "No active goals yet",
  "agent.trackingNoActiveGoalsDetail":
    "Create a goal to bring its tasks and reminders into one track.",
  "agent.trackingNoReminders": "No automations yet",
  "agent.trackingNoRemindersDetail":
    "Standalone automations stay here. You can also add one from a goal card.",
  "agent.reminderGoalLabel": "Goal",
  "agent.reminderGoalWhole": "Whole goal",
  "agent.reminderMilestoneLabel": "Milestone",
  "agent.reminderGoalContext": "This reminder will appear in the “{goal}” goal track.",
  "agent.reminderAgentLabel": "Assigned agent",
  "agent.reminderAgentContext": "Once created, this reminder will appear in {agent}'s tasks.",
  "agent.taskNotCompleted": "Not completed",
  "agent.taskContinueLater": "Continuing later",
  "agent.taskMonitoring": "Monitoring",
  "agent.taskRetryWaiting": "Waiting to retry",
  "agent.taskLoadUnavailable": "This task is unavailable right now. Please try again later.",
  "agent.taskActionUnavailable": "This action is unavailable right now. Please try again later.",
  "agent.taskSetupRequired": "This reminder needs to be set up again before it can continue.",
  "agent.taskProgressTitle": "Progress",
  "agent.taskResultsTitle": "Results",
  "agent.taskInputDescription": "Add the information needed to continue this task.",
  "agent.taskTechnicalError": "A technical error stopped this task",
  "agent.taskTechnicalErrorDetail":
    "The task did not finish. Retry it, or expand the technical details to troubleshoot.",
  "agent.showErrorDetails": "Show technical details",
  "agent.hideErrorDetails": "Hide technical details",
  "agent.loadingSavedProgress": "Loading saved progress…",
  "agent.milestoneTrackingNote": "Milestone: {title}. Completion is tracked manually in Goals.",
  "agent.milestoneUnavailable":
    "The linked milestone is no longer available. This task and its results are still accessible.",
  "agent.pause": "Pause",
  "agent.resume": "Resume",
  "agent.retryTask": "Try again",
  "agent.cancelTask": "Cancel task",
  "agent.readyForReview": "Ready for your review",
  "agent.reviewBeforeProceed": "Review the exact action and account before it proceeds.",
  "agent.reviewAction": "Review action",
  "agent.detailNeeded": "A detail from you will help",
  "agent.yourAnswer": "Your answer",
  "agent.addMissingDetails": "Add the missing details…",
  "agent.formFieldValues": "Form field values",
  "agent.fieldsJsonLabel": "Fields (JSON: field name to value)",
  "agent.continueTask": "Continue task",
  "agent.plan": "Plan",
  "agent.agentBrowser": "Agent browser",
  "agent.agentBrowserPreview": "Agent browser preview",
  "agent.pauseAndOpenBrowser": "Pause and open browser",
  "agent.openBrowser": "Open browser",
  "agent.pagesPdf": "{count} pages · PDF",
  "agent.artifactOpenDetail": "View details",
  "agent.artifactPreview": "Artifact preview",
  "agent.artifactEmpty": "This artifact has no data to display.",
  "agent.artifactTruncated": "{count} more entries not shown.",
  "agent.artifactViewSource": "View raw HTML",
  "agent.artifactHighlights": "Key takeaways",
  "agent.artifactKeyMetrics": "Key metrics",
  "agent.artifactMoreMetrics": "More metrics",
  "agent.artifactSummaryHeading": "Summary",
  "agent.artifactDetailsHeading": "Details",
  "agent.artifactToc": "Contents",
  "agent.artifactAppendix": "Basis & limits",
  "agent.artifactHtmlAttachment":
    "This section is a full HTML page — export the HTML version to keep its layout.",
  "agent.artifactShare": "Share",
  "agent.artifactShareLink": "Share link",
  "agent.artifactShareShared": "Share sheet opened.",
  "agent.artifactShareCopied": "Share link copied — ready to send.",
  "agent.artifactShareFailed": "Couldn’t create the share link. Try again.",
  "agent.artifactExport": "Export",
  "agent.artifactExportHtml": "Export HTML",
  "agent.artifactExportMarkdown": "Export Markdown",
  "agent.artifactExported": "Exported {name}.",
  "agent.artifactExportFailed": "Couldn’t export this report. Try again.",
  "agent.artifactCopyMarkdown": "Copy as Markdown",
  "agent.artifactCopied": "Copied to clipboard.",
  "agent.artifactCopyFailed": "Couldn’t copy. Try again.",
  "agent.sources": "Sources",
  "agent.timeline": "Timeline",
  "agent.timelineEmpty": "The worker will record each step here.",
  "agent.showSummary": "Show summary",
  "agent.exploreFullResult": "Explore full result",
  "agent.inspiredByFinance": "Inspired by {title}: {summary}",
  "agent.savingsMilestoneChoose": "Choose a savings target",
  "agent.savingsMilestoneReview": "Review spending each week",
  "agent.financeReadFromTransactions": "Read from your imported transactions.",
  "agent.financeTransactionsSummary": "{count} transactions, categorized and summarized.",
  "agent.financeIncome": "Income",
  "agent.financeSpending": "Spending",
  "agent.financeRemaining": "Remaining",
  "agent.sourceCurrency": "source currency",
  "agent.financeTracker": "Finance tracker",
  "agent.financeTrackerDetail": "Spending, savings, and a plan for what’s next.",
  "agent.openFinanceTracker": "Open finance tracker: {title}",
  "agent.whereMoneyWent": "Where your money went",
  "agent.financeCurrencyNote":
    "Amounts use your source currency. This summary covers the imported dates.",
  "agent.savingsGoalSaved": "Your savings goal is saved in Goals.",
  "agent.turnIntoSavingsGoal": "Turn this into a savings goal",
  "agent.saveForPlaceholder": "What would you like to save for?",
  "agent.createSavingsGoal": "Create savings goal",
  "agent.hideTransactions": "Hide transactions",
  "agent.viewTransactions": "View transactions",
  "agent.showingFirstTransactions":
    "Showing the first 100 transactions. The totals include every row.",
  "agent.milestonePromptSeed":
    "Help with this milestone: {title}\nGoal: {goalTitle}\n{goalDescription}",
  "agent.delegateTitle": "Hand over an outcome",
  "agent.delegateSubtitle": "LingWu saves a plan and keeps working on the server.",
  "agent.delegateMilestoneNote":
    "{goal} · {milestone}. Mark this milestone complete when you are satisfied with the result.",
  "agent.milestoneNoLongerAvailable": "This milestone is no longer available.",
  "agent.generalTask": "General task",
  "agent.whatDone": "What would you like done?",
  "agent.promptDocumentPlaceholder": "Summarize the key points of a research report for my review",
  "agent.promptFinancePlaceholder": "Summarize my portfolio returns and suggest a rebalance",
  "agent.promptPlanPlaceholder": "Build a weekly research plan for the targets I follow",
  "agent.chooseEmailPdf": "Choose the email with the PDF",
  "agent.connectMailPdf": "Connect mail in Apps and select a message with a PDF attachment.",
  "agent.transactionCsv": "Transaction CSV",
  "agent.tryExampleTransactions": "Try example transactions",
  "agent.financeCsvNote":
    "Positive amounts are expenses; negative amounts are income. Imported data only. No bank connection is implied.",
  "agent.generalTaskRequiresModel":
    "General tasks and plans require a configured model. Document jobs, page watches and spending summaries have guided workflows.",
  "agent.inspiredByApps": "Inspired by the markets and data sources you follow",
  "agent.findIdeas": "Find ideas",
  "agent.ideasEmptyTitle": "Room for good research",
  "agent.ideasEmptyDetail":
    "Find ideas from the markets, reports and data sources you follow. Each suggestion includes its evidence.",
  "agent.researchTemplates": "Research templates",
  "agent.researchTemplatesDetail": "Choose a starting point and begin with your current Agent.",
  "agent.useResearchTemplate": "Use research template: {title}",
  "agent.useTemplateAction": "Use this prompt",
  "agent.templateTrendDescription":
    "Read 30-day price, volume and key news to map the trend, support, resistance and near-term risks.",
  "agent.templateTrendPrompt":
    "Analyze the target stock's recent price and volume action, identify the current trend, key support and resistance, and main risks, then explain moves using recent news and filings. Ask me for the ticker first.",
  "agent.templateEarningsDescription":
    "Break down revenue, profit, cash flow and guidance to explain what drove year-over-year changes.",
  "agent.templateDeepDiveDescription":
    "Review the business model, financial quality, valuation and risks to produce a verifiable research view.",
  "agent.templateBriefingDescription":
    "Summarize overnight markets, macro policy, the earnings calendar, and changes across your watchlist and holdings.",
  "agent.templatePeerDescription":
    "Select 3-5 peers and use growth, margins and valuation multiples to locate the target in its industry.",
  "agent.templateWatchDescription":
    "Set a price or event condition, keep checking it, and notify you when the threshold is reached.",
  "agent.templateWatchPrompt":
    "Set up an automation. Ask me for the symbol, trigger condition and notification preference, then keep checking the price or key event and include current quotes and sources when triggered.",
  "agent.templateRatesTitle": "Read central-bank policy and rates",
  "agent.templateRatesDescription":
    "Connect rates, inflation and liquidity data to assess impacts on valuations and sectors.",
  "agent.templateRatesPrompt":
    "Interpret recent central-bank policy and rate changes: summarize key statements, the yield curve and inflation data, assess how liquidity shifts affect asset classes and sector valuations, and list the indicators to keep tracking.",
  "agent.templateDividendTitle": "Screen for dividends and cash flow",
  "agent.templateDividendDescription":
    "Screen for durable yields, free cash flow and balance-sheet quality, not one-off payouts.",
  "agent.templateDividendPrompt":
    "Screen a set of dividend and cash-flow candidates: compare yields, payout history, free cash flow, capital spending and liability quality, exclude one-off payouts and weak earnings, then return a shortlist with key risks.",
  "agent.templateFlowTitle": "Spot volume and capital anomalies",
  "agent.templateFlowDescription":
    "Scan volume, turnover and price moves to separate a new trend from short-term noise.",
  "agent.templateFlowPrompt":
    "Scan for stocks with rising volume, turnover and unusual price moves. Use capital flow, news, filings and sector performance to separate new trends from short-term noise, then rank the names that most deserve verification.",
  "agent.templatePortfolioTitle": "Review portfolio return and risk",
  "agent.templatePortfolioDescription":
    "Break down return drivers, concentration, drawdown and correlations to expose weak points.",
  "agent.templatePortfolioPrompt":
    "Review my portfolio: break down return drivers, calculate sector and single-name concentration, maximum drawdown, volatility and correlations, identify the main risk exposures, and suggest prioritized adjustments. Ask for my holdings and weights first.",
  "agent.templateMoatTitle": "Test a company's competitive moat",
  "agent.templateMoatDescription":
    "Test brand, cost, network effects, switching costs and capital efficiency with evidence.",
  "agent.templateMoatPrompt":
    "Test the target company's moat: look for evidence across brand, cost advantage, network effects, switching costs and capital efficiency, judge whether the advantage is durable, and identify what could weaken it. Ask for the company name or ticker first.",
  "agent.templateIndustryTitle": "Track industry and supply-chain shifts",
  "agent.templateIndustryDescription":
    "Follow prices, inventory, orders and policy signals to find winners and pressure points.",
  "agent.templateIndustryPrompt":
    "Track an industry's cycle and supply-chain changes: summarize prices, inventory, orders, capacity and policy signals, identify which upstream and downstream segments benefit or face pressure, and shortlist companies for deeper research. Ask for the industry first.",
  "agent.templatePlanTitle": "Plan this week's research agenda",
  "agent.templatePlanDescription":
    "Prioritize research and checks around your holdings, watchlist and upcoming events.",
  "agent.templatePlanPrompt":
    "Build an investment research plan from my watchlist, holdings and this week's market calendar: list the earnings, macro data and events to follow, schedule daily research and review tasks, and set clear priorities and checkpoints.",
  "agent.templateNotesTitle": "Turn research notes into key points",
  "agent.templateNotesDescription":
    "Turn calls, interviews or notes into theses, evidence, disagreements and open questions.",
  "agent.templateNotesPrompt":
    "Turn call transcripts, interviews or research notes into a structured summary: extract key points, data and source quotes, separate facts from management claims, and list disagreements, risks and questions to verify. Ask me for the material first.",
  "agent.templateCatalystTitle": "Build an event-driven watchlist",
  "agent.templateCatalystDescription":
    "Map catalysts, timing and invalidation risks across earnings, policy and product events.",
  "agent.templateCatalystPrompt":
    "Build an event-driven watchlist: identify upcoming earnings, policy decisions, M&A, product launches and industry conferences, then assess each event's possible impact, timing and invalidation conditions, with the evidence to keep tracking.",
  "agent.templateQualityTitle": "Spot red flags in the financials",
  "agent.templateQualityDescription":
    "Cross-check the three statements, receivables and inventory growth and cash flow for window dressing.",
  "agent.templateQualityPrompt":
    "Screen the target company's financials for red flags: cross-check the income statement, balance sheet and cash flow statement, focus on receivables and inventory growing faster than revenue, operating cash flow diverging from net income, the share of non-recurring items and any change in audit opinion, then list the items most worth verifying in the filings. Ask me for the ticker first.",
  "agent.templateCallTitle": "Read the earnings call",
  "agent.templateCallDescription":
    "Pull guidance, wording changes and dodged questions, separating facts from management's view.",
  "agent.templateCallPrompt":
    "Break down the target company's latest earnings call: extract the guidance management gave and any change in definitions, review the questions that were pressed and the ones that were dodged, separate verifiable facts from management claims, and list what to check next quarter. Ask me for the transcript or the company first.",
  "agent.templateRiskTitle": "Build a risk checklist",
  "agent.templateRiskDescription":
    "Policy, litigation, customer concentration, FX and debt maturities, ranked by impact and likelihood.",
  "agent.templateRiskPrompt":
    "Build a risk checklist for the target company: cover policy and regulation, litigation and compliance, customer and supplier concentration, FX and input costs, debt maturities and share pledges. Rank them by impact and likelihood, and give each one a metric I can keep tracking. Ask me for the ticker first.",
  "agent.templateHoldersTitle": "Track ownership shifts",
  "agent.templateHoldersDescription":
    "Top holders, fund positions, buybacks and insider trades — see which way the chips are moving.",
  "agent.templateHoldersPrompt":
    "Track changes in the target company's shareholder base: summarize moves among the top holders and institutional positions, buyback and insider trading filings, and the lock-up expiry schedule, judge whether money is flowing in or out, and flag which changes are worth following. Ask me for the ticker first.",
  "agent.templateTargetPriceTitle": "Estimate fair value",
  "agent.templateTargetPriceDescription":
    "DCF plus relative valuation across bear, base and bull cases — a range, not a single number.",
  "agent.templateTargetPricePrompt":
    "Estimate the target company's fair value: run a DCF and a peer relative valuation, give a price range for the bear, base and bull cases, spell out the key assumptions and most sensitive variables in each, and compute the margin of safety at the current price against the base case. Ask me for the ticker first.",
  "agent.templateEtfTitle": "Compare ETFs and index funds",
  "agent.templateEtfDescription":
    "Fees, tracking error, size, liquidity and holdings overlap — pick the better long-term vehicle.",
  "agent.templateEtfPrompt":
    "Compare a few ETFs or index funds: weigh management and custody fees, tracking error, size and liquidity, holdings overlap and distribution policy, then recommend the one that better suits my holding period and purpose, explaining the trade-offs. Ask me which products to compare first.",
  "agent.templateBondTitle": "Check convertible bond terms",
  "agent.templateBondDescription":
    "Conversion price, reset and put clauses, yield to maturity and rating — worst case first.",
  "agent.templateBondPrompt":
    "Check the terms and risks of a convertible or credit bond: summarize the conversion price and premium, reset and put clauses, yield to maturity, rating changes and the underlying stock's fundamentals. Work out the worst-case gain and loss first, then conclude whether it is worth buying. Ask me for the code first.",
  "agent.templateTradeReviewTitle": "Review a trade I made",
  "agent.templateTradeReviewDescription":
    "Rebuild the original thesis, the execution and the gap to the outcome, then distill reusable rules.",
  "agent.templateTradeReviewPrompt":
    "Review one of my trades: rebuild the thesis I had when buying and the market context at the time, compare it with the actual outcome, separate judgement error, execution error and luck, and distill reusable rules plus a checklist for next time. Ask me for the trade details first.",
  "agent.templateMacroTitle": "Watch macro surprises",
  "agent.templateMacroDescription":
    "CPI, PMI, credit and payroll calendars against consensus, and how a surprise hits assets.",
  "agent.templateMacroPrompt":
    "Watch the macro data coming up: build a calendar of CPI, PMI, credit and payroll releases with consensus expectations, explain how a surprise would feed through to rates, FX and equities, and flag the dates that matter most and the likely market reaction.",
  "agent.templateFxTitle": "Map FX and commodity exposure",
  "agent.templateFxDescription":
    "Sensitivity to the dollar, oil and copper across my holdings, ranked by impact.",
  "agent.templateFxPrompt":
    "Analyze how FX and commodities feed through to my holdings: estimate the sensitivity of revenue, costs and valuation to moves in the dollar index, oil and copper, identify the most exposed positions, and suggest price levels to watch plus possible hedges. Ask me for my holdings first.",
  "agent.templateMemoTitle": "Write an investment memo",
  "agent.templateMemoDescription":
    "Thesis, key evidence, strongest counter-argument and valuation — one page, decision ready.",
  "agent.templateMemoPrompt":
    "Turn my current research into a one-page investment memo: state the thesis in a paragraph, then list three pieces of key evidence, the strongest counter-argument, the valuation conclusion, and the specific conditions that would trigger a buy or an exit. Keep it short enough to hand to a decision maker. Ask me for the ticker first.",
  "agent.templateIpoTitle": "Break down a new listing",
  "agent.templateIpoDescription":
    "Use of proceeds, ownership and lock-ups, related-party deals and peer valuation.",
  "agent.templateIpoPrompt":
    "Break down a new listing's prospectus: summarize the use of proceeds, ownership structure and lock-up periods, related-party transactions, customer concentration, gross margin trends and peer valuation, judge the upside from the IPO and the long-term value, and flag clauses worth worrying about. Ask me for the name first.",
  "agent.templateScreenerTitle": "Screen a basket of stocks",
  "agent.templateScreenerDescription":
    "Combine valuation, growth, quality and momentum filters, then verify the shortlist one by one.",
  "agent.templateScreenerPrompt":
    "Run a screen for me: combine valuation, revenue and profit growth, ROE and cash flow quality, and recent momentum into a set of filters, explain the criteria and where the data comes from, give the reason each name made the cut, then pick 3-5 for a deeper look.",
  "agent.templateCrossMarketTitle": "Compare cross-market prices",
  "agent.templateCrossMarketDescription":
    "A/H/US spreads, liquidity, dividend tax and FX — where is the same asset cheaper?",
  "agent.templateCrossMarketPrompt":
    "Compare how the same company is priced on the A-share, Hong Kong and US markets: calculate the cross-market spread, weigh liquidity, trading activity, dividend tax and FX, judge which market is the better place to buy, and explain what it would take for the spread to converge. Ask me for the company or ticker first.",
  "agent.templateWeeklyMoversTitle": "Explain this week's movers",
  "agent.templateWeeklyMoversDescription":
    "Attribute each move to sector beta, company news or flows, and flag what to keep tracking.",
  "agent.templateWeeklyMoversPrompt":
    "Summarize this week's moves across my watchlist: explain why each name moved, separate sector-wide moves from company news and flow-driven trading, flag the ones to keep tracking with key price levels, and finish with a one-page review. Ask me for the watchlist first.",
  "agent.templateInsiderTradesTitle": "Track insider and executive trades",
  "agent.templateInsiderTradesDescription":
    "Watch insider and major-holder buys and sells to gauge how confident insiders are in their own stock.",
  "agent.templateInsiderTradesPrompt":
    "Track insider and executive trades at the target company: summarize recent buys and sells by executives and major holders, including price and size, weigh their signal value against the company's results and share price, and flag the moments that matter most. Ask me for the company name or ticker first.",
  "agent.templateBuybackTitle": "Assess buybacks and shareholder returns",
  "agent.templateBuybackDescription":
    "Compare buyback scale, dividends and share count to judge whether shareholder returns are sustainable.",
  "agent.templateBuybackPrompt":
    "Assess the target company's shareholder returns: compare buyback spend with dividends, review buyback prices and progress, and check dilution or cancellation of shares. Use free cash flow to judge whether the returns are sustainable and whether buybacks genuinely lift per-share value. Ask me for the company name or ticker first.",
  "agent.templateSupplyChainTitle": "Map supply-chain and capacity bottlenecks",
  "agent.templateSupplyChainDescription":
    "Follow upstream supply, utilization and lead times to locate bottlenecks and the segments that benefit.",
  "agent.templateSupplyChainPrompt":
    "Map the target company's supply chain and capacity: review supply of key materials and components, utilization rates, inventory and lead times, identify possible bottlenecks and alternatives, and judge which upstream and downstream segments benefit most or face the most pressure. Ask me for the company name or the supply-chain scope first.",
  "agent.templateCustomerConcentrationTitle": "Analyze customer concentration risk",
  "agent.templateCustomerConcentrationDescription":
    "Check top-five customer share and contract terms to size the impact of losing a key client.",
  "agent.templateCustomerConcentrationPrompt":
    "Analyze the target company's customer base: calculate the revenue share of the top five customers, contract terms and renewals, size the impact on revenue and profit if a single customer leaves, and compare customer diversity with peers. Ask me for the company name or ticker first.",
  "agent.templateGoodwillTitle": "Check goodwill and impairment risk",
  "agent.templateGoodwillDescription":
    "Review goodwill as a share of equity and acquisition targets' performance promises to flag impairment pressure.",
  "agent.templateGoodwillPrompt":
    "Check the target company's goodwill and impairment risk: review the goodwill built up from past acquisitions, its share of net assets, and whether acquired units met their performance promises, judge whether impairment pressure exists, and list the items most worth verifying. Ask me for the company name or ticker first.",
  "agent.templateInventoryTitle": "Review inventory and turnover efficiency",
  "agent.templateInventoryDescription":
    "Look at inventory mix, days on hand and write-downs to spot slow-moving goods and impairment risk.",
  "agent.templateInventoryPrompt":
    "Review the target company's inventory quality: analyze its mix and growth, changes in inventory days, and whether write-downs are adequate, judge whether slow-moving goods or impairment risk exist, and explain the changes against industry conditions. Ask me for the company name or ticker first.",
  "agent.templateWorkingCapitalTitle": "Break down working capital and the cash cycle",
  "agent.templateWorkingCapitalDescription":
    "Rebuild the cash cycle from receivable, payable and inventory days to see if profit turns into real cash.",
  "agent.templateWorkingCapitalPrompt":
    "Break down the target company's working capital: calculate receivable, payable and inventory days, rebuild the cash conversion cycle, judge whether profit turns into operating cash flow, and point out the items that tie up the most cash and where there is room to improve. Ask me for the company name or ticker first.",
  "agent.templateCapexTitle": "Assess capital spending and returns",
  "agent.templateCapexDescription":
    "Track capex pace, construction in progress and ramp plans, then work out the return on investment.",
  "agent.templateCapexPrompt":
    "Assess the target company's capital spending: review the pace of recent capex, progress on construction in progress and future ramp plans, calculate return on capital and the depreciation impact, judge whether expansion delivers matching returns, and flag the risk of overinvestment. Ask me for the company name or ticker first.",
  "agent.templateSegmentTitle": "Break down revenue and profit by segment",
  "agent.templateSegmentDescription":
    "Review each business's revenue, margin and growth to find the part that truly drives profit.",
  "agent.templateSegmentPrompt":
    "Break down the target company's operations by segment: analyze each business's revenue, gross margin, growth and profitability, identify the core business that truly drives profit and the drags, and judge where resources should shift. Ask me for the company name or ticker first.",
  "agent.templateGovernanceTitle": "Assess corporate governance",
  "agent.templateGovernanceDescription":
    "Review ownership, board independence and incentives to judge whether governance is reliable.",
  "agent.templateGovernancePrompt":
    "Assess the target company's governance: analyze ownership concentration, board independence and expertise, incentives and disclosure quality, identify risks around related-party deals and internal controls, and give the governance points to watch. Ask me for the company name or ticker first.",
  "agent.templateManagementTitle": "Assess management and execution",
  "agent.templateManagementDescription":
    "Compare past promises with actual delivery to judge whether management is credible and can execute.",
  "agent.templateManagementPrompt":
    "Assess the target company's management: compare past guidance and promises with what was actually delivered, review the clarity of strategy, execution ability and capital-allocation record, and point out the management signals to keep watching. Ask me for the company name or ticker first.",
  "agent.templateRelatedPartyTitle": "Screen related-party deals and profit shifting",
  "agent.templateRelatedPartyDescription":
    "Review related parties and deal pricing to spot possible profit shifting or earnings management.",
  "agent.templateRelatedPartyPrompt":
    "Screen the target company's related-party transactions: review the main related parties, deal types, pricing and scale, identify where profit shifting or earnings management may occur, and compare with peers to judge whether the deals are fair. Ask me for the company name or ticker first.",
  "agent.templateTaxTitle": "Analyze tax burden and deferred tax",
  "agent.templateTaxDescription":
    "Review the effective tax rate, incentives and deferred tax assets to assess earnings quality.",
  "agent.templateTaxPrompt":
    "Analyze the target company's tax position: compare the statutory and effective tax rates, review tax incentives and deferred tax assets, judge how much of profit depends on policy benefits or one-off factors, and assess the tax risk. Ask me for the company name or ticker first.",
  "agent.templateLeaseTitle": "Check leases and off-balance-sheet debt",
  "agent.templateLeaseDescription":
    "Bring operating leases, guarantees and contingencies back onto the statements to see true leverage.",
  "agent.templateLeasePrompt":
    "Check the target company's off-balance-sheet obligations: review lease liabilities, external guarantees, contingencies and commitments, restore an adjusted view of true leverage, and assess how these obligations affect future cash flow. Ask me for the company name or ticker first.",
  "agent.templatePensionTitle": "Assess pension and employee-benefit burden",
  "agent.templatePensionDescription":
    "Review the pension gap, benefit promises and demographics to judge long-term cost pressure.",
  "agent.templatePensionPrompt":
    "Assess the target company's pension and employee benefits: review the pension asset-liability gap, discount-rate assumptions and future payment promises, judge the long-term cost pressure and possible profit impact, and compare the benefit burden with peers. Ask me for the company name or ticker first.",
  "agent.templateMergerTitle": "Analyze a merger or acquisition",
  "agent.templateMergerDescription":
    "Review the price, synergy assumptions and integration risk to judge whether a deal adds or dilutes value.",
  "agent.templateMergerPrompt":
    "Analyze a merger or acquisition: review the consideration and payment method, the key synergy assumptions, goodwill and integration risk, judge whether the deal adds to or dilutes earnings per share and shareholder value, and list the integration metrics to track. Ask me for the deal details first.",
  "agent.templateSpinoffTitle": "Assess a spin-off or divestiture",
  "agent.templateSpinoffDescription":
    "Look at the spun-off unit's valuation, standalone prospects and the parent's remaining assets for mispricing.",
  "agent.templateSpinoffPrompt":
    "Assess a spin-off or divestiture: analyze the standalone valuation and prospects of the spun-off unit, the parent's remaining assets and debt arrangements, judge whether a value mismatch or unlock exists after the split, and explain what would trigger the value to be realized. Ask me for the spin-off details first.",
  "agent.templateShortInterestTitle": "Track short interest and securities lending",
  "agent.templateShortInterestDescription":
    "Review short positions, securities-lending balances and borrow costs to gauge the fight between bulls and bears.",
  "agent.templateShortInterestPrompt":
    "Track short interest in the target company: review the short-interest ratio, securities-lending balances and borrow-cost changes, weigh them against price, volume and institutional views to gauge the intensity of the bull-bear fight, and flag where a short squeeze could trigger risk. Ask me for the company name or ticker first.",
  "agent.templateOptionsTitle": "Read market expectations from options",
  "agent.templateOptionsDescription":
    "Use implied volatility, open interest and put-call ratios to gauge the market's worries and expectations.",
  "agent.templateOptionsPrompt":
    "Use options data to read what the market expects for the target: analyze the gap between implied and historical volatility, the distribution of open interest, the put-call ratio and key strikes, judge the market's main worries and expected direction, and flag volatility risk around major events. Ask me for the ticker first.",
  "agent.templateEsgTitle": "Assess ESG and sustainability risk",
  "agent.templateEsgDescription":
    "Screen risk across environmental, social and governance dimensions to spot long-term issues.",
  "agent.templateEsgPrompt":
    "Assess the target company's ESG performance: review key metrics and controversies across environmental, social and governance dimensions, identify issues that could affect long-term operations, and say which ESG risks deserve priority tracking. Ask me for the company name or ticker first.",
  "agent.templateRegulationTitle": "Screen regulatory and compliance risk",
  "agent.templateRegulationDescription":
    "Map the industry's regulatory framework and investigations to assess the impact of policy change.",
  "agent.templateRegulationPrompt":
    "Screen the target company's regulatory and compliance risk: review the industry's regulatory framework, ongoing investigations or penalties, and licensing requirements, assess how policy changes affect the business and valuation, and list the regulatory signals to keep tracking. Ask me for the company name or ticker first.",
  "agent.templateAntitrustTitle": "Assess antitrust and merger-review risk",
  "agent.templateAntitrustDescription":
    "Review market share, concentration and pending cases to size the antitrust risk.",
  "agent.templateAntitrustPrompt":
    "Assess the target company's antitrust risk: analyze its market share and industry concentration, any ongoing antitrust reviews or lawsuits, and possible remedies, judge the potential impact on results and valuation, and point out the milestones to track. Ask me for the company name or ticker first.",
  "agent.templateGeoRiskTitle": "Assess geopolitical exposure",
  "agent.templateGeoRiskDescription":
    "Review revenue by region, supply chain and policy dependence to quantify geopolitical exposure.",
  "agent.templateGeoRiskPrompt":
    "Assess the target company's geopolitical exposure: review the geographic mix of revenue and capacity, its policy dependence in key markets and cross-border supply-chain exposure, quantify the impact of geopolitical conflict or policy change, and give trackable risk indicators. Ask me for the company name or ticker first.",
  "agent.templateSanctionsTitle": "Screen export-control and sanctions exposure",
  "agent.templateSanctionsDescription":
    "Review exposure to export-control and sanctions lists to assess the risk of restricted business.",
  "agent.templateSanctionsPrompt":
    "Screen the target company's export-control and sanctions risk: review how far its products, technology and customers are exposed to relevant control and sanctions lists, assess the risk of restricted business, licensing requirements and alternatives, and describe the policy changes to track. Ask me for the company name or ticker first.",
  "agent.templateCommodityTitle": "Analyze commodity price pass-through",
  "agent.templateCommodityDescription":
    "Run raw-material price sensitivity to find which names benefit and which are hurt.",
  "agent.templateCommodityPrompt":
    "Analyze how commodity prices pass through to related names: estimate the impact of moves in key raw materials or product prices on revenue, costs and gross margin, identify the directions that benefit and suffer, and give the price ranges and key assumptions to track. Ask me for the industry or name first.",
  "agent.templateEnergyCostTitle": "Assess energy-cost impact",
  "agent.templateEnergyCostDescription":
    "Review power prices, oil and the energy mix to gauge how cost changes hit margins.",
  "agent.templateEnergyCostPrompt":
    "Assess how energy costs affect the target company: review its power, fuel and energy mix, estimate the impact of electricity or oil price moves on costs and margins, and compare with peers to judge relative competitiveness. Ask me for the company name or ticker first.",
  "agent.templateFreightTitle": "Track freight rates and logistics costs",
  "agent.templateFreightDescription":
    "Review freight indices, routes and inventory placement to judge how logistics costs are trending.",
  "agent.templateFreightPrompt":
    "Track changes in freight rates and logistics costs: review key freight indices, route supply and demand, and inventory placement, assess the impact of logistics costs on related industries' profits, and identify the directions most sensitive to freight rates. Ask me for the industry or name first.",
  "agent.templateCreditSpreadTitle": "Watch credit spreads and funding costs",
  "agent.templateCreditSpreadDescription":
    "Track credit spreads, ratings and funding costs to flag credit risk.",
  "agent.templateCreditSpreadPrompt":
    "Watch the credit market: review the credit spreads, rating changes and funding-cost trend for the target or its industry, assess refinancing pressure and credit risk, and point out the segments most exposed if spreads widen. Ask me for the name or industry first.",
  "agent.templateDefaultTitle": "Screen default risk",
  "agent.templateDefaultDescription":
    "Review the debt maturity profile, cash coverage and guarantees to assess near-term repayment pressure.",
  "agent.templateDefaultPrompt":
    "Screen the target company's default risk: review its debt maturity profile, how well cash and operating cash flow cover interest and principal, and collateral arrangements, assess near-term repayment pressure, and list the thresholds that would trigger default. Ask me for the company name or ticker first.",
  "agent.templateLiquidityRiskTitle": "Assess liquidity and funding runway",
  "agent.templateLiquidityRiskDescription":
    "Review cash, credit lines and tied-up funds to judge whether the funding chain is stretched.",
  "agent.templateLiquidityRiskPrompt":
    "Assess the target company's liquidity: analyze cash and equivalents, unused credit lines, tied-up funds and short-term liabilities, judge how stretched the funding chain is and any potential shortfall, and compare liquidity with peers. Ask me for the company name or ticker first.",
  "agent.templateRefinancingTitle": "Assess refinancing pressure",
  "agent.templateRefinancingDescription":
    "Review maturing debt, funding channels and rate changes to judge how hard refinancing will be.",
  "agent.templateRefinancingPrompt":
    "Assess the target company's refinancing pressure: review the debt maturing over the coming period, available funding channels and cost changes, judge how hard refinancing will be as rates move, and give responses and indicators to watch. Ask me for the company name or ticker first.",
  "agent.templateReitTitle": "Analyze REITs and rental income",
  "agent.templateReitDescription":
    "Review occupancy, rents and distribution yield to assess the cash-flow quality of property assets.",
  "agent.templateReitPrompt":
    "Analyze a REIT or property asset: review the property type, occupancy, rent levels and renewals, calculate the distribution yield and cash-flow quality, assess how rate changes affect valuation, and give a conclusion. Ask me for the ticker first.",
  "agent.templateFundDiscountTitle": "Analyze fund premium and discount",
  "agent.templateFundDiscountDescription":
    "Review the premium/discount, liquidity and maturity of closed-end or exchange-traded funds for arbitrage.",
  "agent.templateFundDiscountPrompt":
    "Analyze the premium or discount on an exchange-traded or closed-end fund: calculate the current premium/discount, its historical range and maturity, assess liquidity and arbitrage costs, judge whether a discount-buying opportunity exists, and explain the risks. Ask me for the ticker first.",
  "agent.templateQdiiTitle": "Plan QDII and cross-border allocation",
  "agent.templateQdiiDescription":
    "Review quota, fees, tracked index and FX to pick the better cross-border vehicle.",
  "agent.templateQdiiPrompt":
    "Help me plan cross-border allocation: compare available QDII products or cross-border ETFs on quota, fees, tracked index and FX impact, and given my allocation goal, recommend the better products and the points to note. Ask me for my allocation goal first.",
  "agent.templateGoldTitle": "Analyze gold and safe-haven allocation",
  "agent.templateGoldDescription":
    "Review real rates, the dollar and haven demand to judge gold's allocation value.",
  "agent.templateGoldPrompt":
    "Analyze gold's allocation value: weigh real rates, the dollar trend, inflation expectations and haven demand to judge what gold is worth holding now, and compare gold ETFs, physical gold and related equities. Ask me for my allocation goal first.",
  "agent.templateCryptoTitle": "Research crypto assets and related names",
  "agent.templateCryptoDescription":
    "Review on-chain data, fund flows and regulatory progress to assess crypto risk and return.",
  "agent.templateCryptoPrompt":
    "Research crypto assets or related listed companies: review on-chain activity, fund flows, regulatory progress and valuation methods, assess the risk-return profile, and note the regulatory and liquidity risks to watch. Ask me what I want to study first.",
  "agent.templateAiChainTitle": "Map opportunities across the AI value chain",
  "agent.templateAiChainDescription":
    "Break down compute, models and applications by layer to find the segments that benefit and real demand.",
  "agent.templateAiChainPrompt":
    "Map the investment opportunities across the AI value chain: break it down by layer from compute and chips to models and applications, identify the competitive landscape and how much each segment benefits, separate real demand from hype, and shortlist companies worth deeper research. Ask me for the segment I want to focus on first.",
  "agent.templateSemiconductorTitle": "Track the semiconductor cycle",
  "agent.templateSemiconductorDescription":
    "Review inventory, utilization, prices and capex to judge where the cycle stands.",
  "agent.templateSemiconductorPrompt":
    "Track where the semiconductor cycle stands: review inventory levels, fab utilization, chip prices and capex plans, use downstream demand to judge the current stage, and shortlist the segments likely to recover first. Ask me for the sub-segment I want to focus on first.",
  "agent.templateNewEnergyTitle": "Analyze new-energy supply and demand",
  "agent.templateNewEnergyDescription":
    "Review capacity, prices, demand and policy to find oversupplied and tight segments.",
  "agent.templateNewEnergyPrompt":
    "Analyze supply and demand in the new-energy value chain: review capacity expansion, product prices, end demand and policy support across segments, judge which are oversupplied and which are tight, and find the directions where profits could improve. Ask me for the segment I want to focus on first.",
  "agent.templatePharmaTitle": "Assess a pharma R&D pipeline",
  "agent.templatePharmaDescription":
    "Review pipeline progress, clinical data and patent life to judge R&D value and risk.",
  "agent.templatePharmaPrompt":
    "Assess a pharma company's R&D pipeline: review the clinical stage, key data, indications and competitive landscape of core programs, assess patent life and commercialization prospects, and point out key milestones such as data readouts and approvals. Ask me for the company name or ticker first.",
  "agent.templateBankQualityTitle": "Analyze bank asset quality",
  "agent.templateBankQualityDescription":
    "Review NPLs, provisions and net interest margin to assess a bank's true risk exposure.",
  "agent.templateBankQualityPrompt":
    "Analyze a bank's asset quality: review the NPL ratio, special-mention loans, provision coverage and net interest margin, assess potential risk exposure against its lending mix, and compare with peers to judge how sound it is. Ask me for the bank name or ticker first.",
  "agent.templateInsuranceTitle": "Assess insurers and float",
  "agent.templateInsuranceDescription":
    "Review premium growth, the investment side and float cost to judge underwriting and investment quality.",
  "agent.templateInsurancePrompt":
    "Assess an insurance company: analyze premium growth and underwriting profit, investment returns and asset allocation, and the scale and cost of float, judge the quality of both underwriting and investments, and point out how rate changes matter. Ask me for the company name or ticker first.",
  "agent.templateBrokerTitle": "Analyze brokers and market activity",
  "agent.templateBrokerDescription":
    "Review turnover, margin balances and prop-trading income to judge brokers' earnings leverage.",
  "agent.templateBrokerPrompt":
    "Analyze the brokerage sector's operations and leverage: review market turnover, margin-financing balances, and investment-banking and prop-trading revenue, judge how sensitive brokers' results are to market activity, and find the directions with the most leverage. Ask me for the business line I want to focus on first.",
  "agent.templateConsumerTrendTitle": "Track consumer trends and demand shifts",
  "agent.templateConsumerTrendDescription":
    "Review retail sales, foot traffic and ticket size to judge the recovery and structural shifts.",
  "agent.templateConsumerTrendPrompt":
    "Track consumer trends: review retail sales, foot traffic and average ticket size, and category-mix shifts, judge the strength of the consumer recovery and structural changes, and find the directions with the most certain demand and related names. Ask me for the category I want to focus on first.",
  "agent.templateEcommerceTitle": "Analyze e-commerce growth and profitability",
  "agent.templateEcommerceDescription":
    "Review GMV, user growth and monetization to judge whether growth is sustainable.",
  "agent.templateEcommercePrompt":
    "Analyze an e-commerce platform: review GMV and order volume, active users and retention, monetization and subsidies, judge whether growth is sustainable and the profit quality, and compare its competitive position with peers. Ask me for the company name or ticker first.",
  "agent.templateSubscriptionTitle": "Assess subscription retention",
  "agent.templateSubscriptionDescription":
    "Review renewal rates, acquisition cost and ARPU to judge whether the subscription model is healthy.",
  "agent.templateSubscriptionPrompt":
    "Assess a subscription business: analyze renewal and churn rates, customer-acquisition cost and payback period, and ARPU and upgrade paths, judge whether the subscription model is healthy and sustainable, and point out the most critical operating metrics. Ask me for the company name or ticker first.",
  "agent.templateUnitEconomicsTitle": "Break down unit economics",
  "agent.templateUnitEconomicsDescription":
    "Work out per-order revenue, cost and payback to judge whether the model gets more profitable at scale.",
  "agent.templateUnitEconomicsPrompt":
    "Break down the target company's unit economics: calculate the revenue, variable cost, gross margin and acquisition cost per order or customer, assess the payback period, and judge whether the unit economics improve as it scales. Ask me for the company name or business first.",
  "agent.templatePricingPowerTitle": "Test a company's pricing power",
  "agent.templatePricingPowerDescription":
    "Review past price hikes and margin trends to judge whether it can pass on cost pressure.",
  "agent.templatePricingPowerPrompt":
    "Test the target company's pricing power: review its history of price increases and gross-margin trend, and its bargaining power with customers and suppliers, judge whether it can pass on cost increases, and compare with peers to reach a conclusion. Ask me for the company name or ticker first.",
  "agent.templateMarketShareTitle": "Track market-share changes",
  "agent.templateMarketShareDescription":
    "Review shipments, channels and competitor moves to judge whether share is rising or falling.",
  "agent.templateMarketSharePrompt":
    "Track the target company's market share: review its shipment volumes, revenue share and channel changes, compare with key competitors' moves, judge whether share is expanding or being lost, and explain the drivers. Ask me for the company name or industry first.",
  "agent.templateTamTitle": "Estimate market size and penetration",
  "agent.templateTamDescription":
    "Build a bottom-up TAM and assess the elasticity and timing of rising penetration.",
  "agent.templateTamPrompt":
    "Estimate the market size for the target company's space: size the total addressable market with both bottom-up and top-down methods, assess current penetration and room to grow, and judge the time and key prerequisites for the growth to materialize. Ask me for the company name or industry first.",
  "agent.templateCompetitionTitle": "Map the competitive landscape",
  "agent.templateCompetitionDescription":
    "Review concentration, entry barriers and competitor strategy to judge whether the landscape is improving or worsening.",
  "agent.templateCompetitionPrompt":
    "Map the target industry's competitive landscape: analyze industry concentration, entry and exit barriers, and the strategies and capacity moves of the main players, judge whether the landscape is improving or worsening, and identify the companies most likely to benefit or suffer. Ask me for the industry or name first.",
  "agent.templateSecondCurveTitle": "Assess a second growth curve",
  "agent.templateSecondCurveDescription":
    "Review the new business's revenue share and growth to judge whether it can succeed the old one.",
  "agent.templateSecondCurvePrompt":
    "Assess the target company's second growth curve: review the new business's revenue share, growth and profitability, the investment it needs and its competitive position, judge whether it can become the next growth engine, and point out the key metrics to verify. Ask me for the company name or ticker first.",
  "agent.templateTurnaroundTitle": "Judge a turnaround opportunity",
  "agent.templateTurnaroundDescription":
    "Review the fundamental inflection, cash flow and catalysts to judge whether a turnaround is real.",
  "agent.templateTurnaroundPrompt":
    "Judge a turnaround candidate: review why it ran into trouble, the latest marginal changes in its fundamentals, whether cash flow and balance sheet can carry it to the inflection, identify the catalysts, and separate a real turnaround from a false bounce. Ask me for the ticker first.",
  "agent.templateSmallCapTitle": "Assess small-cap liquidity and risk",
  "agent.templateSmallCapDescription":
    "Review turnover, free float and ownership to judge liquidity and volatility risk.",
  "agent.templateSmallCapPrompt":
    "Assess a small-cap stock's liquidity and risk: analyze average daily turnover, free-float market cap, ownership structure and lock-up schedules, judge the market-impact cost of trading and volatility risk, and suggest position size and entry/exit pacing. Ask me for the ticker first.",
  "agent.templateDividendGrowthTitle": "Screen for growing dividends",
  "agent.templateDividendGrowthDescription":
    "Review dividend continuity and growth to screen for steady companies that can keep raising payouts.",
  "agent.templateDividendGrowthPrompt":
    "Screen for names with growing dividends: compare the continuity and growth rate of payouts, payout ratios and free-cash-flow coverage, and earnings stability, exclude companies that borrow to pay dividends, and rank a shortlist with the trade-offs. Ask me for my screening preference first.",
  "agent.templateValueTrapTitle": "Spot a value trap",
  "agent.templateValueTrapDescription":
    "Look at why a name is cheap to judge whether low valuation is an opportunity or a worsening signal.",
  "agent.templateValueTrapPrompt":
    "Help me spot a value trap: for a cheap name, analyze why it is cheap, check the earnings trend, industry structure and balance sheet, judge whether it is temporarily undervalued or deteriorating long term, and give the conditions to avoid or invest. Ask me for the names I'm watching first.",
  "agent.templateQualityGrowthTitle": "Screen for high-quality growth",
  "agent.templateQualityGrowthDescription":
    "Use growth, earnings quality and reinvestment returns to find growth names that stand the test of time.",
  "agent.templateQualityGrowthPrompt":
    "Screen for high-quality growth stocks: run a combined screen on revenue and profit growth, ROE and cash-flow quality, return on reinvestment and balance-sheet structure, explain why each name made the cut, and point out the risks most worth verifying. Ask me for my screening preference first.",
  "agent.templateMomentumTitle": "Analyze momentum and trend strength",
  "agent.templateMomentumDescription":
    "Review price and relative strength to find names in a trend that aren't yet overheated.",
  "agent.templateMomentumPrompt":
    "Analyze momentum and trend: calculate the target's absolute momentum and relative strength, its position versus moving averages and recent drawdown, identify the names in an uptrend that aren't yet overheated, and flag the risk of a momentum reversal. Ask me for the universe I want to analyze first.",
  "agent.templateFactorExposureTitle": "Analyze portfolio factor exposure",
  "agent.templateFactorExposureDescription":
    "Review value, growth, quality and momentum factors to surface a portfolio's hidden bets.",
  "agent.templateFactorExposurePrompt":
    "Analyze my portfolio's factor exposure: assess exposure to value, growth, quality, momentum and size, surface hidden bets and concentration risk, and compare with a benchmark to explain the sources of deviation. Ask me for my holdings first.",
  "agent.templateAttributionTitle": "Run a performance attribution",
  "agent.templateAttributionDescription":
    "Break down whether returns came from selection, sectors or timing to locate contributions and drags.",
  "agent.templateAttributionPrompt":
    "Run a performance attribution for my portfolio: break down the sources of return, separating the contributions of stock selection, sector allocation and timing, identify the main contributors and drags, and suggest how to improve. Ask me for my holdings and period returns first.",
  "agent.templateRebalanceTitle": "Build a portfolio rebalancing plan",
  "agent.templateRebalanceDescription":
    "Review deviation, costs and taxes to give a plan that balances discipline and cost.",
  "agent.templateRebalancePrompt":
    "Help me build a rebalancing plan: analyze the deviation between current and target weights, transaction costs and potential taxes, give the rebalancing steps that balance discipline and cost, and explain the triggers and frequency. Ask me for my current holdings and target allocation first.",
  "agent.templateDrawdownControlTitle": "Design a drawdown-control plan",
  "agent.templateDrawdownControlDescription":
    "Review historical drawdowns and correlations to design stop-loss, hedging and position discipline.",
  "agent.templateDrawdownControlPrompt":
    "Help me design a drawdown-control plan: analyze the portfolio's historical drawdowns, holdings correlations and risk concentrations, design stop-loss rules, hedging tools and position discipline, and describe the steps to take in extreme markets. Ask me for my holdings first.",
  "agent.templateCurrencyHedgeTitle": "Plan a currency-hedging strategy",
  "agent.templateCurrencyHedgeDescription":
    "Review foreign-currency exposure and costs to judge whether and how to hedge.",
  "agent.templateCurrencyHedgePrompt":
    "Help me plan currency hedging: review my foreign-currency asset and liability exposure, hedging costs and available tools, assess whether to hedge and at what ratio, and explain how hedging changes the return and risk profile. Ask me for my holdings and currency exposure first.",
  "agent.templateTaxEfficiencyTitle": "Optimize investment taxes",
  "agent.templateTaxEfficiencyDescription":
    "Review dividend tax, capital gains and account structures to lower long-term tax costs.",
  "agent.templateTaxEfficiencyPrompt":
    "Help me optimize my investment taxes within the rules: analyze the tax impact of dividend tax, capital gains and account structures on my current holdings, suggest ways to lower the tax burden and raise after-tax returns, and explain when each applies. Ask me for my holdings and market first.",
  "agent.templateSentimentTitle": "Track sentiment and public opinion",
  "agent.templateSentimentDescription":
    "Review social media, discussion heat and fund sentiment to spot overheating and neglect.",
  "agent.templateSentimentPrompt":
    "Track sentiment and public opinion around the target: review social-media discussion heat, positive and negative leanings, and fund-sentiment indicators, judge whether sentiment is overheated or neglected, and flag the risk of a sentiment reversal. Ask me for the ticker first.",
  "agent.templateEarningsPreviewTitle": "Write an earnings preview",
  "agent.templateEarningsPreviewDescription":
    "Gather expectations, key variables and historical patterns to set your focus in advance.",
  "agent.templateEarningsPreviewPrompt":
    "Write an earnings preview for the target company: gather market expectations for revenue and profit, the most critical variables and historical seasonality, list the items most worth watching this quarter and potential surprises, and explain the likely market reaction to different outcomes. Ask me for the company name or ticker first.",
  "agent.templateGuidanceTitle": "Track changes in management guidance",
  "agent.templateGuidanceDescription":
    "Compare how guidance has been revised over time to judge conditions and management confidence.",
  "agent.templateGuidancePrompt":
    "Track changes in the target company's management guidance: compare the direction and size of each revision, use industry conditions to judge changes in business confidence, and explain which guidance matters most and what a cut would signal. Ask me for the company name or ticker first.",
  "agent.templateBacktestTitle": "Backtest a trading idea",
  "agent.templateBacktestDescription":
    "Use historical data to test whether the rules work, being wary of overfitting and survivorship bias.",
  "agent.templateBacktestPrompt":
    "Help me backtest a trading idea: define the entry, exit and position-size rules, use historical data to test returns, drawdown and win rate, explain the test methodology and data sources, and warn about common traps like overfitting and survivorship bias. Ask me for the rules of the strategy first.",
  "agent.templateIndexInclusionTitle": "Analyze index inclusion and rebalancing",
  "agent.templateIndexInclusionDescription":
    "Review the passive flows from index inclusion or removal to assess the near-term impact.",
  "agent.templateIndexInclusionPrompt":
    "Analyze the impact of an index change: review the likelihood and timeline for the target being added to or removed from an index, estimate the size of passive inflows or outflows and the liquidity impact, and assess the trading opportunities and risks around the event. Ask me for the name or index universe first.",
  "agent.templatePositionSizingTitle": "Plan position size and risk budget",
  "agent.templatePositionSizingDescription":
    "Allocate positions by risk contribution to avoid over-concentration in a single name or sector.",
  "agent.templatePositionSizingPrompt":
    "Help me plan position sizing and risk budget: allocate weights to each holding by volatility and risk contribution, avoid over-concentration in a single name or sector, give the pacing for building and adjusting positions, and explain the maximum tolerable drawdown. Ask me for my holdings and risk preference first.",
  "agent.ideasForYou": "Signals you follow",
  "agent.ideaSuggestions": "Research ideas",
  "agent.tplIdeaStockTitle": "Deep-dive a stock",
  "agent.tplIdeaStockReason":
    "Check fundamentals and valuation before buying to see if the price leaves a margin of safety.",
  "agent.tplIdeaStockPrompt":
    "Deep-dive a target company: pull the latest filings, compute key valuation and growth metrics, search recent news, filings and research, compare with peers, and output a structured report.",
  "agent.tplIdeaBriefingTitle": "Daily market briefing",
  "agent.tplIdeaBriefingReason":
    "Take a few minutes each morning to stay on top of overnight markets and today's big events.",
  "agent.tplIdeaBriefingPrompt":
    "Generate today's market briefing: cover overnight US, European and Asia-Pacific closes, list key economic data and earnings on the calendar, and update the latest on your holdings and watchlist.",
  "agent.tplIdeaEarningsTitle": "Earnings core analysis",
  "agent.tplIdeaEarningsReason":
    "Read the key numbers and drivers right after an earnings release.",
  "agent.tplIdeaEarningsPrompt":
    "Summarize a company's latest earnings: extract key figures such as revenue, profit and cash flow, analyze what drives the YoY and QoQ changes, and list the key risks.",
  "agent.tplIdeaRatesTitle": "Rates & policy watch",
  "agent.tplIdeaRatesReason":
    "Central-bank moves and inflation data shift valuation floors — worth tracking.",
  "agent.tplIdeaRatesPrompt":
    "Track rates, inflation and central-bank policy: summarize recent statements and rate moves, compile key inflation and employment data, assess the potential impact on your holdings, and draft an initial read.",
  "agent.tplIdeaPeerTitle": "Peer valuation comparison",
  "agent.tplIdeaPeerReason":
    "A single name is hard to judge — comparing against peers shows what's cheap and what's rich.",
  "agent.tplIdeaPeerPrompt":
    "Pick 3-5 comparable peers for a target company, compare revenue growth, margins and valuation multiples, and locate where the target sits in the industry.",
  "agent.started": "Started",
  "agent.viewTask": "View task",
  "agent.viewAutomation": "View automation",
  "agent.viewIdeaLabel": "View idea: {title}",
  "agent.whatShouldLingWuDo": "What should LingWu research for you?",
  "agent.startThis": "Start this",
  "agent.keepEdits": "Keep edits",
  "agent.edit": "Edit",
  "agent.dismiss": "Dismiss",
  "agent.trackingHeading": "Automation",
  "agent.track": "Automation",
  "agent.monitorsHeroTitle": "Goals & automations",
  "agent.monitorsHeroDescription":
    "Set research goals, automation conditions and follow-up timing so LingWu keeps up with progress and key changes.",
  "agent.goalsTab": "Goals",
  "agent.remindersTab": "Automations",
  "agent.trackingFilterAll": "All",
  "agent.newTracking": "New",
  "agent.newAutomationCard": "New automation",
  "agent.newTrackingTitle": "What do you want to start?",
  "agent.newGoalOption": "Set a goal",
  "agent.newGoalOptionDetail": "Define a research goal and break it into milestones.",
  "agent.newReminderOption": "Set an automation",
  "agent.newReminderOptionDetail":
    "Let LingWu check a change on a schedule and bring the context when it fires.",
  "agent.newGoalSubtitle": "Start with a task template, or pick a category to create a goal.",
  "agent.newReminderSubtitle": "Start from a common automation, or define your own trigger.",
  "agent.goalCategoriesHeading": "Goal categories",
  "agent.customReminder": "Custom automation",
  "agent.customReminderDetail": "Choose your own page, trigger and schedule.",
  "agent.addReminder": "Add automation",
  "agent.remindersHeading": "Automations",
  "agent.remindersEmptyTitle": "No automations yet",
  "agent.remindersEmptyDetail":
    "Follow a stock, fund or public page, and LingWu will bring the context to Notifications when a condition triggers.",
  "agent.addFirstReminder": "Add your first automation",
  "agent.monitorContextTitle": "Every automation comes with context.",
  "agent.monitorContextDetail":
    "Besides telling you what changed, LingWu organizes the relevant filing, target movement and questions that still need checking.",
  "agent.goalsHeading": "Goals and milestones",
  "agent.editReminder": "Edit automation",
  "agent.editReminderLabel": "Edit automation: {title}",
  "agent.viewDetails": "View details",
  "agent.reminderName": "Automation name",
  "agent.reminderDescription": "What to watch",
  "agent.reminderDescriptionPlaceholder":
    "For example: filings, earnings and material changes across my watchlist.",
  "agent.taskTemplates": "Goal templates",
  "agent.taskTemplatePlanTitle": "Build a plan",
  "agent.taskTemplatePlanDetail":
    "Break a goal into executable steps and let LingWu keep moving it forward.",
  "agent.taskTemplateDocumentTitle": "Process a document",
  "agent.taskTemplateDocumentDetail":
    "Extract information from an email PDF and prepare a deliverable.",
  "agent.taskTemplateFinanceTitle": "Summarize finances",
  "agent.taskTemplateFinanceDetail":
    "Import transactions, summarize spending and income, and suggest next steps.",
  "agent.taskTemplateGeneralTitle": "General task",
  "agent.taskTemplateGeneralDetail":
    "Describe a complete task and let LingWu keep working on the server.",
  "agent.reminderTemplates": "Automation templates",
  "agent.reminderTplCloseTitle": "Review the close with me",
  "agent.reminderTplCloseDetail":
    "Summarize watchlist moves, important filings and changes worth noting.",
  "agent.reminderTplFilingTitle": "Watchlist filing alert",
  "agent.reminderTplFilingDetail":
    "Follow important filings, earnings and updates for holdings and watched names.",
  "agent.reminderTplPremarketTitle": "Premarket brief",
  "agent.reminderTplPremarketDetail":
    "Sum up overnight markets, major news and today's watch items before the open.",
  "agent.reminderTplEarningsTitle": "Earnings season watch",
  "agent.reminderTplEarningsDetail":
    "Flag upcoming or released earnings for your names and outline the key points.",
  "agent.reminderTplWeeklyTitle": "Weekly watchlist review",
  "agent.reminderTplWeeklyDetail":
    "Collect changes, relevant filings and open questions across the names you follow.",
  "agent.reminderTplPolicyTitle": "Policy watch",
  "agent.reminderTplPolicyDetail":
    "Review policy and industry news for your sectors and flag likely impact.",
  "agent.priceReminderTitle": "{name} price alert",
  "agent.priceReminderDescription":
    "Check the latest public quote for {name} ({code}) and alert me when it falls below the target price.",
  "agent.monitorPageLabel": "Public page URL",
  "agent.saveChanges": "Save changes",
  "agent.invalidMonitorInterval": "Choose a check interval from 1 to 10080 minutes.",
  "agent.invalidMonitorUrl": "Enter an HTTP or HTTPS address for a public page.",
  "agent.invalidReminderTime": "Enter a 24-hour reminder time, for example 15:30.",
  "agent.openTrackingLabel": "Open automation: {title}",
  "agent.checkingEvery": "Checking every {minutes} minutes",
  "agent.reminderTiming": "Reminder timing",
  "agent.scheduleInterval": "Interval",
  "agent.scheduleWeekly": "Weekly",
  "agent.scheduleDailyAt": "Daily at {time}",
  "agent.scheduleWeeklyAt": "{weekday} at {time}",
  "agent.reminderWeekday": "Weekday",
  "agent.reminderTime": "Reminder time (HH:mm)",
  "agent.reminderChannelInApp":
    "Delivered through in-app notifications; if a notification connection is on, it is also sent to your default connection. A trigger updates this automation and does not create another task.",
  "agent.reminderChannelInAppShort": "In-app notification",
  "agent.weekdayMonday": "Monday",
  "agent.weekdayTuesday": "Tuesday",
  "agent.weekdayWednesday": "Wednesday",
  "agent.weekdayThursday": "Thursday",
  "agent.weekdayFriday": "Friday",
  "agent.weekdaySaturday": "Saturday",
  "agent.weekdaySunday": "Sunday",
  "agent.scheduleEvery15m": "Every 15 min",
  "agent.scheduleHourly": "Hourly",
  "agent.scheduleEvery6h": "Every 6 hours",
  "agent.scheduleEveryMinutes": "Every {minutes} min",
  "agent.scheduleDaily": "Daily",
  "agent.stopConfirm": "Confirm stop",
  "agent.trackingEmpty": "A stock price, an earnings report, a target you’re watching.",
  "agent.showLess": "Show less",
  "agent.showMore": "Show {count} more",
  "agent.openGoalLabel": "Open goal: {title}",
  "agent.goalsEmpty": "Sound investing starts with sound research.",
  "agent.goalsEmptyTitle": "No goals yet",
  "agent.trackingEmptyTitle": "No goals or automations yet",
  "agent.trackingEmptyDetail":
    "Set a research goal, or let LingWu watch key changes on a schedule.",
  "agent.automationsHeroTitle": "Automations",
  "agent.automationsHeroDescription":
    "Schedule condition checks and follow-ups so LingWu keeps watching what matters.",
  "agent.automationsEmptyTitle": "No automations yet",
  "agent.automationsEmptyDetail": "Let LingWu watch key changes on a schedule.",
  "agent.milestoneProgress": "Milestones {done}/{total}",
  "agent.createGoal": "Create a goal",
  "agent.categoryHealth": "Macro research",
  "agent.categoryRelationships": "Equity research",
  "agent.categoryFinances": "Portfolio & trading",
  "agent.categorySomethingElse": "Something else",
  "agent.createGoalA11y": "Create {category} goal",
  "agent.trackSomething": "Track a target or metric",
  "agent.yourGoal": "Your goal",
  "agent.yourGoalPlaceholder": "Build a reproducible backtest strategy",
  "agent.successLookLike": "What does success look like?",
  "agent.milestonesPerLine": "Milestones (one per line)",
  "agent.createGoalButton": "Create goal",
  "agent.templateExamples": "Templates (tap to fill)",
  "agent.tplBriefingTitle": "Daily market briefing",
  "agent.tplBriefingDesc":
    "Track overnight global markets and today's key events into a readable briefing for morning decisions.",
  "agent.tplBriefingMilestone1":
    "Summarize overnight closes across US, European and Asia-Pacific markets",
  "agent.tplBriefingMilestone2": "List today's key economic data and earnings calendar",
  "agent.tplBriefingMilestone3": "Generate and save a weekly market briefing",
  "agent.tplRateTitle": "Rates & policy watch",
  "agent.tplRateDesc":
    "Track rates, inflation and central-bank policy, and assess the potential impact on your holdings.",
  "agent.tplRateMilestone1": "Summarize recent central-bank decisions and rate moves",
  "agent.tplRateMilestone2": "Compile key inflation and employment data",
  "agent.tplRateMilestone3": "Draft an initial read on the policy impact",
  "agent.tplStockDeepTitle": "Deep-dive a stock",
  "agent.tplStockDeepDesc":
    "Run full fundamentals and valuation research on a target stock and produce a structured report.",
  "agent.tplStockDeepMilestone1":
    "Pull the latest filings and compute key metrics: PE, PB, ROE, revenue growth",
  "agent.tplStockDeepMilestone2": "Search recent news, filings and broker research",
  "agent.tplStockDeepMilestone3": "Compare valuation with peers and draw conclusions",
  "agent.tplEarningsTitle": "Earnings deep-dive",
  "agent.tplEarningsDesc":
    "Interpret the latest earnings report: core figures, changes and potential risks.",
  "agent.tplEarningsMilestone1": "Extract core figures: revenue, profit, cash flow",
  "agent.tplEarningsMilestone2": "Analyze YoY/QoQ changes and what drives them",
  "agent.tplEarningsMilestone3": "List key risks and metrics to keep watching",
  "agent.tplPortfolioTitle": "Portfolio health check",
  "agent.tplPortfolioDesc":
    "Regularly review allocation, concentration and risk exposure, and spot where rebalancing is needed.",
  "agent.tplPortfolioMilestone1": "Compute asset allocation and sector breakdown",
  "agent.tplPortfolioMilestone2": "Calculate returns, drawdown and benchmark comparison",
  "agent.tplPortfolioMilestone3": "Suggest a rebalancing plan",
  "agent.tplNotesTitle": "Investment notes & review",
  "agent.tplNotesDesc": "Record buy theses and rationale, and re-test them weekly.",
  "agent.tplNotesMilestone1": "Log holdings rationale, buy theses and key assumptions",
  "agent.tplNotesMilestone2": "Re-test theses weekly and log any drift",
  "agent.tplNotesMilestone3": "Produce a weekly review summary",
  "agent.tplBusinessTitle": "Break down a company's business model",
  "agent.tplBusinessDesc":
    "Study a company's business model, moat and competitive position to judge its long-term value.",
  "agent.tplBusinessMilestone1": "Map the business model and revenue sources",
  "agent.tplBusinessMilestone2": "Analyze the moat and competitive landscape",
  "agent.tplBusinessMilestone3": "Summarize key points and what to track",
  "agent.tplIndustryTitle": "Research an industry",
  "agent.tplIndustryDesc":
    "Study an industry's size, structure and trends to locate opportunities and risks.",
  "agent.tplIndustryMilestone1": "Describe industry size and growth trend",
  "agent.tplIndustryMilestone2": "Analyze competitive structure and key players",
  "agent.tplIndustryMilestone3": "Draft an industry research summary",
  "agent.milestonesProgress": "{done} of {total} milestones",
  "agent.delegate": "Create task",
  "agent.completeGoal": "Complete goal",
  "agent.planNextSteps": "Plan next steps",
  "agent.planTaskTitle": "Plan: {title}",
  "agent.planTaskPrompt": "Create a practical plan for this goal: {title}. {description}",
  "agent.whatWatching": "What are you watching?",
  "agent.watchingPlaceholder": "A target price for a stock I follow",
  "agent.tryBuiltInPage": "Try the built-in availability page",
  "agent.publicPageUrl": "Public page URL",
  "agent.notifyMeWhen": "Notify me when",
  "agent.conditionPageChanges": "Page changes",
  "agent.conditionTextAppears": "Text appears",
  "agent.conditionPriceBelow": "Price drops below",
  "agent.textToLookFor": "Text to look for",
  "agent.targetPrice": "Target price",
  "agent.monitorCurrency": "Price currency",
  "agent.currencyCny": "Renminbi · CNY",
  "agent.currencyHkd": "Hong Kong dollar · HKD",
  "agent.currencyUsd": "US dollar · USD",
  "agent.monitorCurrencyHint":
    "Only prices in the selected currency are compared. No currency conversion.",
  "agent.checkEveryMinutes": "Check every (minutes)",
  "agent.samplePageNote": "Changes to this built-in page stay in your workspace.",
  "agent.monitorServerNote":
    "LingWu checks this public page on the server and saves meaningful changes in Notifications.",
  "agent.startTracking": "Start automation",
  "agent.builtInAvailabilityPage": "Built-in availability page",
  "agent.watchForPageChange": "Watch for a page change",
  "agent.watchForText": "Watch for “{value}”",
  "agent.priceBelow": "Price below {value}",
  "agent.monitorInterval": "Every {minutes} min · {checks} checks",
  "agent.monitorLastCheck": "Last check: {time}",
  "agent.monitorNextCheck": "\nNext check: {time}",
  "agent.checkNow": "Check now",
  "agent.stopTracking": "Stop automation",
  "agent.changeAvailability": "Change availability",
  "agent.notificationsTitle": "Notifications",
  "agent.notificationsSubtitle": "Results and decisions that need your attention.",
  "agent.notificationGroupStandalone": "Standalone",
  "agent.notificationGroupCount": "{count} updates",
  "agent.notificationGroupUnread": "{count} unread",
  "agent.newChip": "New",
  "agent.read": "Read",
  "agent.markRead": "Mark read",
  "agent.markAllRead": "Mark all read",
  "agent.allCaughtUp": "You're all caught up",
  "agent.notificationsEmptyDetail":
    "Results, meaningful changes and requests for your input will appear here.",
  "agent.searchApps": "Search apps",
  "agent.searchConnectors": "Search connectors",
  "agent.searchCapabilities": "Search skills or connectors",
  "agent.hubPluginsDetail": "Bring a runtime into the workspace",
  "agent.hubSkillsDetail": "Research skill library — install on an agent and use it in chat",
  "agent.hubConnectorsShortDetail": "External tools and services",
  "agent.hubSearchPlugins": "Search plugins",
  "agent.hubSearchSkills": "Search skills",
  "agent.hubSearchConnectors": "Search connectors",
  "agent.hubAllCategories": "All categories",
  "agent.hubCategoryAll": "All",
  "agent.skillMarketAll": "Skill market",
  "agent.hubCategoryResearch": "Research",
  "agent.hubCategoryAnalysis": "Analysis",
  "agent.hubCategoryWriting": "Writing",
  "agent.hubCategoryMonitoring": "Monitoring",
  "agent.hubCategoryConnections": "External tools",
  "agent.hubCategoryWorkspace": "Workspace",
  "agent.hubCategoryFeatured": "Featured",
  "agent.hubCategoryResearchData": "Investment data",
  "agent.hubCategorySearch": "Web search",
  "agent.hubCategoryOffice": "Productivity",
  "agent.hubCategoryDocuments": "Document parsing",
  "agent.hubCategoryFiles": "Files",
  "agent.hubCategoryDevelopment": "Development",
  "agent.hubConnectorEmail": "Email address",
  "agent.hubConnectorCode": "App password",
  "agent.hubConnectorUrl": "Personal URL",
  "agent.hubConnectorConnect": "Connect",
  "agent.hubConnectorUpdate": "Update connection",
  "agent.hubConnectorKeyHint":
    "The saved key is shown masked. Type a new key in the field to replace it.",
  "agent.hubConnectorDisconnect": "Disconnect",
  "agent.hubSkillCategoryMarketMacro": "Market & Macro",
  "agent.hubSkillCategoryCompanyFundamentals": "Companies & Earnings",
  "agent.hubSkillCategoryValuationModeling": "Valuation & Modeling",
  "agent.hubSkillCategoryPortfolioTrading": "Portfolio & Trading",
  "agent.hubSkillCategoryDealsPrivateCapital": "Deals & Private Capital",
  "agent.hubSkillCategoryWealthRisk": "Wealth & Risk",
  "agent.hubSkillCategoryResearchTools": "Research & Tools",
  "agent.hubPluginCount": "{count} plugins",
  "agent.hubSkillCount": "{count} skills",
  "agent.hubConnectorCount": "{count} connectors",
  "agent.hubSourceLingwu": "@LingWu",
  "agent.hubSourceWorkspace": "@LingWu",
  "agent.hubStateReady": "One-click start",
  "agent.hubStateConnected": "Connected",
  "agent.hubStateAvailable": "Available",
  "agent.hubStateOpen": "Open",
  "agent.hubConnectorStateConnected": "Connected",
  "agent.hubConnectorStateDisconnected": "Not connected",
  "agent.hubPluginNoMatchTitle": "No matching plugins",
  "agent.hubSkillNoMatchTitle": "No matching skills",
  "agent.hubConnectorNoMatchTitle": "No matching connectors",
  "agent.hubNoMatchDetail": "Try another search or category.",
  "agent.hubConnectorsSheetSubtitle":
    "Connect the services that bring external context into LingWu.",
  "agent.hubModelDetail": "Choose and manage the model powering LingWu.",
  "agent.hubGmailDetail": "Bring relevant mail threads and PDFs into research.",
  "agent.hubCalendarDetail": "Review events and invitations alongside your work.",
  "agent.hubBrowserDetail": "Read public reports and filings in a managed browser.",
  "agent.hubOpenBotDetail": "Connect an OpenBot execution backend for agent work.",
  "agent.appsHeroEyebrow": "Skills & connectors",
  "agent.appsHeroTitle": "Make LingWu work the way you research.",
  "agent.appsHeroDetail":
    "Skills are methods. Connectors bring accounts and runtimes into the workspace, and the tools that come with them.",
  "agent.appsFilterAll": "All",
  "agent.appsFilterPlugins": "Plugins",
  "agent.appsFilterSkills": "Skills",
  "agent.appsFilterConnectors": "Connectors",
  "agent.appsNoMatchTitle": "No matching apps",
  "agent.appsNoMatchDetail": "Try another search or switch to a different capability type.",
  "agent.pluginsHeading": "Plugins",
  "agent.pluginsDetail":
    "Package recurring research workflows into repeatable, one-click entry points.",
  "agent.skillsHeading": "Skills",
  "agent.mySkills": "My skills",
  "agent.mySkillsEmpty":
    "No skills yet. Tap “Create skill” above to write one, or “Upload skill” to import an existing one.",
  "agent.mySkillDeletedToast": "Deleted “{title}”.",
  "agent.mySkillDeleteConfirmTitle": "Permanently delete “{title}”?",
  "agent.mySkillDeleteConfirmNoteAll": "This permanently deletes the skill, This can't be undone.",
  "agent.mySkillDeleteAction": "Delete skill",
  "agent.skillsDetail":
    "Add reusable specialist skills to this Agent so it can handle analysis, execution and collaboration when needed.",
  "agent.marketHeading": "Agent market",
  "agent.marketListHeading": "All",
  "agent.marketShortDetail": "Discover and import public agents",
  "agent.marketTabPublic": "Agent market",
  "agent.marketTabMine": "My agents",
  "agent.marketSourceBuiltin": "@LingWu",
  "agent.marketSourceUser": "@User published",
  "agent.marketPublicBadge": "Published",
  "agent.marketImport": "Import",
  "agent.marketImportTitle": "Import agent",
  "agent.marketImportConfirm": "Import",
  "agent.marketImportHint":
    "Imports the basic info, persona, instructions, skills and connector. The imported agent appears in your agent chat list, ready for further edits.",
  "agent.marketRemoteImport": "Import",
  "agent.marketRemoteImportTitle": "Import agent",
  "agent.marketRemoteImportConfirm": "Import",
  "agent.marketRemoteImportHint":
    "Imports the basic info, persona, instructions, skills and connector. The imported agent appears in your agent chat list, ready for further edits.",
  "agent.marketImportedToast":
    "Imported successfully! Agent “{name}” has been added to your agent chat list.",
  "agent.marketEmptyTitle": "No public agents in the market yet",
  "agent.marketEmptyDetail":
    "Open an agent's detail page and tap “Publish” to share it to the market.",
  "agent.marketMineEmptyTitle": "You haven't published any agents",
  "agent.marketMineEmptyDetail":
    "Tap “Publish” on an agent's detail page; published agents appear here.",
  "agent.hubSearchAgents": "Search agents",
  "agent.hubAgentCount": "{count} agents",
  "agent.cardUsageCount": "{count} uses",
  "agent.cardImportCount": "{count} imports",
  "agent.hubAgentNoMatchTitle": "No matching agents",
  "agent.marketCategoryLatest": "Newly shared",
  "agent.marketLatestEmptyTitle": "No agents shared yet",
  "agent.marketLatestEmptyDetail":
    "Publish your own agent, or wait for others to share theirs — they show up here right away.",
  "agent.marketCategoryMarketAnalysis": "Market analysis",
  "agent.marketCategoryValuationModeling": "Valuation & modeling",
  "agent.marketCategoryDealsIb": "Deals & IB",
  "agent.marketCategoryOpsCompliance": "Ops & compliance",
  "agent.marketCategoryResearchDebate": "Research & debate",
  "agent.marketCategoryDecision": "Decision & execution",
  "agent.marketCategoryPartners": "Data providers",
  "agent.marketPublish": "Publish",
  "agent.marketUnpublish": "Unpublish",
  "agent.marketPublishHint":
    "Once published, this agent appears under “Agent market → Newly shared” and “My agents”, and others can import it.",
  "agent.marketPublishedHint":
    "This agent is published. Find it under “Agent market → Newly shared”; others can import it.",
  "agent.marketPublishedToast":
    "Published “{name}” to the market. Find it under “Agent market → Newly shared”.",
  "agent.marketUnpublishedToast": "Unpublished “{name}”.",
  "agent.marketDetailPersona": "Persona & responsibilities",
  "agent.marketDetailRole": "Role",
  "agent.marketDetailResponsibility": "Core responsibilities",
  "agent.marketDetailPersonaText": "Persona",
  "agent.marketDetailCategory": "Category",
  "agent.marketDetailInstruction": "Instructions & skill connectors",
  "agent.marketDetailInstructions": "Instructions",
  "agent.marketDetailNoInstructions": "This agent does not provide instructions yet.",
  "agent.marketDetailExpand": "Show all",
  "agent.marketDetailCollapse": "Collapse",
  "agent.marketDetailSkills": "Skill connectors",
  "agent.marketDetailNoSkills": "This agent has no preset skills.",
  "agent.marketDetailSkillsInDetail": "This agent does not added any skills.",
  "agent.marketDetailPinnedSkills": "Always-on skills",
  "agent.marketDetailPinnedHint": "This agent uses these skills before every reply.",
  "agent.marketDetailNoPinnedSkills": "This agent has no always-on skills.",
  "agent.marketDetailOtherSkills": "Other skills",
  "agent.marketDetailConnectors": "External connectors",
  "agent.marketDetailConnectorBuiltin":
    "This official agent has no connectors added right now. After importing, you can add your own under “Connectors” on the agent detail page.",
  "agent.marketDetailConnectorUser": "This agent does not added any connectors.",
  "agent.marketTabInstructions": "Instructions",
  "agent.marketTabSkills": "Skills",
  "agent.marketTabConnectors": "Connectors",
  "agent.marketDetailOpenAgent": "Open details",
  "agent.connectorsHeading": "Connectors",
  "agent.connectorsDetail": "Bring models, mail, calendars and browsing into your workspace.",
  "agent.workspaceAppsHeading": "Workspace apps",
  "agent.workspaceAppsDetail":
    "Open organized mail and calendar views directly without reconnecting.",
  "agent.capabilityEnabled": "Enabled",
  "agent.capabilityOpen": "Open",
  "agent.pluginDeepResearch": "Deep research",
  "agent.pluginDeepResearchDetail":
    "Run traceable multi-step research from question framing and source review to synthesis.",
  "agent.pluginDeepResearchPrompt":
    "Start a deep research task: frame the question, review reliable sources, verify key data, and finish with a source-backed conclusion that separates assumptions and open questions.",
  "agent.pluginDailyReview": "Daily review",
  "agent.pluginDailyReviewDetail":
    "Summarize watchlist moves, task progress and decisions that need you.",
  "agent.pluginPortfolioReview": "Portfolio review",
  "agent.pluginPortfolioReviewDetail":
    "Review concentration, profit and loss changes, and allocation risk.",
  "agent.skillEarnings": "Earnings breakdown",
  "agent.skillEarningsDetail":
    "Extract key metrics, year-over-year changes and anomalies worth investigating.",
  "agent.skillEarningsPrompt":
    "Break down the latest earnings report: extract revenue, profit, cash flow and key operating metrics, explain year-over-year changes, and flag anomalies that need more verification.",
  "agent.skillReport": "Research report",
  "agent.skillReportDetail":
    "Turn evidence and conclusions into a structured, source-backed report.",
  "agent.skillReportPrompt":
    "Turn the current research into a structured report with the core conclusion, key evidence, valuation or risk assumptions, counterevidence and open questions, while preserving sources.",
  "agent.skillNotes": "Investment notes",
  "agent.skillNotesDetail":
    "Capture buy and sell rationale, research insights and theses to verify.",
  "agent.skillMonitoring": "Automation",
  "agent.skillMonitoringDetail":
    "Get notified when a price, page or key piece of information changes.",
  "agent.skillDetailCategory": "Category",
  "agent.skillDetailChinese": "Chinese",
  "agent.skillDetailEnglish": "English",
  "agent.skillDetailSource": "Skill source",
  "agent.skillDetailOfficial": "Official site",
  "agent.skillDetailUse": "Use this skill",
  "agent.skillAddedToChat": "“{title}” is ready in the chat composer.",
  "agent.skillInstallAction": "Add to Agent/Channel",
  "agent.skillInstallTitle": "Add to Agent/Channel",
  "agent.skillInstallHint":
    "Agents and Channels that already have this skill are marked as added. Tap a target to add or remove it; copies that must be kept are locked.",
  "agent.skillInstallHintNoLock":
    "Agents and Channels that already have this skill are marked as added. Tap a target to add or remove it.",
  "agent.skillInstallInstalled": "Added",
  "agent.skillInstallSummary": "{count} Agents or Channels added",
  "agent.skillShareNoTargets":
    "No Agents or Channels yet. Create one first, then add this skill to it.",
  "agent.skillShareLocked": "Added · locked",
  "agent.skillShareBlockedToast":
    "This copy can't be removed — the skill must stay in at least one Agent.",
  "agent.skillInstalledToast": "“{title}” added to {agent}.",
  "agent.skillSaveFailed":
    "The skill was not saved on the server. The installed list was restored from the server.",
  "agent.skillUninstalledToast": "“{title}” removed from {agent}.",
  "agent.skillDetachedToast": "“{title}” removed from {agent}. It's still in My Skills.",
  "agent.skillPinCheckbox": "Always on: use this skill before every reply",
  "agent.skillPinnedGroup": "Always on",
  "agent.skillPinnedGroupHint": "Used before every reply. Drag to reorder.",
  "agent.skillMoveUp": "Move up",
  "agent.skillMoveDown": "Move down",
  "agent.skillOtherGroup": "Other skills (used when needed)",
  "agent.skillPinEmpty": "Check a skill below to use it before every reply",
  "agent.skillPinStats": "{count} skills · {pinned}/{limit} always on · ~{used} / {total} tokens",
  "agent.skillPinNearLimit": "Near the limit",
  "agent.skillPinOverBudget": "Extra skills will only keep key points",
  "agent.skillPinLimit": "Up to {n} always-on skills per Agent",
  "agent.skillPinUndone": "“{title}” is no longer always on",
  "agent.skillRemovePinned": "Removing also turns off always-on",
  "agent.skillPlatformBadge": "Set by LingWu",
  "agent.skillPlatformNote": "Provided by LingWu and can't be removed.",
  "agent.skillSummaryOnly": "Key points only",
  "agent.skillEstTokens": "~{tokens}",
  "agent.skillPreview": "Preview what's added",
  "agent.skillPreviewFooter": "This is added before every reply",
  "agent.skillPinnedInChannels": "Also always on in channels",
  "agent.skillPinnedTag": "Always on · {n}",
  "agent.skillPinnedDuplicate": "Same as above, not counted twice",
  "agent.skillPinToggleHint":
    "When on, this skill is used before every reply and takes about {tokens} extra tokens.",
  "agent.skillPinToggleHintUnknown": "When on, this skill is used before every reply.",
  "agent.skillPinLengthWarning":
    "This skill is long. Only its key points are added, and the full text is read when needed.",
  "agent.onYourComputer": "On your computer",
  "agent.shortcutPortfolioDetail": "Holdings, P/L and allocation",
  "agent.shortcutNotesDetail": "Buy/sell reasons, research notes and thesis tracking",
  "agent.shortcutMailDetail": "Read messages and prepare replies",
  "agent.shortcutCalendarDetail": "Events and reviewed invitations",
  "agent.memory": "Memory",
  "agent.memoryDetail": "Context you can inspect, correct or forget.",
  "agent.rememberAboutMe": "Remember something about me",
  "agent.rememberPlaceholder": "I prefer morning meetings",
  "agent.remember": "Remember",
  "agent.memorySourceUserAdded": "User added in Apps",
  "agent.saveCorrection": "Save correction",
  "agent.forget": "Forget",
  // 服务端运行时生成的固定文案（计划步骤 + 活动事件标题），见 translate.ts 的 runtimeLabel。
  "agent.run.plan.findSourceDocument": "Find the source document",
  "agent.run.plan.fillNewCopy": "Fill a new copy",
  "agent.run.plan.prepareReply": "Prepare a reply",
  "agent.run.plan.waitForDecision": "Wait for your decision",
  "agent.run.plan.recordOutcome": "Record the outcome",
  "agent.run.plan.checkSource": "Check the source",
  "agent.run.plan.compareLastObservation": "Compare with the last observation",
  "agent.run.plan.reportChange": "Report a meaningful change",
  "agent.run.plan.validateTransactions": "Validate transactions",
  "agent.run.plan.calculateSummary": "Calculate the summary",
  "agent.run.plan.saveTracker": "Save your tracker",
  "agent.run.plan.understandOutcome": "Understand the outcome",
  "agent.run.plan.planWork": "Plan the work",
  "agent.run.plan.useTools": "Use connected tools",
  "agent.run.plan.returnResult": "Return a result",
  // Tool step titles (the fixed description of each server-side tool call).
  "agent.run.tool.setPlan": "Make a concrete plan for the delegated outcome",
  "agent.run.tool.readWorkspace": "Read the authorized workspace sources",
  "agent.run.tool.readMailThread": "Read the complete selected email thread",
  "agent.run.tool.importPdf": "Import a selected email PDF attachment",
  "agent.run.tool.inspectPdf": "Inspect the supported fields of a PDF",
  "agent.run.tool.fillPdf": "Save a new PDF using only values supplied by the user",
  // The server description is a full paragraph written for the model; the timeline
  // shows the short title instead.
  "agent.run.tool.searchWeb": "Search the public web",
  "agent.run.tool.readWeb": "Read a public webpage in the agent browser",
  "agent.run.tool.saveArtifact": "Save a persistent plan, comparison or report",
  "agent.run.tool.prepareEmail": "Prepare the exact email for a separate user review",
  "agent.run.tool.prepareEvent": "Prepare an event for a separate user review",
  "agent.run.tool.finishTask": "Finish only when the requested outcome is actually achieved",
  "agent.run.event.startedWorking": "Started working",
  "agent.run.event.resumedWork": "Resumed work",
  "agent.run.event.agentUpdate": "Agent update",
  "agent.run.event.approvedActionCompleted": "Approved action completed",
  "agent.run.event.taskNeedsAttention": "Task needs attention",
  "agent.run.event.modelTimedOut": "Model run timed out after five minutes",
  // Browser worker error messages (browser.ts)
  "agent.run.event.browserNotConfigured":
    "Browser worker is not configured. Start it using the setup guide.",
  "agent.run.event.browserUnavailable":
    "Browser worker is unavailable. Check that its container is running.",
  "agent.run.event.browserRequestFailed": "Browser request failed",
  "agent.run.event.workCompleted": "Work completed",
  "agent.run.event.analyzingTransactions": "Analyzing the imported transactions",
  "agent.run.event.foundDocument": "Found the document",
  "agent.run.event.savedFilledCopy": "Saved a filled copy",
  "agent.run.event.meaningfulChange": "A meaningful change was found",
  "agent.run.event.detailsNeeded": "Your details are needed",
  "agent.run.event.readyForReview": "Ready for your review",
  "agent.run.event.multiAgentResearchComplete": "Multi-agent research complete",
  "agent.run.event.newBrowserSession": "New browser session",
  "agent.run.event.watchNeedsAttention": "Watch needs attention",
  "agent.run.event.watchPaused": "Watch paused after repeated failures",
  "agent.run.event.checkFailedRetry": "Check failed; retry scheduled",
  "agent.run.event.pauseForFact": "Pause for a fact or decision that is missing",
  "agent.run.event.stoppedByUser": "You stopped this task.",
  "agent.run.event.runEndedWithoutCompletion":
    "The agent reached the end of this run without confirming completion. Give it a follow-up instruction to continue.",
  // Fixed notification copy written when a source refresh fails.
  "agent.run.event.sourceRefreshNeedsAttention": "Source refresh needs attention",
  "agent.run.event.sourceRefreshRetry": "Reconnect the source or refresh Ideas to see the error.",
  // Fixed notification copy written when an accepted idea fails to start a task.
  "agent.run.event.acceptedIdeaNeedsAttention": "Accepted idea needs attention",
  "agent.run.event.acceptedIdeaRetry": "Open the idea again after making room for another task.",
  "agentSpace.myAgents": "My Agents",
  "agentSpace.createAgent": "Create Agent",
  "agentSpace.createEntry": "New",
  "agentSpace.account": "Personal account",
  "agentSpace.connectors": "Connectors",
  "agentSpace.connectorsHint":
    "Connectors belong to this account. This list is only the ones assigned to this agent.",
  "agentSpace.connectorsEmpty": "No connectors are assigned to this agent yet.",
  "agentSpace.addConnector": "Add connector",
  "agentSpace.connectorCount": "{count} connectors",
  "agentSpace.addConnectorHint":
    "Only connectors linked to your account are listed. Tap to add, tap again to remove.",
  "agentSpace.addConnectorSearch": "Search connectors",
  "agentSpace.addConnectorEmpty": "No matching connectors.",
  "agentSpace.removeConnector": "Remove",
  "agent.connectorInstalledToast": 'Added "{name}" to {agent}.',
  "agent.connectorUninstalledToast": 'Removed "{name}" from {agent}.',
  "agentSpace.personalCenter": "Personal center",
  "agentSpace.systemAgent": "System default Agent",
  "agentSpace.more": "Workspace",
  "agentSpace.resizeAgentList": "Resize Agent list",
  "agentSpace.resizeCapabilities": "Resize global capabilities panel",
  "agentSpace.resizeColumnHint":
    "Drag to resize, double-click to reset, or use the left and right arrow keys.",
  "agentSpace.collapseRail": "Collapse right sidebar",
  "agentSpace.expandRail": "Expand right sidebar",
  "agentSpace.closeRail": "Close sidebar",
  "agentSpace.openSidePage": "Open the agent panel",
  "agentSpace.editAvatar": "Edit avatar",
  "agentSpace.moreDelegated": "More",
  "agentSpace.searchBots": "Search",
  "agentSpace.newNotifications": "New notifications",
  "agentSpace.connectApps": "Capabilities & market",
  "agentSpace.backToBots": "Back to bots",
  "agentSpace.noBotMessages": "No messages yet",
  "agentSpace.noBotMatch": "No matching bots",
  "agentSpace.globalArea": "Global",
  "agentSpace.today": "Today",
  "agentSpace.todayDetail": "Movable targets, reviews and upcoming event days",
  "agentSpace.marketBrief": "Market brief",
  "agentSpace.marketBriefDetail": "Market overview and data timestamp",
  "agentSpace.insights": "Insight cards",
  "agentSpace.insightsDetail": "Conclusions and sources across Agents",
  "agentSpace.watchlist": "My watchlist",
  "agentSpace.watchlistAndPortfolio": "Watchlists & portfolios",
  "agentSpace.watchlistDetail": "Watchlists, holdings and portfolios",
  "agentSpace.addTask": "Tasks & automations",
  "agentSpace.watchlistPageDescription":
    "Manage watchlists, holdings and portfolios in one workspace shared by every Agent.",
  "agentSpace.tasks": "Tasks & automations",
  "agentSpace.tasksDetail": "Task progress, results and automations",
  "agentSpace.agentLearned": "What {name} can do",
  "agentSpace.agentCapabilities": "{name}'s skills",
  "agentSpace.taskHistory": "Task history",
  "agentSpace.allCapabilities": "All skills",
  "agentSpace.unlockMoreFeatures": "Add skills",
  "agentSpace.activeTasks": "{count} active tasks",
  "agentSpace.noActiveTasks": "No active tasks",
  "agentSpace.backToChat": "Back to chat",
  "agentSpace.chooseAgent": "Choose an Agent",
  "agentSpace.chooseAgentDetail": "Each Agent keeps its own messages, drafts and skills.",
  "agentSpace.current": "Current",
  "agentSpace.deleteAgent": "Delete Agent",
  "agentSpace.deleteAgentNote":
    "Removes this Agent entry. The system default Agent cannot be deleted.",
  "agentSpace.deleteConfirmTitle": "Delete this Agent?",
  "agentSpace.deleteConfirmAction": "Confirm",
  "agentSpace.pinAgent": "Pin Agent",
  "agentSpace.unpinAgent": "Unpin Agent",
  "agentSpace.restoreAgents": "Restore removed Agents",
  "agentSpace.restoreDone": "Restored from backup.",
  "agentSpace.restoreFailed": "Restore failed. Please try again later.",
  "agentSpace.manageAgent": "Manage",
  "agentSpace.agentDetails": "Agent details",
  "agentSpace.changesSaved": "Saved.",
  "agentSpace.modelFollowDefault": "Use the default model · {model}",
  "agentSpace.modelHint":
    "When selected, this Agent's chats and background tasks use that model; otherwise it follows the workspace default.",
  "agentSpace.persona": "Role & persona",
  "agentSpace.editPersona": "Edit persona",
  "agentSpace.resources": "Agent resources",
  "agentSpace.library": "Library",
  "agentSpace.artifacts": "Analysis artifacts",
  "agentSpace.skills": "Skills",
  "agentSpace.instructions": "Instructions",
  "agentSpace.instructionsPlaceholder":
    "For example: lead with the conclusion, then the evidence; date every data point; state uncertainty explicitly.",
  "agentSpace.instructionsEdit": "Edit",
  "agentSpace.instructionsPreview": "Preview",
  "agentSpace.instructionsPreviewEmpty":
    "Enter instructions to preview how the Markdown will render.",
  "agentSpace.saveInstructions": "Save instructions",
  "agentSpace.analysisHistory": "Tasks",
  "agentSpace.delegatedWork": "Tasks",
  "agentSpace.delegatedWorkHint":
    "Active automations, plus queued, running, succeeded and failed tasks.",
  "agentSpace.workDateToday": "Today",
  "agentSpace.workDateYesterday": "Yesterday",
  "agentSpace.savePersona": "Save persona",
  "agentSpace.agentName": "Agent name",
  "agentSpace.agentRole": "Core responsibility",
  "agentSpace.tone": "Tone",
  "agentSpace.verbosity": "Response length",
  "agentSpace.agentPersona": "Persona",
  "agentSpace.systemCannotDelete": "The system default Agent always remains available.",
  "agentSpace.createTitle": "Create a new Agent",
  "agentSpace.createSubtitle": "Let every Agent focus on what it does best.",
  "agentSpace.templateMarket": "Market Agent",
  "agentSpace.templateMarketDetail": "Quotes, briefings and meaningful changes",
  "agentSpace.templateAsset": "Portfolio Agent",
  "agentSpace.templateAssetDetail": "Allocation, risk and reviews",
  "agentSpace.templateResearch": "Research Agent",
  "agentSpace.templateResearchDetail": "Dig into a company: business, moat, valuation",
  "agentSpace.templateEarnings": "Earnings Agent",
  "agentSpace.templateEarningsDetail": "Read filings and calls, track guidance shifts",
  "agentSpace.templateMacro": "Macro Agent",
  "agentSpace.templateMacroDetail": "Rates, FX and policy, with the transmission path",
  "agentSpace.templateRisk": "Risk Agent",
  "agentSpace.templateRiskDetail": "Drawdowns, concentration and stress tests",
  "agentSpace.templateReview": "Review Agent",
  "agentSpace.templateReviewDetail": "Review trades and expose discipline gaps",
  "agentSpace.templateCustom": "Custom Agent",
  "agentSpace.templateCustomDetail": "Define its name, persona and skills",
  "agentSpace.customizeTitle": "Meet your new Agent",
  "agentSpace.createAction": "Create {name}",
  "agentSpace.avatar": "Choose a channel avatar",
  // Agent scenario (profile/create/onboarding) heading; channel scenario keeps agentSpace.avatar above.
  "agentSpace.agentAvatar": "Choose an Agent avatar",
  "agentSpace.skillCenter": "Skills",
  "agentSpace.libraryEmpty":
    "No resources yet. Files and analysis produced by this Agent's tasks will appear here.",
  "agentSpace.createSkill": "Create skill",
  "agentSpace.uploadSkill": "Upload skill",
  "agentSpace.uploadSkillHint":
    "Upload either a plain SKILL.md or a .zip skill package: choose a file, or drop one into the area below.",
  "agentSpace.uploadSkillDropzoneTitle": "Choose or drop a SKILL.md / .zip",
  "agentSpace.uploadSkillDropzoneHint": "SKILL.md up to 512 KB, .zip up to 5 MB",
  "agentSpace.uploadSkillDropzoneDragHint": "You can also drag a file here and drop it",
  "agentSpace.skillUploadedToast": "Uploaded “{title}”",
  "agentSpace.addSkill": "Add skill",
  "agentSpace.addSkillHint":
    "Tap to add or remove (including your own skills); tap the icon or long-press for details, or search to filter.",
  "agentSpace.addSkillDetailHint": "View skill details",
  "agentSpace.addSkillCustomTag": "Custom",
  "agentSpace.addSkillSearch": "Search skills",
  "agentSpace.addSkillEmpty": "No matching skills.",
  "agentSpace.addSkillMore": "{count} more skills. Type a keyword to narrow the list.",
  "agentSpace.editSkill": "Edit skill",
  "agentSpace.deleteSkill": "Delete",
  "agentSpace.removeSkill": "Remove",
  "agentSpace.skillName": "Skill name",
  "agentSpace.skillPurpose": "One-line purpose",
  "agentSpace.skillInstructions": "Work instructions",
  "agentSpace.skillInstructionsPreview": "Preview",
  "agentSpace.skillInstructionsEdit": "Edit",
  "agentSpace.skillInstructionsPreviewEmpty":
    "Nothing to preview yet. Switch back to edit and write some Markdown.",
  "agentSpace.skillInstructionsMarkdownHint":
    "Markdown is supported (headings, lists, tables, code blocks). Tap Preview to render.",
  "agentSpace.skillOutput": "Output format",
  "agentSpace.skillSampleName": "Cash flow quality check",
  "agentSpace.skillSamplePurpose":
    "Compare earnings and operating cash flow using the latest financial statements",
  "agentSpace.skillSampleInstructions":
    "Extract revenue, net income, operating cash flow and receivables. Compare how each moved, then list the points that need verification against the source filing.",
  "agentSpace.skillSampleOutput":
    "Lead with the conclusion, then list the data, open questions and next verification step.",
  "agentSpace.skillFiles": "Package files",
  "agentSpace.skillFilesEmpty": "This skill only contains plain SKILL.md text for now.",
  "agentSpace.skillReplacePackage": "Replace package",
  "agentSpace.skillReplacePackageZipOnly":
    "Please choose a .zip skill package to replace the attached files.",
  "agentSpace.skillPackageReplacedToast": "Replaced the package for “{title}”",
  "agentSpace.skillScriptsAllowedTitle": "Allow scripts on my computer",
  "agentSpace.skillScriptsAllowedHint":
    "When enabled, this skill's reviewed scripts can be copied into your computer sandbox. They still do not run automatically.",
  "agentSpace.saveSkill": "Save skill",
  "agentSpace.skillCount": "{count} skills",
  "agentSpace.skillEmptyTitle": "No skills yet",
  "agentSpace.skillEmpty": "No skills yet. Tap Add skill in the top-right to browse the library.",
  "agentSpace.skillDisabled": "Disabled",
  "agentSpace.skillVersion": "Version {version}",
  "agentSpace.preferences": "Name & investment preferences",
  "agentSpace.preferencesDetail": "User-level settings shared by every Agent in your workspace.",
  "agentSpace.userName": "What should Agents call you?",
  "agentSpace.risk": "Investment style",
  "agentSpace.horizonPreference": "Time horizon · optional",
  "agentSpace.goal": "Investment goal",
  "agentSpace.following": "Markets and focus areas",
  "agentSpace.followingPlaceholder": "e.g. US stocks, Hong Kong stocks, technology, gold",
  "agentSpace.savePreferences": "Save preferences",
  "agentSpace.clearPreferences": "Clear preferences",
  "agentSpace.clearPreferencesConfirm":
    "Clear your name, investment preferences, time horizon and focus areas? This cannot be undone.",
  "agentSpace.clearPreferencesAction": "Clear preferences",
  "agentSpace.onboardingProgress": "Getting acquainted · {step}/5",
  "agentSpace.onboardingIntro":
    "Your first Agent is ready.\nGive it a name and choose a look you like.",
  "agentSpace.onboardingName": "My name",
  "agentSpace.continue": "Continue",
  "agentSpace.onboardingUserName": "I'll go by {name}.\nWhat should I call you?",
  "agentSpace.yourName": "Your name",
  "agentSpace.nicknamePlaceholder": "A nickname is fine",
  "agentSpace.nicknameLater": "Call me Friend for now",
  "agentSpace.onboardingRisk":
    "{name}, how do you usually invest?\nIt is okay to be unsure; this can change later.",
  "agentSpace.riskSteady": "More steady",
  "agentSpace.riskSteadyDetail": "Prioritize lower volatility",
  "agentSpace.riskBalanced": "Balanced",
  "agentSpace.riskBalancedDetail": "Accept moderate volatility",
  "agentSpace.riskActive": "More active",
  "agentSpace.riskActiveDetail": "Accept larger swings",
  "agentSpace.riskUnsure": "Not sure yet",
  "agentSpace.riskUnsureDetail": "Learn first, then decide",
  "agentSpace.onboardingMarkets": "What should I focus on?\nChoose a few markets to begin.",
  "agentSpace.markets": "Markets · choose any",
  "agentSpace.areas": "Narrower focus areas · optional",
  "agentSpace.marketsLater": "Not sure yet; start with all markets",
  "agentSpace.onboardingGoal": "One last question.\nWhat should we work on together first?",
  "agentSpace.goalLongTerm": "Build for the long term",
  "agentSpace.goalTrack": "Track important holdings",
  "agentSpace.goalHabit": "Build an investing habit",
  "agentSpace.goalLearn": "Learn before deciding",
  "agentSpace.customGoal": "Or write your own goal · optional",
  "agentSpace.customGoalPlaceholder": "For example: review weekly and reduce emotional decisions",
  "agentSpace.horizon": "Time horizon · optional",
  "agentSpace.finishOnboarding": "Start chatting with {name}",
  "agentSpace.onboardingFootnote":
    "You can change these settings anytime. They are only used to personalize your research experience.",
  "agentSpace.firstRunGreeting": "It is good to meet you, {name}. I am {agent}.",
  "agentSpace.firstRunMemory":
    "I noted that your style is {risk}, your focus is {focus}, and your goal is {goal}.",
  "agentSpace.firstRunHorizon": "Your time horizon is {horizon}.",
  "agentSpace.firstRunClosing":
    "I will lead with the key point, show the evidence, and flag anything we still need to verify.",
  "agentSpace.firstRunTrackLabel": "Create a tracking list",
  "agentSpace.firstRunTrackPrompt":
    "From {focus}, choose the directions most worth tracking and explain what changes I should watch.",
  "agentSpace.firstRunLongTermLabel": "Map a long-term path",
  "agentSpace.firstRunLongTermPrompt":
    "For the {focus} I follow, map a research path suited to long-term learning and start with the first step.",
  "agentSpace.firstRunHabitLabel": "Design a review habit",
  "agentSpace.firstRunHabitPrompt":
    "For the {focus} I follow, design a simple weekly investment review habit I can sustain.",
  "agentSpace.firstRunLearnLabel": "Start with an example",
  "agentSpace.firstRunLearnPrompt":
    "Use a short example to help me understand the {focus} I follow, then suggest what to study next.",
  "agentSpace.firstRunFollowLabel": "Clarify my priorities",
  "agentSpace.firstRunFollowPrompt":
    "Given my goal, {goal}, and my focus, {focus}, help me identify the most useful first step.",
  "agentSpace.firstRunBriefLabel": "Generate today's briefing",
  "agentSpace.firstRunBriefPrompt":
    "Using the {focus} I follow, generate a market briefing today and lead with the three most important developments.",
  "agentSpace.welcomeEyebrow": "Your personal research Agent",
  "agentSpace.welcomeTitle": "Give research to the right Agent,",
  "agentSpace.welcomeTail": "Start with today's most important question.",
  "agentSpace.composer": "Message {name}…",
  "agentSpace.openIdeasPage": "Ideas",
  "agentSpace.ready": "Ready when you are",
  "agentSpace.noTasks":
    "This Agent has no active tasks yet. Return to chat and let an Agent start a piece of work.",
  "agentSpace.noInsights":
    "No insight cards yet. Completed research keeps its conclusion and source here.",
} satisfies Dictionary;

export default agent;
