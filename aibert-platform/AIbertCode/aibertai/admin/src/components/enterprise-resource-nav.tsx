import { useTranslation } from "react-i18next"
import { NavLink } from "react-router-dom"

import { CONSOLE_ROUTES } from "@/lib/routes"
import { cn } from "@/lib/utils"

const resources = [
  [CONSOLE_ROUTES.pluginMarket, "pages.pluginMarket.title"],
  [CONSOLE_ROUTES.skills, "pages.skills.title"],
  [CONSOLE_ROUTES.resourceDocs, "pages.resourceDocs.title"],
] as const

export function EnterpriseResourceNav() {
  const { t } = useTranslation()
  return (
    <nav aria-label={t("pages.pluginMarket.scope")} className="flex flex-wrap gap-x-5 border-b">
      {resources.map(([path, label]) => (
        <NavLink
          key={path}
          to={path}
          end={path !== CONSOLE_ROUTES.resourceDocs}
          className={({ isActive }) => cn(
            "border-b-2 px-1 py-2 text-sm transition-colors focus-visible:outline-2",
            isActive ? "border-foreground font-medium" : "border-transparent text-muted-foreground hover:text-foreground"
          )}
        >
          {t(label)}
        </NavLink>
      ))}
    </nav>
  )
}
