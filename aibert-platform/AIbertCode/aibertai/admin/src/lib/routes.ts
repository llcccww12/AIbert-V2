export const LOGIN_PATH = "/login"
export const CONSOLE_PATH = "/console"

export const CONSOLE_ROUTES = {
  overview: "/console/statistics/overview",
  realtimeStatus: "/console/statistics/models",
  taskHistory: "/console/statistics/task-history",
  conversationHistory: "/console/statistics/conversation-history",
  sessionDetail: "/console/statistics/session-reporting/sessions/:sessionId",
  memberAnalysis: "/console/statistics/members",
  taskAnalysis: "/console/statistics/sessions",
  resourceAnalysis: "/console/statistics/ai-behavior",
  clientAnalysis: "/console/statistics/clients",
  models: "/console/resources/models",
  kb: "/console/resources/kb",
  pluginMarket: "/console/resources/plugin-market",
  skills: "/console/resources/skills",
  resourceDocs: "/console/resources/docs",
  resourceImports: "/console/resources/imports",
  billingDetails: "/console/billing/details",
  billingSettings: "/console/billing/settings",
  membersAndGroups: "/console/settings/members",
  feedback: "/console/settings/feedback",
  operationLogs: "/console/settings/operation-logs",
  otherSettings: "/console/settings/other",
} as const

export const DEFAULT_CONSOLE_PATH = CONSOLE_ROUTES.realtimeStatus

export const CONSOLE_PAGES = [
  {
    path: CONSOLE_ROUTES.overview,
    sectionKey: "sections.statistics",
    sectionPath: CONSOLE_ROUTES.realtimeStatus,
    titleKey: "pages.overview.title",
    descriptionKey: "pages.overview.description",
  },
  {
    path: CONSOLE_ROUTES.realtimeStatus,
    sectionKey: "sections.statistics",
    sectionPath: CONSOLE_ROUTES.realtimeStatus,
    titleKey: "pages.realtimeStatus.title",
    descriptionKey: "pages.realtimeStatus.description",
  },
  {
    path: CONSOLE_ROUTES.taskHistory,
    sectionKey: "sections.usageRecords",
    sectionPath: CONSOLE_ROUTES.taskHistory,
    titleKey: "pages.taskHistory.title",
    descriptionKey: "pages.taskHistory.description",
  },
  {
    path: CONSOLE_ROUTES.conversationHistory,
    sectionKey: "sections.usageRecords",
    sectionPath: CONSOLE_ROUTES.taskHistory,
    titleKey: "pages.conversationHistory.title",
    descriptionKey: "pages.conversationHistory.description",
  },
  ...(
    [
      ["memberAnalysis", CONSOLE_ROUTES.memberAnalysis],
      ["taskAnalysis", CONSOLE_ROUTES.taskAnalysis],
      ["clientAnalysis", CONSOLE_ROUTES.clientAnalysis],
      ["resourceAnalysis", CONSOLE_ROUTES.resourceAnalysis],
    ] as const
  ).map(([name, path]) => ({
    path,
    sectionKey: "sections.statistics",
    sectionPath: CONSOLE_ROUTES.realtimeStatus,
    titleKey: `pages.sessionReporting.${name}.title`,
    descriptionKey: `pages.sessionReporting.${name}.description`,
  })),
  {
    path: CONSOLE_ROUTES.models,
    sectionKey: "sections.aiResources",
    sectionPath: CONSOLE_ROUTES.models,
    titleKey: "pages.models.title",
    descriptionKey: "pages.models.description",
  },
  {
    path: CONSOLE_ROUTES.kb,
    sectionKey: "sections.aiResources",
    sectionPath: CONSOLE_ROUTES.models,
    titleKey: "pages.knowledgeBases.title",
    descriptionKey: "pages.knowledgeBases.description",
  },
  {
    path: CONSOLE_ROUTES.pluginMarket,
    sectionKey: "sections.aiResources",
    sectionPath: CONSOLE_ROUTES.models,
    titleKey: "pages.pluginMarket.title",
    descriptionKey: "pages.pluginMarket.description",
  },
  {
    path: CONSOLE_ROUTES.skills,
    sectionKey: "sections.aiResources",
    sectionPath: CONSOLE_ROUTES.models,
    titleKey: "pages.skills.title",
    descriptionKey: "pages.skills.description",
  },
  {
    path: CONSOLE_ROUTES.resourceImports,
    sectionKey: "sections.advancedResources",
    sectionPath: CONSOLE_ROUTES.resourceImports,
    titleKey: "pages.resourceImports.title",
    descriptionKey: "pages.resourceImports.description",
  },
  {
    path: CONSOLE_ROUTES.billingDetails,
    sectionKey: "sections.billingManagement",
    sectionPath: CONSOLE_ROUTES.billingSettings,
    titleKey: "pages.billingDetails.title",
    descriptionKey: "pages.billingDetails.description",
  },
  {
    path: CONSOLE_ROUTES.billingSettings,
    sectionKey: "sections.billingManagement",
    sectionPath: CONSOLE_ROUTES.billingSettings,
    titleKey: "pages.billingSettings.title",
    descriptionKey: "pages.billingSettings.description",
  },
  {
    path: CONSOLE_ROUTES.membersAndGroups,
    sectionKey: "sections.systemSettings",
    sectionPath: CONSOLE_ROUTES.membersAndGroups,
    titleKey: "pages.membersAndGroups.title",
    descriptionKey: "pages.membersAndGroups.description",
  },
  {
    path: CONSOLE_ROUTES.feedback,
    sectionKey: "sections.systemSettings",
    sectionPath: CONSOLE_ROUTES.membersAndGroups,
    titleKey: "pages.feedback.title",
    descriptionKey: "pages.feedback.description",
  },
  {
    path: CONSOLE_ROUTES.operationLogs,
    sectionKey: "sections.systemSettings",
    sectionPath: CONSOLE_ROUTES.membersAndGroups,
    titleKey: "pages.operationLogs.title",
    descriptionKey: "pages.operationLogs.description",
  },
  {
    path: CONSOLE_ROUTES.otherSettings,
    sectionKey: "sections.systemSettings",
    sectionPath: CONSOLE_ROUTES.membersAndGroups,
    titleKey: "pages.otherSettings.title",
    descriptionKey: "pages.otherSettings.description",
  },
] as const

export function getConsolePage(pathname: string) {
  return (
    CONSOLE_PAGES.find((page) => page.path === pathname) ??
    (pathname === CONSOLE_ROUTES.resourceDocs || pathname.startsWith(`${CONSOLE_ROUTES.resourceDocs}/`)
      ? {
          path: pathname,
          sectionKey: "sections.aiResources",
          sectionPath: CONSOLE_ROUTES.models,
          titleKey: "pages.resourceDocs.title",
          descriptionKey: "pages.resourceDocs.ask",
        }
      : undefined) ??
    (pathname.startsWith(`${CONSOLE_ROUTES.kb}/`)
      ? {
          path: pathname,
          sectionKey: "sections.aiResources",
          sectionPath: CONSOLE_ROUTES.kb,
          titleKey: "pages.knowledgeBases.preview",
          descriptionKey: "pages.knowledgeBases.description",
        }
      : undefined) ??
    (pathname.startsWith(CONSOLE_ROUTES.sessionDetail.replace(":sessionId", ""))
      ? {
          path: pathname,
          sectionKey: "sections.usageRecords",
          sectionPath: CONSOLE_ROUTES.taskHistory,
          titleKey: "pages.sessionReporting.detail.title",
          descriptionKey: "pages.sessionReporting.detail.description",
        }
      : undefined)
  )
}
