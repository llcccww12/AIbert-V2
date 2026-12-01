import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { useAppToast } from "@/components/animated-toast-provider"
import { GroupSelect } from "@/components/group-select"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { api } from "@/lib/api"
import type { MemberGroup } from "@/lib/member-groups"
import { useReport } from "@/lib/session-reporting"

type Member = {
  id: string
  name: string
  email: string
  status: string
}

type GrantList = {
  items: { user_id: string; name: string }[]
  shareable: boolean
}

const key = "pages.sessionReporting.sharing"

export function SharedTaskGrantsCard({
  sessionId,
  ownerId,
}: {
  sessionId: string
  ownerId: string | null
}) {
  const { t, i18n } = useTranslation()
  const { showToast } = useAppToast()
  const path = `/api/admin/v1/sessions/${encodeURIComponent(sessionId)}/sharing-grants`
  const grants = useReport<GrantList>(path)
  const members = useReport<{ users: Member[] }>("/api/admin/v1/users")
  const groups = useReport<{ groups: MemberGroup[] }>("/api/admin/v1/groups")
  const [selected, setSelected] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const directory = useMemo(() => {
    const memberships = new Map<string, string[]>()
    const options = (groups.data?.groups ?? []).map((group) => {
      for (const id of group.member_ids) {
        const ids = memberships.get(id) ?? []
        ids.push(group.id)
        memberships.set(id, ids)
      }
      return { id: group.id, parentId: group.parent_id, name: group.name }
    })
    const assigned = new Set(grants.data?.items.map((grant) => grant.user_id))
    const users = (members.data?.users ?? [])
      .filter(
        (member) =>
          member.status === "active" &&
          member.id !== ownerId &&
          !assigned.has(member.id)
      )
      .map((member) => ({
        ...member,
        groupIds: memberships.get(member.id) ?? [],
      }))
    return { options, users }
  }, [grants.data, groups.data, members.data, ownerId])
  const unavailable = grants.error || members.error || groups.error

  async function change(memberId: string, method: "PUT" | "DELETE") {
    if (saving || unavailable || !grants.data) return
    setSaving(true)
    try {
      await api<void>(`${path}/${encodeURIComponent(memberId)}`, { method })
      setSelected([])
      grants.reload()
    } catch (error) {
      showToast({
        status: "error",
        title: error instanceof Error ? error.message : t(`${key}.error`),
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t(`${key}.title`)}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">{t(`${key}.policy`)}</p>
        {unavailable ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 text-sm text-destructive"
          >
            {t(`${key}.error`)}
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                grants.reload()
                members.reload()
                groups.reload()
              }}
            >
              {t("statistics.retry")}
            </Button>
          </div>
        ) : grants.data?.shareable ? (
          <div className="flex flex-wrap items-center gap-2">
            <GroupSelect
              {...directory}
              value={{ groupIds: [], userIds: selected }}
              onValueChange={(value) => setSelected([...value.userIds])}
              label={t(`${key}.member`)}
              placeholder={t(`${key}.member`)}
              emptyText={t(`${key}.noMembers`)}
              locale={i18n.resolvedLanguage}
              selectionMode="users"
              disabled={saving || members.loading || groups.loading}
              searchable
            />
            <Button
              size="sm"
              disabled={
                saving ||
                !directory.users.some((user) => user.id === selected[0])
              }
              onClick={() => void change(selected[0], "PUT")}
            >
              {t(`${key}.grant`)}
            </Button>
          </div>
        ) : (
          grants.data && (
            <p className="text-sm text-muted-foreground">
              {t(`${key}.unverified`)}
            </p>
          )
        )}
        {grants.data?.items.length ? (
          <ul className="divide-y">
            {grants.data.items.map((grant) => (
              <li
                key={grant.user_id}
                className="flex items-center justify-between gap-2 py-2 text-sm"
              >
                <span>{grant.name}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={saving || Boolean(unavailable)}
                  onClick={() => void change(grant.user_id, "DELETE")}
                  aria-label={t(`${key}.revokeMember`, { name: grant.name })}
                >
                  {t(`${key}.revoke`)}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          grants.data?.shareable && (
            <p className="text-sm text-muted-foreground">{t(`${key}.empty`)}</p>
          )
        )}
      </CardContent>
    </Card>
  )
}
