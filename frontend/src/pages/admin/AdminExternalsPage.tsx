import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Briefcase,
  Building2,
  CalendarPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  Eye,
  KeyRound,
  Loader2,
  LogOut,
  MailPlus,
  MoreVertical,
  Pencil,
  RotateCcw,
  Search,
  Send,
  Trash2,
  UserX,
  X,
} from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { QueryError } from '@/components/ui/query-error'
import { useToast } from '@/components/ui/use-toast'
import { api } from '@/services/api'
import { formatDate, formatDateTime } from '@/lib/utils'
import {
  EXTENSION_CHOICES,
  EXTERNAL_TABS,
  ExternalAccessInfo,
  ExternalTab,
  accessState,
  addDaysInput,
  defaultEndInput,
  endAfterDays,
  isExternalTab,
  progressLabel,
  toDateInput,
  withinEndCap,
} from '@/lib/externalAccess'
import { approvalEntityNeeds } from '@/lib/externalEntities'
import EntitiesPanel, { PartnerEntity, SELECT_CLASS } from './externals/EntitiesPanel'
import ExternalStatsHeader from './externals/ExternalStatsHeader'

/** One row of GET /externals. */
interface External {
  id: number
  email: string
  displayName: string
  company: string | null
  /** Partner entity (Entités partenaires); null while a request only proposes one. */
  entityId: number | null
  entityName: string | null
  entityStatus: string | null
  entityProposal: string | null
  jobTitle: string | null
  phone: string | null
  status: string
  lastLoginAt: string | null
  createdAt: string
  invitedAt: string | null
  accessExpiresAt: string | null
  accessExpired: boolean
  progress?: { enrolled: number; completed: number; averagePercent: number }
}

interface ExternalDetails extends External {
  courses: { courseId: number; title: string; progressPercent: number; enrolledAt: string; completedAt: string | null }[]
}

type ConfirmKind = 'deactivate' | 'forceLogout' | 'resetPassword' | 'cancelInvitation' | 'resendInvitation'

const STATE_STYLE: Record<string, string> = {
  unlimited: 'bg-slate-100 text-slate-700',
  ok: 'bg-emerald-100 text-emerald-800',
  soon: 'bg-amber-100 text-amber-800',
  expired: 'bg-red-100 text-red-800',
}

const STATUS_STYLE: Record<string, string> = {
  pending: 'bg-amber-100 text-amber-800',
  invited: 'bg-sky-100 text-sky-800',
  active: 'bg-emerald-100 text-emerald-800',
  expired: 'bg-zinc-200 text-zinc-800',
  deactivated: 'bg-red-100 text-red-800',
  suspended: 'bg-orange-100 text-orange-800',
}

const PAGE_SIZE = 20

const apiError = (error: any, fallback: string) => error?.response?.data?.error?.message || fallback

/**
 * Administration > Intervenants externes (admins), also « Mon espace >
 * Intervenants externes » (/my-externals) of an internal referent: the external
 * participants kept apart from the staff -- access requests to approve or
 * reject, email invitations, active accesses and their end date,
 * expired/deactivated ones. The API scopes what a referent sees (their partner
 * entities) and says so in `meta.access`; the page then hides what stays with
 * the admins (entity management, new-entity proposals) and caps the end dates.
 */
