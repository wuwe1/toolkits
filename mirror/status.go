package main

import (
	"fmt"
	"os"
	"strings"
	"time"
)

type Kind int

const (
	Synced Kind = iota
	Sending
	Checking // looking for what has changed
	Waiting  // the other device is away and has not got everything
	Paused
	Broken
)

type Status struct {
	Kind Kind
	Text string
	Done float64 // while Sending, 0 to 1
	Left int64   // bytes
	Why  []string
}

// status is the worst of what holds for the folder: what has stopped comes before what is on its way
func (f Folder) status() Status {
	if f.Paused {
		return Status{Kind: Paused, Text: "已暂停"}
	}
	switch {
	case f.Err == "":
	case f.Err == "folder path missing":
		return Status{Kind: Broken, Text: "停了", Why: []string{"文件夹不见了。另一边没有删，放回 " + tilde(f.Path) + " 就继续"}}
	case strings.HasPrefix(f.Err, "folder marker missing"):
		return Status{Kind: Broken, Text: "停了", Why: []string{"里面的 .stfolder 不见了，文件夹可能被换掉或清空了。另一边没有删"}}
	default:
		return Status{Kind: Broken, Text: "停了", Why: []string{f.Err}}
	}
	if n := len(f.Unread); n > 0 {
		s := Status{Kind: Broken, Text: fmt.Sprintf("%d 个文件读不了", n)}
		for i, e := range f.Unread {
			if i == 3 {
				s.Why = append(s.Why, fmt.Sprintf("还有 %d 个", n-i))
				break
			}
			s.Why = append(s.Why, e.Path+"  "+reason(e.Error))
		}
		return s
	}
	worst := Status{Kind: Synced, Text: "已同步"}
	for _, r := range f.Remotes {
		s := r.status()
		if s.Kind > worst.Kind || s.Left > worst.Left {
			worst = s
		}
	}
	if worst.Kind == Synced && f.Scanning {
		return Status{Kind: Checking, Text: "正在检查"}
	}
	return worst
}

func (r Remote) status() Status {
	missing := r.Items + r.Deletes
	switch {
	case r.State == "notSharing":
		return Status{Kind: Broken, Text: "停了", Why: []string{r.Device.Name + " 上没有配这个文件夹"}}
	case missing == 0:
		return Status{Kind: Synced, Text: "已同步"}
	case r.State == "paused":
		return Status{Kind: Waiting, Text: fmt.Sprintf("%s 那边暂停了，差 %d 个文件", r.Device.Name, missing), Left: r.NeedBytes}
	case !r.Device.Connected:
		return Status{Kind: Waiting, Text: fmt.Sprintf("等 %s，差 %d 个文件", r.Device.Name, missing), Left: r.NeedBytes}
	}
	done := 1.0
	if r.GlobalBytes > 0 {
		done = 1 - float64(r.NeedBytes)/float64(r.GlobalBytes)
	}
	return Status{Kind: Sending, Text: fmt.Sprintf("正在传，差 %d 个文件", missing), Done: done, Left: r.NeedBytes}
}

func size(n int64) string {
	const units = "KMGT"
	if n < 1000 {
		return fmt.Sprintf("%d B", n)
	}
	v, i := float64(n)/1000, 0
	for v >= 999.5 && i < len(units)-1 {
		v, i = v/1000, i+1
	}
	if v < 9.95 {
		return fmt.Sprintf("%.1f %cB", v, units[i])
	}
	return fmt.Sprintf("%.0f %cB", v, units[i])
}

func ago(t, now time.Time) string {
	switch d := now.Sub(t); {
	case d < time.Minute:
		return "刚刚"
	case d < time.Hour:
		return fmt.Sprintf("%d 分钟前", int(d.Minutes()))
	case d < 24*time.Hour:
		return fmt.Sprintf("%d 小时前", int(d.Hours()))
	default:
		return fmt.Sprintf("%d 天前", int(d.Hours()/24))
	}
}

func remaining(left int64, rate float64) string {
	if rate < 1000 {
		return ""
	}
	switch d := time.Duration(float64(left) / rate * float64(time.Second)); {
	case d < time.Minute:
		return "不到 1 分钟"
	case d < time.Hour:
		return fmt.Sprintf("还剩 %d 分钟", int(d.Minutes())+1)
	default:
		return fmt.Sprintf("还剩 %.1f 小时", d.Hours())
	}
}

// reason is the end of an error that names each step on the way to it
func reason(err string) string {
	last := err[strings.LastIndex(err, ": ")+1:]
	if last = strings.TrimSpace(last); last == "permission denied" {
		return "没有权限"
	}
	return last
}

func tilde(path string) string {
	if home, err := os.UserHomeDir(); err == nil {
		if rest, ok := strings.CutPrefix(path, home+"/"); ok {
			return "~/" + rest
		}
	}
	return path
}
