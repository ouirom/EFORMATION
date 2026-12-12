import { useState, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { PageLoading } from '@/components/ui/loading'
import { useToast } from '@/components/ui/use-toast'
import {
  Award,
  Download,
  Search,
  Calendar,
  CheckCircle,
  Copy,
  ExternalLink,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { api } from '@/services/api'
import { formatDate } from '@/lib/utils'

interface Certificate {
  id: number
  courseId: number
  courseTitle: string
  serialNumber: string
  issuedAt: string
  expiresAt: string | null
  status: string
}

export default function CertificatesPage() {
  const { t } = useTranslation('certificates')
  const { t: tCommon } = useTranslation('common')
  const { toast } = useToast()
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'valid' | 'expiring'>('all')

  const { data: certificates = [], isLoading } = useQuery({
    queryKey: ['my-certificates'],
    queryFn: async () => {
      const response = await api.get('/certificates/my')
      return response.data.data || []
    },
  })

  const validCount = useMemo(() => certificates.filter((c: Certificate) => c.status === 'valid').length, [certificates])
  const expiringCount = useMemo(() => certificates.filter((c: Certificate) => 
    c.expiresAt && new Date(c.expiresAt) < new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
  ).length, [certificates])

  const filteredCertificates = useMemo(() => {
    return certificates.filter((cert: Certificate) => {
      const matchesSearch =
        cert.courseTitle?.toLowerCase().includes(search.toLowerCase()) ||
        cert.serialNumber?.toLowerCase().includes(search.toLowerCase())
      
      if (!matchesSearch) return false

      if (statusFilter === 'valid') return cert.status === 'valid'
      if (statusFilter === 'expiring') {
        return cert.expiresAt && new Date(cert.expiresAt) < new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
      }
      return true
    })
  }, [certificates, search, statusFilter])

  const handleDownload = async (certificateId: number, courseTitle: string) => {
    try {
      const response = await api.get(`/certificates/${certificateId}/download`, {
        responseType: 'blob',
      })
      const url = window.URL.createObjectURL(new Blob([response.data]))
      const link = document.createElement('a')
      link.href = url
      link.setAttribute('download', `Certificat-${courseTitle.replace(/[^a-zA-Z0-9]/g, '_')}.pdf`)
      document.body.appendChild(link)
      link.click()
      link.remove()
    } catch (error) {
      toast({
        title: tCommon('status.error'),
        description: t('downloadErrorDescription'),
        variant: 'destructive',
      })
    }
  }

  const handleCopyLink = async (cert: Certificate) => {
    const shareUrl = `${window.location.origin}/verify-certificate/${cert.serialNumber}`
    try {
      await navigator.clipboard.writeText(shareUrl)
      toast({
        title: t('linkCopiedTitle'),
        description: t('linkCopiedDescription'),
      })
    } catch (error) {
      toast({
        title: tCommon('status.error'),
        description: t('copyLinkErrorDescription'),
        variant: 'destructive',
      })
    }
  }

  if (isLoading) {
    return <PageLoading />
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-3xl font-bold tracking-tight">{t('title')}</h1>
            <Badge variant="outline" className="border-amber-500/30 text-amber-600 bg-amber-500/10 font-medium">
              <Sparkles className="h-3 w-3 mr-1" /> Diplômes officiels
            </Badge>
          </div>
          <p className="text-muted-foreground mt-1">
            {t('subtitle')}
          </p>
        </div>
      </div>

      {/* KPI Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card 
          className={`cursor-pointer transition-all hover:border-primary/50 ${statusFilter === 'all' ? 'ring-2 ring-primary bg-primary/5' : ''}`}
          onClick={() => setStatusFilter('all')}
        >
          <CardContent className="p-4 flex items-center gap-4">
            <div className="h-12 w-12 rounded-xl bg-amber-500/10 flex items-center justify-center shrink-0 border border-amber-500/20">
              <Award className="h-6 w-6 text-amber-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">{certificates.length}</p>
              <p className="text-xs text-muted-foreground uppercase font-semibold">{t('stats.earned')}</p>
            </div>
          </CardContent>
        </Card>

        <Card 
          className={`cursor-pointer transition-all hover:border-emerald-500/50 ${statusFilter === 'valid' ? 'ring-2 ring-emerald-500 bg-emerald-50/30 dark:bg-emerald-950/20' : ''}`}
          onClick={() => setStatusFilter('valid')}
        >
          <CardContent className="p-4 flex items-center gap-4">
            <div className="h-12 w-12 rounded-xl bg-emerald-500/10 flex items-center justify-center shrink-0 border border-emerald-500/20">
              <CheckCircle className="h-6 w-6 text-emerald-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">{validCount}</p>
              <p className="text-xs text-muted-foreground uppercase font-semibold">{t('stats.valid')}</p>
            </div>
          </CardContent>
        </Card>

        <Card 
          className={`cursor-pointer transition-all hover:border-yellow-500/50 ${statusFilter === 'expiring' ? 'ring-2 ring-yellow-500 bg-yellow-50/30 dark:bg-yellow-950/20' : ''}`}
          onClick={() => setStatusFilter('expiring')}
        >
          <CardContent className="p-4 flex items-center gap-4">
            <div className="h-12 w-12 rounded-xl bg-yellow-500/10 flex items-center justify-center shrink-0 border border-yellow-500/20">
              <Calendar className="h-6 w-6 text-yellow-600" />
            </div>
            <div>
              <p className="text-2xl font-bold">{expiringCount}</p>
              <p className="text-xs text-muted-foreground uppercase font-semibold">{t('stats.expiringSoon')}</p>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Filter and Search Bar */}
      <div className="flex flex-col sm:flex-row gap-3 items-center justify-between">
        <div className="relative w-full sm:max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder={t('searchPlaceholder')}
            className="pl-9 bg-card"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="flex items-center gap-1.5 self-start sm:self-auto">
          <Button
            size="sm"
            variant={statusFilter === 'all' ? 'default' : 'outline'}
            onClick={() => setStatusFilter('all')}
          >
            Tous ({certificates.length})
          </Button>
          <Button
            size="sm"
            variant={statusFilter === 'valid' ? 'default' : 'outline'}
            onClick={() => setStatusFilter('valid')}
          >
            Valides ({validCount})
          </Button>
          {expiringCount > 0 && (
            <Button
              size="sm"
              variant={statusFilter === 'expiring' ? 'default' : 'outline'}
              onClick={() => setStatusFilter('expiring')}
            >
              À renouveler ({expiringCount})
            </Button>
          )}
        </div>
      </div>

      {/* Certificates Diploma Grid */}
      {filteredCertificates.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="py-16 text-center">
            <Award className="h-14 w-14 mx-auto text-muted-foreground/40 mb-4" />
            <h3 className="text-lg font-semibold mb-2">{t('empty.title')}</h3>
            <p className="text-sm text-muted-foreground max-w-sm mx-auto">
              {search
                ? t('empty.noMatch')
                : t('empty.noneYet')}
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-6">
          {filteredCertificates.map((cert: Certificate) => (
            <div
              key={cert.id}
              className="group relative flex flex-col justify-between rounded-2xl border-2 border-amber-500/20 bg-card p-6 shadow-sm hover:shadow-md hover:border-amber-500/40 transition-all duration-300 overflow-hidden"
            >
              {/* Luxury Diploma Top Accent */}
              <div className="absolute top-0 left-0 right-0 h-2 bg-gradient-to-r from-amber-400 via-amber-500 to-amber-600" />
              
              {/* Background watermark seal */}
              <Award className="absolute -right-8 -bottom-8 h-40 w-40 text-amber-500/5 dark:text-amber-400/5 pointer-events-none" />

              <div>
                {/* Header with seal and validity */}
                <div className="flex items-start justify-between gap-2 mb-4">
                  <div className="flex items-center gap-2.5">
                    <div className="h-11 w-11 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center shrink-0">
                      <ShieldCheck className="h-6 w-6 text-amber-600" />
                    </div>
                    <div>
                      <span className="text-[10px] font-bold tracking-widest uppercase text-amber-600 dark:text-amber-400">
                        Certificat Officiel
                      </span>
                      <p className="text-xs font-mono text-muted-foreground">
                        {cert.serialNumber}
                      </p>
                    </div>
                  </div>
                  <Badge
                    variant={cert.status === 'valid' ? 'default' : 'secondary'}
                    className={cert.status === 'valid' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' : ''}
                  >
                    {cert.status === 'valid' ? t('status.valid') : t('status.expired')}
                  </Badge>
                </div>

                {/* Course Title */}
                <h3 className="text-base font-bold text-foreground leading-snug line-clamp-2 mb-3">
                  {cert.courseTitle}
                </h3>

                {/* Metadata */}
                <div className="space-y-1.5 text-xs text-muted-foreground bg-muted/30 rounded-xl p-3 mb-4">
                  <div className="flex justify-between items-center">
                    <span>{t('issuedOn')}</span>
                    <span className="font-medium text-foreground">{formatDate(cert.issuedAt)}</span>
                  </div>
                  {cert.expiresAt && (
                    <div className="flex justify-between items-center">
                      <span>{t('expiresOn')}</span>
                      <span className="font-medium text-foreground">{formatDate(cert.expiresAt)}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Action Buttons: Direct PDF Download & Copy Verification Link (NO LinkedIn) */}
              <div className="space-y-2 pt-2 border-t border-border/50">
                <Button
                  size="sm"
                  className="w-full bg-amber-600 hover:bg-amber-700 text-white font-medium"
                  onClick={() => handleDownload(cert.id, cert.courseTitle)}
                >
                  <Download className="h-4 w-4 mr-2" />
                  Télécharger le diplôme PDF
                </Button>

                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="flex-1 text-xs"
                    onClick={() => handleCopyLink(cert)}
                    title="Copier le lien d'authenticité"
                  >
                    <Copy className="h-3.5 w-3.5 mr-1.5" />
                    Copier le lien
                  </Button>
                  <a
                    href={`/verify-certificate/${cert.serialNumber}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-1"
                  >
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full text-xs"
                      title="Vérifier l'authenticité en ligne"
                    >
                      <ExternalLink className="h-3.5 w-3.5 mr-1.5" />
                      Vérifier
                    </Button>
                  </a>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

