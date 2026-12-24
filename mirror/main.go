// mirror shows what Syncthing is doing with this machine's folders, on one screen. Which folders and
// where to is Syncthing's configuration and is not changed here.
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/term"
)

type model struct {
	c             *client
	snap          Snapshot
	err           error
	rate          float64 // bytes a second to all devices
	changes       []Change
	cursor        int
	width, height int
}

type (
	snapshotMsg struct {
		Snapshot
		err error
	}
	changesMsg struct {
		since int
		list  []Change
		err   error
	}
)

func (m model) look() tea.Msg {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	s, err := m.c.snapshot(ctx)
	return snapshotMsg{s, err}
}

func (m model) listen(since int, wait time.Duration) tea.Cmd {
	return func() tea.Msg {
		list, err := m.c.changes(context.Background(), since, wait)
		return changesMsg{since, list, err}
	}
}

func (m model) Init() tea.Cmd {
	return tea.Batch(m.look, m.listen(0, time.Second))
}

func (m model) selected() (Folder, bool) {
	if m.cursor < len(m.snap.Folders) {
		return m.snap.Folders[m.cursor], true
	}
	return Folder{}, false
}

func (m model) last(folder string) (time.Time, bool) {
	for i := len(m.changes) - 1; i >= 0; i-- {
		if m.changes[i].Data.FolderID == folder {
			return m.changes[i].Time, true
		}
	}
	return time.Time{}, false
}

func sent(s Snapshot) (n int64) {
	for _, d := range s.Devices {
		n += d.Sent
	}
	return
}

func (m model) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.WindowSizeMsg:
		m.width, m.height = msg.Width, msg.Height
	case snapshotMsg:
		if m.err = msg.err; msg.err == nil {
			// A connection made since then counts from zero again
			if d := msg.At.Sub(m.snap.At).Seconds(); !m.snap.At.IsZero() && d > 0 {
				m.rate = (m.rate + max(0, float64(sent(msg.Snapshot)-sent(m.snap)))/d) / 2
			}
			m.snap = msg.Snapshot
			m.cursor = max(0, min(m.cursor, len(m.snap.Folders)-1))
		}
		return m, tea.Tick(time.Second, func(time.Time) tea.Msg { return m.look() })
	case changesMsg:
		if msg.err != nil {
			// Started again, Syncthing counts its events from one
			m.changes = nil
			return m, tea.Tick(time.Second, func(time.Time) tea.Msg { return m.listen(0, time.Second)() })
		}
		since := msg.since
		for _, c := range msg.list {
			since = max(since, c.ID)
			if c.Data.Type != "dir" && !strings.Contains("/"+c.Data.Path, "/.git/") {
				m.changes = append(m.changes, c)
			}
		}
		m.changes = m.changes[max(0, len(m.changes)-200):]
		return m, m.listen(since, time.Minute)
	case tea.KeyPressMsg:
		switch msg.String() {
		case "q", "esc", "ctrl+c":
			return m, tea.Quit
		case "up", "k":
			m.cursor = max(0, m.cursor-1)
		case "down", "j":
			m.cursor = max(0, min(m.cursor+1, len(m.snap.Folders)-1))
		case "enter":
			if f, ok := m.selected(); ok {
				return m, func() tea.Msg { return done(open(f.Path)) }
			}
		case "p":
			if f, ok := m.selected(); ok {
				return m, func() tea.Msg { return done(m.c.setPaused(context.Background(), f.ID, !f.Paused)) }
			}
		}
	}
	return m, nil
}

// done says nothing when it worked: the next look shows it
func done(err error) tea.Msg {
	if err != nil {
		return snapshotMsg{err: err}
	}
	return nil
}

func open(path string) error {
	if runtime.GOOS == "darwin" {
		return exec.Command("open", path).Run()
	}
	return exec.Command("xdg-open", path).Run()
}

func (m model) View() tea.View {
	v := tea.NewView(m.render())
	v.AltScreen = true
	return v
}

func run() error {
	home := flag.String("home", syncthingHome(), "Syncthing's own directory, with its config.xml")
	flag.Usage = func() {
		fmt.Fprint(os.Stderr, "mirror: what Syncthing is doing with this machine's folders.\nInto a pipe: looks for changes first, then one line a folder; exits 1 unless all have arrived.\n\n")
		flag.PrintDefaults()
	}
	flag.Parse()
	c, err := connect(*home)
	if err != nil {
		return err
	}
	if term.IsTerminal(os.Stdout.Fd()) {
		_, err := tea.NewProgram(model{c: c, width: 80, height: 24}).Run()
		return err
	}
	ctx := context.Background()
	c.scan(ctx) // it fails where a folder has stopped, and the snapshot says why
	s, err := c.snapshot(ctx)
	if err != nil {
		return err
	}
	text, all := plain(s)
	fmt.Print(text)
	if !all {
		os.Exit(1)
	}
	return nil
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "mirror:", err)
		os.Exit(2)
	}
}
