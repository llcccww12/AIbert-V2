import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { EnterpriseResourceNav } from "@/components/enterprise-resource-nav"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { api, ApiError } from "@/lib/api"

interface MarketPlugin {
  id: string
  name: string
  description: string | null
  author: string | null
  enabled: boolean
  currentRelease: { version: string; publishedAt: string }
}

interface PackagePreview {
  ghostId: string
  name: string
  version: string
  description: string | null
  author: string | null
  releaseNotes: string | null
  sizeBytes: number
  sha256: string
  permissions: string[]
  existingPluginId: string | null
}

interface Publication {
  id: string
  name: string
  version: string
  enabled: boolean
}

const endpoint = "/api/admin/v1/plugin-market"

function packageErrorKey(error: unknown, fallback: string) {
  if (error instanceof ApiError) {
    if (error.status === 400) return "packageInvalid"
    if (error.status === 409) return "versionConflict"
    if (error.status === 413) return "packageTooLarge"
  }
  return fallback
}

function PluginPublishDialog({ plugin, onClose, onPublished }: {
  plugin: MarketPlugin | null
  onClose: () => void
  onPublished: (publication: Publication) => void
}) {
  const { t, i18n } = useTranslation()
  const labels = (key: string) => t(`pages.pluginMarket.${key}`)
  const fileInput = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<PackagePreview | null>(null)
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const targetMismatch = Boolean(plugin && preview && preview.existingPluginId !== plugin.id)

  useEffect(() => {
    if (!file) return
    const controller = new AbortController()
    const body = new FormData()
    body.set("package", file)
    void api<PackagePreview>(endpoint + "/preview", { method: "POST", body, signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setPreview(result)
      }, (cause: unknown) => {
        if (!controller.signal.aborted) setError(packageErrorKey(cause, "previewError"))
      })
      .finally(() => {
        if (!controller.signal.aborted) setChecking(false)
      })
    return () => controller.abort()
  }, [file])

  async function publish() {
    if (!file || !preview || targetMismatch || saving) return
    setSaving(true)
    setError("")
    const body = new FormData()
    body.set("package", file)
    body.set("sha256", preview.sha256)
    try {
      const result = await api<Publication>(endpoint, { method: "POST", body })
      onPublished(result)
    } catch (cause) {
      setError(packageErrorKey(cause, "publishError"))
      setSaving(false)
    }
  }

  const bytes = new Intl.NumberFormat(i18n.language, { style: "unit", unit: "byte" })

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose() }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" closeLabel={labels("cancel")} showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>{plugin ? labels("newVersion") : labels("addPlugin")}</DialogTitle>
          <DialogDescription>{plugin
            ? t("pages.pluginMarket.updateHint", { name: plugin.name })
            : labels("publishHint")}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-5" onSubmit={(event) => { event.preventDefault(); void publish() }}>
          <Field>
            <FieldLabel htmlFor="market-plugin-package">{labels("package")}</FieldLabel>
            <Input
              id="market-plugin-package"
              ref={fileInput}
              type="file"
              accept=".aibert,.cindy"
              className="hidden"
              disabled={saving}
              onChange={(event) => {
                const selected = event.currentTarget.files?.[0] ?? null
                setFile(selected)
                setChecking(Boolean(selected))
                setPreview(null)
                setError("")
              }}
            />
            <div className="flex min-w-0 items-center gap-2">
              <Button
                type="button"
                variant="outline"
                aria-describedby="market-plugin-package-hint"
                disabled={saving}
                onClick={() => {
                  if (!fileInput.current) return
                  fileInput.current.value = ""
                  fileInput.current.click()
                }}
              >{labels("choosePackage")}</Button>
              {file && <span className="min-w-0 truncate" title={file.name}>{file.name}</span>}
            </div>
            <FieldDescription id="market-plugin-package-hint">{labels("packageHint")}</FieldDescription>
          </Field>
          {checking && <p className="text-muted-foreground" role="status">{labels("checking")}</p>}
          {(targetMismatch || error) && (
            <p className="text-destructive" role="alert">{labels(targetMismatch ? "targetMismatch" : error)}</p>
          )}
          {preview && (
            <section className="grid min-w-0 gap-4 rounded-lg border bg-muted/30 p-4" aria-label={labels("preview")}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="min-w-0 break-words font-medium">{preview.name} · {preview.version}</h3>
                <Badge variant="outline">{labels(preview.existingPluginId ? "newVersion" : "newPlugin")}</Badge>
              </div>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
                <dt className="text-muted-foreground">{labels("pluginId")}</dt>
                <dd className="break-all font-mono">{preview.ghostId}</dd>
                {preview.author && <>
                  <dt className="text-muted-foreground">{labels("author")}</dt>
                  <dd className="break-words">{preview.author}</dd>
                </>}
                <dt className="text-muted-foreground">{labels("size")}</dt>
                <dd className="tabular-nums">{bytes.format(preview.sizeBytes)}</dd>
              </dl>
              {preview.description && <p className="whitespace-pre-wrap break-words">{preview.description}</p>}
              {preview.releaseNotes && <div className="space-y-1">
                <h4 className="font-medium">{labels("releaseNotes")}</h4>
                <p className="whitespace-pre-wrap break-words text-muted-foreground">{preview.releaseNotes}</p>
              </div>}
              {preview.permissions.length > 0 && <div className="space-y-2">
                <h4 className="font-medium">{labels("permissions")}</h4>
                <ul className="flex flex-wrap gap-2">
                  {preview.permissions.map((permission) => (
                    <li key={permission}>
                      <Badge variant="secondary">{t(`pages.pluginMarket.permissionNames.${permission}`, { defaultValue: permission })}</Badge>
                    </li>
                  ))}
                </ul>
              </div>}
            </section>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>{labels("cancel")}</Button>
            <Button type="submit" loading={saving} disabled={!preview || targetMismatch || checking}>
              {labels(preview?.existingPluginId ? "publishVersion" : "publish")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function PluginMarketPage() {
  const { t, i18n } = useTranslation()
  const [plugins, setPlugins] = useState<MarketPlugin[] | null>(null)
  const [filter, setFilter] = useState("")
  const [error, setError] = useState("")
  const [pending, setPending] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [publishTarget, setPublishTarget] = useState<MarketPlugin | null | undefined>(undefined)
  const [publication, setPublication] = useState<Publication | null>(null)
  const labels = (key: string) => t(`pages.pluginMarket.${key}`)

  useEffect(() => {
    const controller = new AbortController()
    void api<{ plugins: MarketPlugin[] }>(endpoint, { signal: controller.signal }).then(
      ({ plugins }) => setPlugins(plugins),
      () => { if (!controller.signal.aborted) setError("error") }
    )
    return () => controller.abort()
  }, [reload])

  async function toggle(plugin: MarketPlugin) {
    setPending(plugin.id)
    setError("")
    try {
      await api(endpoint + "/" + plugin.id + "/enabled", {
        method: "PATCH",
        body: JSON.stringify({ enabled: !plugin.enabled }),
      })
      setPlugins((items) => items?.map((item) =>
        item.id === plugin.id ? { ...item, enabled: !item.enabled } : item
      ) ?? null)
    } catch {
      setError("statusError")
    } finally {
      setPending(null)
    }
  }

  const results = plugins?.filter(({ name }) =>
    name.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase())
  )
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium" })

  return (
    <section className="resource-page-layout">
      <EnterpriseResourceNav />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Input
          className="max-w-sm"
          type="search"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          aria-label={labels("search")}
          placeholder={labels("search")}
        />
        <Button onClick={() => setPublishTarget(null)}>{labels("addPlugin")}</Button>
      </div>
      {publication && (
        <p className="rounded-lg border bg-muted/30 p-3 text-sm" role="status">
          {t(`pages.pluginMarket.${publication.enabled ? "publishSuccess" : "publishSuccessDisabled"}`, {
            name: publication.name, version: publication.version,
          })}
        </p>
      )}
      {error && (
        <div className="flex items-center gap-3" role="alert">
          <p className="text-sm text-destructive">{labels(error)}</p>
          <Button variant="outline" onClick={() => {
            setError("")
            setReload((value) => value + 1)
          }}>{labels("retry")}</Button>
        </div>
      )}
      {results?.length ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {results.map((plugin) => (
            <article key={plugin.id} className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4">
              <div className="flex items-start justify-between gap-2">
                <h2 className="break-words text-base font-semibold">{plugin.name}</h2>
                <Badge variant={plugin.enabled ? "secondary" : "outline"}>
                  {labels(plugin.enabled ? "published" : "unpublished")}
                </Badge>
              </div>
              <p className="text-sm text-muted-foreground">
                {[plugin.author, `v${plugin.currentRelease.version}`, date.format(new Date(plugin.currentRelease.publishedAt))].filter(Boolean).join(" · ")}
              </p>
              {plugin.description && <p className="line-clamp-3 text-sm">{plugin.description}</p>}
              <div className="mt-auto flex flex-wrap items-center gap-2 pt-2">
                <Button variant="outline" disabled={pending !== null} onClick={() => setPublishTarget(plugin)}>
                  {labels("newVersion")}
                </Button>
                <Button
                  variant={plugin.enabled ? "outline" : "default"}
                  disabled={pending !== null}
                  onClick={() => void toggle(plugin)}
                >
                  {labels(plugin.enabled ? "unpublish" : "publish")}
                </Button>
              </div>
            </article>
          ))}
        </div>
      ) : !error && (
        <p className="rounded-xl border p-4 text-sm text-muted-foreground" role="status">
          {labels(plugins === null ? "loading" : plugins.length ? "noResults" : "empty")}
        </p>
      )}
      {publishTarget !== undefined && (
        <PluginPublishDialog
          plugin={publishTarget}
          onClose={() => setPublishTarget(undefined)}
          onPublished={(result) => {
            setPublishTarget(undefined)
            setError("")
            setPublication(result)
            setReload((value) => value + 1)
          }}
        />
      )}
    </section>
  )
}
