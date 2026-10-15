import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Building2, Eye, Loader2, MoreVertical, Pencil, Plus, Power, RotateCcw, Search, Users } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { QueryError } from '@/components/ui/query-error'
import { api } from '@/services/api'
import { formatDate } from '@/lib/utils'
import { progressLabel } from '@/lib/externalAccess'
import { EntityCounts, deactivationImpact } from '@/lib/externalEntities'
import ReferentPicker, { ReferentOption } from './ReferentPicker'

/** One row of GET /externals/entities. */
export interface PartnerEntity {
  id: number
  name: string
  type: string | null
  contactName: string | null
  contactEmail: string | null
  contactPhone: string | null
  contractReference: string | null
  notes: string | null
  status: 'active' | 'inactive'
  /** Internal referent (manages the entity's externals), null = none (admins). */
  referent: ReferentOption | null
  createdAt: string
  counts?: EntityCounts
}

interface EntityDetails extends PartnerEntity {
  externals: {
    id: number
    displayName: string
    email: string
    status: string
    accessExpiresAt: string | null
    accessExpired: boolean
    lastLoginAt: string | null
    certificates: number
    progress: { enrolled: number; completed: number; averagePercent: number }
  }[]
  certificates: { id: number; serial: string; issuedAt: string; displayName: string; courseTitle: string | null }[]
}

/** Suggestions of the « Type » field (free text). */
const TYPE_SUGGESTIONS = ['cabinet', 'prestataire', 'partenaire', 'organisme de formation']

/** Native <select> styled like the inputs (also easier to drive from tests and automation). */
export const SELECT_CLASS =
  'flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50'

const apiError = (error: any, fallback: string) => error?.response?.data?.error?.message || fallback

/**
 * Administration > Intervenants externes > Entités partenaires: the firms,
 * contractors and training bodies the external participants come from.
 * `readOnly` (an internal referent): their entities only, no creation, edit or
 * (de)activation -- that stays with the admins.
 */
