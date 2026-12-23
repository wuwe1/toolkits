package main

import (
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

var came = time.Date(2026, 1, 2, 15, 4, 5, 0, time.Local)

func serve(t *testing.T) (dir string, ask func(method, path, body string, header ...string) *http.Response) {
	t.Helper()
	dir = t.TempDir()
	handler, err := newHandler(dir, func() time.Time { return came })
	if err != nil {
		t.Fatal(err)
	}
	site := httptest.NewServer(handler)
	t.Cleanup(site.Close)
	return dir, func(method, path, body string, header ...string) *http.Response {
		t.Helper()
		request, err := http.NewRequest(method, site.URL+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		for i := 0; i < len(header); i += 2 {
			request.Header.Set(header[i], header[i+1])
		}
		response, err := site.Client().Do(request)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { response.Body.Close() })
		return response
	}
}

func text(t *testing.T, r io.Reader) string {
	t.Helper()
	all, err := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	return string(all)
}

func write(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func names(t *testing.T, dir string) []string {
	t.Helper()
	found, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	all := []string{}
	for _, f := range found {
		all = append(all, f.Name())
	}
	return all
}

func TestWhatIsDroppedCanBeReadBack(t *testing.T) {
	dir, ask := serve(t)
	response := ask("PUT", "/inbox/%E7%85%A7%E7%89%87%201.jpg", "pixels", "Last-Modified", "Mon, 05 May 2025 01:02:03 GMT")
	if response.StatusCode != http.StatusCreated {
		t.Fatal(response.Status)
	}
	var kept received
	if err := json.NewDecoder(response.Body).Decode(&kept); err != nil {
		t.Fatal(err)
	}
	if want := (received{"20260102-150405-照片 1.jpg", 6}); kept != want {
		t.Fatalf("kept %v, want %v", kept, want)
	}
	if got := text(t, ask("GET", "/inbox/20260102-150405-%E7%85%A7%E7%89%87%201.jpg", "").Body); got != "pixels" {
		t.Fatalf("read %q", got)
	}
	info, err := os.Stat(filepath.Join(dir, inbox, kept.Name))
	if err != nil {
		t.Fatal(err)
	}
	if made := time.Date(2025, 5, 5, 1, 2, 3, 0, time.UTC); !info.ModTime().Equal(made) {
		t.Fatalf("made %v, want %v", info.ModTime(), made)
	}
}

func TestADropNeverReplacesAnother(t *testing.T) {
	dir, ask := serve(t)
	for _, body := range []string{"one", "two", "three"} {
		ask("PUT", "/inbox/a.txt", body)
	}
	for name, want := range map[string]string{"a.txt": "one", "a-2.txt": "two", "a-3.txt": "three"} {
		got, err := os.ReadFile(filepath.Join(dir, inbox, "20260102-150405-"+name))
		if err != nil || string(got) != want {
			t.Errorf("%s: %q, %v", name, got, err)
		}
	}
}

func TestAnUploadCutShortLeavesNothing(t *testing.T) {
	dir := t.TempDir()
	handler, err := newHandler(dir, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	site := httptest.NewServer(handler)
	connection, err := net.Dial("tcp", site.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.WriteString(connection, "PUT /inbox/a.txt HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\npart"); err != nil {
		t.Fatal(err)
	}
	if err := connection.(*net.TCPConn).CloseWrite(); err != nil {
		t.Fatal(err)
	}
	io.Copy(io.Discard, connection)
	connection.Close()
	site.Close() // waits for the request
	if left := names(t, filepath.Join(dir, inbox)); len(left) != 0 {
		t.Fatalf("left %v", left)
	}
}

func TestAStartClearsWhatCameHalf(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, inbox, ".X"+partial), "ha")
	write(t, filepath.Join(dir, inbox, ".mine"), "kept")
	if _, err := newHandler(dir, time.Now); err != nil {
		t.Fatal(err)
	}
	if left := names(t, filepath.Join(dir, inbox)); len(left) != 1 || left[0] != ".mine" {
		t.Errorf("left %v", left)
	}
}

func TestOnlyTheInboxTakesFiles(t *testing.T) {
	dir, ask := serve(t)
	write(t, filepath.Join(dir, "books", "a.txt"), "kept")
	for _, try := range [][2]string{
		{"PUT", "/books/a.txt"}, {"PUT", "/a.txt"}, {"PUT", "/inbox/"}, {"PUT", "/inbox/x/a.txt"},
		{"PUT", "/inbox/..%2Fbooks%2Fa.txt"}, {"PUT", "/inbox/20260102-150405-x%2F..%2F..%2Fbooks%2Fa.txt"},
		{"DELETE", "/books/a.txt"}, {"POST", "/inbox/a.txt"},
	} {
		if status := ask(try[0], try[1], "changed").StatusCode; status < 400 {
			t.Errorf("%s %s: %d", try[0], try[1], status)
		}
	}
	if got, _ := os.ReadFile(filepath.Join(dir, "books", "a.txt")); string(got) != "kept" {
		t.Errorf("a.txt is %q", got)
	}
	if left := names(t, filepath.Join(dir, inbox)); len(left) != 0 {
		t.Errorf("the inbox has %v", left)
	}
}

func TestNothingOutsideTheDirectoryIsRead(t *testing.T) {
	dir, ask := serve(t)
	outside := filepath.Join(t.TempDir(), "secret")
	write(t, outside, "secret")
	if err := os.Symlink(outside, filepath.Join(dir, "link")); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/link", "/..%2f..%2fetc%2fpasswd", "/%2fetc%2fpasswd"} {
		if response := ask("GET", path, ""); response.StatusCode == http.StatusOK {
			t.Errorf("%s: %s", path, text(t, response.Body))
		}
	}
}

func TestADirectoryIsListed(t *testing.T) {
	dir, ask := serve(t)
	write(t, filepath.Join(dir, "books", "C# & <b>.pdf"), "%PDF-")
	write(t, filepath.Join(dir, "books", ".hidden"), "")
	write(t, filepath.Join(dir, "books", "old", "a"), "")
	response := ask("GET", "/books", "")
	if response.Request.URL.Path != "/books/" {
		t.Errorf("at %s", response.Request.URL.Path)
	}
	var got []entry
	if err := json.NewDecoder(response.Body).Decode(&got); err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].Name != "C# & <b>.pdf" || got[0].Bytes != 5 || got[0].Dir || got[1].Name != "old" || !got[1].Dir {
		t.Errorf("%+v", got)
	}
	if kind := ask("GET", "/books/", "", "Accept", "text/html,*/*").Header.Get("Content-Type"); kind != "text/html; charset=utf-8" {
		t.Errorf("a browser gets %s", kind)
	}
}

