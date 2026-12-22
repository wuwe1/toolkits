/**
 * What the server sends the viewer (app/): the canvas, laid out and resolved. Declarations,
 * tables, lists, diagrams and sequences arrive as HTML the server rendered; pictures,
 * storyboards and flows arrive as data, because the viewer lays them out as frames.
 */
export type View = {
  title: string;
  /** The commit and the time the content was built; empty while nothing has been. */
  stamp: string;
  /** True when served: the viewer listens for changes and asks for pictures by URL. */
  live: boolean;
  /** Adapters running or about to: what the canvas shows of them is from before. */
  updating: string[];
  /** What does not match the code: an adapter that failed, a cell naming nothing, a reference to nothing. */
  problems: Problem[];
  pages: ViewPage[];
  /** Declarations the detail panel can open, by id. */
  details: Record<string, ViewDetail>;
};

/**
 * Something the canvas could not show as the manifest or the code asks. `summary` is one line:
 * what is wrong and what to do. `detail` is what helps fix it: an adapter's last lines of
 * stderr, names it may have meant. `at` is where it shows on the canvas.
 */
export type Problem = {
  summary: string;
  detail?: string;
  at?: ProblemPlace;
};

/** A manifest cell (row counted from 1), a fragment an adapter produced, or an adapter itself. */
export type ProblemPlace = { page: string; row: number; cell: string } | { fragment: string } | { adapter: string };

export type ViewPage = { title: string; rows: ViewBoard[][] };

export type ViewBoard = { id: string; title: string; source: string; adapter: string; content: ViewContent };

export type ViewContent =
  | { kind: "html"; block: "declaration" | "table" | "list" | "diagram" | "sequence"; html: string }
  | { kind: "image"; picture: Picture }
  | { kind: "storyboard"; given: ViewStep[]; frames: (ViewStep & { title: string; picture: Picture })[] }
  | ViewFlow
  /** A cell whose adapter has given nothing yet and is about to run. */
  | { kind: "waiting" }
  /** A cell whose fragment the canvas does not have: a hole where it would be. */
  | { kind: "missing"; problem: Problem };

/**
 * A flow laid out by the server: each screen at its top-left corner, each arrow as an SVG path
 * and arrowhead, its label as a box centered where the line leaves room for it.
 */
export type ViewFlow = {
  kind: "flow";
  width: number;
  height: number;
  /** A screen in a group has its frame's id as `frame`; one in none is its own frame. */
  nodes: { id: string; title: string; picture: Picture; x: number; y: number; frame: string; source?: string }[];
  /** The variants of one page, framed together under the page's name. */
  groups: { id: string; title: string; x: number; y: number; width: number; height: number }[];
  /**
   * Between frames: a group's, or a screen's in none. `area` is the area of the frame it leads
   * into; `kind: "back"` returns to where the person came from.
   */
  edges: { from: string; to: string; path: string; head: string; label?: FlowLabel; area?: string; kind?: "back" }[];
  /** Every way from one screen or group to another as the adapter gave it, before arrows between frames were merged. */
  links: { from: string; to: string; label?: string; kind?: "back" }[];
  /** The tab bar every screen shares, in tab order, each tab to a frame; empty when the flow has none. */
  tabs: { label: string; to: string }[];
  /** The areas arrows are colored by, in color order; an edge into any other has no color. Empty when the flow has none. */
  areas: { id: string; title: string }[];
};

/**
 * Room for an arrow's label at its largest, beside its line. `line` is the side of the box the
 * line runs along: the viewer holds a smaller label to that side, so it stays by its line.
 */
export type FlowLabel = { text: string; x: number; y: number; width: number; height: number; line: "top" | "bottom" | "middle" };

/**
 * A picture's URLs, light and dark, at its size in points. `thumbnail`, when the server made one,
 * is the same picture a fraction as wide, `width` in pixels: what the viewer shows while the
 * picture is small on screen.
 */
export type Picture = { light: string; dark?: string; width: number; height: number; thumbnail?: { light: string; dark?: string; width: number } };

export type ViewStep = { actor: string; caption: string; detail: string[] };

export type ViewDetail = { title: string; source: string; html: string };
