import DecoyMark from '@/components/DecoyMark'
import { cnm } from '@/utils/style'

/** The section label used on every page: white pill, mark, 24/32 text. */
export default function LabelPill({
  as: Tag = 'h2',
  id,
  className,
  children,
}: {
  as?: 'h2' | 'span'
  id?: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <Tag
      id={id}
      className={cnm(
        'inline-flex items-center gap-3 rounded-full bg-white px-4 py-2 text-xl leading-7 font-normal tracking-[-0.025em] text-abyss sm:text-2xl sm:leading-8',
        className,
      )}
    >
      <DecoyMark className="h-4 w-auto text-lagoon" />
      {children}
    </Tag>
  )
}