func TestWhatIsNotThere(t *testing.T) {
	_, ask := serve(t)
	for accept, kind := range map[string]string{"text/html,*/*": "text/html", "*/*": "text/plain"} {
		response := ask("GET", "/gone/", "", "Accept", accept)
		if got := response.Header.Get("Content-Type"); response.StatusCode != http.StatusNotFound || !strings.HasPrefix(got, kind) {
			t.Errorf("%s: %s %s", accept, response.Status, got)
		}
	}
}

func TestANameThatSaysWhenKeepsIt(t *testing.T) {
	dir, ask := serve(t)
	ask("PUT", "/inbox/20251111-111111-talk.m4a", "sound")
	ask("PUT", "/inbox/20251111-111111-trip/day%201/a.jpg", "a")
	ask("PUT", "/inbox/20251111-111111-trip/b.jpg", "b")
	for name, want := range map[string]string{
		"20251111-111111-talk.m4a": "sound", "20251111-111111-trip/day 1/a.jpg": "a", "20251111-111111-trip/b.jpg": "b",
	} {
		if got, err := os.ReadFile(filepath.Join(dir, inbox, name)); err != nil || string(got) != want {
			t.Errorf("%s: %q, %v", name, got, err)
		}
	}
}

func TestTypes(t *testing.T) {
	dir, ask := serve(t)
	for name, want := range map[string]struct {
		content, kind string
		sandboxed     bool
	}{
		"a.html": {"<script>1</script>", "text/html; charset=utf-8", true},
		"a.svg":  {"<svg/>", "image/svg+xml", true},
		"page":   {"<!doctype html>", "text/html; charset=utf-8", true},
		"a.pdf":  {"%PDF-", "application/pdf", false},
		"a.md":   {"# 标题", "text/plain; charset=utf-8", false},
		"a.opus": {"OggS", "audio/ogg", false},
		"a.epub": {"PK", "application/epub+zip", false},
	} {
		write(t, filepath.Join(dir, name), want.content)
		response := ask("GET", "/"+name, "")
		if got := response.Header.Get("Content-Type"); got != want.kind {
			t.Errorf("%s is %s, want %s", name, got, want.kind)
		}
		if got := strings.HasPrefix(response.Header.Get("Content-Security-Policy"), "sandbox"); got != want.sandboxed {
			t.Errorf("%s: sandboxed %v", name, got)
		}
		if got := text(t, response.Body); got != want.content {
			t.Errorf("%s: %q", name, got)
		}
	}
}

func TestARecordingSentAgainIsKeptOnce(t *testing.T) {
	dir, ask := serve(t)
	id := "0F8FAD5B-D9CB-469F-A165-70867728950E"
	for _, want := range []int{http.StatusCreated, http.StatusOK} {
		response := ask("PUT", "/recordings/"+id, "sound")
		if got := text(t, response.Body); response.StatusCode != want || got != `{"id":"`+id+"\"}\n" {
			t.Errorf("%d %s", response.StatusCode, got)
		}
	}
	if got := names(t, filepath.Join(dir, inbox)); len(got) != 1 || got[0] != "20260102-150405-"+id+".m4a" {
		t.Errorf("kept %v", got)
	}
	if status := ask("PUT", "/recordings/*", "sound").StatusCode; status != http.StatusBadRequest {
		t.Errorf("an id of *: %d", status)
	}
}

func TestLongNamesAreCutBetweenCharacters(t *testing.T) {
	got := fit("20260102-150405-"+strings.Repeat("录", 200)+".m4a", 12)
	if want := "20260102-150405-" + strings.Repeat("录", 77) + "-12.m4a"; got != want || len(got) > 255 {
		t.Errorf("%d bytes: %s", len(got), got)
	}
}

func TestThisMachineIsTurnedAway(t *testing.T) {
	own := func() ([]net.Addr, error) {
		return []net.Addr{&net.IPNet{IP: net.ParseIP("100.64.0.1"), Mask: net.CIDRMask(32, 32)}}, nil
	}
	handler := fromOtherMachines(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}), own)
	for from, want := range map[string]int{
		"100.64.0.2": 200, "fd7a:115c:a1e0::2": 200, "100.64.0.1": 403, "127.0.0.1": 403, "": 403, "x": 403,
	} {
		request := httptest.NewRequest("GET", "/", nil)
		request.Header.Set("X-Forwarded-For", from)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != want {
			t.Errorf("%q: %d, want %d", from, response.Code, want)
		}
	}
}
