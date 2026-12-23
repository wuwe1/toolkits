package main

import (
	"cmp"
	"crypto/rand"
	"embed"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	inbox   = "inbox"
	partial = ".drop-part"
)

//go:embed page.js page.css icon.svg icon.png app.webmanifest
var assets embed.FS

//go:embed page.html
var page []byte

// entry is what page/browse.ts reads of a file
type entry struct {
	Name     string    `json:"name"`
	Dir      bool      `json:"dir"`
	Bytes    int64     `json:"bytes"`
	Modified time.Time `json:"modified"`
}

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
	// What came half when the server last stopped: whoever sent it sends it again, whole
	halves, err := fs.Glob(root.FS(), inbox+"/.*"+partial)
	if err != nil {
		return nil, err
	}
	for _, half := range halves {
		if err := root.Remove(half); err != nil {
			return nil, err
		}
	}
	s := &server{root, now}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{path...}", s.read)
	mux.Handle("GET /-/", http.StripPrefix("/-/", http.FileServerFS(assets)))
	// PUT, which a page of another site cannot send without asking first
	mux.HandleFunc("PUT /"+inbox+"/{path...}", s.drop)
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
	if errors.Is(err, fs.ErrNotExist) && browser(r) {
		show(w, http.StatusNotFound) // the page says so, with the way back
		return
	}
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
		s.list(w, r, file)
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

// What Go does not know without the system's list, or a browser would download and not show
var kinds = map[string]string{
	".csv": "text/plain; charset=utf-8", ".jsonl": "text/plain; charset=utf-8", ".log": "text/plain; charset=utf-8",
	".md": "text/plain; charset=utf-8", ".toml": "text/plain; charset=utf-8", ".tsv": "text/plain; charset=utf-8",
	".yaml": "text/plain; charset=utf-8", ".yml": "text/plain; charset=utf-8",
	".epub": "application/epub+zip", ".heic": "image/heic",
	".flac": "audio/flac", ".m4a": "audio/mp4", ".mp3": "audio/mpeg", ".opus": "audio/ogg", ".wav": "audio/wav",
	".mov": "video/quicktime", ".mp4": "video/mp4",
	".webmanifest": "application/manifest+json",
}

func init() {
	for ext, kind := range kinds {
		if err := mime.AddExtensionType(ext, kind); err != nil {
			panic(err)
		}
	}
}

func contentType(name string, file io.ReadSeeker) (string, error) {
	if kind := mime.TypeByExtension(strings.ToLower(path.Ext(name))); kind != "" {
		return kind, nil
	}
	head := make([]byte, 512)
	n, err := io.ReadFull(file, head)
	if err != nil && err != io.EOF && err != io.ErrUnexpectedEOF {
		return "", err
	}
	_, err = file.Seek(0, io.SeekStart)
	return http.DetectContentType(head[:n]), err
}

func browser(r *http.Request) bool { return strings.Contains(r.Header.Get("Accept"), "text/html") }

func show(w http.ResponseWriter, status int) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
	w.WriteHeader(status)
	if _, err := w.Write(page); err != nil {
		log.Print(err)
	}
}

// list answers a browser with the page, which asks again for the entries; anything else gets those
func (s *server) list(w http.ResponseWriter, r *http.Request, dir *os.File) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Vary", "Accept")
	if browser(r) {
		show(w, http.StatusOK)
		return
	}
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
		entries = append(entries, entry{f.Name(), f.IsDir(), info.Size(), info.ModTime()})
	}
	slices.SortFunc(entries, func(a, b entry) int { return strings.Compare(a.Name, b.Name) })
	reply(w, http.StatusOK, entries)
}

// A name that says when it was: the rule for everything that happened once
var stamped = regexp.MustCompile(`^\d{8}-\d{6}-.`)

// drop keeps a file under the time it came and the name it had. A recording already says when it
// began, and so does a folder, whose files come one by one: those keep their name
func (s *server) drop(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("path")
	folder := strings.Contains(name, "/")
	// Escaped, a slash or a dot reaches here as sent: only a path already plain is taken
	if !fs.ValidPath(name) || name == "." || strings.ContainsRune(name, 0) || folder && !stamped.MatchString(name) {
		http.Error(w, "not a file name", http.StatusBadRequest)
		return
	}
	if folder {
		if err := s.root.MkdirAll(path.Join(inbox, path.Dir(name)), 0o770); err != nil {
			fail(w, err)
			return
		}
	} else if !stamped.MatchString(name) {
		name = s.now().Format("20060102-150405-") + name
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
	if had, _ := fs.Glob(s.root.FS(), inbox+"/*-"+id+".m4a"); len(had) > 0 {
		reply(w, http.StatusOK, receipt)
		return
	}
	s.keep(w, r, s.now().Format("20060102-150405-")+id+".m4a", func(received) any { return receipt })
}

func (s *server) keep(w http.ResponseWriter, r *http.Request, name string, receipt func(received) any) {
	half := path.Join(inbox, "."+rand.Text()+partial)
	file, err := s.root.OpenFile(half, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o660)
	if err != nil {
		fail(w, err)
		return
	}
	defer s.root.Remove(half)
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
		if err := s.root.Chtimes(half, made, made); err != nil {
			fail(w, err)
			return
		}
	}
	for n := 1; ; n++ {
		kept := path.Join(path.Dir(name), fit(path.Base(name), n))
		// Link, unlike rename, never replaces a file
		err := s.root.Link(half, path.Join(inbox, kept))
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
func fit(name string, n int) string {
	ext := path.Ext(name)
	if len(ext) > 16 {
		ext = ""
	}
	stem := strings.TrimSuffix(name, ext)
	if n > 1 {
		ext = "-" + strconv.Itoa(n) + ext
	}
	for len(stem)+len(ext) > 255 {
		_, last := utf8.DecodeLastRuneInString(stem)
		stem = stem[:len(stem)-last]
	}
	return stem + ext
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
