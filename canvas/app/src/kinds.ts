import { ArrowLeftRight, Braces, Component, Frame, GalleryHorizontalEnd, Image, List, type LucideIcon, Network, Smartphone, SquareDashed, Table2, Workflow } from "lucide-react";
import type { Kind } from "@/outline";

/** What kind of frame it is, the same wherever one is named. */
export const ICONS: Record<Kind, LucideIcon> = {
  declaration: Braces,
  table: Table2,
  list: List,
  diagram: Network,
  sequence: ArrowLeftRight,
  html: Frame,
  image: Image,
  storyboard: GalleryHorizontalEnd,
  flow: Workflow,
  group: Component,
  screen: Smartphone,
  missing: SquareDashed,
  waiting: SquareDashed,
};
