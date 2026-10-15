import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { Loader2, Search, UserCheck, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api } from '@/services/api'

/** A staff member who can be named internal referent (GET /externals/referent-candidates). */
export interface ReferentOption {
  id: number
  displayName: string | null
  email: string | null
  role: string | null
}

/**
 * Searchable picker of the entity's internal referent (admins, directors,
 * managers, supervisors of the organization). `value` null = no referent.
 */
export default function ReferentPicker({
  value,
  onChange,
}: {
  value: ReferentOption | null
  onChange: (referent: ReferentOption | null) => void
}) {
  const { t } = useTranslation('admin')
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const timeout = setTimeout(() => setDebounced(search.trim()), 300)
    return () => clearTimeout(timeout)
  }, [search])

  const { data = [], isFetching } = useQuery({
    queryKey: ['external-referent-candidates', debounced],
    queryFn: async () =>
      (await api.get('/externals/referent-candidates', { params: { search: debounced || undefined } })).data.data as ReferentOption[],
    enabled: open,
    staleTime: 30_000,
  })

  const roleLabel = (role: string | null) => (role ? t(`externals.referent.roles.${role}`, { defaultValue: role }) : '')

  if (value && !open) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm" data-referent-selected={value.id}>
        <span className="flex min-w-0 items-center gap-2">
          <UserCheck className="h-4 w-4 shrink-0 text-emerald-600" />
          <span className="min-w-0">
            <span className="block truncate font-medium">{value.displayName ?? `#${value.id}`}</span>
            <span className="block truncate text-xs text-muted-foreground">
              {[roleLabel(value.role), value.email].filter(Boolean).join(' · ')}
            </span>
          </span>
        </span>
        <span className="flex shrink-0 gap-1">
          <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)} data-action="change-referent">
            {t('externals.referent.change')}
          </Button>
          <Button type="button" size="icon" variant="ghost" aria-label={t('externals.referent.remove')} onClick={() => onChange(null)} data-action="remove-referent">
            <X className="h-4 w-4" />
          </Button>
        </span>
      </div>
    )
  }

  if (!open) {
    return (
      <Button type="button" variant="outline" className="w-full justify-start text-muted-foreground" onClick={() => setOpen(true)} data-action="choose-referent">
        <Search className="h-4 w-4 mr-2" />
        {t('externals.referent.choose')}
      </Button>
    )
  }

  return (
    <div className="space-y-2 rounded-md border p-2" data-referent-picker>
      <div className="relative">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          className="pl-10"
          autoFocus
          placeholder={t('externals.referent.searchPlaceholder')}
          aria-label={t('externals.referent.searchPlaceholder')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          data-field="referent-search"
        />
      </div>
      <ul className="max-h-48 space-y-1 overflow-y-auto" role="listbox" aria-label={t('externals.referent.label')}>
        {isFetching && data.length === 0 ? (
          <li className="p-2 text-center">
            <Loader2 className="inline h-4 w-4 animate-spin" />
          </li>
        ) : data.length === 0 ? (
          <li className="p-2 text-sm text-muted-foreground">{t('externals.referent.noCandidate')}</li>
        ) : (
          data.map((candidate) => (
            <li key={candidate.id}>
              <button
                type="button"
                role="option"
                aria-selected={value?.id === candidate.id}
                className="w-full rounded px-2 py-1.5 text-left text-sm hover:bg-muted"
                onClick={() => {
                  onChange(candidate)
                  setOpen(false)
                  setSearch('')
                }}
                data-referent-option={candidate.id}
              >
                <span className="font-medium">{candidate.displayName}</span>
                <span className="block text-xs text-muted-foreground">
                  {[roleLabel(candidate.role), candidate.email].filter(Boolean).join(' · ')}
                </span>
              </button>
            </li>
          ))
        )}
      </ul>
      <div className="flex justify-end">
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          {t('externals.cancel')}
        </Button>
      </div>
    </div>
  )
}
