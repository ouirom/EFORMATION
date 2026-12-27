import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus, Tag, Trash2 } from 'lucide-react'
import { api } from '@/services/api'
import { CourseCategory, useCategoryLabel, useCourseCategories } from '@/lib/categories'
import { CoverPicker } from '@/components/admin/CoverPicker'
import { PageLoading } from '@/components/ui/loading'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { useToast } from '@/components/ui/use-toast'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'

/** Content types the application supports (backend COVER_CONTENT_TYPES). No type can be added here. */
const FILE_TYPES = ['pdf', 'docx', 'image', 'video_mp4', 'youtube_link', 'text'] as const

interface FileTypeCover {
  contentType: string
  coverFileId: number | null
}

/**
 * Administration > Catégories: the course categories (list, create, rename, delete) with a default
 * image each, and the default image of each file type. Images are used when a course or lesson has
 * none of its own (see CoverChain for the order). Same roles as the category management.
 */
export default function AdminCategoriesPage() {
  const { t } = useTranslation('admin')
  const { t: tCommon } = useTranslation('common')
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const categoryLabel = useCategoryLabel()
  const { data: categories = [], isLoading: categoriesLoading } = useCourseCategories()
  const { data: fileTypeCovers = [], isLoading: fileTypesLoading } = useQuery<FileTypeCover[]>({
    queryKey: ['file-type-covers'],
    queryFn: () => api.courses.getFileTypeCovers(),
  })

  const [categoryPendingDelete, setCategoryPendingDelete] = useState<CourseCategory | null>(null)
  // null = closed; no `category` = creating, otherwise renaming that category.
  const [categoryDialog, setCategoryDialog] = useState<{ category?: CourseCategory } | null>(null)
  const [categoryName, setCategoryName] = useState('')

  const errorCode = (error: any) => error?.response?.data?.error?.code as string | undefined

  const categoryErrorMessage = (error: any, fallbackKey: string) => {
    const code = errorCode(error)
    if (code === 'CATEGORY_EXISTS') return t('assignments.toasts.categoryExistsDescription')
    if (code === 'CATEGORY_IN_USE') return t('assignments.toasts.categoryInUseDescription')
    return t(fallbackKey)
  }

  const invalidateCategories = () => queryClient.invalidateQueries({ queryKey: ['course-categories'] })

  const saveCategoryMutation = useMutation({
    mutationFn: ({ category, name }: { category?: CourseCategory; name: string }) =>
      category ? api.courses.updateCategory(category.code, name.trim() || null) : api.courses.createCategory(name),
    onSuccess: (_data, { category }) => {
      invalidateCategories()
      toast({
        title: tCommon('status.success'),
        description: t(category ? 'assignments.toasts.categoryRenamedDescription' : 'assignments.toasts.categoryCreatedDescription'),
      })
      setCategoryDialog(null)
    },
    onError: (error: any, { category }) => {
      toast({
        title: tCommon('status.error'),
        description: categoryErrorMessage(error, category ? 'assignments.toasts.categoryRenameErrorDescription' : 'assignments.toasts.categoryCreateErrorDescription'),
        variant: 'destructive',
      })
    },
  })

  const deleteCategoryMutation = useMutation({
    mutationFn: (code: string) => api.courses.deleteCategory(code),
    onSuccess: () => {
      invalidateCategories()
      toast({ title: tCommon('status.success'), description: t('assignments.toasts.categoryDeletedDescription') })
    },
    onError: (error: any) => {
      toast({
        title: tCommon('status.error'),
        description: categoryErrorMessage(error, 'assignments.toasts.categoryDeleteErrorDescription'),
        variant: 'destructive',
      })
    },
  })

  const coverErrorToast = () =>
    toast({ title: tCommon('status.error'), description: t('categoriesPage.toasts.coverError'), variant: 'destructive' })

  const setCategoryCoverMutation = useMutation({
    mutationFn: ({ code, coverFileId }: { code: string; coverFileId: number | null }) =>
      api.courses.setCategoryCover(code, coverFileId),
    onSuccess: () => {
      invalidateCategories()
      toast({ title: tCommon('status.success'), description: t('categoriesPage.toasts.coverSaved') })
    },
    onError: coverErrorToast,
  })

  const setFileTypeCoverMutation = useMutation({
    mutationFn: ({ contentType, coverFileId }: { contentType: string; coverFileId: number | null }) =>
      api.courses.setFileTypeCover(contentType, coverFileId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['file-type-covers'] })
      toast({ title: tCommon('status.success'), description: t('categoriesPage.toasts.coverSaved') })
    },
    onError: coverErrorToast,
  })

  const openCategoryDialog = (category?: CourseCategory) => {
    // Renaming a built-in category that still has its default label starts empty
    setCategoryName(category?.name ?? '')
    setCategoryDialog({ category })
  }

  if (categoriesLoading || fileTypesLoading) {
    return <PageLoading />
  }

  const coverOf = (contentType: string) =>
    fileTypeCovers.find((cover) => cover.contentType === contentType)?.coverFileId ?? null

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold">{t('categoriesPage.title')}</h1>
        <p className="text-muted-foreground">{t('categoriesPage.subtitle')}</p>
      </div>

      <Tabs defaultValue="categories" className="space-y-4">
        <TabsList>
          <TabsTrigger value="categories">{t('categoriesPage.tabs.categories')}</TabsTrigger>
          <TabsTrigger value="fileTypes">{t('categoriesPage.tabs.fileTypes')}</TabsTrigger>
        </TabsList>

        <TabsContent value="categories" className="space-y-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <div className="space-y-1">
                <CardTitle className="flex items-center gap-2">
                  <Tag className="h-5 w-5" />
                  {t('assignments.categoriesPanel.title')}
                </CardTitle>
                <p className="text-sm text-muted-foreground">{t('categoriesPage.categoriesIntro')}</p>
              </div>
              <Button onClick={() => openCategoryDialog()}>
                <Plus className="h-4 w-4 mr-2" />
                {t('assignments.categoriesPanel.newCategory')}
              </Button>
            </CardHeader>
            <CardContent>
              {categories.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  <Tag className="h-12 w-12 mx-auto mb-4 opacity-50" />
                  <p>{t('assignments.categoriesPanel.none')}</p>
                </div>
              ) : (
                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                  {categories.map((category) => (
                    <div key={category.code} className="space-y-3 rounded-lg border p-3" data-testid={`category-card-${category.code}`}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-medium truncate">{categoryLabel(category.code)}</span>
                            {category.isDefault && (
                              <Badge variant="secondary" className="text-[10px] shrink-0">{t('assignments.categoriesPanel.default')}</Badge>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {t('assignments.categoriesPanel.courseCount', { count: category.courseCount })}
                          </p>
                        </div>
                        <div className="flex shrink-0">
                          <Button
                            variant="ghost"
                            size="icon"
                            title={t('assignments.categoriesPanel.rename')}
                            aria-label={t('assignments.categoriesPanel.rename')}
                            onClick={() => openCategoryDialog(category)}
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            disabled={category.courseCount > 0}
                            title={category.courseCount > 0
                              ? t('assignments.categoriesPanel.inUse', { count: category.courseCount })
                              : tCommon('actions.delete')}
                            aria-label={tCommon('actions.delete')}
                            onClick={() => setCategoryPendingDelete(category)}
                          >
                            <Trash2 className="h-4 w-4 text-destructive" />
                          </Button>
                        </div>
                      </div>
                      <CoverPicker
                        value={category.coverFileId ?? null}
                        label={t('categoriesPage.categoryImageLabel')}
                        hint={t('categoriesPage.imageHint')}
                        folder="category-covers"
                        disabled={setCategoryCoverMutation.isPending}
                        onChange={(coverFileId) => setCategoryCoverMutation.mutate({ code: category.code, coverFileId })}
                      />
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="fileTypes" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>{t('categoriesPage.tabs.fileTypes')}</CardTitle>
              <p className="text-sm text-muted-foreground">{t('categoriesPage.fileTypesIntro')}</p>
            </CardHeader>
            <CardContent>
              <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                {FILE_TYPES.map((contentType) => (
                  <div key={contentType} className="space-y-3 rounded-lg border p-3" data-testid={`file-type-card-${contentType}`}>
                    <span className="font-medium">{t(`categoriesPage.fileTypes.${contentType}`)}</span>
                    <CoverPicker
                      value={coverOf(contentType)}
                      label={t('categoriesPage.fileTypeImageLabel')}
                      hint={t('categoriesPage.imageHint')}
                      folder="file-type-covers"
                      disabled={setFileTypeCoverMutation.isPending}
                      onChange={(coverFileId) => setFileTypeCoverMutation.mutate({ contentType, coverFileId })}
                    />
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <Dialog open={categoryDialog !== null} onOpenChange={(open) => !open && setCategoryDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {categoryDialog?.category ? t('assignments.categoryDialog.renameTitle') : t('assignments.categoryDialog.title')}
            </DialogTitle>
            <DialogDescription>{categoryDialog?.category ? t('assignments.categoryDialog.renameDescription') : t('assignments.categoryDialog.description')}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="category-page-name">{t('assignments.categoryDialog.nameLabel')}</Label>
              <Input
                id="category-page-name"
                placeholder={categoryDialog?.category?.isDefault
                  ? categoryLabel(categoryDialog.category.code)
                  : t('assignments.categoryDialog.namePlaceholder')}
                value={categoryName}
                onChange={(e) => setCategoryName(e.target.value)}
                maxLength={255}
              />
              {categoryDialog?.category?.isDefault && (
                <p className="text-xs text-muted-foreground">{t('assignments.categoryDialog.defaultLabelHint')}</p>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCategoryDialog(null)}>
              {t('assignments.categoryDialog.cancel')}
            </Button>
            <Button
              onClick={() => saveCategoryMutation.mutate({ category: categoryDialog?.category, name: categoryName })}
              disabled={
                saveCategoryMutation.isPending
                // Only a built-in category may be saved with an empty name (= back to its default label).
                || (!categoryName.trim() && !categoryDialog?.category?.isDefault)
              }
            >
              {categoryDialog?.category
                ? (saveCategoryMutation.isPending ? t('assignments.categoryDialog.saving') : t('assignments.categoryDialog.save'))
                : (saveCategoryMutation.isPending ? t('assignments.categoryDialog.creating') : t('assignments.categoryDialog.create'))}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!categoryPendingDelete}
        onOpenChange={(open) => !open && setCategoryPendingDelete(null)}
        title={tCommon('actions.delete')}
        description={t('assignments.categoriesPanel.confirmDelete', { name: categoryPendingDelete ? categoryLabel(categoryPendingDelete.code) : '' })}
        onConfirm={() => {
          if (categoryPendingDelete) deleteCategoryMutation.mutate(categoryPendingDelete.code)
          setCategoryPendingDelete(null)
        }}
      />
    </div>
  )
}
