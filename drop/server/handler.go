package main

import (
	"cmp"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"io"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const inbox = "inbox"

//go:embed page.js page.css
var assets embed.FS

//go:embed page.html
var pageHTML string

var page = template.Must(template.New("page").Funcs(template.FuncMap{"size": size}).Parse(pageHTML))

type entry struct {
	Name     string
	Href     string
	Dir      bool
	Bytes    int64
	Modified time.Time
}

type crumb struct{ Name, Href string }

type received struct {
	Name  string `json:"name"`
	Bytes int64  `json:"bytes"`
}

type server struct {
	root *os.Root
	now  func() time.Time
}

func newHandler(dir string, now func() time.Time) (http.Handler, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	if err := root.Mkdir(inbox, 0o770); err != nil && !errors.Is(err, fs.ErrExist) {
		return nil, err
	}
	s := &server{root, now}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{path...}", s.read)
	mux.Handle("GET /-/", http.StripPrefix("/-/", http.FileServerFS(assets)))
	// PUT, which a page of another site cannot send without asking first
	mux.HandleFunc("PUT /"+inbox+"/{name}", s.drop)
	mux.HandleFunc("PUT /recordings/{id}", s.recording)
	return mux, nil
}

// fromOtherMachines turns away the machine's own accounts, which may read less of the directory than
// the server does. tailscale serve says who asks, in a header it overwrites.
func fromOtherMachines(next http.Handler, own func() ([]net.Addr, error)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		from := net.ParseIP(r.Header.Get("X-Forwarded-For"))
		addresses, err := own()
		if from == nil || err != nil || from.IsLoopback() || slices.ContainsFunc(addresses, func(a net.Addr) bool {
			n, ok := a.(*net.IPNet)
			return ok && n.IP.Equal(from)
		}) {
			http.Error(w, "from this machine, read the files themselves", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *server) read(w http.ResponseWriter, r *http.Request) {
	name := path.Clean("/" + r.PathValue("path"))[1:]
	file, err := s.root.Open(cmp.Or(name, "."))
	if err != nil {
		fail(w, err)
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		fail(w, err)
		return
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if info.IsDir() {
		if !strings.HasSuffix(r.URL.Path, "/") {
			http.Redirect(w, r, (&url.URL{Path: "/" + name + "/"}).String(), http.StatusMovedPermanently)
			return
		}
		s.list(w, name, file)
		return
	}
	if !info.Mode().IsRegular() {
		fail(w, fs.ErrPermission)
		return
	}
	kind, err := contentType(name, file)
	if err != nil {
		fail(w, err)
		return
	}
	w.Header().Set("Content-Type", kind)
	// A page somebody else wrote runs as a site of its own, or it could read every other file. Not on
	// every type: Chrome shows no PDF in a sandbox
	if strings.Contains(kind, "html") || strings.Contains(kind, "xml") {
		w.Header().Set("Content-Security-Policy", "sandbox allow-scripts allow-popups")
	}
	http.ServeContent(w, r, name, info.ModTime(), file)
}

func contentType(name string, file io.ReadSeeker) (string, error) {
	switch ext := strings.ToLower(path.Ext(name)); ext {
	case ".md", ".jsonl", ".toml", ".yaml", ".yml", ".log", ".csv":
		return "text/plain; charset=utf-8", nil // to read, where a browser would download it
	default:
		if kind := mime.TypeByExtension(ext); kind != "" {
			return kind, nil
		}
	}
	head := make([]byte, 512)
	n, err := io.ReadFull(file, head)
	if err != nil && err != io.EOF && err != io.ErrUnexpectedEOF {
		return "", err
	}
	_, err = file.Seek(0, io.SeekStart)
	return http.DetectContentType(head[:n]), err
}

func (s *server) list(w http.ResponseWriter, name string, dir *os.File) {
	found, err := dir.ReadDir(-1)
	if err != nil {
		fail(w, err)
		return
	}
	entries := []entry{}
	for _, f := range found {
		info, err := f.Info()
		if err != nil || strings.HasPrefix(f.Name(), ".") {
			continue
		}
		href := url.URL{Path: "./" + f.Name()}
		if f.IsDir() {
			href.Path += "/"
		}
		entries = append(entries, entry{f.Name(), href.String(), f.IsDir(), info.Size(), info.ModTime()})
	}
	slices.SortFunc(entries, func(a, b entry) int {
		if name == inbox { // what came last first; its names begin with the time
			return strings.Compare(b.Name, a.Name)
		}
		if a.Dir != b.Dir {
			if a.Dir {
				return -1
			}
			return 1
		}
		return strings.Compare(a.Name, b.Name)
	})
	crumbs, href := []crumb{}, "/"
	for part := range strings.SplitSeq(name, "/") {
		if part != "" {
			href += part + "/"
			crumbs = append(crumbs, crumb{part, (&url.URL{Path: href}).String()})
		}
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
	if err := page.Execute(w, map[string]any{"Path": name, "Crumbs": crumbs, "Entries": entries}); err != nil {
		log.Print(err)
	}
}

// drop keeps a file under the time it came and the name it had
func (s *server) drop(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name == "" || !utf8.ValidString(name) || strings.ContainsAny(name, "/\x00") {
		http.Error(w, "not a file name", http.StatusBadRequest)
		return
	}
	s.keep(w, r, name, func(kept received) any { return kept })
}

var uuid = regexp.MustCompile(`^[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$`)

// recording is where the iPhone app sends. It sends again under the same id until it hears back
func (s *server) recording(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !uuid.MatchString(id) {
		http.Error(w, "not an id", http.StatusBadRequest)
		return
	}
	receipt := map[string]string{"id": id}
	name := id + ".m4a"
	if had, _ := fs.Glob(s.root.FS(), inbox+"/*-"+name); len(had) > 0 {
		reply(w, http.StatusOK, receipt)
		return
	}
	s.keep(w, r, name, func(received) any { return receipt })
}

func (s *server) keep(w http.ResponseWriter, r *http.Request, name string, receipt func(received) any) {
	stamp := s.now().Format("20060102-150405-")
	partial := path.Join(inbox, "."+stamp+strconv.FormatInt(time.Now().UnixNano(), 36)+".part")
	file, err := s.root.OpenFile(partial, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o660)
	if err != nil {
		fail(w, err)
		return
	}
	defer s.root.Remove(partial)
	defer file.Close()
	bytes, err := io.Copy(file, r.Body)
	if err == nil {
		err = file.Sync()
	}
	if err == nil {
		err = file.Close()
	}
	if err != nil {
		fail(w, err)
		return
	}
	// When a photo or a recording was made is often written nowhere else
	if made, err := http.ParseTime(r.Header.Get("Last-Modified")); err == nil {
		if err := s.root.Chtimes(partial, made, made); err != nil {
			fail(w, err)
			return
		}
	}
	for n := 1; ; n++ {
		kept := fit(stamp, name, n)
		// Link, unlike rename, never replaces a file
		err := s.root.Link(partial, path.Join(inbox, kept))
		if errors.Is(err, fs.ErrExist) {
			continue
		}
		if err != nil {
			fail(w, err)
			return
		}
		reply(w, http.StatusCreated, receipt(received{kept, bytes}))
		return
	}
}

// fit makes the nth name to try, in the 255 bytes a file system takes, extension kept
func fit(stamp, name string, n int) string {
	ext := filepath.Ext(name)
	if len(ext) > 16 {
		ext = ""
	}
	stem := strings.TrimSuffix(name, ext)
	if n > 1 {
		ext = "-" + strconv.Itoa(n) + ext
	}
	for len(stamp)+len(stem)+len(ext) > 255 {
		_, last := utf8.DecodeLastRuneInString(stem)
		stem = stem[:len(stem)-last]
	}
	return stamp + stem + ext
}

func reply(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(body); err != nil {
		log.Print(err)
	}
}

func fail(w http.ResponseWriter, err error) {
	status := http.StatusInternalServerError
	switch {
	case errors.Is(err, fs.ErrNotExist):
		status = http.StatusNotFound
	case errors.Is(err, fs.ErrPermission):
		status = http.StatusForbidden
	default:
		log.Print(err)
	}
	http.Error(w, http.StatusText(status), status)
}

func size(bytes int64) string {
	value, unit := float64(bytes), 0
	for value >= 1000 && unit < 4 {
		value, unit = value/1000, unit+1
	}
	if unit == 0 {
		return fmt.Sprintf("%d B", bytes)
	}
	return fmt.Sprintf("%.1f %cB", value, " kMGT"[unit])
}
