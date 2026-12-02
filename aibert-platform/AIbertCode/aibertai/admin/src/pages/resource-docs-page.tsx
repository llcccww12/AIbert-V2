import { useTranslation } from "react-i18next"
import { NavLink, useParams } from "react-router-dom"

import { EnterpriseResourceNav } from "@/components/enterprise-resource-nav"
import { MarkdownEditor } from "@/components/markdown-editor"
import { CONSOLE_ROUTES } from "@/lib/routes"
import { cn } from "@/lib/utils"
import skillPackages from "../../../../../../apps/desktop/resources/system-skills/aibert-doc/references/skill-packages.md?raw"
import pluginPackages from "../../../../../../apps/desktop/resources/system-skills/aibert-doc/references/plugin-packages.md?raw"

const topics = { skills: skillPackages, plugins: pluginPackages }
const noEdit = () => {}
const noImageUpload = async () => ""

export default function ResourceDocsPage() {
  const { t } = useTranslation()
  const { topic } = useParams()
  const current = topic === "plugins" ? "plugins" : "skills"
  const docs = CONSOLE_ROUTES.resourceDocs

  return (
    <section className="resource-page-layout">
      <EnterpriseResourceNav />
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{t("pages.resourceDocs.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("pages.resourceDocs.ask")}</p>
      </header>
      <div className="grid min-h-0 gap-4 md:grid-cols-[10rem_minmax(0,1fr)]">
        <nav aria-label={t("pages.resourceDocs.title")} className="flex gap-2 md:flex-col">
          {(["skills", "plugins"] as const).map((key) => (
            <NavLink
              key={key}
              to={`${docs}/${key}`}
              aria-current={current === key ? "page" : undefined}
              className={cn(
                "rounded-md px-3 py-2 text-sm hover:bg-muted",
                current === key && "bg-muted font-medium"
              )}
            >
              {t(`pages.resourceDocs.${key}`)}
            </NavLink>
          ))}
        </nav>
        <article className="flex h-[calc(100dvh-12rem)] min-h-72 min-w-0 overflow-hidden rounded-lg border">
          <MarkdownEditor
            key={current}
            value={topics[current]}
            readOnly
            onChange={noEdit}
            onSave={noEdit}
            onImageUpload={noImageUpload}
          />
        </article>
      </div>
    </section>
  )
}
