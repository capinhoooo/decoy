import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Cmd } from '@/components/ui/Code'

type State = 'idle' | 'copied' | 'failed'

/** Command line with a copy button. The clipboard needs a secure context, so failure is shown. */
export default function CopyCmd({ children }: { children: string }) {
  const [state, setState] = useState<State>('idle')

  useEffect(() => {
    if (state === 'idle') return
    const t = setTimeout(() => setState('idle'), 1800)
    return () => clearTimeout(t)
  }, [state])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(children)
      setState('copied')
    } catch {
      setState('failed')
    }
  }

  return (
    <div className="flex items-stretch gap-2">
      <div className="min-w-0 flex-1">
        <Cmd>{children}</Cmd>
      </div>
      <Button
        variant="light"
        size="sm"
        className="h-auto shrink-0 px-4"
        aria-label={`Copy command: ${children}`}
        onClick={() => void copy()}
      >
        {state === 'copied' ? 'Copied' : state === 'failed' ? 'Failed' : 'Copy'}
      </Button>
      <span role="status" className="sr-only">
        {state === 'copied' ? 'Copied to clipboard' : ''}
        {state === 'failed' ? 'Copy failed' : ''}
      </span>
    </div>
  )
}
