import { useEffect, useRef, useState } from "react"
import {
  PackageIcon,
  FileAddIcon,
  PauseIcon,
  PlayIcon,
  PlusSignIcon,
  UserGroupIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { CalendarDays, Code2, Image, MessageCircle, Puzzle, Search, Workflow } from "lucide-react"
import { useTranslation } from "react-i18next"

import { EnterpriseResourceNav } from "@/components/enterprise-resource-nav"
import { PackageGuideLink } from "@/components/package-guide-link"
import { AuthorizationSelect } from "@/components/authorization-select"
import { ResourceAuthorizationBadge } from "@/components/resource-authorization-badge"
import { ResourceCard } from "@/components/resource-card"
import { ResourceCardMenuTrigger } from "@/components/resource-card-menu-trigger"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { api, ApiError } from "@/lib/api"
import { ROOT_GROUP_ID } from "@/lib/member-groups"
import { useSubjects } from "@/lib/resources"
import { ANTIGRAVITY_MARK_PATH, isAntigravityPluginId } from "../../../../../../packages/maker-shared/src/branding.ts"
import {
  ghostFallbackIconKind,
  ghostPluginIconSource,
} from "../../../../../../packages/maker-shared/src/pluginIconPresentation.ts"

interface MarketPlugin {
  id: string
  name: string
  description: string | null
  author: string | null
  enabled: boolean
  authorizedGroupIds?: string[]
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
  iconDataUrl?: string
  iconSha256?: string
  departmentOnly?: boolean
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

function ScopeField({ value, onChange, subjects, disabled }: {
  value: string[]
  onChange: (ids: string[]) => void
  subjects: ReturnType<typeof useSubjects>
  disabled: boolean
}) {
  const { t } = useTranslation()
  const groups = subjects.groups.map(group => group.value === ROOT_GROUP_ID
    ? { ...group, labelKey: t("pages.pluginMarket.allEmployees") } : group)
  return (
    <Field>
      <FieldLabel htmlFor="plugin-group-selection">{t("pages.models.authorizedScope")}</FieldLabel>
      <AuthorizationSelect
        id="plugin-group-selection"
        groups={groups}
        members={[]}
        selectionMode="groups"
        cascadeGroups={false}
        disabled={disabled}
        value={{ groupIds: value, memberIds: [] }}
        onValueChange={({ groupIds }) => onChange(groupIds.includes(ROOT_GROUP_ID) && !value.includes(ROOT_GROUP_ID)
          ? [ROOT_GROUP_ID] : groupIds.filter(id => id !== ROOT_GROUP_ID))}
      />
      <FieldDescription>{t("pages.pluginMarket.authorizationHint")}</FieldDescription>
    </Field>
  )
}

const previewFallbackIcons = {
  diagram: Workflow,
  media: Image,
  search: Search,
  communication: MessageCircle,
  code: Code2,
  calendar: CalendarDays,
  generic: Puzzle,
}

function PluginIconPreview({ preview, departmentOnly }: { preview: PackagePreview; departmentOnly: boolean }) {
  const { t } = useTranslation()
  const [failed, setFailed] = useState(false)
  const standardMark = isAntigravityPluginId(preview.ghostId)
  const source = !standardMark && !departmentOnly && !failed
    ? ghostPluginIconSource(preview.iconDataUrl, preview.iconSha256)
    : undefined
  const Fallback = previewFallbackIcons[ghostFallbackIconKind(preview.name, preview.ghostId)]
  const label = t(source ? "pages.pluginMarket.packageIcon" : "pages.pluginMarket.defaultIcon")

  return (
    <span className="inline-flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-background text-muted-foreground" role="img" aria-label={label} title={label}>
      {standardMark ? (
        <svg viewBox="0 0 24 24" fill="currentColor" className="size-6" aria-hidden="true">
          <path d={ANTIGRAVITY_MARK_PATH} />
        </svg>
      ) : source ? (
        <img src={source} alt="" className="size-full object-cover" onError={() => setFailed(true)} />
      ) : (
        <Fallback className="size-5" strokeWidth={1.7} aria-hidden="true" />
      )}
    </span>
  )
}

function PluginPublishDialog({ plugin, subjects, onClose, onPublished }: {
  plugin: MarketPlugin | null
  subjects: ReturnType<typeof useSubjects>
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
  const [groupIds, setGroupIds] = useState([ROOT_GROUP_ID])
  const targetMismatch = Boolean(plugin && preview && preview.existingPluginId !== plugin.id)
  const departmentOnly = preview?.existingPluginId
    ? Boolean(plugin?.authorizedGroupIds?.length ?? preview.departmentOnly)
    : !groupIds.includes(ROOT_GROUP_ID)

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
    if (!file || !preview || targetMismatch || saving || (!preview.existingPluginId && !groupIds.length)) return
    setSaving(true)
    setError("")
    const body = new FormData()
    body.set("package", file)
    body.set("sha256", preview.sha256)
    if (!preview.existingPluginId) body.set("authorization", JSON.stringify({ groupIds }))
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
            <FieldDescription id="market-plugin-package-hint">{labels("packageHint")} <PackageGuideLink topic="plugins" /></FieldDescription>
          </Field>
          {checking && <p className="text-muted-foreground" role="status">{labels("checking")}</p>}
          {(targetMismatch || error) && (
            <p className="text-destructive" role="alert">{labels(targetMismatch ? "targetMismatch" : error)}</p>
          )}
          {preview && !preview.existingPluginId && (
            <ScopeField value={groupIds} onChange={setGroupIds} subjects={subjects} disabled={saving} />
          )}
          {preview && (
            <section className="grid min-w-0 gap-4 rounded-lg border bg-muted/30 p-4" aria-label={labels("preview")}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-3">
                  <PluginIconPreview key={preview.sha256} preview={preview} departmentOnly={departmentOnly} />
                  <h3 className="min-w-0 break-words font-medium">{preview.name} · {preview.version}</h3>
                </div>
                <Badge variant="outline">{labels(preview.existingPluginId ? "newVersion" : "newPlugin")}</Badge>
              </div>
              {departmentOnly && preview.iconDataUrl && (
                <p className="text-sm text-muted-foreground">{labels("departmentIconHint")}</p>
              )}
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
            <Button type="submit" loading={saving} disabled={!preview || targetMismatch || checking || (!preview.existingPluginId && !groupIds.length)}>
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
  const subjects = useSubjects()
  const [authorizationTarget, setAuthorizationTarget] = useState<MarketPlugin | null>(null)
  const [groupIds, setGroupIds] = useState<string[]>([])
  const [authorizationError, setAuthorizationError] = useState("")
  const labels = (key: string) => t(`pages.pluginMarket.${key}`)

  useEffect(() => {
    const controller = new AbortController()
    void api<{ plugins: MarketPlugin[] }>(endpoint, { signal: controller.signal }).then(
      ({ plugins }) => setPlugins(plugins),
      () => { if (!controller.signal.aborted) setError("error") }
    )
    return () => controller.abort()
  }, [reload])

  async function saveAuthorization() {
    if (!authorizationTarget || !groupIds.length || pending) return
    const { id } = authorizationTarget
    setPending(id)
    setAuthorizationError("")
    try {
      await api(endpoint + "/" + id + "/authorization", {
        method: "PATCH", body: JSON.stringify({ groupIds }),
      })
      setPlugins(items => items?.map(item => item.id === id
        ? { ...item, authorizedGroupIds: groupIds.includes(ROOT_GROUP_ID) ? undefined : groupIds } : item) ?? null)
      setAuthorizationTarget(null)
    } catch (error) {
      setAuthorizationError(error instanceof ApiError && error.status === 400 ? "authorizationInvalid" : "authorizationError")
    } finally {
      setPending(null)
    }
  }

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
  const groupNames = new Map(subjects.flatGroups.map(group => [group.value, group.labelKey]))
  groupNames.set(ROOT_GROUP_ID, labels("allEmployees"))

  return (
    <section className="resource-page-layout">
      <EnterpriseResourceNav />
      <div className="flex shrink-0 flex-wrap items-center gap-3">
        <Input
          className="order-2 basis-full sm:order-none sm:max-w-44 sm:basis-auto"
          type="search"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          aria-label={labels("search")}
          placeholder={labels("search")}
        />
        <Button className="ms-auto shrink-0" onClick={() => setPublishTarget(null)}>
          <HugeiconsIcon icon={PlusSignIcon} data-icon="inline-start" />
          {labels("addPlugin")}
        </Button>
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
        <ScrollArea className="min-h-0 flex-1">
          <div className="grid gap-4 p-px sm:grid-cols-2 xl:grid-cols-3">
            {results.map((plugin) => {
              const scope = plugin.authorizedGroupIds?.length ? plugin.authorizedGroupIds : [ROOT_GROUP_ID]
              const release = plugin.currentRelease
              const details = `v${release.version} · ${date.format(new Date(release.publishedAt))}`
              const description = plugin.description
                ?.replace(/支持\s*\$cindy-art\s*直接召唤/gi, "支持通过插件快捷指令调用")
                .replace(/(?<!\S)\.cindy folder\b/gi, "configuration folder")

              return (
                <ResourceCard key={plugin.id} disabled={!plugin.enabled}>
                  <CardHeader>
                    <div className="flex min-w-0 items-start gap-3">
                      <Avatar size="lg">
                        <AvatarFallback>
                          <HugeiconsIcon className="size-6" icon={PackageIcon} strokeWidth={2} />
                        </AvatarFallback>
                      </Avatar>
                      <div className="min-w-0 flex-1">
                        <CardTitle>
                          <h2 className="truncate" title={plugin.name}>{plugin.name}</h2>
                        </CardTitle>
                        <CardDescription className="truncate" title={details}>
                          {details}
                        </CardDescription>
                      </div>
                      <Badge variant="outline">{labels("enterprise")}</Badge>
                      <DropdownMenu>
                        <ResourceCardMenuTrigger label={t("common.more")} strokeWidth={2} />
                        <DropdownMenuContent align="end">
                          <DropdownMenuGroup>
                            <DropdownMenuItem disabled={pending !== null} onClick={() => setPublishTarget(plugin)}>
                              <HugeiconsIcon icon={FileAddIcon} strokeWidth={2} />
                              {labels("newVersion")}
                            </DropdownMenuItem>
                            <DropdownMenuItem disabled={pending !== null} onClick={() => {
                              setGroupIds(scope)
                              setAuthorizationError("")
                              setAuthorizationTarget(plugin)
                            }}>
                              <HugeiconsIcon icon={UserGroupIcon} strokeWidth={2} />
                              {t("pages.models.authorizedScope")}
                            </DropdownMenuItem>
                            <DropdownMenuItem disabled={pending !== null} onClick={() => void toggle(plugin)}>
                              <HugeiconsIcon icon={plugin.enabled ? PauseIcon : PlayIcon} strokeWidth={2} />
                              {labels(plugin.enabled ? "unpublish" : "publish")}
                            </DropdownMenuItem>
                          </DropdownMenuGroup>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </CardHeader>
                  <CardContent>
                    <p className="truncate text-muted-foreground" title={description}>
                      {description?.trim() || t("resources.noDescription")}
                    </p>
                  </CardContent>
                  <CardFooter className="min-w-0 flex-wrap gap-2 border-t">
                    <ResourceAuthorizationBadge
                      authorization={{ groupIds: scope, memberIds: [] }}
                      groupNames={new Map(scope.map(id => [id, groupNames.get(id) ?? labels("departmentUnavailable")]))}
                      memberNames={new Map()}
                    />
                    <Badge variant={plugin.enabled ? "secondary" : "outline"}>
                      {labels(plugin.enabled ? "published" : "unpublished")}
                    </Badge>
                  </CardFooter>
                </ResourceCard>
              )
            })}
          </div>
        </ScrollArea>
      ) : !error && (
        <p className="rounded-xl border p-4 text-sm text-muted-foreground" role="status">
          {labels(plugins === null ? "loading" : plugins.length ? "noResults" : "empty")}
        </p>
      )}
      {publishTarget !== undefined && (
        <PluginPublishDialog
          plugin={publishTarget}
          subjects={subjects}
          onClose={() => setPublishTarget(undefined)}
          onPublished={(result) => {
            setPublishTarget(undefined)
            setError("")
            setPublication(result)
            setReload((value) => value + 1)
          }}
        />
      )}
      {authorizationTarget && (
        <Dialog open onOpenChange={open => { if (!open && !pending) setAuthorizationTarget(null) }}>
          <DialogContent closeLabel={labels("cancel")} showCloseButton={!pending}>
            <DialogHeader>
              <DialogTitle>{t("pages.models.authorizedScope")}</DialogTitle>
              <DialogDescription>{authorizationTarget.name}</DialogDescription>
            </DialogHeader>
            <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void saveAuthorization() }}>
              <ScopeField value={groupIds} onChange={setGroupIds} subjects={subjects} disabled={Boolean(pending)} />
              {authorizationError && <p role="alert" className="text-destructive">{labels(authorizationError)}</p>}
              <DialogFooter>
                <Button variant="outline" type="button" disabled={Boolean(pending)} onClick={() => setAuthorizationTarget(null)}>
                  {labels("cancel")}
                </Button>
                <Button type="submit" loading={Boolean(pending)} disabled={!groupIds.length}>{labels("saveAuthorization")}</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </section>
  )
}
