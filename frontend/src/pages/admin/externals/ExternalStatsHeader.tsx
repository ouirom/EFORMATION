import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { Award, Building2, CheckCircle2, Clock, MailPlus, UserCheck, UserX } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { api } from '@/services/api'

/** GET /externals/stats: the externals within the viewer's scope (admin: all; referent: their entities). */
export interface ExternalStats {
  pending: number
  invited: number
  active: number
  inactive: number
  /** Active accesses ending within the organization's reminder delay. */
  endingSoon: number
  /** Active partner entities. */
  entities: number
  completionsThisMonth: number
  certificatesThisMonth: number
}

/**
 * Header of « Intervenants externes »: how many externals by status, partner
 * entities, and what they achieved this month. Separate from the staff
 * statistics (E6), scoped like the rest of the page.
 */
export default function ExternalStatsHeader() {
  const { t } = useTranslation('admin')
  const { data } = useQuery({
    queryKey: ['external-stats'],
    queryFn: async () => (await api.get('/externals/stats')).data.data as ExternalStats,
    staleTime: 30_000,
  })
  const tiles = [
    { key: 'pending', icon: Clock, value: data?.pending, tone: 'text-amber-600' },
    { key: 'invited', icon: MailPlus, value: data?.invited, tone: 'text-sky-600' },
    {
      key: 'active',
      icon: UserCheck,
      value: data?.active,
      tone: 'text-emerald-600',
      note: data && data.endingSoon > 0 ? t('externals.stats.endingSoon', { count: data.endingSoon }) : undefined,
    },
    { key: 'inactive', icon: UserX, value: data?.inactive, tone: 'text-zinc-500' },
    { key: 'entities', icon: Building2, value: data?.entities, tone: 'text-indigo-600' },
    { key: 'completionsThisMonth', icon: CheckCircle2, value: data?.completionsThisMonth, tone: 'text-emerald-700' },
    { key: 'certificatesThisMonth', icon: Award, value: data?.certificatesThisMonth, tone: 'text-yellow-600' },
  ] as const
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7" data-external-stats aria-label={t('externals.stats.ariaLabel')} role="group">
      {tiles.map((tile) => (
        <Card key={tile.key}>
          <CardContent className="p-3">
            <div className="flex items-center gap-2">
              <tile.icon className={`h-4 w-4 shrink-0 ${tile.tone}`} />
              <span className="text-xl font-bold" data-stat={tile.key}>
                {tile.value ?? '—'}
              </span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{t(`externals.stats.${tile.key}`)}</p>
            {'note' in tile && tile.note && <p className="text-xs text-amber-700">{tile.note}</p>}
          </CardContent>
        </Card>
      ))}
    </div>
  )
}
