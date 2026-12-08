import { PreviewCard as PreviewCardPrimitive } from '@base-ui/react/preview-card';
import type { PreviewCardPopupProps, PreviewCardPositionerProps } from '@base-ui/react/preview-card';
import * as React from 'react';

import type { OverlayPadding } from '@/ds/primitives/overlay-padding';
import { termClassName } from '@/ds/primitives/term';
import { cn } from '@/lib/utils';

/** Preview links remain navigable, without hover popups or preview-loading callbacks. */
function HoverCard<Payload>(props: PreviewCardPrimitive.Root.Props<Payload>) {
  return <PreviewCardPrimitive.Root {...props} open={false} onOpenChange={undefined} />;
}

export type HoverCardTriggerProps = Omit<PreviewCardPrimitive.Trigger.Props, 'className'> & {
  className?: string;
};

// A bare trigger is a term with more behind it. A rendered element (a button, a link, a badge) keeps its own look.
const HoverCardTrigger = React.forwardRef<HTMLAnchorElement, HoverCardTriggerProps>(
  ({ className, delay = 250, ...props }, ref) => (
    <PreviewCardPrimitive.Trigger
      ref={ref}
      delay={delay}
      className={cn(props.render === undefined && cn('text-foreground', termClassName), className)}
      {...props}
    />
  ),
);
HoverCardTrigger.displayName = 'HoverCardTrigger';

type HoverCardContentPositionerProps = Omit<PreviewCardPositionerProps, keyof PreviewCardPopupProps>;

export type HoverCardContentProps = Omit<PreviewCardPopupProps, 'className'> &
  HoverCardContentPositionerProps & {
    className?: string;
    container?: HTMLElement | null;
    showArrow?: boolean;
    /** The inset around the content: `menu` for a list of options, `flush` for content that brings its own. */
    padding?: OverlayPadding;
  };

const HoverCardContent = React.forwardRef<HTMLDivElement, HoverCardContentProps>((_props, _ref) => null);
HoverCardContent.displayName = 'HoverCardContent';

export { HoverCard, HoverCardTrigger, HoverCardContent };
