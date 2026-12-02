import { useTranslation } from "react-i18next"

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"

export function SkillPackageFiles({ files }: { files: string[] }) {
  const { t } = useTranslation()
  if (!files.length) return null

  return (
    <Collapsible className="min-w-0 text-sm">
      <CollapsibleTrigger className="cursor-pointer text-muted-foreground underline-offset-4 hover:underline">
        {t("pages.skills.packageFiles", { count: files.length })}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto rounded-md border bg-muted/30 px-3 py-2 font-mono text-xs">
          {files.map((path) => (
            <li key={path} className="break-all">{path}</li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}
