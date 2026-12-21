import { LinkButton } from '@/components/ui/Button'

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col items-center justify-center gap-6 px-6 text-center">
      <h1 className="h-page">Nothing here.</h1>
      <p>This page does not exist.</p>
      <LinkButton to="/">Back home</LinkButton>
    </main>
  )
}
