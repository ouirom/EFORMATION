import React, { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Check, CheckCircle, Eye, EyeOff, Link2Off, Loader2, X } from 'lucide-react'
import { useToast } from '@/components/ui/use-toast'
import { api } from '@/services/api'
import { DEFAULT_PASSWORD_POLICY, PasswordPolicy, isPasswordCompliant } from '@/lib/passwordPolicy'
import { PasswordRequirements } from '@/components/PasswordRequirements'
import { ExternalAuthShell, EXTERNAL_BUTTON_CLASS, EXTERNAL_CARD_CLASS, EXTERNAL_TEXT_CLASS } from '@/components/ExternalAuthShell'

interface Invitation {
  displayName: string
  email: string
  company: string | null
  passwordPolicy: PasswordPolicy
}

/**
 * /external/activate?token=… -- the link of an invitation sent from
 * Administration > Intervenants externes: the invited person chooses a password
 * (the organization's policy) and then signs in on the external portal. The
 * link works once, for 7 days.
 */
export default function ExternalActivatePage() {
  const { t } = useTranslation('auth')
  const { t: tCommon } = useTranslation('common')
  const { toast } = useToast()
  const [searchParams] = useSearchParams()
  const token = searchParams.get('token') || ''
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [done, setDone] = useState(false)

  const { data: invitation, isLoading, isError } = useQuery<Invitation>({
    queryKey: ['external-invitation', token],
    queryFn: async () => (await api.get('/auth/external/invitation', { params: { token } })).data.data,
    enabled: !!token,
    retry: false,
    staleTime: Infinity,
  })

  const policy = invitation?.passwordPolicy ?? DEFAULT_PASSWORD_POLICY
  const matches = password === confirmPassword && confirmPassword.length > 0

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!isPasswordCompliant(password, policy)) {
      toast({ title: tCommon('status.error'), description: t('register.errors.weakPassword'), variant: 'destructive' })
      return
    }
    if (!matches) {
      toast({ title: tCommon('status.error'), description: t('register.errors.passwordMismatch'), variant: 'destructive' })
      return
    }
    setSubmitting(true)
    try {
      await api.post('/auth/external/activate', { token, password })
      setDone(true)
    } catch (error: any) {
      toast({
        title: tCommon('status.error'),
        description: error.response?.data?.error?.message || t('external.activate.invalidDescription'),
        variant: 'destructive',
      })
    } finally {
      setSubmitting(false)
    }
  }

  let content: React.ReactNode
  if (token && isLoading) {
    content = (
      <Card className={EXTERNAL_CARD_CLASS}>
        <CardContent className="flex justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </CardContent>
      </Card>
    )
  } else if (done) {
    content = (
      <Card className={EXTERNAL_CARD_CLASS}>
        <CardHeader className="space-y-1 items-center text-center">
          <CheckCircle className={`h-10 w-10 mb-2 ${EXTERNAL_TEXT_CLASS}`} />
          <CardTitle className="text-2xl text-center">{t('external.activate.doneTitle')}</CardTitle>
          <CardDescription className="text-center">{t('external.activate.doneDescription')}</CardDescription>
        </CardHeader>
        <CardFooter>
          <Link to="/external/login" className="w-full">
            <Button className={EXTERNAL_BUTTON_CLASS}>{t('external.activate.signIn')}</Button>
          </Link>
        </CardFooter>
      </Card>
    )
  } else if (!token || isError || !invitation) {
    content = (
      <Card className={EXTERNAL_CARD_CLASS}>
        <CardHeader className="space-y-1 items-center text-center">
          <Link2Off className="h-10 w-10 text-muted-foreground mb-2" />
          <CardTitle className="text-2xl text-center">{t('external.activate.invalidTitle')}</CardTitle>
          <CardDescription className="text-center">{t('external.activate.invalidDescription')}</CardDescription>
        </CardHeader>
        <CardFooter>
          <Link to="/external/login" className="w-full">
            <Button className={EXTERNAL_BUTTON_CLASS}>{t('external.register.backToLogin')}</Button>
          </Link>
        </CardFooter>
      </Card>
    )
  } else {
    content = (
      <Card className={EXTERNAL_CARD_CLASS}>
        <CardHeader className="space-y-1">
          <CardTitle className="text-2xl text-center">{t('external.activate.title')}</CardTitle>
          <CardDescription className="text-center">
            {t('external.activate.subtitle', { name: invitation.displayName })}
          </CardDescription>
        </CardHeader>
        <form onSubmit={handleSubmit}>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="activate-email">{t('register.email')}</Label>
              <Input id="activate-email" type="email" value={invitation.email} readOnly disabled autoComplete="username" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="activate-password">{t('register.password')}</Label>
              <div className="relative">
                <Input
                  id="activate-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={submitting}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="absolute right-0 top-0 h-full px-3"
                  onClick={() => setShowPassword(!showPassword)}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </Button>
              </div>
              {password && <PasswordRequirements password={password} policy={policy} />}
            </div>
            <div className="space-y-2">
              <Label htmlFor="activate-confirm">{t('register.confirmPassword')}</Label>
              <Input
                id="activate-confirm"
                type="password"
                autoComplete="new-password"
                placeholder="••••••••"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                disabled={submitting}
              />
              {confirmPassword && (
                <div className="flex items-center gap-1 text-xs mt-1">
                  {matches ? (
                    <>
                      <Check className="h-3 w-3 text-green-500" />
                      <span className="text-green-600">{t('register.passwordsMatch')}</span>
                    </>
                  ) : (
                    <>
                      <X className="h-3 w-3 text-red-500" />
                      <span className="text-red-500">{t('register.passwordsDontMatch')}</span>
                    </>
                  )}
                </div>
              )}
            </div>
          </CardContent>
          <CardFooter>
            <Button type="submit" className={EXTERNAL_BUTTON_CLASS} disabled={submitting}>
              {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {t('external.activate.submit')}
            </Button>
          </CardFooter>
        </form>
      </Card>
    )
  }

  return <ExternalAuthShell>{content}</ExternalAuthShell>
}
