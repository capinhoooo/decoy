import { cnm } from '@/utils/style'

/** Card shell: 3:4, one sentence at the top left, hover plays the scene. */
export default function AirCard({
  title,
  fact,
  scene,
  tone = 'dark',
  className,
}: {
  title: string
  fact: React.ReactNode
  scene: React.ReactNode
  /** Light cards carry dark text. */
  tone?: 'light' | 'dark'
  className?: string
}) {
  return (
    <li
      data-story-host
      // Focusable so keyboard users can play the scene; no action behind it.
      tabIndex={0}
      className={cnm(
        'relative aspect-[427/571] overflow-hidden rounded-3xl shadow-[0_0_4px_rgba(11,42,61,0.12)] ring-1 ring-white/10',
        'focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-tide',
        className,
      )}
    >
      {scene}
      <div className="pointer-events-none relative z-10 px-6 pt-6 sm:px-7 sm:pt-7 [&_a]:pointer-events-auto">
        <h3 className="sr-only">{title}</h3>
        <p
          className={cnm(
            'max-w-[18rem] text-lg leading-6 sm:text-2xl sm:leading-8',
            tone === 'light'
              ? 'text-abyss'
              : 'text-mist [text-shadow:0_1px_14px_rgba(5,20,32,0.45)]',
          )}
        >
          {fact}
        </p>
      </div>
    </li>
  )
}
