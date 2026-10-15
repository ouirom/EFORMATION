import { useQuery } from '@tanstack/react-query'
import { useAuth } from '@/contexts/AuthContext'
import { api } from '@/services/api'
import { mayBeExternalReferent } from '@/lib/navigation'

/**
 * Whether the signed-in staff member is the internal referent of a partner
 * entity (GET /auth/me `isExternalReferent`): they then get « Intervenants
 * externes » in their own space and the external reports. Only asked for the
 * roles that can be referent (admins manage externals in Administration).
 */
export function useExternalReferent(): boolean {
  const { user } = useAuth()
  const known = user?.isExternalReferent
  const enabled = !!user && mayBeExternalReferent(user.role)
  const { data } = useQuery({
    queryKey: ['external-referent', user?.id],
    queryFn: async () => !!(await api.get('/auth/me')).data?.data?.isExternalReferent,
    enabled,
    staleTime: 5 * 60_000,
    initialData: typeof known === 'boolean' ? known : undefined,
  })
  return enabled && !!data
}
