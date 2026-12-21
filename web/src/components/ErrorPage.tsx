import { useRouter } from '@tanstack/react-router'
import { Button } from '@/components/ui/Button'

export default function ErrorPage({
  error,
  reset,
}: {
  error?: unknown
  reset?: () => void
}) {
  const router = useRouter()
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col items-center justify-center gap-6 px-6 text-center">
      <h1 className="h-page">Something broke.</h1>
      <p>
        {error instanceof Error
          ? error.message
          : 'An unexpected error occurred.'}
      </p>
      <Button onClick={() => (reset ? reset() : void router.invalidate())}>
        Try again
      </Button>
    </main>
  )
}
