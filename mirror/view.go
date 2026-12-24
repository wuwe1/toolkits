package main

import (
	"fmt"
	"strings"
	"time"

	"charm.land/lipgloss/v2"
	"github.com/charmbracelet/x/ansi"
)

// The terminal's own sixteen colours, so it follows its theme
var (
	bold  = lipgloss.NewStyle().Bold(true)
	faint = lipgloss.NewStyle().Faint(true)
	red   = lipgloss.NewStyle().Foreground(lipgloss.Color("1"))
	marks = map[Kind]string{
		Synced:   lipgloss.NewStyle().Foreground(lipgloss.Color("2")).Render("●"),
		Sending:  lipgloss.NewStyle().Foreground(lipgloss.Color("4")).Render("◐"),
		Checking: lipgloss.NewStyle().Foreground(lipgloss.Color("4")).Render("◌"),
		Waiting:  lipgloss.NewStyle().Foreground(lipgloss.Color("3")).Render("◌"),
		Paused:   faint.Render("○"),
		Broken:   red.Render("✕"),
	}
	filled = lipgloss.NewStyle().Foreground(lipgloss.Color("4"))
)

const barWidth = 10

func bar(done float64) string {
	n := min(int(done*barWidth), barWidth)
	return filled.Render(strings.Repeat("━", n)) + faint.Render(strings.Repeat("━", barWidth-n))
}

func pad(s string, width int) string {
	return s + strings.Repeat(" ", max(0, width-ansi.StringWidth(s)))
}

// ends puts left and right at the two ends of a line
func ends(left, right string, width int) string {
	return left + strings.Repeat(" ", max(2, width-ansi.StringWidth(left)-ansi.StringWidth(right))) + right
}

func (m model) render() string {
	var b strings.Builder
	line := func(s string) { b.WriteString(ansi.Truncate(s, m.width, "…") + "\n") }
	line("")
	if m.err != nil {
		line(" " + red.Render("✕") + " Syncthing 没有回应")
		line("   " + faint.Render(m.err.Error()))
		line("")
		line(faint.Render(" q 退出"))
		return b.String()
	}
	if m.snap.At.IsZero() {
		return b.String()
	}

	var devices []string
	for _, d := range m.snap.Devices {
		switch {
		case d.Connected:
			devices = append(devices, bold.Render(d.Name)+" 已连接")
		case d.LastSeen.Unix() <= 0:
			devices = append(devices, bold.Render(d.Name)+" "+red.Render("还没连上过"))
		default:
			devices = append(devices, bold.Render(d.Name)+" 没连上"+faint.Render("，"+ago(d.LastSeen, m.snap.At)+"还在"))
		}
	}
	rate := ""
	if m.rate >= 10_000 {
		rate = "上传 " + size(int64(m.rate)) + "/s "
	}
	line(ends(" "+strings.Join(devices, "   "), rate, m.width))
	line("")

	var name, path, bytes int
	for _, f := range m.snap.Folders {
		name = max(name, ansi.StringWidth(f.ID))
		path = max(path, ansi.StringWidth(tilde(f.Path)))
		bytes = max(bytes, len(size(f.Bytes)))
	}
	wide := m.width >= name+path+bytes+48
	for i, f := range m.snap.Folders {
		s := f.status()
		text := s.Text
		switch s.Kind {
		case Sending:
			text = bar(s.Done) + fmt.Sprintf(" %2.0f%%", s.Done*100)
			if left := remaining(s.Left, m.rate); left != "" {
				text += faint.Render("  " + left)
			}
		case Synced:
			if t, ok := m.last(f.ID); ok {
				text += faint.Render("  " + ago(t, m.snap.At))
			}
		case Broken:
			text = red.Render(text)
		case Paused:
			text = faint.Render(text)
		}
		id, cursor := pad(f.ID, name), " "
		if i == m.cursor {
			id, cursor = bold.Render(id), "›"
		}
		row := fmt.Sprintf("%s%s %s", cursor, marks[s.Kind], id)
		if wide {
			row += "   " + faint.Render(pad(tilde(f.Path), path))
		}
		amount := size(f.Bytes)
		if f.Paused {
			amount = ""
		}
		line(row + "   " + strings.Repeat(" ", max(0, bytes-len(amount))) + amount + "   " + text)
		for _, w := range s.Why {
			line("     " + red.Render(w))
		}
	}
	line("")

	const help = 2
	if room := m.height - strings.Count(b.String(), "\n") - help - 1; room > 0 && len(m.changes) > 0 {
		line(faint.Render(" 最近"))
		for i := len(m.changes) - 1; i >= 0 && len(m.changes)-i < room; i-- {
			c := m.changes[i]
			when := c.Time.Format("15:04")
			if c.Time.YearDay() != m.snap.At.YearDay() || m.snap.At.Sub(c.Time) > 48*time.Hour {
				when = c.Time.Format("01-02 15:04")
			}
			what := c.Data.Path
			if c.Data.Action == "deleted" {
				what = "删除 " + what
			}
			line("   " + faint.Render(when) + "  " + pad(c.Data.FolderID, name) + "  " + what)
		}
		line("")
	}
	key := func(k, does string) string { return k + faint.Render(" "+does) }
	pause := "暂停"
	if f, ok := m.selected(); ok && f.Paused {
		pause = "继续"
	}
	line(" " + strings.Join([]string{key("回车", "打开文件夹"), key("p", pause), key("q", "退出")}, "    "))
	return b.String()
}

// plain is for a pipe or an agent: one line a folder
func plain(s Snapshot) (string, bool) {
	var b strings.Builder
	all := true
	for _, f := range s.Folders {
		st := f.status()
		all = all && st.Kind == Synced
		fmt.Fprintf(&b, "%s\t%s\t%s\n", f.ID, st.Text, f.Path)
		for _, w := range st.Why {
			fmt.Fprintf(&b, "\t%s\n", w)
		}
	}
	return b.String(), all
}
