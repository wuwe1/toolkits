import { type Command, COMMANDS, MAC, shortcut } from "@/commands";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";

const GESTURES: [string, string][] = [
  ["移动", "拖动，双指滚动"],
  ["缩放", MAC ? "双指捏合，⌘ 滚轮" : "双指捏合，Ctrl 滚轮"],
  ["缩放到 frame", "双击"],
];

/** Every shortcut, from the table that runs them. */
export function Help({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-3 sm:max-w-md">
        <DialogTitle className="text-[13px] font-semibold">快捷键</DialogTitle>
        <DialogDescription className="sr-only">画布的手势和快捷键</DialogDescription>
        <dl className="m-0 grid grid-cols-2 gap-x-6 text-[12px]">
          {GESTURES.map(([label, how]) => (
            <Row key={label} label={label}>
              <span className="text-muted-foreground">{how}</span>
            </Row>
          ))}
          {(Object.keys(COMMANDS) as Command[]).map((command) => (
            <Row key={command} label={COMMANDS[command].label}>
              <Kbd>{shortcut(command)}</Kbd>
            </Row>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex h-8 items-center justify-between gap-3 border-b border-border">
      <dt>{label}</dt>
      <dd className="m-0 truncate">{children}</dd>
    </div>
  );
}
