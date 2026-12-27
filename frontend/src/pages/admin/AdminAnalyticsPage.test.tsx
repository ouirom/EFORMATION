import { describe, it, expect, vi, beforeAll } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import i18n from '@/i18n'
import AdminAnalyticsPage from './AdminAnalyticsPage'

// Realistic payloads: they mirror what GET /analytics/dashboard, /analytics/users,
// /analytics/courses and /courses really return from PostgreSQL (see
// backend/src/routes/analytics.routes.ts). Numeric AVG/SUM columns arrive as
// strings from node-pg, dates as ISO strings after JSON serialization.
const dashboardPayload = {
  success: true,
  data: {
    users: { total: 42, new: 5, active: 30 },
    courses: { total: 8, published: 6, new: 2 },
    enrollments: { total: 120, new: 14, averageProgress: 37 },
    completions: { total: 9, uniqueUsers: 7 },
    quizzes: { totalAttempts: 25, averageScore: 71, passRate: 80 },
    recentActivity: [
      { action: 'USER_LOGIN', count: 18 },
      { action: 'QUIZ_ATTEMPT_SUBMITTED', count: 4 },
    ],
    dailyLogins: [
      { date: '2026-12-20T00:00:00.000Z', count: 3 },
      { date: '2026-12-21T00:00:00.000Z', count: 7 },
    ],
    learningHours: 12.5,
    certificatesIssued: 3,
    trends: { users: 12.5, completedCourses: -10, hours: 0, completionRate: 4.2 },
    timeRange: '30d',
    days: 30,
  },
}

const usersPayload = {
  success: true,
  data: {
    growth: [],
    byRole: [
      { role: 'learner', count: 35 },
      { role: 'admin', count: 2 },
    ],
    byOrganization: [],
    mostActive: [
      { id: 1, display_name: 'Awa Diop', email: 'awa@example.test', activity_count: 12 },
    ],
  },
}

const coursesPayload = {
  success: true,
  data: {
    ranking: [
      { id: 1, title: 'Sécurité au travail', enrollment_count: 40, avg_progress: '55.2', completions: 9 },
      { id: 2, title: 'Excel avancé', enrollment_count: 0, avg_progress: null, completions: 0 },
    ],
    byCategory: [
      { category: 'compliance', count: 3 },
      { category: null, count: 1 },
    ],
    completionRates: [],
  },
}

const categoriesPayload = [
  { code: 'compliance', name: null, isDefault: true, courseCount: 3 },
]

const courseListPayload = [
  { id: 1, title: 'Sécurité au travail' },
  { id: 2, title: 'Excel avancé' },
]

vi.mock('@/services/api', () => {
  const get = vi.fn(async (url: string) => {
    if (url === '/analytics/users') return { data: usersPayload }
    if (url === '/analytics/courses') return { data: coursesPayload }
    if (url === '/courses/categories') return { data: { data: categoriesPayload } }
    throw new Error(`unexpected GET ${url}`)
  })
  return {
    api: {
      get,
      analytics: {
        getAdminDashboard: vi.fn(async () => dashboardPayload.data),
      },
      courses: {
        list: vi.fn(async () => courseListPayload),
        getCategories: vi.fn(async () => categoriesPayload),
      },
    },
  }
})

beforeAll(async () => {
  await i18n.changeLanguage('fr')
})

describe('AdminAnalyticsPage', () => {
  it('renders the dashboard from realistic API payloads without crashing', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <AdminAnalyticsPage />
        </MemoryRouter>
      </QueryClientProvider>
    )

    const user = userEvent.setup()
    expect(await screen.findByText('Awa Diop')).toBeInTheDocument()
    expect(screen.queryByText('Une erreur inattendue est survenue')).not.toBeInTheDocument()

    // Every tab must render too: an error thrown in a tab body is also caught by
    // the app-level boundary and shows "Une erreur inattendue est survenue".
    await user.click(screen.getByRole('tab', { name: 'Cours' }))
    expect(await screen.findByText('Sécurité au travail')).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Engagement' }))
    await user.click(screen.getByRole('tab', { name: 'Abandon par leçon' }))
    expect(screen.queryByText('Une erreur inattendue est survenue')).not.toBeInTheDocument()
  })
})
