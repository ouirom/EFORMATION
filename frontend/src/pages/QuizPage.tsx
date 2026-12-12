import React from 'react'
import { useTranslation } from 'react-i18next'
import { useState } from 'react'
import { Dialog, DialogContent, DialogHeader, DialogFooter, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { useParams, useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { CardFooter } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { PageLoading } from '@/components/ui/loading'
import { useToast } from '@/components/ui/use-toast'
import { AlertTriangle, ArrowLeft } from 'lucide-react'
import {
  Trophy,
  CheckCircle,
  CheckCircle2,
  XCircle,
  Star,
  Sparkles,
  RotateCcw,
  Clock,
  ArrowRight,
  Check,
  Flag,
  Bot,
  Loader2,
  HelpCircle,
  Target,
  Award,
  Play,
  CheckSquare,
  X,
  ShieldCheck,
} from 'lucide-react'
import { api } from '@/services/api'
import { CoverImage } from '@/components/CoverImage'

// Composant Confettis pour la célébration
const Confetti = ({ count = 50 }: { count?: number }) => {
  const colors = ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff', '#00ffff', '#ffa500', '#ff69b4']
  return (
    <div className="absolute inset-0 pointer-events-none overflow-hidden">
      {[...Array(count)].map((_, i) => {
        const top = 10 + Math.random() * 80
        const left = 10 + Math.random() * 80
        const delay = Math.random() * 2
        const scale = 0.5 + Math.random() * 1
        const color = colors[i % colors.length]
        return (
          <span
            key={i}
            style={{
              position: 'absolute',
              top: `${top}%`,
              left: `${left}%`,
              width: 8 * scale,
              height: 8 * scale,
              background: color,
              borderRadius: '50%',
              opacity: 0.8,
              animation: `confetti-fall 2s linear ${delay}s 1`,
            }}
          />
        )
      })}
    </div>
  )
}

// Composant étoiles qui brillent
// CelebrationStars supprimé car non utilisé

interface Question {
  id: number
  prompt: string // API returns 'prompt' not 'questionText'
  type: 'mcq' | 'true_false' | 'short_text' | 'essay' // API returns lowercase types
  choices: { id: number; label: string; position: number }[] // API returns 'choices' not 'options'
  points: number
  imageFileId?: number | null
}

interface Quiz {
  id: number
  title: string
  description?: string
  passing_score: number // API returns 'passing_score' not 'passingScore'
  time_limit_minutes?: number
  max_attempts?: number
  questions: Question[]
}

interface Answer {
  questionId: number
  answer: string | string[]
}

interface StoredProgress {
  attemptId: number
  answers: Answer[]
  currentQuestion: number
  quizStartAt: number
  deadlineAt: number | null
}

function progressKey(quizId: string | undefined) {
  return `quiz-progress-${quizId}`
}

function loadProgress(quizId: string | undefined): StoredProgress | null {
  if (!quizId) return null
  try {
    const raw = localStorage.getItem(progressKey(quizId))
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function saveProgress(quizId: string | undefined, progress: StoredProgress) {
  if (!quizId) return
  localStorage.setItem(progressKey(quizId), JSON.stringify(progress))
}

function clearProgress(quizId: string | undefined) {
  if (!quizId) return
  localStorage.removeItem(progressKey(quizId))
}

export default function QuizPage() {
  const { t } = useTranslation('courses');
  const { t: tCommon } = useTranslation('common');
  const [quizStarted, setQuizStarted] = useState(false);
  const [quizSubmitted, setQuizSubmitted] = useState(false);
  // Gestion de la boîte de confirmation agréable
  const [showLeaveDialog, setShowLeaveDialog] = useState(false);
  const [pendingTx, setPendingTx] = useState<any>(null);
  const blocker = React.useCallback((tx: any) => {
    if (quizStarted && !quizSubmitted) {
      setShowLeaveDialog(true);
      setPendingTx(tx);
    } else {
      tx.retry();
    }
  }, [quizStarted, quizSubmitted]);
  const { quizId } = useParams()
  const navigate = useNavigate()
  const { toast } = useToast()
  const queryClient = useQueryClient()

  const [currentQuestion, setCurrentQuestion] = useState(0)
  const [answers, setAnswers] = useState<Answer[]>([])
  const [timeRemaining, setTimeRemaining] = useState<number | null>(null)
  const [timerActive, setTimerActive] = useState(false)
  const [result, setResult] = useState<any>(null)
  const [attemptId, setAttemptId] = useState<number | null>(null)
  const [quizStartAt, setQuizStartAt] = useState<number | null>(null)
  const [deadlineAt, setDeadlineAt] = useState<number | null>(null)
  const [flaggedQuestions, setFlaggedQuestions] = useState<number[]>([])
  const [aiExplanations, setAiExplanations] = useState<Record<number, { text: string; loading: boolean }>>({})
  const [reviewFilter, setReviewFilter] = useState<'all' | 'errors' | 'correct'>('all')
  const [showIncompleteDialog, setShowIncompleteDialog] = useState(false)

  const handleExplainError = async (question: Question, wrongAnswer: any, correctAnswer: string) => {
    setAiExplanations(prev => ({
      ...prev,
      [question.id]: { text: '', loading: true }
    }))
    try {
      const prompt = `Dans un quiz d'évaluation "${quiz?.title}", à la question :
"${question.prompt}"
L'apprenant a répondu : "${wrongAnswer || 'Aucune réponse'}"
La bonne réponse attendue est : "${correctAnswer}".
Explique avec clarté, bienveillance et concision (3 à 4 phrases maximum) pourquoi cette réponse est la bonne et donne un conseil pratique ou mémo-technique.`

      const res = await api.ai.askTutor(prompt)
      setAiExplanations(prev => ({
        ...prev,
        [question.id]: { text: res?.answer || res?.text || 'Explication générée avec succès.', loading: false }
      }))
    } catch (err) {
      setAiExplanations(prev => ({
        ...prev,
        [question.id]: { text: 'Impossible de joindre le Tuteur IA actuellement.', loading: false }
      }))
    }
  }


  // Reset state when quizId changes, restoring any in-progress attempt saved locally
  // (survives a page reload or a session-timeout logout/login) instead of just discarding it.
  React.useEffect(() => {
    setQuizSubmitted(false);
    setResult(null);

    const saved = loadProgress(quizId);
    if (saved) {
      setAttemptId(saved.attemptId);
      setAnswers(saved.answers);
      setCurrentQuestion(saved.currentQuestion);
      setQuizStartAt(saved.quizStartAt);
      setDeadlineAt(saved.deadlineAt);
      if (saved.deadlineAt) {
        const remaining = Math.max(0, Math.floor((saved.deadlineAt - Date.now()) / 1000));
        setTimeRemaining(remaining);
        setTimerActive(true);
      } else {
        setTimeRemaining(null);
        setTimerActive(false);
      }
      setQuizStarted(true);
    } else {
      setQuizStarted(false);
      setAnswers([]);
      setCurrentQuestion(0);
      setAttemptId(null);
      setQuizStartAt(null);
      setDeadlineAt(null);
      setTimeRemaining(null);
      setTimerActive(false);
    }
  }, [quizId]);

  // Confirmation avant de quitter la page si le quiz est en cours
  React.useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (quizStarted && !quizSubmitted) {
        e.preventDefault();
        e.returnValue = '';
        return '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [quizStarted, quizSubmitted]);

  // Interception de navigation React Router

  // Utilisation de la navigation block (React Router v6.4+)
  React.useEffect(() => {
    if (quizStarted && !quizSubmitted && (window as any).__REACT_ROUTER__) {
      const unblock = (window as any).__REACT_ROUTER__.navigator.block(blocker);
      return () => unblock();
    }
  }, [quizStarted, quizSubmitted, blocker]);
  // Chargement du quiz depuis l'API réelle selon quizId. Une fois l'attempt démarré
  // (attemptId défini), on refetch avec l'attemptId pour recevoir exactement le jeu de
  // questions tiré et enregistré côté serveur pour cette tentative.
  const { data: quiz, isLoading } = useQuery<Quiz>({
    queryKey: ['quiz-take', quizId, attemptId],
    queryFn: async () => {
      const url = attemptId
        ? `/quizzes/${quizId}/take?attemptId=${attemptId}`
        : `/quizzes/${quizId}/take`;
      const response = await api.get(url);
      return response.data.data;
    },
    enabled: !!quizId
  });

  const beginMutation = useMutation({
    mutationFn: async () => {
      const response = await api.post('/attempts/begin', { quizId: parseInt(quizId || '0') });
      return response.data.data as { attemptId: number; timeLimitMinutes?: number; maxAttempts?: number };
    },
    onSuccess: (data) => {
      const startAt = Date.now();
      const deadline = data.timeLimitMinutes ? startAt + data.timeLimitMinutes * 60 * 1000 : null;

      setAttemptId(data.attemptId);
      setQuizStarted(true);
      setQuizSubmitted(false);
      setResult(null);
      setAnswers([]);
      setCurrentQuestion(0);
      setQuizStartAt(startAt);
      setDeadlineAt(deadline);
      setTimeRemaining(deadline ? data.timeLimitMinutes! * 60 : null);
      setTimerActive(!!deadline);

      saveProgress(quizId, {
        attemptId: data.attemptId,
        answers: [],
        currentQuestion: 0,
        quizStartAt: startAt,
        deadlineAt: deadline,
      });
    },
    onError: (error: any) => {
      toast({
        title: tCommon('status.error'),
        description: error.response?.data?.error?.message || t('quizPage.startFailedDescription'),
        variant: 'destructive',
      });
    },
  });

  const submitMutation = useMutation({
    mutationFn: async (submissionData: { answers: Answer[], timeSpent: number }) => {
      const response = await api.post(`/attempts`, {
        quizId: parseInt(quizId || '0'),
        attemptId,
        answers: submissionData.answers,
        timeSpent: submissionData.timeSpent,
      });
      return response.data.data;
    },
    onError: (error: any) => {
      const code = error.response?.data?.error?.code;
      toast({
        title: tCommon('status.error'),
        description:
          code === 'MAX_ATTEMPTS_REACHED' || code === 'TIME_LIMIT_EXCEEDED'
            ? error.response.data.error.message
            : t('quizPage.submitFailedDescription'),
        variant: 'destructive',
      });
      if (code === 'TIME_LIMIT_EXCEEDED' || code === 'MAX_ATTEMPTS_REACHED') {
        // The attempt this was tied to is no longer valid server-side — reset to the
        // intro screen (in place) rather than relying on browser history via navigate(-1),
        // which may not land back on this quiz at all.
        clearProgress(quizId);
        setQuizStarted(false);
        setAnswers([]);
        setCurrentQuestion(0);
        setAttemptId(null);
        setQuizStartAt(null);
        setDeadlineAt(null);
        setTimeRemaining(null);
        setTimerActive(false);
      }
    },
    onSuccess: async (data) => {
      clearProgress(quizId);
      // Award badges based on quiz performance
      try {
        const badgeResponse = await api.post('/badges/award-quiz', {
          quizId: parseInt(quizId || '0'),
          attemptId: data.id,
        })
        
        // Merge badge data into result
        const awardedBadges = badgeResponse.data.data?.awardedBadges || []
        setResult({ ...data, awardedBadges })
      } catch {
        setResult(data)
      }
      
      setQuizSubmitted(true)
      // Invalidate all relevant caches to update dashboard
      queryClient.invalidateQueries({ queryKey: ['quiz-attempts'] })
      queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] })
      queryClient.invalidateQueries({ queryKey: ['my-courses'] })
      queryClient.invalidateQueries({ queryKey: ['my-badges'] })
      
      toast({
        title: data.passed ? t('quizPage.congratsToastTitle') : t('quizPage.completedToastTitle'),
        description: data.passed
          ? t('quizPage.passedToastDescription', { score: data.score })
          : t('quizPage.failedToastDescription', { score: data.score, passingScore: quiz?.passing_score }),
      })
    },
  })

  const handleStartQuiz = () => {
    beginMutation.mutate()
  }

  const handleAnswer = (questionId: number, answer: string | string[]) => {
    setAnswers((prev) => {
      const existing = prev.findIndex((a) => a.questionId === questionId)
      return existing >= 0
        ? prev.map((a, i) => (i === existing ? { questionId, answer } : a))
        : [...prev, { questionId, answer }]
    })
  }

  // Persist progress (answers, position, deadline) on every change — so a reload,
  // a session timeout, or the browser closing doesn't lose an in-progress attempt.
  React.useEffect(() => {
    if (!attemptId || !quizStartAt || quizSubmitted) return
    saveProgress(quizId, { attemptId, answers, currentQuestion, quizStartAt, deadlineAt })
  }, [quizId, attemptId, quizStartAt, deadlineAt, answers, currentQuestion, quizSubmitted])

  const handleSubmit = () => {
    const timeSpent = quizStartAt ? Math.round((Date.now() - quizStartAt) / 1000) : 0
    submitMutation.mutate({ answers, timeSpent })
  }

  const handlePreSubmit = () => {
    const unanswered = (quiz?.questions?.length || 0) - answers.length
    if (unanswered > 0) {
      setShowIncompleteDialog(true)
    } else {
      handleSubmit()
    }
  }

  // Raccourcis clavier (1..9 ou A..D pour répondre, flèches gauche/droite pour naviguer)
  React.useEffect(() => {
    if (!quizStarted || quizSubmitted || !quiz?.questions) return

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      if (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT') return

      const currentQ = quiz.questions[currentQuestion]
      if (!currentQ) return

      // Touches 1..9 ou A..F pour choix multiple
      if (currentQ.choices && currentQ.choices.length > 0) {
        const key = e.key.toLowerCase()
        let choiceIndex = -1
        if (key >= '1' && key <= '9') {
          choiceIndex = parseInt(key, 10) - 1
        } else if (key >= 'a' && key <= 'f') {
          choiceIndex = key.charCodeAt(0) - 97
        }
        if (choiceIndex >= 0 && choiceIndex < currentQ.choices.length) {
          handleAnswer(currentQ.id, String(currentQ.choices[choiceIndex].id))
          return
        }
      }

      // Navigation avec flèches
      if (e.key === 'ArrowRight' && currentQuestion < quiz.questions.length - 1) {
        setCurrentQuestion(prev => Math.min(quiz.questions.length - 1, prev + 1))
      } else if (e.key === 'ArrowLeft' && currentQuestion > 0) {
        setCurrentQuestion(prev => Math.max(0, prev - 1))
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [quizStarted, quizSubmitted, currentQuestion, quiz?.questions])

  const handleRetry = () => {
    clearProgress(quizId)
    setQuizStarted(false)
    setQuizSubmitted(false)
    setResult(null)
    setAnswers([])
    setCurrentQuestion(0)
    setTimeRemaining(null)
    setTimerActive(false)
    setAttemptId(null)
    setQuizStartAt(null)
    setDeadlineAt(null)
  }
  // Timer effect : auto-soumission si durée existe
  React.useEffect(() => {
    if (!timerActive || timeRemaining === null || quizSubmitted) return;
    if (timeRemaining <= 0) {
      setTimerActive(false);
      handleSubmit();
      return;
    }
    const interval = setInterval(() => {
      setTimeRemaining((prev) => (prev !== null ? prev - 1 : null));
    }, 1000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handleSubmit is recreated each render; including it would reset the interval every tick
  }, [timerActive, timeRemaining, quizSubmitted]);

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60)
    const secs = seconds % 60
    return `${mins}:${secs.toString().padStart(2, '0')}`
  }

  if (isLoading || !quiz || !quiz.questions) {
    return (
      <div className="fixed inset-0 z-50 bg-background/95 backdrop-blur-xl flex items-center justify-center">
        <PageLoading />
      </div>
    )
  }

  const currentQ = quiz.questions[currentQuestion]
  const currentAnswer = answers.find((a) => a.questionId === currentQ?.id)?.answer
  const progress = ((currentQuestion + 1) / quiz.questions.length) * 100

  // Quiz not started - show intro in isolated Focus Message Box
  if (!quizStarted) {
    return (
      <div className="fixed inset-0 z-50 bg-background/95 backdrop-blur-xl flex flex-col overflow-y-auto selection:bg-primary/20">
        {/* Minimalist Top Bar (Typeform / Focus style) */}
        <header className="sticky top-0 z-20 w-full border-b border-border/60 bg-background/80 backdrop-blur-md px-4 sm:px-8 py-3.5 flex items-center justify-between">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => navigate(-1)}
            className="text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors"
          >
            <ArrowLeft className="h-4 w-4 mr-2" />
            <span className="text-xs sm:text-sm font-medium">{t('quizPage.back')}</span>
          </Button>

          <div className="flex items-center gap-2">
            <span className="font-semibold text-sm sm:text-base text-foreground truncate max-w-xs sm:max-w-md">
              {quiz.title}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <Badge variant="outline" className="hidden sm:inline-flex items-center gap-1.5 text-xs border-primary/30 text-primary bg-primary/5 px-2.5 py-1">
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>Mode Focus</span>
            </Badge>
          </div>
        </header>

        {/* Central Arena containing the isolated Message Box */}
        <main className="flex-1 flex flex-col items-center justify-center p-4 sm:p-6 md:p-8 w-full max-w-3xl mx-auto">
          <Card className="w-full border border-border/80 shadow-2xl rounded-2xl bg-card/95 backdrop-blur-md overflow-hidden relative animate-fade-in-up">
            <div className="h-2 bg-gradient-to-r from-primary via-indigo-500 to-primary animate-gradient-flow" />
            <CardHeader className="text-center pt-8 pb-4">
              <div className="h-16 w-16 mx-auto rounded-2xl bg-gradient-to-tr from-primary to-indigo-600 text-white flex items-center justify-center shadow-lg shadow-primary/20 mb-3 animate-float">
                <HelpCircle className="h-8 w-8" />
              </div>
              <CardTitle className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">{quiz.title}</CardTitle>
              {quiz.description && (
                <CardDescription className="text-sm mt-1 max-w-lg mx-auto">{quiz.description}</CardDescription>
              )}
            </CardHeader>
            <CardContent className="space-y-6 px-6 sm:px-8">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3.5 bg-blue-500/10 border border-blue-500/20 rounded-xl text-center hover-card-lift">
                  <div className="flex items-center justify-center mb-1 text-blue-600 dark:text-blue-400">
                    <HelpCircle className="h-4 w-4 mr-1" />
                    <span className="text-xl font-bold">{quiz.questions.length}</span>
                  </div>
                  <p className="text-[11px] font-medium text-muted-foreground">{t('quizPage.stats.questions')}</p>
                </div>

                <div className="p-3.5 bg-amber-500/10 border border-amber-500/20 rounded-xl text-center hover-card-lift">
                  <div className="flex items-center justify-center mb-1 text-amber-600 dark:text-amber-400">
                    <Clock className="h-4 w-4 mr-1" />
                    <span className="text-xl font-bold">
                      {quiz.time_limit_minutes ? `${quiz.time_limit_minutes}m` : 'Illimité'}
                    </span>
                  </div>
                  <p className="text-[11px] font-medium text-muted-foreground">{t('quizPage.stats.duration')}</p>
                </div>

                <div className="p-3.5 bg-emerald-500/10 border border-emerald-500/20 rounded-xl text-center hover-card-lift">
                  <div className="flex items-center justify-center mb-1 text-emerald-600 dark:text-emerald-400">
                    <Target className="h-4 w-4 mr-1" />
                    <span className="text-xl font-bold">{quiz.passing_score}%</span>
                  </div>
                  <p className="text-[11px] font-medium text-muted-foreground">{t('quizPage.stats.minScore')}</p>
                </div>

                <div className="p-3.5 bg-purple-500/10 border border-purple-500/20 rounded-xl text-center hover-card-lift">
                  <div className="flex items-center justify-center mb-1 text-purple-600 dark:text-purple-400">
                    <Award className="h-4 w-4 mr-1" />
                    <span className="text-xl font-bold">
                      {quiz.questions.reduce((sum, q) => sum + q.points, 0)}
                    </span>
                  </div>
                  <p className="text-[11px] font-medium text-muted-foreground">{t('quizPage.stats.totalPoints')}</p>
                </div>
              </div>

              <div className="bg-muted/50 border border-border/80 p-4 sm:p-5 rounded-xl space-y-3">
                <p className="font-semibold text-xs uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4 text-primary" />
                  {t('quizPage.instructions.title')}
                </p>
                <div className="grid sm:grid-cols-2 gap-2.5 text-xs text-muted-foreground">
                  <div className="flex items-start gap-2">
                    <span className="h-1.5 w-1.5 rounded-full bg-primary mt-1.5 shrink-0" />
                    <span>{t('quizPage.instructions.oneSession')}</span>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="h-1.5 w-1.5 rounded-full bg-primary mt-1.5 shrink-0" />
                    <span>{t('quizPage.instructions.canNavigate')}</span>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="h-1.5 w-1.5 rounded-full bg-primary mt-1.5 shrink-0" />
                    <span>{t('quizPage.instructions.autoSaved')}</span>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="h-1.5 w-1.5 rounded-full bg-primary mt-1.5 shrink-0" />
                    <span>{quiz.time_limit_minutes ? t('quizPage.instructions.timeLimit', { minutes: quiz.time_limit_minutes }) : t('quizPage.instructions.timerStarts')}</span>
                  </div>
                </div>
              </div>
            </CardContent>
            <CardFooter className="pt-2 pb-6 px-6 sm:px-8">
              <Button
                className="w-full h-12 text-base font-semibold group bg-primary hover:bg-primary/90 shadow-md hover:shadow-primary/25 transition-all duration-300"
                size="lg"
                onClick={handleStartQuiz}
                disabled={beginMutation.isPending}
              >
                {beginMutation.isPending ? (
                  <Loader2 className="h-5 w-5 animate-spin mr-2" />
                ) : (
                  <Play className="h-5 w-5 mr-2 group-hover:translate-x-1 transition-transform" />
                )}
                {t('quizPage.startQuiz')}
              </Button>
            </CardFooter>
          </Card>
        </main>

        {/* Boîte de dialogue de confirmation */}
        <Dialog open={showLeaveDialog} onOpenChange={setShowLeaveDialog}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('quizPage.leaveDialog.title')}</DialogTitle>
              <DialogDescription>
                {t('quizPage.leaveDialog.description')} <br />
                <span className="font-semibold">{t('quizPage.leaveDialog.warning')}</span>
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => {
                setShowLeaveDialog(false);
                setPendingTx(null);
              }}>
                {t('quizPage.leaveDialog.stay')}
              </Button>
              <Button variant="destructive" onClick={() => {
                setShowLeaveDialog(false);
                if (pendingTx) {
                  pendingTx.retry();
                  setPendingTx(null);
                } else {
                  navigate(-1);
                }
              }}>
                {t('quizPage.leaveDialog.leave')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    )
  }

  // Quiz submitted - show results
  if (quizSubmitted && result) {
    const wrongQuestions = quiz.questions.filter((q) => {
      const feedback = result.feedback?.find((f: any) => f.questionId === q.id)
      return feedback && !feedback.correct
    })
    const correctQuestions = quiz.questions.filter((q) => {
      const feedback = result.feedback?.find((f: any) => f.questionId === q.id)
      return feedback && feedback.correct
    })

    const displayedQuestions = reviewFilter === 'errors'
      ? wrongQuestions
      : reviewFilter === 'correct'
      ? correctQuestions
      : quiz.questions

    return (
      <div className="fixed inset-0 z-50 bg-background/95 backdrop-blur-xl flex flex-col overflow-y-auto selection:bg-primary/20">
        {/* Minimalist Top Bar */}
        <header className="sticky top-0 z-20 w-full border-b border-border/60 bg-background/80 backdrop-blur-md px-4 sm:px-8 py-3.5 flex items-center justify-between">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => navigate(-1)}
            className="text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors"
          >
            <ArrowLeft className="h-4 w-4 mr-2" />
            <span className="text-xs sm:text-sm font-medium">{t('quizPage.results.backToCourse')}</span>
          </Button>

          <div className="flex items-center gap-2">
            <span className="font-semibold text-sm sm:text-base text-foreground truncate max-w-xs sm:max-w-md">
              {quiz.title}
            </span>
            <Badge className={result.passed ? "bg-emerald-600 text-white text-[11px]" : "bg-red-600 text-white text-[11px]"}>
              {result.passed ? "Validé" : "Non validé"}
            </Badge>
          </div>

          <div className="flex items-center gap-2">
            <Badge variant="secondary" className="font-bold text-xs px-2.5 py-1">
              Score : {result.score}%
            </Badge>
          </div>
        </header>

        {/* Central Arena containing the Results Message Box */}
        <main className="flex-1 flex flex-col items-center justify-center p-4 sm:p-6 md:p-8 w-full max-w-3xl mx-auto my-auto relative animate-fade-in-up">
          {/* Confettis pour la réussite */}
          {result.passed && <Confetti count={70} />}
          
          <Card className={`w-full relative overflow-hidden shadow-2xl rounded-2xl border-2 ${
            result.passed 
              ? 'border-emerald-400 bg-gradient-to-b from-emerald-50/30 via-card to-card dark:from-emerald-950/20' 
              : 'border-red-300 bg-gradient-to-b from-red-50/30 via-card to-card dark:from-red-950/20'
          }`}>
            <div className={`h-2 ${result.passed ? 'bg-gradient-to-r from-emerald-500 via-green-400 to-teal-500' : 'bg-gradient-to-r from-red-500 via-rose-400 to-amber-500'} animate-gradient-flow`} />
            <CardHeader className="text-center relative z-10 pt-8">
              <div className={`h-24 w-24 mx-auto rounded-3xl flex items-center justify-center mb-4 animate-bounce-in shadow-xl ${
                result.passed 
                  ? 'bg-gradient-to-br from-yellow-300 via-amber-400 to-yellow-500 text-white animate-glow' 
                  : 'bg-red-100 text-red-600 dark:bg-red-950/60 dark:text-red-400'
              }`}>
                {result.passed ? (
                  <Trophy className="h-12 w-12 animate-float text-amber-950" />
                ) : (
                  <XCircle className="h-12 w-12" />
                )}
              </div>
              <CardTitle className={`text-3xl font-extrabold tracking-tight animate-bounce-in ${result.passed ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`} style={{ animationDelay: '0.1s' }}>
                {result.passed ? t('quizPage.results.passedTitle') : t('quizPage.results.failedTitle')}
              </CardTitle>
              <CardDescription className="text-base mt-1 max-w-md mx-auto animate-bounce-in" style={{ animationDelay: '0.2s' }}>
                {result.passed
                  ? t('quizPage.results.passedSubtitle')
                  : t('quizPage.results.failedSubtitle', { score: quiz.passing_score })}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6 relative z-10">
              {/* Score Showcase */}
              <div className="text-center">
                <div className={`inline-block p-6 rounded-3xl border shadow-sm ${
                  result.passed 
                    ? 'bg-gradient-to-br from-emerald-50 to-green-100/60 dark:from-emerald-950/40 dark:to-green-900/40 border-emerald-300 dark:border-emerald-800' 
                    : 'bg-muted/40 border-border/80'
                }`}>
                  <p className={`text-6xl font-black mb-1 tracking-tight animate-score-count ${result.passed ? 'text-emerald-600 dark:text-emerald-400' : 'text-foreground'}`}>
                    {result.score}%
                  </p>
                  <div className="flex items-center justify-center gap-3 text-xs font-medium text-muted-foreground mt-2">
                    <span className="flex items-center gap-1">
                      <CheckCircle className={`h-4 w-4 ${result.passed ? 'text-emerald-500' : 'text-muted-foreground'}`} />
                      {result.correctAnswers} / {result.totalQuestions} correctes
                    </span>
                    <span>•</span>
                    <span>Min. requis : {quiz.passing_score}%</span>
                  </div>
                </div>
                
                {result.passed && (
                  <div className="mt-4 flex justify-center gap-1.5 animate-bounce-in" style={{ animationDelay: '0.4s' }}>
                    {[...Array(5)].map((_, i) => (
                      <Star 
                        key={i} 
                        className={`h-7 w-7 transition-all ${i < Math.ceil(result.score / 20) ? 'text-yellow-400 fill-yellow-400 filter drop-shadow(0 2px 4px rgba(250, 204, 21, 0.4))' : 'text-muted-foreground/30'}`}
                        style={{ animationDelay: `${0.5 + i * 0.1}s` }}
                      />
                    ))}
                  </div>
                )}
                
                {/* Badges et Trophées obtenus */}
                {result.awardedBadges && result.awardedBadges.length > 0 && (
                  <div className="mt-6 p-4 rounded-2xl bg-amber-500/10 border border-amber-500/20 animate-bounce-in" style={{ animationDelay: '0.6s' }}>
                    <h4 className="font-semibold text-sm text-center mb-3 flex items-center justify-center gap-1.5 text-amber-700 dark:text-amber-400">
                      <Trophy className="h-4 w-4" />
                      {t('quizPage.results.rewardsTitle')}
                    </h4>
                    <div className="flex flex-wrap justify-center gap-3">
                      {result.awardedBadges.map((badge: any, index: number) => (
                        <div
                          key={badge.code}
                          className={`p-3.5 rounded-xl text-center shadow-xs animate-bounce-in ${
                            badge.type === 'trophy'
                              ? 'bg-gradient-to-br from-yellow-100 to-amber-200 dark:from-yellow-900/40 dark:to-amber-900/40 border-2 border-yellow-400 animate-glow'
                              : 'bg-primary/10 border border-primary/30'
                          }`}
                          style={{ animationDelay: `${0.7 + index * 0.15}s` }}
                        >
                          <div className={`text-3xl mb-1 ${badge.type === 'trophy' ? 'animate-float' : ''}`}>
                            {badge.type === 'trophy' ? '🏆' : badge.code === 'PERFECT_SCORE' ? '⭐' : '🎖️'}
                          </div>
                          <p className={`font-bold text-xs ${badge.type === 'trophy' ? 'text-yellow-800 dark:text-yellow-300' : 'text-primary'}`}>
                            {badge.name}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Answer details with Filter Tabs */}
              <div className="space-y-4 pt-4 border-t border-border/60">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <h4 className="font-bold text-sm text-foreground flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 text-primary" />
                    {t('quizPage.results.answerDetailsTitle')}
                  </h4>
                  <div className="flex items-center gap-1 p-1 bg-muted/60 rounded-xl">
                    <Button
                      type="button"
                      variant={reviewFilter === 'all' ? 'default' : 'ghost'}
                      size="sm"
                      className="h-7 text-xs rounded-lg"
                      onClick={() => setReviewFilter('all')}
                    >
                      Toutes ({quiz.questions.length})
                    </Button>
                    <Button
                      type="button"
                      variant={reviewFilter === 'errors' ? 'default' : 'ghost'}
                      size="sm"
                      className={`h-7 text-xs rounded-lg ${reviewFilter === 'errors' ? 'bg-red-600 text-white hover:bg-red-700' : 'text-red-600 dark:text-red-400'}`}
                      onClick={() => setReviewFilter('errors')}
                    >
                      Erreurs ({wrongQuestions.length})
                    </Button>
                    <Button
                      type="button"
                      variant={reviewFilter === 'correct' ? 'default' : 'ghost'}
                      size="sm"
                      className={`h-7 text-xs rounded-lg ${reviewFilter === 'correct' ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'text-emerald-600 dark:text-emerald-400'}`}
                      onClick={() => setReviewFilter('correct')}
                    >
                      Correctes ({correctQuestions.length})
                    </Button>
                  </div>
                </div>

                {displayedQuestions.length === 0 ? (
                  <div className="p-8 text-center bg-muted/30 rounded-2xl border border-dashed border-border/80">
                    <Sparkles className="h-8 w-8 text-amber-500 mx-auto mb-2" />
                    <p className="font-medium text-sm text-foreground">
                      {reviewFilter === 'errors' ? 'Félicitations, aucune erreur ! Vous avez un score parfait.' : 'Aucune question trouvée.'}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {displayedQuestions.map((q) => {
                      const originalIndex = quiz.questions.findIndex(item => item.id === q.id)
                      const feedback = result.feedback?.find((f: any) => f.questionId === q.id)
                      const isCorrect = feedback?.correct
                      return (
                        <div
                          key={q.id}
                          className={`p-4 rounded-xl border transition-all duration-300 hover:shadow-sm ${
                            isCorrect
                              ? 'border-emerald-200 bg-emerald-50/50 dark:border-emerald-900/60 dark:bg-emerald-950/20'
                              : 'border-red-200 bg-red-50/50 dark:border-red-900/60 dark:bg-red-950/20'
                          }`}
                        >
                          <div className="flex items-start gap-3">
                            <div className={`p-1.5 rounded-lg shrink-0 mt-0.5 ${isCorrect ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-red-500/10 text-red-600 dark:text-red-400'}`}>
                              {isCorrect ? <CheckCircle className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center justify-between gap-2">
                                <p className="font-semibold text-xs text-muted-foreground uppercase tracking-wider">
                                  {t('quizPage.results.questionLabel', { number: originalIndex + 1 })}
                                </p>
                                <Badge variant={isCorrect ? "default" : "destructive"} className={`text-[10px] h-5 ${isCorrect ? 'bg-emerald-600 text-white' : ''}`}>
                                  {isCorrect ? 'Exact' : 'Incorrect'}
                                </Badge>
                              </div>
                              <CoverImage
                                fileId={q.imageFileId}
                                alt=""
                                className="mt-2 w-full max-h-72 rounded-lg bg-muted [&>img]:max-h-72 [&>img]:object-contain"
                                fallback={null}
                              />
                              <p className="text-sm font-medium text-foreground mt-1">{q.prompt}</p>

                              <div className="mt-2.5 pt-2 border-t border-border/40 grid sm:grid-cols-2 gap-2 text-xs">
                                <p className="text-muted-foreground">
                                  <span className="font-semibold block text-[11px] uppercase">Votre réponse :</span>
                                  <span className={isCorrect ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-red-700 dark:text-red-400 font-medium'}>
                                    {feedback?.userAnswer || 'Non répondu'}
                                  </span>
                                </p>
                                {!isCorrect && feedback?.correctAnswer && (
                                  <p className="text-muted-foreground">
                                    <span className="font-semibold block text-[11px] uppercase text-emerald-700 dark:text-emerald-400">Bonne réponse attendue :</span>
                                    <span className="font-medium text-emerald-700 dark:text-emerald-400">
                                      {feedback.correctAnswer}
                                    </span>
                                  </p>
                                )}
                              </div>

                              {!isCorrect && (
                                <div className="mt-3 pt-2 border-t border-red-200/60 dark:border-red-900/40">
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="text-xs h-7 text-primary border-primary/30 hover:bg-primary/5 flex items-center gap-1.5"
                                    onClick={() => handleExplainError(q, feedback?.userAnswer, feedback?.correctAnswer)}
                                    disabled={aiExplanations[q.id]?.loading}
                                  >
                                    {aiExplanations[q.id]?.loading ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                      <Bot className="h-3.5 w-3.5 text-primary" />
                                    )}
                                    <span>{aiExplanations[q.id]?.text ? 'Réexpliquer avec l\'IA' : '🤖 Comprendre mon erreur avec l\'IA'}</span>
                                  </Button>
                                  {aiExplanations[q.id]?.text && (
                                    <div className="mt-2.5 p-3 rounded-xl bg-primary/5 border border-primary/20 text-xs text-foreground leading-relaxed animate-in fade-in duration-200">
                                      <p className="font-semibold text-primary mb-1 flex items-center gap-1.5">
                                        <Bot className="h-4 w-4" /> Explication du Tuteur IA :
                                      </p>
                                      <p className="text-muted-foreground">{aiExplanations[q.id].text}</p>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            </CardContent>
            <CardFooter className="flex flex-col sm:flex-row gap-3 pt-4 border-t border-border/40 relative z-10 px-6 pb-6">
              <Button variant="outline" onClick={() => navigate(-1)} className="w-full sm:w-auto flex-1">
                <ArrowLeft className="h-4 w-4 mr-2" />
                {t('quizPage.results.backToCourse')}
              </Button>
              {!result.passed && (
                <Button onClick={handleRetry} className="w-full sm:w-auto flex-1 bg-primary text-primary-foreground">
                  <RotateCcw className="h-4 w-4 mr-2" />
                  {t('quizPage.results.retry')}
                </Button>
              )}
              {result.passed && (
                <Button onClick={() => navigate('/dashboard')} className="w-full sm:w-auto flex-1 bg-gradient-to-r from-emerald-600 to-green-600 hover:from-emerald-700 hover:to-green-700 text-white font-medium shadow-md">
                  <Trophy className="h-4 w-4 mr-2" />
                  {t('quizPage.results.continue')}
                </Button>
              )}
            </CardFooter>
          </Card>
        </main>
      </div>
    )
  }

  // Quiz in progress (Isolated Focus Message Box Mode - Typeform / Duolingo style)
  return (
    <div className="fixed inset-0 z-50 bg-background/95 backdrop-blur-xl flex flex-col overflow-y-auto selection:bg-primary/20">
      {/* Minimalist Top Bar */}
      <header className="sticky top-0 z-20 w-full border-b border-border/60 bg-background/80 backdrop-blur-md px-4 sm:px-8 py-3 flex items-center justify-between gap-3 shrink-0">
        {/* Exit Button */}
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setShowLeaveDialog(true)}
          className="text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
        >
          <X className="h-4 w-4 mr-1.5" />
          <span className="text-xs sm:text-sm font-medium">Quitter</span>
        </Button>

        {/* Center: Title & Question counter */}
        <div className="flex items-center gap-2 text-center min-w-0">
          <span className="font-semibold text-xs sm:text-sm text-foreground truncate max-w-[140px] sm:max-w-xs">
            {quiz.title}
          </span>
          <Badge variant="secondary" className="text-[11px] font-semibold shrink-0">
            {currentQuestion + 1} / {quiz.questions.length}
          </Badge>
        </div>

        {/* Right: Flagged count & Smart Timer */}
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          {flaggedQuestions.length > 0 && (
            <Badge variant="outline" className="hidden sm:flex items-center gap-1 text-amber-600 border-amber-400 bg-amber-50 dark:bg-amber-950/40 text-[11px]">
              <Flag className="h-3 w-3 fill-amber-500" />
              <span>{flaggedQuestions.length}</span>
            </Badge>
          )}

          {timeRemaining !== null && (
            <div className={`flex items-center gap-1.5 px-3 py-1 rounded-xl font-mono text-xs sm:text-sm font-bold transition-all ${
              timeRemaining < 60
                ? 'bg-red-500 text-white animate-pulse shadow-sm'
                : timeRemaining < 300
                ? 'bg-amber-100 text-amber-900 border border-amber-300 dark:bg-amber-950/60 dark:text-amber-200'
                : 'bg-muted text-foreground'
            }`}>
              <Clock className="h-3.5 w-3.5" />
              <span>{formatTime(timeRemaining)}</span>
              {timeRemaining < 60 && <span className="text-[10px] hidden sm:inline">(&lt; 1m)</span>}
            </div>
          )}
        </div>
      </header>

      {/* Top continuous progress bar (Duolingo / Typeform style) */}
      <div className="w-full bg-muted/60 h-1.5 overflow-hidden shrink-0">
        <div
          className="h-full bg-gradient-to-r from-primary via-indigo-500 to-primary transition-all duration-300 ease-out"
          style={{ width: `${progress}%` }}
        />
      </div>

      {/* Central Arena containing the Message Box */}
      <main className="flex-1 flex flex-col items-center justify-center p-4 sm:p-6 md:p-8 w-full max-w-3xl mx-auto space-y-4 my-auto">
        {/* Central Question Message Box Card */}
        <Card className="w-full border border-border/80 shadow-2xl rounded-2xl bg-card/95 backdrop-blur-md overflow-hidden relative animate-fade-in-up">
          <div className="h-1 bg-gradient-to-r from-primary via-indigo-500 to-primary animate-gradient-flow" />
          <CardHeader className="pb-3 pt-6 px-6">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <Badge variant="outline" className="font-semibold text-xs">
                  {t('quizPage.pointsLabel', { count: currentQ.points })}
                </Badge>
                <Badge variant="secondary" className="text-xs">
                  {currentQ.type === 'mcq' ? t('quizPage.questionTypes.mcq') :
                   currentQ.type === 'true_false' ? t('quizPage.questionTypes.trueFalse') :
                   currentQ.type === 'short_text' ? t('quizPage.questionTypes.shortText') :
                   t('quizPage.questionTypes.essay')}
                </Badge>
                {currentAnswer && (
                  <Badge className="bg-emerald-500 text-white text-[10px] flex items-center gap-1">
                    <Check className="h-3 w-3" /> Répondue
                  </Badge>
                )}
              </div>
              {/* Flag button to review later */}
              <Button
                type="button"
                variant={flaggedQuestions.includes(currentQ.id) ? "default" : "outline"}
                size="sm"
                onClick={() => {
                  setFlaggedQuestions(prev =>
                    prev.includes(currentQ.id) ? prev.filter(id => id !== currentQ.id) : [...prev, currentQ.id]
                  )
                }}
                className={`h-7 text-xs flex items-center gap-1.5 transition-all ${
                  flaggedQuestions.includes(currentQ.id)
                    ? 'bg-amber-500 hover:bg-amber-600 text-white shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Flag className={`h-3 w-3 ${flaggedQuestions.includes(currentQ.id) ? 'fill-white' : ''}`} />
                <span>{flaggedQuestions.includes(currentQ.id) ? 'Marquée pour révision' : 'Marquer'}</span>
              </Button>
            </div>
            <CoverImage
              fileId={currentQ.imageFileId}
              alt=""
              className="mt-4 w-full max-h-72 rounded-lg bg-muted [&>img]:max-h-72 [&>img]:object-contain"
              fallback={null}
            />
            <CardTitle className="text-lg sm:text-2xl font-bold mt-4 leading-snug text-foreground">
              {currentQ.prompt}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 pt-2 px-6">
            {/* MCQ / True-False choices */}
            {currentQ.choices && currentQ.choices.length > 0 && (
              <div className="space-y-2.5">
                {currentQ.choices.map((choice, choiceIdx) => {
                  const isSelected = currentAnswer === String(choice.id)
                  const letter = ['A', 'B', 'C', 'D', 'E', 'F'][choiceIdx] || choiceIdx + 1
                  return (
                    <button
                      key={choice.id}
                      type="button"
                      onClick={() => handleAnswer(currentQ.id, String(choice.id))}
                      className={`w-full p-4 text-left rounded-xl border-2 transition-all duration-200 cursor-pointer group flex items-center justify-between gap-3 ${
                        isSelected
                          ? 'border-primary bg-primary/10 shadow-sm scale-[1.01]'
                          : 'border-border/80 hover:border-primary/50 bg-card hover:bg-muted/30 hover:translate-x-1'
                      }`}
                    >
                      <div className="flex items-center gap-3.5 flex-1 min-w-0">
                        <div className={`h-8 w-8 rounded-xl font-bold text-xs flex items-center justify-center shrink-0 border transition-all ${
                          isSelected
                            ? 'bg-primary text-primary-foreground border-primary shadow-xs'
                            : 'bg-muted/60 text-muted-foreground border-border group-hover:border-primary/40 group-hover:bg-primary/5 group-hover:text-primary'
                        }`}>
                          {letter}
                        </div>
                        <span className={`text-sm font-medium leading-snug ${isSelected ? 'text-primary font-semibold' : 'text-foreground'}`}>
                          {choice.label}
                        </span>
                      </div>
                      <div className={`h-5 w-5 rounded-full border-2 flex items-center justify-center shrink-0 transition-all ${
                        isSelected
                          ? 'border-primary bg-primary text-white scale-110'
                          : 'border-muted-foreground/30 group-hover:border-primary/40'
                      }`}>
                        {isSelected && <Check className="h-3 w-3 stroke-[3]" />}
                      </div>
                    </button>
                  )
                })}
              </div>
            )}

            {/* Text/Essay input if applicable */}
            {(currentQ.type === 'short_text' || currentQ.type === 'essay') && (
              <textarea
                className="w-full border rounded-xl p-3.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/50 bg-background transition-all"
                rows={currentQ.type === 'essay' ? 6 : 3}
                value={currentAnswer || ''}
                onChange={e => handleAnswer(currentQ.id, e.target.value)}
                placeholder={currentQ.type === 'essay' ? t('quizPage.essayPlaceholder') : t('quizPage.shortAnswerPlaceholder')}
              />
            )}
          </CardContent>
          <CardFooter className="flex items-center justify-between pt-4 pb-5 px-6 border-t border-border/40 bg-muted/10">
            <Button
              variant="outline"
              onClick={() => setCurrentQuestion((prev) => Math.max(0, prev - 1))}
              disabled={currentQuestion === 0}
              size="sm"
              className="hover:bg-muted/60"
            >
              <ArrowLeft className="h-4 w-4 mr-1.5" />
              {t('quizPage.previous')}
            </Button>

            <div className="flex items-center gap-2">
              {currentQuestion < quiz.questions.length - 1 ? (
                <Button
                  onClick={() => setCurrentQuestion((prev) => Math.min(quiz.questions.length - 1, prev + 1))}
                  size="sm"
                  className="group"
                >
                  {t('quizPage.next')}
                  <ArrowRight className="h-4 w-4 ml-1.5 group-hover:translate-x-0.5 transition-transform" />
                </Button>
              ) : null}

              <Button
                onClick={handlePreSubmit}
                disabled={submitMutation.isPending}
                size="sm"
                className={`font-semibold transition-all ${
                  currentQuestion === quiz.questions.length - 1
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-md'
                    : 'bg-primary hover:bg-primary/90 text-primary-foreground'
                }`}
              >
                {submitMutation.isPending ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                    {t('quizPage.submitting')}
                  </>
                ) : (
                  <>
                    <CheckSquare className="h-4 w-4 mr-1.5" />
                    {t('quizPage.finishQuiz')}
                  </>
                )}
              </Button>
            </div>
          </CardFooter>
        </Card>

        {/* Question quick navigation dock */}
        <Card className="w-full border-border/70 shadow-sm rounded-xl bg-card/80 backdrop-blur-sm">
          <CardContent className="p-4">
            <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                <span>{t('quizPage.quickNav')}</span>
                <span className="text-[11px] font-normal lowercase">({answers.length}/{quiz.questions.length} complétées)</span>
              </p>
              <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
                <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-full bg-emerald-500" /> Répondue ({answers.length})</span>
                <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-full bg-amber-500" /> Révision ({flaggedQuestions.length})</span>
                <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-full bg-muted-foreground/30" /> À faire ({quiz.questions.length - answers.length})</span>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {quiz.questions.map((q, i) => {
                const hasAnswer = answers.some((a) => a.questionId === q.id)
                const isFlagged = flaggedQuestions.includes(q.id)
                const isCurrent = i === currentQuestion
                return (
                  <button
                    key={q.id}
                    onClick={() => setCurrentQuestion(i)}
                    className={`h-9 w-9 rounded-xl font-medium text-xs transition-all duration-200 relative flex items-center justify-center cursor-pointer ${
                      isCurrent
                        ? 'ring-2 ring-primary ring-offset-2 bg-primary text-primary-foreground font-bold shadow-md scale-105'
                        : isFlagged
                        ? 'bg-amber-100 text-amber-900 border border-amber-400 dark:bg-amber-950/60 dark:text-amber-200 hover:scale-105'
                        : hasAnswer
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 hover:scale-105'
                        : 'bg-muted hover:bg-muted/80 text-muted-foreground hover:scale-105'
                    }`}
                    title={`Question ${i + 1} : ${q.prompt}`}
                  >
                    <span>{i + 1}</span>
                    {isFlagged && (
                      <span className="absolute -top-1 -right-1 h-3.5 w-3.5 bg-amber-500 rounded-full flex items-center justify-center text-[8px] text-white shadow-xs">
                        🚩
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          </CardContent>
        </Card>
      </main>

      {/* Incomplete questions confirmation modal */}
      <Dialog open={showIncompleteDialog} onOpenChange={setShowIncompleteDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <div className="h-12 w-12 rounded-full bg-amber-100 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400 flex items-center justify-center mb-2 mx-auto">
              <AlertTriangle className="h-6 w-6" />
            </div>
            <DialogTitle className="text-center text-lg">Questions sans réponse</DialogTitle>
            <DialogDescription className="text-center text-sm">
              Il vous reste <span className="font-bold text-foreground">{quiz.questions.length - answers.length}</span> question(s) sans réponse sur {quiz.questions.length}.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-48 overflow-y-auto p-2 bg-muted/40 rounded-xl space-y-1.5 text-xs">
            {quiz.questions
              .filter(q => !answers.some(a => a.questionId === q.id))
              .map((q) => {
                const targetIdx = quiz.questions.indexOf(q)
                return (
                  <div
                    key={q.id}
                    onClick={() => {
                      setCurrentQuestion(targetIdx)
                      setShowIncompleteDialog(false)
                    }}
                    className="p-2.5 rounded-lg bg-card hover:bg-primary/10 hover:text-primary cursor-pointer transition-colors flex items-center justify-between border border-border/50"
                  >
                    <span className="font-medium truncate flex-1">
                      Question {targetIdx + 1} : {q.prompt}
                    </span>
                    <span className="text-primary shrink-0 ml-2 font-semibold">Répondre &rarr;</span>
                  </div>
                )
              })}
          </div>
          <DialogFooter className="flex-col sm:flex-row gap-2 pt-2">
            <Button variant="outline" onClick={() => setShowIncompleteDialog(false)} className="flex-1">
              Compléter mes réponses
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setShowIncompleteDialog(false)
                handleSubmit()
              }}
              disabled={submitMutation.isPending}
              className="flex-1"
            >
              {submitMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Soumettre quand même
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Confirmation avant de quitter la passation */}
      <Dialog open={showLeaveDialog} onOpenChange={setShowLeaveDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('quizPage.leaveDialog.title')}</DialogTitle>
            <DialogDescription>
              {t('quizPage.leaveDialog.description')} <br />
              <span className="font-semibold text-destructive">{t('quizPage.leaveDialog.warning')}</span>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => {
              setShowLeaveDialog(false);
              setPendingTx(null);
            }}>
              {t('quizPage.leaveDialog.stay')}
            </Button>
            <Button variant="destructive" onClick={() => {
              setShowLeaveDialog(false);
              if (pendingTx) {
                pendingTx.retry();
                setPendingTx(null);
              } else {
                navigate(-1);
              }
            }}>
              {t('quizPage.leaveDialog.leave')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

