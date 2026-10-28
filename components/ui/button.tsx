import * as React from 'react'
import {Slot} from '@radix-ui/react-slot'
import {cva, type VariantProps} from 'class-variance-authority'
import {cn} from '@/lib/utils'

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full text-base font-medium transition-colors active:scale-[.97] disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/90',
        secondary: 'border border-foreground bg-transparent text-foreground hover:bg-black/5',
        ghost: 'text-foreground hover:bg-black/5',
        end: 'bg-end text-white hover:bg-end/90',
      },
      size: {
        default: 'h-11 px-[22px]',
        sm: 'h-9 px-4 text-sm',
        icon: 'size-10',
      },
    },
    defaultVariants: {variant: 'default', size: 'default'},
  },
)

function Button({className, variant, size, asChild = false, ...props}: React.ComponentProps<'button'> & VariantProps<typeof buttonVariants> & {asChild?: boolean}) {
  const Component = asChild ? Slot : 'button'
  return <Component data-slot="button" className={cn(buttonVariants({variant, size, className}))} {...props} />
}

export {Button, buttonVariants}
