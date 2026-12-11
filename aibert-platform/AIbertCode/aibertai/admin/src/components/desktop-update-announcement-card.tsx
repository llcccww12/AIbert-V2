import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldLabel } from "@/components/ui/field"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useAppToast } from "@/components/animated-toast-provider"
import { api } from "@/lib/api"

const endpoint = "/api/admin/v1/desktop-update-announcement"
const copy = "pages.desktopUpdateAnnouncement"
const platformLabels: Record<string, string> = {
  "darwin-arm64": "macOS · Apple silicon",
  "darwin-x64": "macOS · Intel",
  "win32-x64": "Windows · x64",
}

type Announcement = {
  version: string
  available: Array<{ platform: string; version: string }>
}

export function DesktopUpdateAnnouncementCard() {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const [current, setCurrent] = useState<Announcement>()
  const [draft, setDraft] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    api<Announcement>(endpoint, { signal: controller.signal }).then((value) => {
      if (controller.signal.aborted) return
      setCurrent(value)
      setDraft(value.available.some((item) => item.version === value.version) ? value.version : "")
    }).catch((reason: Error) => {
      if (!controller.signal.aborted) setError(reason.message)
    })
    return () => controller.abort()
  }, [revision])

  async function save(version: string) {
    if (!current || saving || version === current.version) return
    setError("")
    setSaving(true)
    try {
      const value = await api<Announcement>(endpoint, {
        method: "PUT",
        body: JSON.stringify({ version }),
      })
      setCurrent(value)
      setDraft(value.version)
      showToast({ status: "success", title: t(version ? `${copy}.published` : `${copy}.withdrawn`) })
    } catch (reason) {
      setError((reason as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const versions = [...new Set(current?.available.map((item) => item.version))].sort((a, b) =>
    b.localeCompare(a, undefined, { numeric: true }))
  const publishedPlatforms = current?.available.filter((item) => item.version === draft)
    .map((item) => platformLabels[item.platform] ?? item.platform)

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t(`${copy}.title`)}</CardTitle>
        <CardDescription>{t(`${copy}.description`)}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {current && <p role="status" className="text-sm text-muted-foreground">
          {current.version ? t(`${copy}.activeVersion`, { version: current.version }) : t(`${copy}.inactive`)}
        </p>}
        <div className="flex flex-wrap items-end gap-2">
          <Field className="w-full max-w-xs">
            <FieldLabel htmlFor="desktop-announcement-version">{t(`${copy}.version`)}</FieldLabel>
            <Select value={draft} onValueChange={(version) => setDraft(version ?? "")} disabled={!versions.length || saving}>
              <SelectTrigger id="desktop-announcement-version">
                <SelectValue placeholder={t(`${copy}.version`)} />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {versions.map((version) => <SelectItem key={version} value={version}>v{version}</SelectItem>)}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
          <Button type="button" disabled={!draft || draft === current?.version || saving} onClick={() => void save(draft)}>
            {t(`${copy}.publish`)}
          </Button>
          {current?.version && <Button type="button" variant="outline" disabled={saving} onClick={() => void save("")}>
            {t(`${copy}.withdraw`)}
          </Button>}
        </div>
        {publishedPlatforms?.length ? <p className="text-sm text-muted-foreground">{publishedPlatforms.join(" / ")}</p> : null}
        {current && !versions.length && <p className="text-sm text-muted-foreground">{t(`${copy}.noRelease`)}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {error && <Button type="button" variant="outline" onClick={() => { setError(""); setRevision((value) => value + 1) }}>
          {t("pages.teamCapacity.retry")}
        </Button>}
      </CardContent>
    </Card>
  )
}
