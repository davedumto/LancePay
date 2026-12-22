// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { AuthGuard } from '@/components/auth-guard'

const replaceMock = vi.fn()
const usePrivyMock = vi.fn()

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: replaceMock,
  }),
}))

vi.mock('@privy-io/react-auth', () => ({
  usePrivy: () => usePrivyMock(),
}))

vi.mock('@/hooks/useInactivityTimeout', () => ({
  useInactivityTimeout: vi.fn(),
}))

describe('AuthGuard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('shows a skeleton and gates protected content while auth state is loading', () => {
    usePrivyMock.mockReturnValue({ ready: false, authenticated: false })

    render(
      <AuthGuard>
        <div>Secret Dashboard Content</div>
      </AuthGuard>,
    )

    expect(screen.getByTestId('auth-guard-skeleton')).toBeInTheDocument()
    expect(screen.getByRole('status', { name: /checking authentication/i })).toBeInTheDocument()
    expect(screen.queryByText('Secret Dashboard Content')).not.toBeInTheDocument()
    expect(replaceMock).not.toHaveBeenCalled()
  })

  it('renders protected content and hides the skeleton when authenticated', () => {
    usePrivyMock.mockReturnValue({ ready: true, authenticated: true })

    render(
      <AuthGuard>
        <div>Secret Dashboard Content</div>
      </AuthGuard>,
    )

    expect(screen.getByText('Secret Dashboard Content')).toBeInTheDocument()
    expect(screen.queryByTestId('auth-guard-skeleton')).not.toBeInTheDocument()
    expect(replaceMock).not.toHaveBeenCalled()
  })

  it('redirects anonymous users to /login without flashing protected content', () => {
    usePrivyMock.mockReturnValue({ ready: true, authenticated: false })

    render(
      <AuthGuard>
        <div>Secret Dashboard Content</div>
      </AuthGuard>,
    )

    expect(replaceMock).toHaveBeenCalledWith('/login')
    expect(screen.queryByText('Secret Dashboard Content')).not.toBeInTheDocument()
    expect(screen.getByTestId('auth-guard-skeleton')).toBeInTheDocument()
  })

  it('never renders protected content during loading -> anonymous transition', () => {
    usePrivyMock.mockReturnValue({ ready: false, authenticated: false })
    const { rerender } = render(
      <AuthGuard>
        <div>Secret Dashboard Content</div>
      </AuthGuard>,
    )
    expect(screen.queryByText('Secret Dashboard Content')).not.toBeInTheDocument()

    usePrivyMock.mockReturnValue({ ready: true, authenticated: false })
    rerender(
      <AuthGuard>
        <div>Secret Dashboard Content</div>
      </AuthGuard>,
    )
    expect(screen.queryByText('Secret Dashboard Content')).not.toBeInTheDocument()
    expect(replaceMock).toHaveBeenCalledWith('/login')
  })
})
