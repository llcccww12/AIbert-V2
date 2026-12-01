import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"

import { EnterpriseResourceNav } from "@/components/enterprise-resource-nav"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { api } from "@/lib/api"

interface MarketPlugin {
  id: string
  name: string
  description: string | null
  author: string | null
  enabled: boolean
  currentRelease: { version: string; publishedAt: string }
}

const endpoint = "/api/admin/v1/plugin-market"

export function PluginMarketPage() {
  const { t, i18n } = useTranslation()
  const [plugins, setPlugins] = useState<MarketPlugin[] | null>(null)
  const [filter, setFilter] = useState("")
  const [error, setError] = useState("")
  const [pending, setPending] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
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
      <Input
        className="max-w-sm"
        type="search"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
        aria-label={labels("search")}
        placeholder={labels("search")}
      />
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
              <div className="mt-auto pt-2">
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
    </section>
  )
}