export default function EntitiesPanel({
  onShowExternals,
  onSuccess,
  onError,
  readOnly = false,
}: {
  /** Opens the people tabs filtered on this entity. */
  onShowExternals: (entityId: number) => void
  onSuccess: (message: string) => void
  onError: (message: string) => void
  readOnly?: boolean
}) {
  const { t } = useTranslation('admin')
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<'all' | 'active' | 'inactive'>('all')
  const [editing, setEditing] = useState<PartnerEntity | 'new' | null>(null)
  const [detailsId, setDetailsId] = useState<number | null>(null)
  const [confirm, setConfirm] = useState<{ kind: 'deactivate' | 'reactivate'; entity: PartnerEntity } | null>(null)

  const listQuery = useQuery({
    queryKey: ['admin-external-entities', { search, status }],
    queryFn: async () =>
      (await api.get('/externals/entities', { params: { status, search: search.trim() || undefined } })).data.data as PartnerEntity[],
  })
  const rows = listQuery.data ?? []

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['admin-external-entities'] })
    queryClient.invalidateQueries({ queryKey: ['admin-externals'] })
  }

  const statusMutation = useMutation({
    mutationFn: async ({ kind, entity }: { kind: 'deactivate' | 'reactivate'; entity: PartnerEntity }) =>
      (await api.post(`/externals/entities/${entity.id}/${kind}`)).data.data,
    onSuccess: (data, { kind }) => {
      onSuccess(
        kind === 'deactivate'
          ? t('externals.entities.toasts.deactivated', { count: data?.deactivatedExternals ?? 0 })
          : t('externals.entities.toasts.reactivated')
      )
      setConfirm(null)
      refresh()
    },
    onError: (error) => onError(apiError(error, t('externals.toasts.error'))),
  })

  const countsCell = (entity: PartnerEntity) => {
    const c = entity.counts
    if (!c || c.total === 0) return <span className="text-muted-foreground">{t('externals.entities.noExternals')}</span>
    return (
      <button type="button" className="flex flex-wrap gap-1 text-left" onClick={() => onShowExternals(entity.id)} title={t('externals.entities.showExternals')}>
        <Badge variant="outline" className="border-0 bg-emerald-100 text-emerald-800">{t('externals.entities.counts.active', { count: c.active })}</Badge>
        {c.pending > 0 && <Badge variant="outline" className="border-0 bg-amber-100 text-amber-800">{t('externals.entities.counts.pending', { count: c.pending })}</Badge>}
        {c.invited > 0 && <Badge variant="outline" className="border-0 bg-sky-100 text-sky-800">{t('externals.entities.counts.invited', { count: c.invited })}</Badge>}
        {c.expired > 0 && <Badge variant="outline" className="border-0 bg-zinc-200 text-zinc-800">{t('externals.entities.counts.expired', { count: c.expired })}</Badge>}
      </button>
    )
  }

  return (
    <div className="space-y-4" data-panel="entities">
      <div className="flex flex-col gap-3 md:flex-row md:items-center">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input className="pl-10" placeholder={t('externals.entities.search')} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <select
          className={`${SELECT_CLASS} md:w-48`}
          aria-label={t('externals.entities.statusFilter')}
          value={status}
          onChange={(e) => setStatus(e.target.value as typeof status)}
        >
          <option value="all">{t('externals.entities.statuses.all')}</option>
          <option value="active">{t('externals.entities.statuses.active')}</option>
          <option value="inactive">{t('externals.entities.statuses.inactive')}</option>
        </select>
        {!readOnly && (
          <Button onClick={() => setEditing('new')} data-action="new-entity">
            <Plus className="h-4 w-4 mr-2" />
            {t('externals.entities.new')}
          </Button>
        )}
      </div>

      <Card>
        <CardContent className="p-0">
          {listQuery.isError ? (
            <QueryError onRetry={() => listQuery.refetch()} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/50">
                    <th className="text-left p-3 font-medium">{t('externals.entities.columns.name')}</th>
                    <th className="text-left p-3 font-medium">{t('externals.entities.columns.referent')}</th>
                    <th className="text-left p-3 font-medium">{t('externals.entities.columns.contact')}</th>
                    <th className="text-left p-3 font-medium">{t('externals.entities.columns.contract')}</th>
                    <th className="text-left p-3 font-medium">{t('externals.entities.columns.externals')}</th>
                    <th className="text-left p-3 font-medium">{t('externals.entities.columns.status')}</th>
                    <th className="p-3 text-right font-medium">{t('externals.columns.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {listQuery.isLoading ? (
                    <tr>
                      <td colSpan={7} className="p-8 text-center">
                        <Loader2 className="h-5 w-5 animate-spin inline" />
                      </td>
                    </tr>
                  ) : rows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="p-8 text-center text-muted-foreground">
                        {t('externals.entities.empty')}
                      </td>
                    </tr>
                  ) : (
                    rows.map((entity) => (
                      <tr key={entity.id} className="border-b last:border-0 hover:bg-muted/30" data-entity-id={entity.id}>
                        <td className="p-3">
                          <button type="button" className="font-medium hover:underline text-left" onClick={() => setDetailsId(entity.id)}>
                            {entity.name}
                          </button>
                          {entity.type && <div className="text-xs text-muted-foreground">{entity.type}</div>}
                        </td>
                        <td className="p-3" data-entity-referent>
                          {entity.referent ? (
                            <div className="min-w-0">
                              <div>{entity.referent.displayName ?? '—'}</div>
                              {entity.referent.role && (
                                <div className="text-xs text-muted-foreground">
                                  {t(`externals.referent.roles.${entity.referent.role}`, { defaultValue: entity.referent.role })}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-muted-foreground">{t('externals.referent.none')}</span>
                          )}
                        </td>
                        <td className="p-3">
                          {entity.contactName || entity.contactEmail ? (
                            <div className="min-w-0">
                              <div>{entity.contactName || '—'}</div>
                              {entity.contactEmail && <div className="text-xs text-muted-foreground truncate">{entity.contactEmail}</div>}
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="p-3">{entity.contractReference || '—'}</td>
                        <td className="p-3">{countsCell(entity)}</td>
                        <td className="p-3">
                          <Badge
                            variant="outline"
                            className={`border-0 ${entity.status === 'active' ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'}`}
                          >
                            {t(`externals.entities.statuses.${entity.status}`)}
                          </Badge>
                        </td>
                        <td className="p-3 text-right whitespace-nowrap">
                          {entity.status === 'inactive' && !readOnly && (
                            <Button size="sm" variant="outline" className="mr-1" onClick={() => setConfirm({ kind: 'reactivate', entity })} data-action="reactivate-entity">
                              <RotateCcw className="h-4 w-4 sm:mr-1" />
                              <span className="sr-only sm:not-sr-only">{t('externals.entities.actions.reactivate')}</span>
                            </Button>
                          )}
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="icon" aria-label={t('externals.actions.menu')}>
                                <MoreVertical className="h-4 w-4" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem onClick={() => setDetailsId(entity.id)}>
                                <Eye className="h-4 w-4 mr-2" />
                                {t('externals.entities.actions.details')}
                              </DropdownMenuItem>
                              {!readOnly && (
                                <DropdownMenuItem onClick={() => setEditing(entity)}>
                                  <Pencil className="h-4 w-4 mr-2" />
                                  {t('externals.entities.actions.edit')}
                                </DropdownMenuItem>
                              )}
                              <DropdownMenuItem onClick={() => onShowExternals(entity.id)}>
                                <Users className="h-4 w-4 mr-2" />
                                {t('externals.entities.showExternals')}
                              </DropdownMenuItem>
                              {!readOnly && <DropdownMenuSeparator />}
                              {readOnly ? null : entity.status === 'active' ? (
                                <DropdownMenuItem onClick={() => setConfirm({ kind: 'deactivate', entity })} className="text-destructive">
                                  <Power className="h-4 w-4 mr-2" />
                                  {t('externals.entities.actions.deactivate')}
                                </DropdownMenuItem>
                              ) : (
                                <DropdownMenuItem onClick={() => setConfirm({ kind: 'reactivate', entity })}>
                                  <RotateCcw className="h-4 w-4 mr-2" />
                                  {t('externals.entities.actions.reactivate')}
                                </DropdownMenuItem>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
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

      <EntityDialog
        target={editing}
        onClose={() => setEditing(null)}
        onDone={(created) => {
          onSuccess(t(created ? 'externals.entities.toasts.created' : 'externals.entities.toasts.updated'))
          setEditing(null)
          refresh()
        }}
        onError={(error) => onError(apiError(error, t('externals.toasts.error')))}
      />
      <EntityDetailsDialog id={detailsId} onClose={() => setDetailsId(null)} />
      {confirm && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setConfirm(null)}
          title={t(`externals.entities.confirm.${confirm.kind}.title`, { name: confirm.entity.name })}
          description={
            confirm.kind === 'deactivate'
              ? t('externals.entities.confirm.deactivate.description', { name: confirm.entity.name, count: deactivationImpact(confirm.entity.counts) })
              : t('externals.entities.confirm.reactivate.description', { name: confirm.entity.name })
          }
          confirmLabel={t(`externals.entities.confirm.${confirm.kind}.confirm`)}
          variant={confirm.kind === 'deactivate' ? 'destructive' : 'default'}
          onConfirm={() => statusMutation.mutate(confirm)}
        />
      )}
    </div>
  )
}

const EMPTY_ENTITY = { name: '', type: '', contactName: '', contactEmail: '', contactPhone: '', contractReference: '', notes: '' }

function EntityDialog({
  target,
  onClose,
  onDone,
  onError,
}: {
  target: PartnerEntity | 'new' | null
  onClose: () => void
  onDone: (created: boolean) => void
  onError: (error: any) => void
}) {
  const { t } = useTranslation('admin')
  const [form, setForm] = useState(EMPTY_ENTITY)
  const [referent, setReferent] = useState<ReferentOption | null>(null)
  const isNew = target === 'new'
  useEffect(() => {
    setReferent(target && target !== 'new' ? target.referent : null)
    if (target === 'new') setForm(EMPTY_ENTITY)
    else if (target) {
      setForm({
        name: target.name,
        type: target.type ?? '',
        contactName: target.contactName ?? '',
        contactEmail: target.contactEmail ?? '',
        contactPhone: target.contactPhone ?? '',
        contractReference: target.contractReference ?? '',
        notes: target.notes ?? '',
      })
    }
  }, [target])
  const mutation = useMutation({
    mutationFn: () => {
      const body = {
        ...Object.fromEntries(Object.entries(form).map(([k, v]) => [k, k === 'name' ? v : v.trim() || null])),
        referentUserId: referent?.id ?? null,
      }
      return isNew ? api.post('/externals/entities', body) : api.put(`/externals/entities/${(target as PartnerEntity).id}`, body)
    },
    onSuccess: () => onDone(isNew),
    onError,
  })
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [key]: e.target.value })
  const field = (key: keyof typeof form, type = 'text', extra: Record<string, any> = {}) => (
    <div className="space-y-1">
      <Label htmlFor={`entity-${key}`}>{t(`externals.entities.fields.${key}`)}</Label>
      <Input id={`entity-${key}`} type={type} value={form[key]} onChange={set(key)} {...extra} />
    </div>
  )
  return (
    <Dialog open={!!target} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t(isNew ? 'externals.entities.dialog.createTitle' : 'externals.entities.dialog.editTitle')}</DialogTitle>
          <DialogDescription>{t('externals.entities.dialog.description')}</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">{field('name', 'text', { maxLength: 200, autoFocus: true })}</div>
          {field('type', 'text', { list: 'entity-type-suggestions', maxLength: 100 })}
          <datalist id="entity-type-suggestions">
            {TYPE_SUGGESTIONS.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
          {field('contractReference', 'text', { maxLength: 100 })}
          {field('contactName', 'text', { maxLength: 200 })}
          {field('contactPhone', 'tel')}
          <div className="sm:col-span-2">{field('contactEmail', 'email')}</div>
          <div className="space-y-1 sm:col-span-2" data-field="entity-referent">
            <Label>{t('externals.referent.label')}</Label>
            <ReferentPicker value={referent} onChange={setReferent} />
            <p className="text-xs text-muted-foreground">{t('externals.referent.hint')}</p>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="entity-notes">{t('externals.entities.fields.notes')}</Label>
            <Textarea id="entity-notes" rows={3} maxLength={4000} value={form.notes} onChange={set('notes')} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('externals.cancel')}
          </Button>
          <Button onClick={() => mutation.mutate()} disabled={!form.name.trim() || mutation.isPending} data-action="save-entity">
            {mutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            {t('externals.entities.dialog.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function EntityDetailsDialog({ id, onClose }: { id: number | null; onClose: () => void }) {
  const { t } = useTranslation('admin')
  const { data, isLoading } = useQuery({
    queryKey: ['admin-external-entity', id],
    queryFn: async () => (await api.get(`/externals/entities/${id}`)).data.data as EntityDetails,
    enabled: id !== null,
  })
  const line = (label: string, value: React.ReactNode) => (
    <div className="flex justify-between gap-4 py-1 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right">{value || '—'}</span>
    </div>
  )
  return (
    <Dialog open={id !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Building2 className="h-5 w-5" />
            {data?.name ?? t('externals.entities.details.title')}
          </DialogTitle>
          <DialogDescription>{data?.type ?? ''}</DialogDescription>
        </DialogHeader>
        {isLoading || !data ? (
          <div className="py-8 text-center">
            <Loader2 className="h-5 w-5 animate-spin inline" />
          </div>
        ) : (
          <div className="space-y-4 max-h-[70vh] overflow-y-auto">
            <div className="divide-y">
              {line(t('externals.entities.columns.status'), t(`externals.entities.statuses.${data.status}`))}
              {line(
                t('externals.referent.label'),
                data.referent ? `${data.referent.displayName ?? ''}${data.referent.email ? ` · ${data.referent.email}` : ''}` : t('externals.referent.none')
              )}
              {line(t('externals.entities.fields.contactName'), data.contactName)}
              {line(t('externals.entities.fields.contactEmail'), data.contactEmail)}
              {line(t('externals.entities.fields.contactPhone'), data.contactPhone)}
              {line(t('externals.entities.fields.contractReference'), data.contractReference)}
              {data.notes && line(t('externals.entities.fields.notes'), <span className="whitespace-pre-line">{data.notes}</span>)}
            </div>
            <div>
              <h3 className="font-medium mb-2">{t('externals.entities.details.externals', { count: data.externals.length })}</h3>
              {data.externals.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('externals.entities.noExternals')}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-left">
                        <th className="py-1 pr-2 font-medium">{t('externals.columns.person')}</th>
                        <th className="py-1 pr-2 font-medium">{t('externals.columns.status')}</th>
                        <th className="py-1 pr-2 font-medium">{t('externals.columns.progress')}</th>
                        <th className="py-1 font-medium">{t('externals.entities.details.certificates')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.externals.map((p) => (
                        <tr key={p.id} className="border-b last:border-0">
                          <td className="py-1 pr-2">
                            <div>{p.displayName}</div>
                            <div className="text-xs text-muted-foreground">{p.email}</div>
                          </td>
                          <td className="py-1 pr-2">
                            {t(`externals.statuses.${p.accessExpired && p.status === 'active' ? 'expired' : p.status}`, { defaultValue: p.status })}
                          </td>
                          <td className="py-1 pr-2">{progressLabel(p.progress)}</td>
                          <td className="py-1">{p.certificates}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div>
              <h3 className="font-medium mb-2">{t('externals.entities.details.certificatesTitle')}</h3>
              {data.certificates.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('externals.entities.details.noCertificates')}</p>
              ) : (
                <ul className="space-y-1 text-sm">
                  {data.certificates.map((c) => (
                    <li key={c.id} className="flex justify-between gap-4">
                      <span className="truncate">
                        {c.displayName} · {c.courseTitle ?? '—'}
                      </span>
                      <span className="text-muted-foreground whitespace-nowrap">{formatDate(c.issuedAt)}</span>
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