export default function AdminExternalsPage() {
  const { t } = useTranslation('admin')
  const { t: tCommon } = useTranslation('common')
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()
  const rawTab = searchParams.get('tab')
  // « Entités partenaires » is the last tab; the others list people by status.
  const showEntities = rawTab === 'entities'
  const tab: ExternalTab = isExternalTab(rawTab) ? (rawTab as ExternalTab) : 'pending'
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  // Entity filter: an entity id, 'none' (no entity yet) or '' (all); kept in the URL.
  const entityFilter = searchParams.get('entityId') ?? ''
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<number[]>([])

  const [approveIds, setApproveIds] = useState<number[] | null>(null)
  const [rejectIds, setRejectIds] = useState<number[] | null>(null)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [editing, setEditing] = useState<External | null>(null)
  const [extending, setExtending] = useState<{ row: External; mode: 'extend' | 'reactivate' } | null>(null)
  const [detailsId, setDetailsId] = useState<number | null>(null)
  const [confirm, setConfirm] = useState<{ kind: ConfirmKind; row: External } | null>(null)

  useEffect(() => {
    const timeout = setTimeout(() => setDebouncedSearch(search), 400)
    return () => clearTimeout(timeout)
  }, [search])

  useEffect(() => {
    setPage(1)
    setSelected([])
  }, [tab, debouncedSearch, entityFilter])

  const changeTab = (value: string) => {
    const next = new URLSearchParams(searchParams)
    next.set('tab', value)
    setSearchParams(next, { replace: true })
  }

  const changeEntityFilter = (value: string) => {
    const next = new URLSearchParams(searchParams)
    if (value) next.set('entityId', value)
    else next.delete('entityId')
    setSearchParams(next, { replace: true })
  }

  /** From the entities tab: the people of one entity (active ones first). */
  const showEntityExternals = (entityId: number) => {
    const next = new URLSearchParams(searchParams)
    next.set('tab', 'active')
    next.set('entityId', String(entityId))
    setSearchParams(next, { replace: true })
  }

  const listQuery = useQuery({
    queryKey: ['admin-externals', { tab, search: debouncedSearch, entityId: entityFilter, page }],
    queryFn: async () =>
      (
        await api.get('/externals', {
          params: { tab, page, limit: PAGE_SIZE, search: debouncedSearch || undefined, entityId: entityFilter || undefined },
        })
      ).data as {
        data: External[]
        meta: {
          total: number
          totalPages: number
          counts: Record<ExternalTab, number>
          entities: Pick<PartnerEntity, 'id' | 'name' | 'status'>[]
          access?: ExternalAccessInfo
        }
      },
    placeholderData: keepPreviousData,
  })

  const rows = listQuery.data?.data ?? []
  const meta = listQuery.data?.meta
  // Settings and the viewer's rights come with the list (a referent can't read the organization's settings).
  const access = meta?.access
  const isReferent = access?.kind === 'referent'
  const maxEndDate = access?.maxEndDate ?? null
  const defaultDays: number = access?.defaultDays ?? 90
  const reminderDays: number = access?.reminderDays ?? 7
  const counts = meta?.counts ?? { pending: 0, invited: 0, active: 0, inactive: 0 }
  const allEntities = meta?.entities ?? []
  const activeEntities = allEntities.filter((e) => e.status === 'active')

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['admin-externals'] })
    queryClient.invalidateQueries({ queryKey: ['external-stats'] })
  }
  const ok = (description: string) => toast({ title: tCommon('status.success'), description })
  const fail = (error: any) =>
    toast({ title: tCommon('status.error'), description: apiError(error, t('externals.toasts.error')), variant: 'destructive' })

  const approveMutation = useMutation({
    mutationFn: (body: { ids: number[]; accessEndDate?: string; entityId?: number; createProposedEntity?: boolean }) =>
      api.post('/externals/approve', body),
    onSuccess: (res) => {
      const { approved = [], skipped = [], needsEntity = [] } = res.data?.data ?? {}
      const others = skipped.length - needsEntity.length
      ok(
        t('externals.toasts.approved', { count: approved.length }) +
          (others > 0 ? ` ${t('externals.toasts.skipped', { count: others })}` : '') +
          (needsEntity.length ? ` ${t('externals.toasts.needsEntity', { count: needsEntity.length })}` : '')
      )
      queryClient.invalidateQueries({ queryKey: ['admin-external-entities'] })
      setApproveIds(null)
      setSelected([])
      refresh()
    },
    onError: fail,
  })

  const rejectMutation = useMutation({
    mutationFn: (body: { ids: number[]; reason: string }) => api.post('/externals/reject', body),
    onSuccess: (res) => {
      ok(t('externals.toasts.rejected', { count: res.data?.data?.rejected?.length ?? 0 }))
      setRejectIds(null)
      setSelected([])
      refresh()
    },
    onError: fail,
  })

  const actionMutation = useMutation({
    mutationFn: async ({ kind, row }: { kind: ConfirmKind; row: External }) => {
      const paths: Record<ConfirmKind, () => Promise<unknown>> = {
        deactivate: () => api.post(`/externals/${row.id}/deactivate`),
        forceLogout: () => api.post(`/externals/${row.id}/force-logout`),
        resetPassword: () => api.post(`/externals/${row.id}/reset-password`),
        cancelInvitation: () => api.delete(`/externals/${row.id}/invitation`),
        resendInvitation: () => api.post(`/externals/${row.id}/resend-invitation`),
      }
      return paths[kind]()
    },
    onSuccess: (_res, { kind }) => {
      ok(t(`externals.toasts.${kind}`))
      setConfirm(null)
      refresh()
    },
    onError: fail,
  })

  const allSelected = rows.length > 0 && rows.every((r) => selected.includes(r.id))
  const toggle = (id: number) => setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))

  const endCell = (row: External) => {
    const state = accessState(row.accessExpiresAt, reminderDays)
    return (
      <Badge variant="outline" className={`border-0 ${STATE_STYLE[state]}`}>
        {row.accessExpiresAt ? formatDate(row.accessExpiresAt) : t('externals.noLimit')}
        {state === 'soon' && ` · ${t('externals.endsSoon')}`}
      </Badge>
    )
  }

  const rowMenu = (row: External) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={t('externals.actions.menu')}>
          <MoreVertical className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => setDetailsId(row.id)}>
          <Eye className="h-4 w-4 mr-2" />
          {t('externals.actions.details')}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => setEditing(row)}>
          <Pencil className="h-4 w-4 mr-2" />
          {t('externals.actions.edit')}
        </DropdownMenuItem>
        {row.status === 'pending' && (
          <>
            <DropdownMenuItem onClick={() => setApproveIds([row.id])}>
              <Check className="h-4 w-4 mr-2" />
              {t('externals.actions.approve')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setRejectIds([row.id])} className="text-destructive">
              <X className="h-4 w-4 mr-2" />
              {t('externals.actions.reject')}
            </DropdownMenuItem>
          </>
        )}
        {row.status === 'invited' && (
          <>
            <DropdownMenuItem onClick={() => setConfirm({ kind: 'resendInvitation', row })}>
              <Send className="h-4 w-4 mr-2" />
              {t('externals.actions.resendInvitation')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setConfirm({ kind: 'cancelInvitation', row })} className="text-destructive">
              <Trash2 className="h-4 w-4 mr-2" />
              {t('externals.actions.cancelInvitation')}
            </DropdownMenuItem>
          </>
        )}
        {row.status === 'active' && (
          <>
            <DropdownMenuItem onClick={() => setExtending({ row, mode: 'extend' })}>
              <CalendarPlus className="h-4 w-4 mr-2" />
              {t('externals.actions.extend')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => setConfirm({ kind: 'forceLogout', row })}>
              <LogOut className="h-4 w-4 mr-2" />
              {t('externals.actions.forceLogout')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setConfirm({ kind: 'resetPassword', row })}>
              <KeyRound className="h-4 w-4 mr-2" />
              {t('externals.actions.resetPassword')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setConfirm({ kind: 'deactivate', row })} className="text-destructive">
              <UserX className="h-4 w-4 mr-2" />
              {t('externals.actions.deactivate')}
            </DropdownMenuItem>
          </>
        )}
        {['expired', 'deactivated', 'suspended'].includes(row.status) && (
          <DropdownMenuItem onClick={() => setExtending({ row, mode: 'reactivate' })}>
            <RotateCcw className="h-4 w-4 mr-2" />
            {t('externals.actions.reactivate')}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )

  const columns: Record<ExternalTab, string[]> = {
    pending: ['person', 'entity', 'jobTitle', 'requestedAt'],
    invited: ['person', 'entity', 'invitedAt', 'accessEnd'],
    active: ['person', 'entity', 'jobTitle', 'lastLogin', 'progress', 'accessEnd'],
    inactive: ['person', 'entity', 'status', 'accessEnd', 'lastLogin'],
  }

  const cell = (column: string, row: External) => {
    switch (column) {
      case 'person':
        return (
          <div className="min-w-0">
            <button type="button" className="font-medium hover:underline text-left" onClick={() => setDetailsId(row.id)}>
              {row.displayName}
            </button>
            <div className="text-xs text-muted-foreground truncate">{row.email}</div>
          </div>
        )
      case 'entity':
        return <EntityCell row={row} />
      case 'jobTitle':
        return row.jobTitle || '—'
      case 'requestedAt':
        return formatDateTime(row.createdAt)
      case 'invitedAt':
        return row.invitedAt ? formatDateTime(row.invitedAt) : '—'
      case 'lastLogin':
        return row.lastLoginAt ? formatDateTime(row.lastLoginAt) : t('externals.never')
      case 'progress':
        return progressLabel(row.progress)
      case 'accessEnd':
        return endCell(row)
      case 'status':
        return (
          <Badge variant="outline" className={`border-0 ${STATUS_STYLE[row.status] ?? ''}`}>
            {t(`externals.statuses.${row.status}`, { defaultValue: row.status })}
          </Badge>
        )
      default:
        return null
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Briefcase className="h-6 w-6" />
            {t('externals.title')}
          </h1>
          <p className="text-muted-foreground">{t(isReferent ? 'externals.referentMode.subtitle' : 'externals.subtitle')}</p>
        </div>
        <Button onClick={() => setInviteOpen(true)}>
          <MailPlus className="h-4 w-4 mr-2" />
          {t('externals.invite.button')}
        </Button>
      </div>

      {isReferent && (
        <div className="rounded-md border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900 dark:border-sky-900 dark:bg-sky-950 dark:text-sky-100" data-referent-banner>
          {t('externals.referentMode.banner', { date: maxEndDate ? formatDate(maxEndDate) : '—' })}
        </div>
      )}

      <ExternalStatsHeader />

      <Tabs value={showEntities ? 'entities' : tab} onValueChange={changeTab}>
        <div className="overflow-x-auto">
          <TabsList className="w-max">
            {EXTERNAL_TABS.map((key) => (
              <TabsTrigger key={key} value={key} data-tab={key}>
                {t(`externals.tabs.${key}`)}
                <span className="ml-2 rounded-full bg-muted px-2 text-xs">{counts[key] ?? 0}</span>
              </TabsTrigger>
            ))}
            <TabsTrigger value="entities" data-tab="entities">
              <Building2 className="h-4 w-4 mr-1" />
              {t('externals.tabs.entities')}
              <span className="ml-2 rounded-full bg-muted px-2 text-xs">{activeEntities.length}</span>
            </TabsTrigger>
          </TabsList>
        </div>
      </Tabs>

      {showEntities ? (
        <EntitiesPanel
          readOnly={isReferent}
          onShowExternals={showEntityExternals}
          onSuccess={ok}
          onError={(description) => fail({ response: { data: { error: { message: description } } } })}
        />
      ) : (
      <>
      <div className="flex flex-col gap-3 md:flex-row">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            className="pl-10"
            placeholder={t('externals.filters.search')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <select
          className={`${SELECT_CLASS} md:w-64`}
          aria-label={t('externals.filters.entity')}
          value={entityFilter}
          onChange={(e) => changeEntityFilter(e.target.value)}
          data-filter="entity"
        >
          <option value="">{t('externals.filters.allEntities')}</option>
          {!isReferent && <option value="none">{t('externals.filters.noEntity')}</option>}
          {allEntities.map((e) => (
            <option key={e.id} value={String(e.id)}>
              {e.name}
              {e.status === 'inactive' ? ` (${t('externals.entities.statuses.inactive')})` : ''}
            </option>
          ))}
        </select>
      </div>

      {tab === 'pending' && selected.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border bg-muted/40 p-3">
          <span className="text-sm">{t('externals.bulk.selected', { count: selected.length })}</span>
          <Button size="sm" onClick={() => setApproveIds(selected)}>
            <Check className="h-4 w-4 mr-1" />
            {t('externals.bulk.approve')}
          </Button>
          <Button size="sm" variant="destructive" onClick={() => setRejectIds(selected)}>
            <X className="h-4 w-4 mr-1" />
            {t('externals.bulk.reject')}
          </Button>
        </div>
      )}

      <Card>
        <CardContent className="p-0">
          {listQuery.isError ? (
            <QueryError onRetry={() => listQuery.refetch()} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/50">
                    {tab === 'pending' && (
                      <th className="w-10 p-3">
                        <input
                          type="checkbox"
                          className="h-4 w-4"
                          aria-label={t('externals.bulk.selectAll')}
                          checked={allSelected}
                          onChange={() => setSelected(allSelected ? [] : rows.map((r) => r.id))}
                        />
                      </th>
                    )}
                    {columns[tab].map((column) => (
                      <th key={column} className="text-left p-3 font-medium">
                        {t(`externals.columns.${column}`)}
                      </th>
                    ))}
                    <th className="p-3 text-right font-medium">{t('externals.columns.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {listQuery.isLoading ? (
                    <tr>
                      <td colSpan={columns[tab].length + 2} className="p-8 text-center">
                        <Loader2 className="h-5 w-5 animate-spin inline" />
                      </td>
                    </tr>
                  ) : rows.length === 0 ? (
                    <tr>
                      <td colSpan={columns[tab].length + 2} className="p-8 text-center text-muted-foreground">
                        {t(`externals.empty.${tab}`)}
                      </td>
                    </tr>
                  ) : (
                    rows.map((row) => (
                      <tr key={row.id} className="border-b last:border-0 hover:bg-muted/30" data-external-id={row.id}>
                        {tab === 'pending' && (
                          <td className="p-3">
                            <input
                              type="checkbox"
                              className="h-4 w-4"
                              aria-label={row.displayName}
                              checked={selected.includes(row.id)}
                              onChange={() => toggle(row.id)}
                            />
                          </td>
                        )}
                        {columns[tab].map((column) => (
                          <td key={column} className="p-3 align-middle">
                            {cell(column, row)}
                          </td>
                        ))}
                        <td className="p-3 text-right whitespace-nowrap">
                          {tab === 'pending' && (
                            <span className="inline-flex gap-1 mr-1">
                              <Button size="sm" variant="outline" onClick={() => setApproveIds([row.id])} data-action="approve">
                                <Check className="h-4 w-4" />
                                <span className="sr-only sm:not-sr-only sm:ml-1">{t('externals.actions.approve')}</span>
                              </Button>
                              <Button size="sm" variant="outline" onClick={() => setRejectIds([row.id])} data-action="reject">
                                <X className="h-4 w-4" />
                                <span className="sr-only sm:not-sr-only sm:ml-1">{t('externals.actions.reject')}</span>
                              </Button>
                            </span>
                          )}
                          {tab === 'inactive' && (
                            <Button size="sm" variant="outline" className="mr-1" onClick={() => setExtending({ row, mode: 'reactivate' })}>
                              <RotateCcw className="h-4 w-4 sm:mr-1" />
                              <span className="sr-only sm:not-sr-only">{t('externals.actions.reactivate')}</span>
                            </Button>
                          )}
                          {rowMenu(row)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {meta && meta.totalPages > 1 && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <Button variant="outline" size="icon" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label={tCommon('actions.previous', { defaultValue: 'Précédent' })}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span>
            {page} / {meta.totalPages}
          </span>
          <Button variant="outline" size="icon" disabled={page >= meta.totalPages} onClick={() => setPage(page + 1)} aria-label={tCommon('actions.next', { defaultValue: 'Suivant' })}>
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      )}
      </>
      )}

      <ApproveDialog
        requests={approveIds ? rows.filter((r) => approveIds.includes(r.id)) : null}
        entities={activeEntities}
        defaultDays={defaultDays}
        maxEndDate={maxEndDate}
        allowCreate={!isReferent}
        pending={approveMutation.isPending}
        onClose={() => setApproveIds(null)}
        onConfirm={(accessEndDate, entity) =>
          approveIds && approveMutation.mutate({ ids: approveIds, accessEndDate: accessEndDate || undefined, ...entity })
        }
      />
      <RejectDialog
        ids={rejectIds}
        pending={rejectMutation.isPending}
        onClose={() => setRejectIds(null)}
        onConfirm={(reason) => rejectIds && rejectMutation.mutate({ ids: rejectIds, reason })}
      />
      <InviteDialog
        open={inviteOpen}
        entities={activeEntities}
        defaultEntityId={/^\d+$/.test(entityFilter) && activeEntities.some((e) => String(e.id) === entityFilter) ? Number(entityFilter) : null}
        defaultDays={defaultDays}
        maxEndDate={maxEndDate}
        onClose={() => setInviteOpen(false)}
        onDone={(email) => {
          ok(t('externals.toasts.invited', { email }))
          setInviteOpen(false)
          refresh()
          changeTab('invited')
        }}
        onError={fail}
      />
      <EditDialog
        row={editing}
        entities={activeEntities}
        maxEndDate={maxEndDate}
        onClose={() => setEditing(null)}
        onDone={() => {
          ok(t('externals.toasts.updated'))
          setEditing(null)
          refresh()
        }}
        onError={fail}
      />
      <EndDateDialog
        target={extending}
        maxEndDate={maxEndDate}
        onClose={() => setExtending(null)}
        onDone={(mode) => {
          ok(t(mode === 'extend' ? 'externals.toasts.extended' : 'externals.toasts.reactivated'))
          setExtending(null)
          refresh()
        }}
        onError={fail}
      />
      <DetailsDialog id={detailsId} reminderDays={reminderDays} onClose={() => setDetailsId(null)} />
      {confirm && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setConfirm(null)}
          title={t(`externals.confirm.${confirm.kind}.title`)}
          description={t(`externals.confirm.${confirm.kind}.description`, { name: confirm.row.displayName, email: confirm.row.email })}
          confirmLabel={t(`externals.confirm.${confirm.kind}.confirm`)}
          variant={['deactivate', 'cancelInvitation'].includes(confirm.kind) ? 'destructive' : 'default'}
          onConfirm={() => actionMutation.mutate(confirm)}
        />
      )}
    </div>
  )
}

/** The entity column: the partner entity, or the name proposed at registration (to create or link on approval). */
function EntityCell({ row }: { row: External }) {
  const { t } = useTranslation('admin')
  if (row.entityName) {
    return (
      <span className="inline-flex items-center gap-1">
        {row.entityName}
        {row.entityStatus === 'inactive' && (
          <Badge variant="outline" className="border-0 bg-red-100 text-red-800 text-[10px]">
            {t('externals.entities.statuses.inactive')}
          </Badge>
        )}
      </span>
    )
  }
  if (row.entityProposal) {
    return (
      <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-800 font-normal" title={t('externals.entities.proposalHint')} data-proposal>
        {t('externals.entities.proposed', { name: row.entityProposal })}
      </Badge>
    )
  }
  return <span className="text-muted-foreground">{row.company || t('externals.entities.none')}</span>
}

function ApproveDialog({
  requests,
  entities,
  defaultDays,
  maxEndDate,
  allowCreate,
  pending,
  onClose,
  onConfirm,
}: {
  requests: External[] | null
  entities: Pick<PartnerEntity, 'id' | 'name'>[]
  defaultDays: number
  /** A referent's latest end date (null: no cap). */
  maxEndDate: string | null
  /** Creating a proposed entity is an admin decision. */
  allowCreate: boolean
  pending: boolean
  onClose: () => void
  onConfirm: (accessEndDate: string, entity: { entityId?: number; createProposedEntity?: boolean }) => void
}) {
  const { t } = useTranslation('admin')
  const [date, setDate] = useState('')
  const [mode, setMode] = useState<'create' | 'link'>('create')
  const [entityId, setEntityId] = useState('')
  const needs = useMemo(() => approvalEntityNeeds(requests ?? []), [requests])
  useEffect(() => {
    if (requests) {
      setDate(defaultEndInput(defaultDays) || maxEndDate || '')
      setMode(needs.proposals.length > 0 && allowCreate ? 'create' : 'link')
      setEntityId('')
    }
  }, [requests, defaultDays, maxEndDate, allowCreate, needs.proposals.length])
  const entityChoice = !needs.needsChoice ? {} : mode === 'create' ? { createProposedEntity: true } : { entityId: Number(entityId) }
  const capped = !withinEndCap(date, maxEndDate) || (!!maxEndDate && !date)
  const incomplete = (needs.needsChoice && mode === 'link' && !entityId) || capped
  return (
    <Dialog open={!!requests} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('externals.approve.title', { count: requests?.length ?? 0 })}</DialogTitle>
          <DialogDescription>{t('externals.approve.description')}</DialogDescription>
        </DialogHeader>
        {needs.needsChoice && (
          <fieldset className="space-y-2 rounded-md border p-3" data-approve-entity>
            <legend className="px-1 text-sm font-medium">{t('externals.approve.entityTitle')}</legend>
            {needs.proposals.length > 0 && allowCreate && (
              <label className="flex items-start gap-2 text-sm">
                <input type="radio" name="approve-entity" className="mt-1" checked={mode === 'create'} onChange={() => setMode('create')} data-choice="create" />
                <span>
                  {t('externals.approve.createProposed', { count: needs.proposals.length, names: needs.proposals.join(', ') })}
                  <span className="block text-xs text-muted-foreground">{t('externals.approve.createProposedHint')}</span>
                </span>
              </label>
            )}
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name="approve-entity" className="mt-1" checked={mode === 'link'} onChange={() => setMode('link')} data-choice="link" />
              <span className="flex-1 space-y-1">
                {t('externals.approve.linkExisting')}
                <select
                  className={SELECT_CLASS}
                  aria-label={t('externals.fields.entity')}
                  value={entityId}
                  onChange={(e) => {
                    setEntityId(e.target.value)
                    setMode('link')
                  }}
                  data-field="approve-entity"
                >
                  <option value="">{t('externals.fields.chooseEntity')}</option>
                  {entities.map((e) => (
                    <option key={e.id} value={String(e.id)}>
                      {e.name}
                    </option>
                  ))}
                </select>
              </span>
            </label>
            {mode === 'create' && needs.withoutEntity > 0 && (
              <p className="text-xs text-amber-700">{t('externals.approve.withoutEntity', { count: needs.withoutEntity })}</p>
            )}
          </fieldset>
        )}
        <div className="space-y-2">
          <Label htmlFor="approve-end">{t('externals.fields.accessEnd')}</Label>
          <Input id="approve-end" type="date" min={addDaysInput(0)} max={maxEndDate ?? undefined} value={date} onChange={(e) => setDate(e.target.value)} />
          <p className={`text-xs ${capped ? 'text-destructive' : 'text-muted-foreground'}`}>
            {maxEndDate
              ? t('externals.referentMode.capHint', { date: formatDate(maxEndDate) })
              : defaultDays > 0
                ? t('externals.fields.accessEndDefault', { count: defaultDays })
                : t('externals.fields.accessEndUnlimited')}
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('externals.cancel')}
          </Button>
          <Button onClick={() => onConfirm(date, entityChoice)} disabled={pending || incomplete} data-action="confirm-approve">
            {pending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            {t('externals.approve.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function RejectDialog({
  ids,
  pending,
  onClose,
  onConfirm,
}: {
  ids: number[] | null
  pending: boolean
  onClose: () => void
  onConfirm: (reason: string) => void
}) {
  const { t } = useTranslation('admin')
  const [reason, setReason] = useState('')
  useEffect(() => {
    if (ids) setReason('')
  }, [ids])
  return (
    <Dialog open={!!ids} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('externals.reject.title', { count: ids?.length ?? 0 })}</DialogTitle>
          <DialogDescription>{t('externals.reject.description')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="reject-reason">{t('externals.reject.reason')}</Label>
          <Textarea id="reject-reason" rows={4} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('externals.cancel')}
          </Button>
          <Button variant="destructive" onClick={() => onConfirm(reason.trim())} disabled={pending || reason.trim().length < 3}>
            {pending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            {t('externals.reject.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const EMPTY_INVITE = { firstName: '', lastName: '', email: '', entityId: '', jobTitle: '', phone: '', accessEndDate: '' }

function InviteDialog({
  open,
  entities,
  defaultEntityId,
  defaultDays,
  maxEndDate,
  onClose,
  onDone,
  onError,
}: {
  open: boolean
  entities: Pick<PartnerEntity, 'id' | 'name'>[]
  defaultEntityId: number | null
  defaultDays: number
  maxEndDate: string | null
  onClose: () => void
  onDone: (email: string) => void
  onError: (error: any) => void
}) {
  const { t } = useTranslation('admin')
  const [form, setForm] = useState(EMPTY_INVITE)
  useEffect(() => {
    if (open) {
      setForm({
        ...EMPTY_INVITE,
        entityId: defaultEntityId ? String(defaultEntityId) : '',
        accessEndDate: defaultEndInput(defaultDays) || maxEndDate || '',
      })
    }
  }, [open, defaultDays, defaultEntityId, maxEndDate])
  const mutation = useMutation({
    mutationFn: () =>
      api.post('/externals/invite', {
        ...form,
        entityId: Number(form.entityId),
        jobTitle: form.jobTitle || null,
        phone: form.phone || null,
        accessEndDate: form.accessEndDate || null,
      }),
    onSuccess: () => onDone(form.email),
    onError,
  })
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: e.target.value })
  const capped = !withinEndCap(form.accessEndDate, maxEndDate)
  const valid =
    form.firstName.trim() && form.lastName.trim() && /\S+@\S+\.\S+/.test(form.email) && form.entityId && !capped && (!maxEndDate || form.accessEndDate)
  const field = (key: keyof typeof form, label: string, type = 'text', extra: Record<string, any> = {}) => (
    <div className="space-y-1">
      <Label htmlFor={`invite-${key}`}>{label}</Label>
      <Input id={`invite-${key}`} type={type} value={form[key]} onChange={set(key)} {...extra} />
    </div>
  )
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('externals.invite.title')}</DialogTitle>
          <DialogDescription>{t('externals.invite.description')}</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {field('firstName', t('externals.fields.firstName'))}
          {field('lastName', t('externals.fields.lastName'))}
          <div className="sm:col-span-2">{field('email', t('externals.fields.email'), 'email')}</div>
          <div className="space-y-1">
            <Label htmlFor="invite-entityId">{t('externals.fields.entity')}</Label>
            <select
              id="invite-entityId"
              className={SELECT_CLASS}
              value={form.entityId}
              onChange={(e) => setForm({ ...form, entityId: e.target.value })}
            >
              <option value="">{t('externals.fields.chooseEntity')}</option>
              {entities.map((e) => (
                <option key={e.id} value={String(e.id)}>
                  {e.name}
                </option>
              ))}
            </select>
            {entities.length === 0 && <p className="text-xs text-amber-700">{t('externals.invite.noEntity')}</p>}
          </div>
          {field('jobTitle', t('externals.fields.jobTitle'))}
          {field('phone', t('externals.fields.phone'), 'tel')}
          {field('accessEndDate', t('externals.fields.accessEnd'), 'date', { min: addDaysInput(0), max: maxEndDate ?? undefined })}
        </div>
        <p className="text-xs text-muted-foreground">{t('externals.invite.hint')}</p>
        {maxEndDate && (
          <p className={`text-xs ${capped ? 'text-destructive' : 'text-muted-foreground'}`}>
            {t('externals.referentMode.capHint', { date: formatDate(maxEndDate) })}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('externals.cancel')}
          </Button>
          <Button onClick={() => mutation.mutate()} disabled={!valid || mutation.isPending} data-action="send-invitation">
            {mutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Send className="h-4 w-4 mr-2" />}
            {t('externals.invite.send')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function EditDialog({
  row,
  entities,
  maxEndDate,
  onClose,
  onDone,
  onError,
}: {
  row: External | null
  entities: Pick<PartnerEntity, 'id' | 'name'>[]
  /** A referent's latest end date: no « no limit » and nothing later. */
  maxEndDate: string | null
  onClose: () => void
  onDone: () => void
  onError: (error: any) => void
}) {
  const { t } = useTranslation('admin')
  const [form, setForm] = useState({ displayName: '', entityId: '', jobTitle: '', phone: '', accessEndDate: '' })
  useEffect(() => {
    if (row) {
      setForm({
        displayName: row.displayName,
        entityId: row.entityId ? String(row.entityId) : '',
        jobTitle: row.jobTitle ?? '',
        phone: row.phone ?? '',
        accessEndDate: toDateInput(row.accessExpiresAt),
      })
    }
  }, [row])
  const mutation = useMutation({
    mutationFn: () =>
      api.put(`/externals/${row!.id}`, {
        displayName: form.displayName,
        // Only sent when changed: the current entity may be deactivated.
        ...(form.entityId && Number(form.entityId) !== row!.entityId ? { entityId: Number(form.entityId) } : {}),
        jobTitle: form.jobTitle || null,
        phone: form.phone || null,
        // A referent only sends the end date when they changed it (it may be beyond their cap already).
        ...(maxEndDate && form.accessEndDate === toDateInput(row!.accessExpiresAt) ? {} : { accessEndDate: form.accessEndDate || null }),
      }),
    onSuccess: onDone,
    onError,
  })
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: e.target.value })
  const past = !!form.accessEndDate && form.accessEndDate < addDaysInput(0)
  // A referent can shorten an access but not lengthen it past their cap, nor remove its end.
  const unchangedEnd = form.accessEndDate === toDateInput(row?.accessExpiresAt)
  const capped = !!maxEndDate && !unchangedEnd && (!form.accessEndDate || !withinEndCap(form.accessEndDate, maxEndDate))
  return (
    <Dialog open={!!row} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('externals.edit.title')}</DialogTitle>
          <DialogDescription>{row?.email}</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="edit-name">{t('externals.fields.displayName')}</Label>
            <Input id="edit-name" value={form.displayName} onChange={set('displayName')} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="edit-entity">{t('externals.fields.entity')}</Label>
            <select id="edit-entity" className={SELECT_CLASS} value={form.entityId} onChange={(e) => setForm({ ...form, entityId: e.target.value })}>
              <option value="">{row?.entityProposal ? t('externals.entities.proposed', { name: row.entityProposal }) : t('externals.fields.chooseEntity')}</option>
              {row?.entityId && !entities.some((e) => e.id === row.entityId) && (
                <option value={String(row.entityId)} disabled>
                  {row.entityName} ({t('externals.entities.statuses.inactive')})
                </option>
              )}
              {entities.map((e) => (
                <option key={e.id} value={String(e.id)}>
                  {e.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="edit-job">{t('externals.fields.jobTitle')}</Label>
            <Input id="edit-job" value={form.jobTitle} onChange={set('jobTitle')} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="edit-phone">{t('externals.fields.phone')}</Label>
            <Input id="edit-phone" type="tel" value={form.phone} onChange={set('phone')} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="edit-end">{t('externals.fields.accessEnd')}</Label>
            <Input id="edit-end" type="date" max={maxEndDate ?? undefined} value={form.accessEndDate} onChange={set('accessEndDate')} />
          </div>
        </div>
        <p className={`text-xs ${past || capped ? 'text-destructive' : 'text-muted-foreground'}`}>
          {past
            ? t('externals.edit.pastWarning')
            : maxEndDate
              ? t('externals.referentMode.capHint', { date: formatDate(maxEndDate) })
              : t('externals.edit.endHint')}
        </p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('externals.cancel')}
          </Button>
          <Button onClick={() => mutation.mutate()} disabled={!form.displayName.trim() || capped || mutation.isPending} data-action="save-external">
            {mutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            {t('externals.edit.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function EndDateDialog({
  target,
  maxEndDate,
  onClose,
  onDone,
  onError,
}: {
  target: { row: External; mode: 'extend' | 'reactivate' } | null
  /** A referent's latest end date: choices going further are disabled. */
  maxEndDate: string | null
  onClose: () => void
  onDone: (mode: 'extend' | 'reactivate') => void
  onError: (error: any) => void
}) {
  const { t } = useTranslation('admin')
  const [choice, setChoice] = useState<string>('90')
  const [date, setDate] = useState('')
  // The date each « + N jours » gives (extension: from the current end while ahead).
  const endOf = (days: number) => (target ? endAfterDays(target.row.accessExpiresAt, days, target.mode === 'extend') : '')
  const allowedChoices = EXTENSION_CHOICES.filter((days) => withinEndCap(endOf(days), maxEndDate))
  useEffect(() => {
    if (target) {
      const choices = EXTENSION_CHOICES.filter((days) => withinEndCap(endAfterDays(target.row.accessExpiresAt, days, target.mode === 'extend'), maxEndDate))
      setChoice(choices.includes(90) ? '90' : choices.length ? String(choices[choices.length - 1]) : 'date')
      setDate('')
    }
  }, [target, maxEndDate])
  const dateCapped = choice === 'date' && !withinEndCap(date, maxEndDate)
  const mutation = useMutation({
    mutationFn: () =>
      api.post(`/externals/${target!.row.id}/${target!.mode}`, choice === 'date' ? { date } : { days: Number(choice) }),
    onSuccess: () => onDone(target!.mode),
    onError,
  })
  const mode = target?.mode ?? 'extend'
  return (
    <Dialog open={!!target} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(`externals.${mode}.title`, { name: target?.row.displayName })}</DialogTitle>
          <DialogDescription>
            {target?.row.accessExpiresAt
              ? t('externals.extend.current', { date: formatDate(target.row.accessExpiresAt) })
              : t('externals.extend.currentNone')}
            {' '}
            {t(`externals.${mode}.description`)}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          {EXTENSION_CHOICES.map((days) => {
            const disabled = !allowedChoices.includes(days)
            return (
              <label key={days} className={`flex items-center gap-2 text-sm ${disabled ? 'text-muted-foreground' : ''}`}>
                <input
                  type="radio"
                  name="end-choice"
                  disabled={disabled}
                  checked={choice === String(days)}
                  onChange={() => setChoice(String(days))}
                  data-choice-days={days}
                />
                {t('externals.extend.plusDays', { count: days })}
                {disabled && <span className="text-xs">({t('externals.referentMode.beyondCap')})</span>}
              </label>
            )
          })}
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name="end-choice" checked={choice === 'date'} onChange={() => setChoice('date')} />
            {t('externals.extend.untilDate')}
            <Input
              type="date"
              className="w-44"
              min={addDaysInput(0)}
              max={maxEndDate ?? undefined}
              value={date}
              onChange={(e) => {
                setDate(e.target.value)
                setChoice('date')
              }}
            />
          </label>
          {maxEndDate && (
            <p className={`text-xs ${dateCapped ? 'text-destructive' : 'text-muted-foreground'}`}>
              {t('externals.referentMode.capHint', { date: formatDate(maxEndDate) })}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('externals.cancel')}
          </Button>
          <Button onClick={() => mutation.mutate()} disabled={mutation.isPending || (choice === 'date' && !date) || dateCapped} data-action="confirm-end-date">
            {mutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            {t(`externals.${mode}.confirm`)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function DetailsDialog({ id, reminderDays, onClose }: { id: number | null; reminderDays: number; onClose: () => void }) {
  const { t } = useTranslation('admin')
  const { data, isLoading } = useQuery({
    queryKey: ['admin-external', id],
    queryFn: async () => (await api.get(`/externals/${id}`)).data.data as ExternalDetails,
    enabled: id !== null,
  })
  const state = useMemo(() => (data ? accessState(data.accessExpiresAt, reminderDays) : null), [data, reminderDays])
  const line = (label: string, value: React.ReactNode) => (
    <div className="flex justify-between gap-4 py-1 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right">{value}</span>
    </div>
  )
  return (
    <Dialog open={id !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{data?.displayName ?? t('externals.details.title')}</DialogTitle>
          <DialogDescription>{data?.email}</DialogDescription>
        </DialogHeader>
        {isLoading || !data ? (
          <div className="py-8 text-center">
            <Loader2 className="h-5 w-5 animate-spin inline" />
          </div>
        ) : (
          <div className="space-y-4">
            <div className="divide-y">
              {line(t('externals.columns.status'), t(`externals.statuses.${data.status}`, { defaultValue: data.status }))}
              {line(
                t('externals.fields.entity'),
                data.entityName || (data.entityProposal ? t('externals.entities.proposed', { name: data.entityProposal }) : data.company || '—')
              )}
              {line(t('externals.fields.jobTitle'), data.jobTitle || '—')}
              {line(t('externals.fields.phone'), data.phone || '—')}
              {line(
                t('externals.fields.accessEnd'),
                <Badge variant="outline" className={`border-0 ${STATE_STYLE[state ?? 'unlimited']}`}>
                  {data.accessExpiresAt ? formatDate(data.accessExpiresAt) : t('externals.noLimit')}
                </Badge>
              )}
              {line(t('externals.columns.requestedAt'), formatDateTime(data.createdAt))}
              {line(t('externals.columns.lastLogin'), data.lastLoginAt ? formatDateTime(data.lastLoginAt) : t('externals.never'))}
            </div>
            <div>
              <h3 className="font-medium mb-2">{t('externals.details.courses')}</h3>
              {data.courses.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('externals.details.noCourses')}</p>
              ) : (
                <ul className="space-y-1 text-sm max-h-48 overflow-y-auto">
                  {data.courses.map((c) => (
                    <li key={c.courseId} className="flex justify-between gap-4">
                      <span className="truncate">{c.title}</span>
                      <span className="text-muted-foreground whitespace-nowrap">
                        {c.completedAt ? t('externals.details.completed') : `${c.progressPercent}%`}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
