import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../services/api';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { Badge } from '../components/ui/badge';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Plus, Edit2, Trash2, ArrowLeft, HelpCircle, Target, Play, Loader2 } from 'lucide-react';
import { CoverImage } from '../components/CoverImage';

interface Quiz {
  id: number;
  title: string;
  description?: string;
  passing_score: number;
  question_count: number;
  cover_file_id?: number | null;
  coverFileId?: number | null;
}

export const LessonQuizzesPage: React.FC = () => {
  const { t } = useTranslation('courses');
  const { t: tCommon } = useTranslation('common');
  const { lessonId } = useParams<{ lessonId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const lessonIdNum = parseInt(lessonId || '0', 10);
  const [quizPendingDelete, setQuizPendingDelete] = useState<Quiz | null>(null);

  // Fetch quizzes for this lesson
  const { data: quizzesData, isLoading } = useQuery({
    queryKey: ['quizzes', lessonIdNum],
    queryFn: () => api.get(`/quizzes?lessonId=${lessonIdNum}`),
  });

  // Delete quiz mutation
  const deleteQuizMutation = useMutation({
    mutationFn: (quizId: number) => api.delete(`/quizzes/${quizId}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['quizzes', lessonIdNum] });
    },
  });

  const quizzes: Quiz[] = quizzesData?.data || [];

  const handleDeleteQuiz = (quiz: Quiz) => {
    setQuizPendingDelete(quiz);
  };

  return (
    <div className="p-4 sm:p-6 max-w-4xl mx-auto space-y-6 animate-fade-in-up">
      <div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => navigate(-1)}
          className="mb-4 text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors"
        >
          <ArrowLeft className="h-4 w-4 mr-2" />
          {t('lessonQuizzes.back')}
        </Button>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center font-bold">
                <HelpCircle className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
                  {t('lessonQuizzes.title')}
                </h1>
                <p className="text-sm text-muted-foreground">
                  {t('lessonQuizzes.quizCount', { count: quizzes.length })}
                </p>
              </div>
            </div>
          </div>
          <Button
            onClick={() => navigate(`/lessons/${lessonId}/quiz/create`)}
            className="flex items-center gap-2 bg-primary hover:bg-primary/90 text-primary-foreground shadow-sm hover:shadow transition-all self-start sm:self-auto"
          >
            <Plus className="w-4 h-4" />
            {t('lessonQuizzes.createQuiz')}
          </Button>
        </div>
      </div>

      {isLoading ? (
        <div className="flex flex-col items-center justify-center py-16 text-muted-foreground gap-3">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
          <p className="text-sm font-medium">{t('lessonQuizzes.loading')}</p>
        </div>
      ) : quizzes.length === 0 ? (
        <Card className="p-10 text-center border-dashed border-2 border-border/80 bg-muted/20">
          <div className="h-16 w-16 rounded-2xl bg-primary/10 text-primary flex items-center justify-center mx-auto mb-4">
            <HelpCircle className="h-8 w-8 stroke-[1.5]" />
          </div>
          <h3 className="font-semibold text-lg text-foreground mb-1">Aucun quiz configuré</h3>
          <p className="text-sm text-muted-foreground max-w-sm mx-auto mb-6">
            {t('lessonQuizzes.empty')}
          </p>
          <Button
            onClick={() => navigate(`/lessons/${lessonId}/quiz/create`)}
            className="bg-primary hover:bg-primary/90"
          >
            <Plus className="w-4 h-4 mr-2" />
            {t('lessonQuizzes.createQuiz')}
          </Button>
        </Card>
      ) : (
        <div className="grid gap-3.5">
          {quizzes.map((quiz, idx) => (
            <Card
              key={quiz.id}
              className="p-5 border-border/70 hover:border-primary/40 transition-all duration-300 hover-card-lift bg-card group shadow-xs hover:shadow-md"
              style={{ animationDelay: `${idx * 60}ms` }}
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <CoverImage
                  fileId={quiz.coverFileId ?? quiz.cover_file_id}
                  alt={quiz.title}
                  className="h-20 w-full sm:w-32 rounded-lg shrink-0"
                  fallback={null}
                />
                <div className="flex-1 min-w-0 space-y-1.5">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <h3 className="font-semibold text-base sm:text-lg text-foreground group-hover:text-primary transition-colors leading-snug">
                      {quiz.title}
                    </h3>
                  </div>
                  {quiz.description && (
                    <p className="text-xs sm:text-sm text-muted-foreground line-clamp-2">
                      {quiz.description}
                    </p>
                  )}
                  <div className="flex gap-2 flex-wrap pt-1">
                    <Badge variant="secondary" className="text-xs gap-1 py-0.5 bg-muted/70 text-foreground">
                      <HelpCircle className="h-3 w-3 text-primary" />
                      {t('lessonQuizzes.questionCount', { count: quiz.question_count })}
                    </Badge>
                    <Badge variant="outline" className="text-xs gap-1 py-0.5 border-border text-foreground">
                      <Target className="h-3 w-3 text-emerald-600" />
                      {t('lessonQuizzes.scoreLabel', { score: quiz.passing_score })}
                    </Badge>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap shrink-0 self-end sm:self-center">
                  <Button
                    size="sm"
                    onClick={() => navigate(`/quizzes/${quiz.id}`)}
                    className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-medium shadow-xs"
                  >
                    <Play className="w-3.5 h-3.5 fill-white" />
                    <span>Passer le quiz</span>
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => navigate(`/quizzes/${quiz.id}/manage-questions`)}
                    className="flex items-center gap-1.5 hover:bg-muted/60"
                  >
                    <Edit2 className="w-3.5 h-3.5 text-muted-foreground" />
                    <span>{t('lessonQuizzes.manage')}</span>
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => handleDeleteQuiz(quiz)}
                    disabled={deleteQuizMutation.isPending}
                    className="text-muted-foreground hover:text-destructive hover:bg-destructive/10 h-8 w-8 p-0"
                    title={tCommon('actions.delete')}
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={!!quizPendingDelete}
        onOpenChange={(open) => !open && setQuizPendingDelete(null)}
        title={tCommon('actions.delete')}
        description={t('lessonQuizzes.confirmDelete', { title: quizPendingDelete?.title })}
        onConfirm={() => {
          if (quizPendingDelete) {
            deleteQuizMutation.mutate(quizPendingDelete.id);
          }
          setQuizPendingDelete(null);
        }}
      />
    </div>
  );
};

