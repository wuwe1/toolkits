package main

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// Syncthing's REST API, https://docs.syncthing.net/dev/rest.html
type client struct{ base, key string }

func syncthingHome() string {
	home, _ := os.UserHomeDir()
	if runtime.GOOS == "darwin" {
		return filepath.Join(home, "Library/Application Support/Syncthing")
	}
	return filepath.Join(home, ".local/state/syncthing")
}

func connect(home string) (*client, error) {
	data, err := os.ReadFile(filepath.Join(home, "config.xml"))
	if err != nil {
		return nil, err
	}
	var c struct {
		GUI struct {
			Address string `xml:"address"`
			Key     string `xml:"apikey"`
		} `xml:"gui"`
	}
	if err := xml.Unmarshal(data, &c); err != nil {
		return nil, fmt.Errorf("config.xml: %w", err)
	}
	return &client{"http://" + c.GUI.Address, c.GUI.Key}, nil
}

func (c *client) do(ctx context.Context, method, path string, body string, into any) error {
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, strings.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("X-API-Key", c.key)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return err
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("%s: %s", path, strings.TrimSpace(string(data)))
	}
	if into == nil {
		return nil
	}
	return json.Unmarshal(data, into)
}

func (c *client) get(ctx context.Context, path string, into any) error {
	return c.do(ctx, http.MethodGet, path, "", into)
}

type Device struct {
	Name      string
	Connected bool
	LastSeen  time.Time
	Sent      int64 // since it connected
}

type Folder struct {
	ID, Path string
	Paused   bool
	Bytes    int64
	Scanning bool
	Err      string // the folder as a whole has stopped
	Unread   []FileError
	Remotes  []Remote
}

type FileError struct{ Path, Error string }

// Remote is one other device's copy of a folder
type Remote struct {
	Device                 *Device
	State                  string // valid, paused, notSharing, or unknown while it is not connected
	Items, Deletes         int    // that it does not have yet
	NeedBytes, GlobalBytes int64
}

type Snapshot struct {
	At      time.Time
	Devices []*Device
	Folders []Folder
}

func (c *client) snapshot(ctx context.Context) (Snapshot, error) {
	s := Snapshot{At: time.Now()}
	var me struct{ MyID string }
	var config struct {
		Devices []struct{ DeviceID, Name string }
		Folders []struct {
			ID, Path string
			Paused   bool
			Devices  []struct{ DeviceID string }
		}
	}
	var conns struct {
		Connections map[string]struct {
			Connected     bool
			OutBytesTotal int64
		}
	}
	var stats map[string]struct{ LastSeen time.Time }
	for path, into := range map[string]any{
		"/rest/system/status": &me, "/rest/config": &config,
		"/rest/system/connections": &conns, "/rest/stats/device": &stats,
	} {
		if err := c.get(ctx, path, into); err != nil {
			return s, err
		}
	}
	devices := map[string]*Device{}
	for _, d := range config.Devices {
		if d.DeviceID == me.MyID {
			continue
		}
		conn := conns.Connections[d.DeviceID]
		devices[d.DeviceID] = &Device{d.Name, conn.Connected, stats[d.DeviceID].LastSeen, conn.OutBytesTotal}
		s.Devices = append(s.Devices, devices[d.DeviceID])
	}
	for _, f := range config.Folders {
		folder := Folder{ID: f.ID, Path: f.Path, Paused: f.Paused}
		if !f.Paused {
			q := "?folder=" + url.QueryEscape(f.ID)
			var st struct {
				State, Error string
				Errors       int
				LocalBytes   int64
			}
			if err := c.get(ctx, "/rest/db/status"+q, &st); err != nil {
				return s, err
			}
			folder.Bytes, folder.Err = st.LocalBytes, st.Error
			folder.Scanning = strings.HasPrefix(st.State, "scan")
			if st.Errors > 0 {
				var e struct{ Errors []FileError }
				if err := c.get(ctx, "/rest/folder/errors"+q, &e); err != nil {
					return s, err
				}
				folder.Unread = e.Errors
			}
			for _, d := range f.Devices {
				if devices[d.DeviceID] == nil {
					continue
				}
				var done struct {
					RemoteState            string
					NeedItems, NeedDeletes int
					NeedBytes, GlobalBytes int64
				}
				if err := c.get(ctx, "/rest/db/completion"+q+"&device="+d.DeviceID, &done); err != nil {
					return s, err
				}
				folder.Remotes = append(folder.Remotes, Remote{
					devices[d.DeviceID], done.RemoteState, done.NeedItems, done.NeedDeletes, done.NeedBytes, done.GlobalBytes,
				})
			}
		}
		s.Folders = append(s.Folders, folder)
	}
	return s, nil
}

// Change is a file here that was written or deleted
type Change struct {
	ID   int
	Time time.Time
	Data struct{ Action, FolderID, Path, Type string }
}

// changes waits for what comes after the one with that ID, for as long as wait
func (c *client) changes(ctx context.Context, since int, wait time.Duration) ([]Change, error) {
	var out []Change
	err := c.get(ctx, fmt.Sprintf("/rest/events/disk?since=%d&limit=200&timeout=%d", since, int(wait.Seconds())), &out)
	return out, err
}

func (c *client) setPaused(ctx context.Context, folder string, paused bool) error {
	return c.do(ctx, http.MethodPatch, "/rest/config/folders/"+url.PathEscape(folder), fmt.Sprintf(`{"paused":%t}`, paused), nil)
}

// scan returns when every folder has been looked through
func (c *client) scan(ctx context.Context) error {
	return c.do(ctx, http.MethodPost, "/rest/db/scan", "", nil)
}
