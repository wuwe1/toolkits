import { ArrowLeft, ArrowRight, Check, Copy, Image as ImageIcon, Link, Maximize, X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { copiesPictures, copyPicture, copyText } from "@/clipboard";
import { type Command, shortcut } from "@/commands";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Box } from "@/geometry";
import type { Facts, Way } from "@/inspect";
import { ICONS } from "@/kinds";
import { selection } from "@/selection";
import { useDark } from "@/theme";

/**
 * What the selected frame is, where its code is, and where it leads: beside the canvas on a wide
 * screen, along the bottom on a phone.
 */
export function Inspector({ facts, box, onClose, onFocus, onLink, onReveal }: { facts: Facts; box?: Box; onClose: () => void; onFocus: () => void; onLink: () => void; onReveal: (anchor: string) => void }) {
  const Icon = ICONS[facts.kind];
  const dark = useDark();
  const { picture } = facts;
  const shown = picture && ((dark && picture.dark) || picture.light);
  return (
    <aside
      data-inspector
      aria-label="属性"
      className="fixed inset-x-0 bottom-0 z-20 flex max-h-[46vh] flex-col overflow-hidden rounded-t-2xl bg-background pb-[env(safe-area-inset-bottom)] text-[12px] shadow-panel ring-1 ring-border md:inset-x-auto md:top-0 md:right-0 md:max-h-none md:w-60 md:rounded-none md:pb-0 md:shadow-none"
    >
      <header className="flex items-start gap-2 py-2.5 pr-2 pl-4">
        <Icon className="mt-1.5 size-3.5 flex-none text-muted-foreground" />
        <div className="min-w-0 flex-1 pt-1">
          <h2 className="m-0 text-[13px] leading-snug font-semibold break-words select-text">{facts.title}</h2>
          {facts.within.length > 0 && <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{facts.within.join(" › ")}</div>}
        </div>
        <Button variant="ghost" size="icon-sm" className="text-muted-foreground" onClick={onClose} aria-label="取消选中">
          <X />
        </Button>
      </header>
      <div className="flex gap-0.5 px-3 pb-2">
        <Act label="缩放到选中" command="focus" onClick={onFocus}>
          <Maximize />
        </Act>
        <Act label="复制链接" command="link" onClick={onLink}>
          <Link />
        </Act>
        {shown && copiesPictures && (
          <Act label="复制图片" onClick={() => void copyPicture(shown)}>
            <Copy />
          </Act>
        )}
        {shown && (
          <Act label="打开原图" onClick={() => window.open(shown, "_blank")}>
            <ImageIcon />
          </Act>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {box && (
          <Section title="尺寸">
            <div className="grid grid-cols-2 gap-2">
              <Field name="W" value={Math.round(box.width)} />
              <Field name="H" value={Math.round(box.height)} />
            </div>
          </Section>
        )}
        {facts.source && (
          <Section title="代码">
            <Source key={facts.source} source={facts.source} />
          </Section>
        )}
        {facts.detail.length > 0 && (
          <Section title="事件">
            <div className="space-y-1.5 font-mono text-[11px] leading-relaxed select-text">
              {facts.detail.map((line, i) => (
                <div key={i} className="break-all">
                  {line}
                </div>
              ))}
            </div>
          </Section>
        )}
        {facts.into.length > 0 && (
          <Section title="来自">
            <Ways ways={facts.into} toward="into" onReveal={onReveal} />
          </Section>
        )}
        {facts.out.length > 0 && (
          <Section title="通向">
            <Ways ways={facts.out} toward="out" onReveal={onReveal} />
          </Section>
        )}
        {picture?.dark && (
          <Section title={dark ? "浅色" : "深色"}>
            <img
              src={dark ? (picture.thumbnail?.light ?? picture.light) : (picture.thumbnail?.dark ?? picture.dark)}
              alt=""
              draggable={false}
              className="block max-h-56 max-w-full rounded-lg ring-1 ring-border"
              style={{ aspectRatio: `${picture.width} / ${picture.height}` }}
            />
          </Section>
        )}
      </div>
    </aside>
  );
}

function Act({ label, command, onClick, children }: { label: string; command?: Command; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="max-md:size-10" onClick={onClick} aria-label={label}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {command && <Kbd>{shortcut(command)}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-border px-4 pt-2.5 pb-3.5">
      <h3 className="m-0 mb-2 text-[11px] font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

function Field({ name, value }: { name: string; value: number }) {
  return (
    <div className="flex h-6 items-center gap-2 rounded-[5px] bg-foreground/[0.05] px-2 tabular-nums">
      <span className="text-muted-foreground">{name}</span>
      <span className="select-text">{value}</span>
    </div>
  );
}

/** Where the code is; a press copies it, for an editor or an agent. */
function Source({ source }: { source: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  const at = source.lastIndexOf("/") + 1;
  return (
    <button
      type="button"
      title={source}
      aria-label={`复制 ${source}`}
      className="group/source flex w-full items-center gap-2 rounded-[5px] bg-foreground/[0.05] px-2 py-1.5 text-left hover:bg-foreground/[0.08]"
      onClick={() => {
        setCopied(true);
        void copyText(source, "已复制路径");
      }}
    >
      <span className="min-w-0 flex-1 font-mono text-[11px] leading-snug break-all">
        <span className="text-muted-foreground">{source.slice(0, at)}</span>
        {source.slice(at)}
      </span>
      {copied ? <Check className="size-3.5 flex-none text-select" /> : <Copy className="size-3.5 flex-none text-muted-foreground opacity-0 group-hover/source:opacity-100 max-md:opacity-100" />}
    </button>
  );
}

function Ways({ ways, toward, onReveal }: { ways: Way[]; toward: "into" | "out"; onReveal: (anchor: string) => void }) {
  const Arrow = toward === "into" ? ArrowLeft : ArrowRight;
  // Forward first: going back says the least.
  const order = [...ways].sort((a, b) => Number(a.back) - Number(b.back));
  return (
    <div className="-mx-2 flex flex-col">
      {order.map((way, i) => (
        <button
          key={i}
          type="button"
          className="flex min-h-7 w-full items-center gap-2 rounded-[5px] px-2 py-1 text-left hover:bg-foreground/[0.05] max-md:min-h-10"
          onClick={() => onReveal(way.anchor)}
          onPointerEnter={() => selection.hover(way.anchor)}
          onPointerLeave={() => selection.hover(null)}
        >
          <Arrow className="size-3 flex-none text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block truncate">{way.title}</span>
            {way.label && way.label !== way.title && <span className="block truncate text-[11px] text-muted-foreground">{way.label}</span>}
          </span>
        </button>
      ))}
    </div>
  );
}
