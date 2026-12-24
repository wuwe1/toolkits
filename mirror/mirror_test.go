package main

import (
	"context"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/x/ansi"
)

// A real Syncthing in a directory of its own, that finds others only where it is told to
type syncthing struct {
	*client
	home, id, listen string
	cmd              *exec.Cmd
}

func freePort(t *testing.T) string {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().String()
}

func newSyncthing(t *testing.T) *syncthing {
	s := &syncthing{home: t.TempDir(), listen: "tcp://" + freePort(t)}
	if out, err := exec.Command("syncthing", "generate", "--home", s.home, "--no-port-probing").CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	file := filepath.Join(s.home, "config.xml")
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	config := strings.Replace(string(data), "127.0.0.1:8384", freePort(t), 1)
	for name, value := range map[string]string{
		"listenAddress": s.listen, "globalAnnounceEnabled": "false", "localAnnounceEnabled": "false",
		"relaysEnabled": "false", "natEnabled": "false", "urAccepted": "-1", "reconnectionIntervalS": "1",
	} {
		config = regexp.MustCompile("<"+name+">[^<]*<").ReplaceAllString(config, "<"+name+">"+value+"<")
	}
	if err := os.WriteFile(file, []byte(config), 0o600); err != nil {
		t.Fatal(err)
	}
	if s.client, err = connect(s.home); err != nil {
		t.Fatal(err)
	}
	s.start(t)
	return s
}

func (s *syncthing) start(t *testing.T) {
	s.cmd = exec.Command("syncthing", "serve", "--home", s.home, "--no-browser")
	if err := s.cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.stop)
	eventually(t, "Syncthing answers", func() bool {
		var me struct{ MyID string }
		err := s.get(t.Context(), "/rest/system/status", &me)
		s.id = me.MyID
		return err == nil
	})
}

func (s *syncthing) stop() {
	s.cmd.Process.Signal(os.Interrupt)
	s.cmd.Wait()
}

func (s *syncthing) post(t *testing.T, path, body string, args ...any) {
	t.Helper()
	if err := s.do(t.Context(), "POST", path, fmt.Sprintf(body, args...), nil); err != nil {
		t.Fatal(err)
	}
}

func (s *syncthing) status(t *testing.T) Status {
	t.Helper()
	s.scan(t.Context())
	snap, err := s.snapshot(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	return snap.Folders[0].status()
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(30 * time.Second); !ok(); time.Sleep(100 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("never: " + what)
		}
	}
}

func write(t *testing.T, path, text string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
}

func exists(path string) bool { _, err := os.Stat(path); return err == nil }

func TestMirror(t *testing.T) {
	here, hub := newSyncthing(t), newSyncthing(t)
	src, dst := filepath.Join(t.TempDir(), "docs"), t.TempDir()
	os.Mkdir(src, 0o700)
	write(t, src+"/a", "a")
	here.post(t, "/rest/config/devices", `{"deviceID":%q,"name":"hub","addresses":[%q]}`, hub.id, hub.listen)
	hub.post(t, "/rest/config/devices", `{"deviceID":%q,"name":"here"}`, here.id)
	here.post(t, "/rest/config/folders", `{"id":"docs","path":%q,"type":"sendonly","devices":[{"deviceID":%q}]}`, src, hub.id)

	eventually(t, "it says the hub does not have the folder", func() bool {
		s := here.status(t)
		return s.Kind == Broken && strings.Contains(strings.Join(s.Why, ""), "hub 上没有配这个文件夹")
	})
	hub.post(t, "/rest/config/folders", `{"id":"docs","path":%q,"type":"receiveonly","devices":[{"deviceID":%q}]}`, dst, here.id)
	eventually(t, "a file arrives", func() bool { return exists(dst+"/a") && here.status(t).Kind == Synced })

	changes, err := here.changes(t.Context(), 0, time.Second)
	if err != nil || len(changes) != 1 || changes[0].Data.Path != "a" || changes[0].Data.FolderID != "docs" {
		t.Errorf("changes: %v %+v", err, changes)
	}

	hub.stop()
	write(t, src+"/b", "b")
	eventually(t, "it waits for the hub", func() bool {
		s := here.status(t)
		return s.Kind == Waiting && s.Text == "等 hub，差 1 个文件"
	})
	hub.start(t)
	eventually(t, "what was missed arrives", func() bool { return exists(dst+"/b") && here.status(t).Kind == Synced })

	os.Rename(src, src+"-moved")
	if s := here.status(t); s.Kind != Broken || !strings.Contains(s.Why[0], "文件夹不见了") {
		t.Errorf("the folder is gone: %+v", s)
	}
	os.Rename(src+"-moved", src)
	eventually(t, "it goes on when the folder is back", func() bool { return here.status(t).Kind == Synced })
	if !exists(dst + "/a") {
		t.Error("the other side lost its files with the folder here")
	}

	if err := here.setPaused(t.Context(), "docs", true); err != nil {
		t.Fatal(err)
	}
	if s := here.status(t); s.Kind != Paused {
		t.Errorf("paused: %+v", s)
	}
}

func TestSyncthingAway(t *testing.T) {
	c := &client{base: "http://" + freePort(t)}
	if _, err := c.snapshot(context.Background()); err == nil {
		t.Error("no error")
	}
	m := model{c: c, width: 60, height: 20, err: fmt.Errorf("connection refused")}
	if !strings.Contains(m.render(), "Syncthing 没有回应") {
		t.Error(m.render())
	}
}

func TestScreenFits(t *testing.T) {
	now := time.Now()
	hub := &Device{Name: "hub", Connected: true}
	m := model{rate: 4e6, snap: Snapshot{At: now, Devices: []*Device{hub}, Folders: []Folder{
		{ID: "music", Path: "/Users/someone/Music", Bytes: 43e8, Remotes: []Remote{{Device: hub, State: "valid", GlobalBytes: 43e8}}},
		{ID: "papers", Path: "/Users/someone/papers", Bytes: 61e8, Remotes: []Remote{{Device: hub, State: "valid", Items: 9, NeedBytes: 20e8, GlobalBytes: 61e8}}},
		{ID: "gone", Path: "/Users/someone/gone", Err: "folder path missing"},
	}}}
	for i := range 60 {
		c := Change{ID: i, Time: now}
		c.Data.FolderID, c.Data.Path = "music", strings.Repeat("很长的名字", 30)
		m.changes = append(m.changes, c)
	}
	for _, size := range [][2]int{{140, 40}, {80, 24}, {50, 12}, {30, 8}} {
		m.width, m.height = size[0], size[1]
		lines := strings.Split(m.render(), "\n")
		for _, l := range lines {
			if ansi.StringWidth(l) > m.width {
				t.Errorf("%v: wider than the screen: %q", size, ansi.Strip(l))
			}
		}
		if size[1] >= 12 && len(lines)-1 > m.height {
			t.Errorf("%v: %d lines", size, len(lines)-1)
		}
	}
	m.width, m.height = 100, 24
	screen := ansi.Strip(m.render())
	for _, want := range []string{"hub 已连接", "上传 4.0 MB/s", "4.3 GB   已同步  刚刚", "67%  还剩 9 分钟", "停了", "文件夹不见了"} {
		if !strings.Contains(screen, want) {
			t.Errorf("no %q in\n%s", want, screen)
		}
	}
}
