'use client';

import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip';
import type { TooltipPopupProps, TooltipPositionerProps } from '@base-ui/react/tooltip';
import * as React from 'react';

import { termClassName } from '@/ds/primitives/term';
import { focusRing } from '@/ds/primitives/transitions';
import { cn } from '@/lib/utils';

type TooltipProviderProps = Omit<TooltipPrimitive.Provider.Props, 'delay' | 'timeout'> & {
  delay?: number;
  timeout?: number;
  /** Radix API compatibility alias for `delay`. */
  delayDuration?: number;
  /** Radix API compatibility alias for `timeout`. */
  skipDelayDuration?: number;
};

function TooltipProvider({ delay, delayDuration, timeout, skipDelayDuration, ...props }: TooltipProviderProps) {
  const resolvedDelay = delay ?? delayDuration;
  const resolvedTimeout = timeout ?? skipDelayDuration;
  return (
    <TooltipPrimitive.Provider
      {...(resolvedDelay !== undefined ? { delay: resolvedDelay } : {})}
      {...(resolvedTimeout !== undefined ? { timeout: resolvedTimeout } : {})}
      {...props}
    />
  );
}

/** Hover hints are disabled throughout Studio. Keep triggers and their actions intact. */
function Tooltip(props: TooltipPrimitive.Root.Props) {
  return <TooltipPrimitive.Root {...props} disabled open={false} onOpenChange={undefined} />;
}

type TooltipTriggerProps = Omit<TooltipPrimitive.Trigger.Props, 'className'> & {
  className?: string;
  /** @deprecated Use Base UI's native `render` prop instead for stronger composition typing. */
  asChild?: boolean;
  /**
   * Text with more behind it: the dotted underline and help cursor of a HoverCard term, in the ink of the text
   * around it. Opt-in, because a trigger can also be a chart point, a header cell or an icon.
   */
  term?: boolean;
  /**
   * The trigger is not a control (a label, a badge, an icon): it joins the tab order so keyboard users can open the
   * tooltip too, shows the focus ring, and keeps the arrow cursor over its text.
   */
  focusable?: boolean;
};

const TooltipTrigger = React.forwardRef<HTMLButtonElement, TooltipTriggerProps>(
  ({ asChild, render, children, className, term = false, focusable = false, ...props }, ref) => {
    const look =
      cn(
        focusable && cn('cursor-default rounded-sm', focusRing),
        term && termClassName,
        // A bare trigger is a button inside text: it takes the text's case, which a button otherwise resets.
        !asChild && render === undefined && '[text-transform:inherit]',
        className,
      ) || undefined;
    const focusProps = focusable ? { tabIndex: 0 } : {};
    if (asChild && React.isValidElement(children)) {
      return <TooltipPrimitive.Trigger ref={ref} render={children} className={look} {...focusProps} {...props} />;
    }
    return (
      <TooltipPrimitive.Trigger ref={ref} render={render} className={look} {...focusProps} {...props}>
        {children}
      </TooltipPrimitive.Trigger>
    );
  },
);
TooltipTrigger.displayName = 'TooltipTrigger';

type TooltipContentPositionerProps = Omit<TooltipPositionerProps, keyof TooltipPopupProps>;

type TooltipContentProps = TooltipPopupProps &
  TooltipContentPositionerProps & {
    /** Keep the popup in the DOM (hidden) while closed, e.g. so a trigger can point `aria-describedby` at it. */
    keepMounted?: boolean;
  };

const TooltipContent = React.forwardRef<HTMLDivElement, TooltipContentProps>(({ keepMounted, id, children }, ref) =>
  keepMounted && id ? (
    <div ref={ref} id={id} className="sr-only">
      {children}
    </div>
  ) : null,
);
TooltipContent.displayName = 'TooltipContent';

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider };
export type { TooltipContentProps };
