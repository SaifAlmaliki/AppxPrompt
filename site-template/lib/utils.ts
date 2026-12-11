import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs));

/** The preview's source stamps on an element (`data-af-source`, `data-af-version`), which the inspector picks by. */
export type StampProps = { [name: `data-af-${string}`]: string | undefined };

/**
 * Only the `data-af-*` attributes of a component's props, for its root element, so the preview's inspector can pick
 * it. Pages are stamped only in the preview, so elsewhere this is empty.
 */
export function stampProps(props: object): StampProps {
  const stamp: StampProps = {};
  for (const [name, value] of Object.entries(props))
    if (name.startsWith("data-af-") && typeof value === "string")
      stamp[name as `data-af-${string}`] = value;
  return stamp;
}
