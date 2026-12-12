import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { CoverPicker } from './CoverPicker'

const { uploadFile } = vi.hoisted(() => ({ uploadFile: vi.fn() }))

vi.mock('@/services/file.service', () => ({
  fileService: { uploadFile },
}))

// The real CoverImage needs a stream token; no URL keeps it on its fallback.
vi.mock('@/hooks/useStreamUrl', () => ({
  useStreamUrl: () => undefined,
}))

// Keys are returned as-is so assertions do not depend on the French copy.
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key }),
}))

const makeImage = (name = 'cover.png', type = 'image/png') => new File(['image'], name, { type })

beforeEach(() => {
  uploadFile.mockReset()
  uploadFile.mockResolvedValue({ id: 42 })
})

describe('CoverPicker', () => {
  it('calls onChange(null) when the remove button is clicked', () => {
    const onChange = vi.fn()
    render(<CoverPicker value={7} onChange={onChange} label="Image" folder="covers" />)

    fireEvent.click(screen.getByRole('button', { name: 'cover.remove' }))

    expect(onChange).toHaveBeenCalledWith(null)
  })

  it('calls onChange with the new file id after a successful upload', async () => {
    const onChange = vi.fn()
    const { container } = render(<CoverPicker value={null} onChange={onChange} label="Image" folder="covers" />)
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    const file = makeImage()

    fireEvent.change(input, { target: { files: [file] } })

    await waitFor(() => expect(onChange).toHaveBeenCalledWith(42))
    expect(uploadFile).toHaveBeenCalledWith(file, expect.any(Function), 'covers')
  })

  it('rejects files over 5 MB without uploading', () => {
    const onChange = vi.fn()
    const { container } = render(<CoverPicker value={null} onChange={onChange} label="Image" folder="covers" />)
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    const file = makeImage('big.png')
    Object.defineProperty(file, 'size', { value: 6 * 1024 * 1024 })

    fireEvent.change(input, { target: { files: [file] } })

    expect(uploadFile).not.toHaveBeenCalled()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('does not call onChange when the upload fails', async () => {
    uploadFile.mockRejectedValue(new Error('network'))
    const onChange = vi.fn()
    const { container } = render(<CoverPicker value={null} onChange={onChange} label="Image" folder="covers" />)
    const input = container.querySelector('input[type="file"]') as HTMLInputElement

    fireEvent.change(input, { target: { files: [makeImage()] } })

    await waitFor(() => expect(uploadFile).toHaveBeenCalled())
    expect(onChange).not.toHaveBeenCalled()
  })
})
