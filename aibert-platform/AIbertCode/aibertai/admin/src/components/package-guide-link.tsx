import { useTranslation } from "react-i18next"

import { CONSOLE_ROUTES } from "@/lib/routes"

export function PackageGuideLink({ topic }: { topic: "skills" | "plugins" }) {
  const { t } = useTranslation()
  return (
    <a
      href={`${CONSOLE_ROUTES.resourceDocs}/${topic}`}
      target="_blank"
      rel="noopener"
      className="font-medium text-foreground underline underline-offset-4"
    >
      {t("pages.resourceDocs.guideLink")}
    </a>
  )
}
