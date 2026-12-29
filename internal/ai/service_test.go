package ai

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type memoryVault map[string]string

func (v memoryVault) get(id string) (string, error) {
	s, ok := v[id]
	if !ok {
		return "", errors.New("missing")
	}
	return s, nil
}
func (v memoryVault) put(id, key string) error { v[id] = key; return nil }
func (v memoryVault) remove(id string) error   { delete(v, id); return nil }

type received struct {
	Model    string    `json:"model"`
	Messages []message `json:"messages"`
	Stream   bool      `json:"stream"`
	Auth     string    `json:"-"`
}
type mockText struct {
	mu       sync.Mutex
	mode     string
	requests []received
}

func (m *mockText) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/v1/chat/completions" {
		http.NotFound(w, r)
		return
	}
	var in received
	if json.NewDecoder(r.Body).Decode(&in) != nil {
		w.WriteHeader(400)
		return
	}
	in.Auth = r.Header.Get("Authorization")
	m.mu.Lock()
	m.requests = append(m.requests, in)
	mode := m.mode
	m.mu.Unlock()
	switch mode {
	case "auth":
		w.WriteHeader(401)
		fmt.Fprint(w, "SECRET-ECHO test-key private-story")
		return
	case "model":
		w.WriteHeader(404)
		fmt.Fprint(w, "SECRET-ECHO private-story")
		return
	case "timeout":
		select {
		case <-time.After(250 * time.Millisecond):
		case <-r.Context().Done():
		}
		return
	case "empty":
		fmt.Fprint(w, `{"choices":[{"message":{"content":"  "}}]}`)
		return
	case "broken":
		fmt.Fprint(w, "not json private-story")
		return
	case "redirect":
		http.Redirect(w, r, "http://127.0.0.1:1/", 302)
		return
	}
	if in.Stream {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"清晨\"}}]}\n\n")
		if mode == "disconnect" {
			return
		}
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"开场。\"}}]}\n\ndata: [DONE]\n\n")
		return
	}
	fmt.Fprint(w, `{"choices":[{"message":{"content":"连接正常。"}}]}`)
}
func (m *mockText) set(mode string) { m.mu.Lock(); defer m.mu.Unlock(); m.mode = mode }
func (m *mockText) all() []received {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]received(nil), m.requests...)
}
func call(t *testing.T, mux *http.ServeMux, method, path string, body any) (int, string) {
	t.Helper()
	var b []byte
	if body != nil {
		b, _ = json.Marshal(body)
	}
	r := httptest.NewRequest(method, path, bytes.NewReader(b))
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	return w.Code, w.Body.String()
}
func mustCall(t *testing.T, mux *http.ServeMux, method, path string, body any) string {
	t.Helper()
	code, out := call(t, mux, method, path, body)
	if code != 200 {
		t.Fatalf("%s %s: %d %s", method, path, code, out)
	}
	return out
}
func TestIsolatedCompatibleServices(t *testing.T) {
	local, remote := &mockText{}, &mockText{}
	ls, rs := httptest.NewServer(local), httptest.NewServer(remote)
	defer ls.Close()
	defer rs.Close()
	keys := memoryVault{}
	s := &service{cfg: settings{Profiles: []profile{}, Overrides: map[string]string{}}, file: filepath.Join(t.TempDir(), "profiles.json"), keys: keys, client: &http.Client{Timeout: 80 * time.Millisecond, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/ai/settings", s.settingsHandler)
	mux.HandleFunc("/api/ai/profiles", s.profileHandler)
	mux.HandleFunc("/api/ai/profiles/", s.profileHandler)
	mux.HandleFunc("/api/ai/test", s.testHandler)
	mux.HandleFunc("/api/ai/complete", s.completeHandler)
	add := func(name, url, model, kind, key string) profile {
		t.Helper()
		code, out := call(t, mux, "POST", "/api/ai/profiles", map[string]any{"name": name, "baseUrl": url + "/v1", "model": model, "kind": kind, "key": key})
		if code != 200 {
			t.Fatalf("create: %d %s; save diagnostic: %v", code, out, s.save())
		}
		return s.cfg.Profiles[len(s.cfg.Profiles)-1]
	}
	a := add("本机模拟", ls.URL, "local-test", "local", "")
	b := add("远程型模拟", rs.URL, "remote-test", "remote", "isolated-test-key")
	raw, e := os.ReadFile(s.file)
	if e != nil {
		t.Fatal(e)
	}
	if strings.Contains(string(raw), "isolated-test-key") {
		t.Fatal("key persisted in config")
	}
	public := mustCall(t, mux, "GET", "/api/ai/settings", nil)
	if strings.Contains(public, "isolated-test-key") {
		t.Fatal("key returned in settings")
	}
	mustCall(t, mux, "PUT", "/api/ai/settings", map[string]any{"default": a.ID, "overrides": map[string]string{"dialogue": b.ID}})
	mustCall(t, mux, "POST", "/api/ai/test", map[string]string{"profileId": a.ID})
	mustCall(t, mux, "POST", "/api/ai/test", map[string]string{"profileId": b.ID})
	for _, m := range append(local.all(), remote.all()...) {
		if len(m.Messages) != 1 || m.Messages[0].Content != "这是连接测试，请只回复：连接正常。" {
			t.Fatalf("test leaked content: %+v", m)
		}
	}
	// This is the exact text shown by the preview, including author corrections.
	preview := "【改前】\n她的手指发抖。\n\n【作者本轮说明】\n她还没看到邮戳。"
	payload := func(p profile, stream bool) map[string]any {
		return map[string]any{"profileId": p.ID, "target": map[string]string{"baseUrl": p.BaseURL, "model": p.Model, "kind": p.Kind}, "messages": []message{{Role: "user", Content: preview}}, "stream": stream}
	}
	stream := mustCall(t, mux, "POST", "/api/ai/complete", payload(b, true))
	if !strings.Contains(stream, "清晨") || !strings.Contains(stream, `"type":"done"`) {
		t.Fatalf("bad stream %s", stream)
	}
	got := remote.all()
	last := got[len(got)-1]
	if last.Model != "remote-test" || last.Auth != "Bearer isolated-test-key" || last.Messages[0].Content != preview {
		t.Fatalf("preview or target mismatch: %+v", last)
	}
	if s.cfg.Default != a.ID || s.cfg.Overrides["dialogue"] != b.ID {
		t.Fatal("temporary target changed defaults")
	}
	complete := mustCall(t, mux, "POST", "/api/ai/complete", payload(a, false))
	if !strings.Contains(complete, "连接正常") {
		t.Fatal(complete)
	}
	if len(local.all()) != 2 {
		t.Fatal("unexpected fallback or duplicate request")
	}
	for _, mode := range []string{"auth", "model", "timeout", "empty", "broken", "redirect"} {
		remote.set(mode)
		code, out := call(t, mux, "POST", "/api/ai/test", map[string]string{"profileId": b.ID})
		if code != 502 || strings.Contains(out, "SECRET-ECHO") || strings.Contains(out, "isolated-test-key") || strings.Contains(out, "private-story") {
			t.Fatalf("%s: %d %s", mode, code, out)
		}
	}
	remote.set("disconnect")
	stream = mustCall(t, mux, "POST", "/api/ai/complete", payload(b, true))
	if !strings.Contains(stream, "清晨") || !strings.Contains(stream, `"type":"error"`) || strings.Contains(stream, `"type":"done"`) {
		t.Fatalf("partial stream not preserved: %s", stream)
	}
	before := len(local.all())
	if len(remote.all()) < 3 {
		t.Fatal("missing remote requests")
	}
	remote.set("")
	bad := payload(b, true)
	bad["target"] = map[string]string{"baseUrl": b.BaseURL, "model": "changed", "kind": b.Kind}
	if code, _ := call(t, mux, "POST", "/api/ai/complete", bad); code != 409 {
		t.Fatal("changed target must be rejected")
	}
	if len(local.all()) != before {
		t.Fatal("unexpected fallback")
	}
	mustCall(t, mux, "DELETE", "/api/ai/profiles/"+b.ID, nil)
	if _, ok := keys[b.ID]; ok {
		t.Fatal("credential not deleted")
	}
	if code, out := call(t, mux, "POST", "/api/ai/complete", payload(b, true)); code != 400 || !strings.Contains(out, "重新选择") {
		t.Fatalf("deleted service: %d %s", code, out)
	}
	if len(local.all()) != before {
		t.Fatal("deleted service fell back")
	}
}
func TestMissingVaultNeverFallsBack(t *testing.T) {
	keys := memoryVault{}
	s := &service{cfg: settings{Profiles: []profile{{ID: "x", HasKey: true}}, Overrides: map[string]string{}}, keys: keys}
	_, _, msg := s.target("x")
	if !strings.Contains(msg, "凭据") {
		t.Fatal(msg)
	}
}

func TestProfileWriteFailureRestoresCredentialsAndConfiguration(t *testing.T) {
	keys := memoryVault{"existing": "old-fixture-key"}
	p := profile{ID: "existing", Name: "测试", BaseURL: "https://example.invalid/v1", Model: "test", Kind: "remote", HasKey: true}
	s := &service{cfg: settings{Profiles: []profile{p}, Default: p.ID, Overrides: map[string]string{"dialogue": p.ID}}, file: filepath.Join(t.TempDir(), "missing", "profiles.json"), keys: keys}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/ai/profiles", s.profileHandler)
	mux.HandleFunc("/api/ai/profiles/", s.profileHandler)
	body := map[string]any{"name": "修改", "baseUrl": p.BaseURL, "model": p.Model, "kind": p.Kind, "key": "new-fixture-key"}
	for _, op := range []string{"update", "delete", "create"} {
		method, path, request := "PUT", "/api/ai/profiles/existing", any(body)
		if op == "delete" {
			method, path, request = "DELETE", "/api/ai/profiles/existing", nil
		}
		if op == "create" {
			method, path = "POST", "/api/ai/profiles"
		}
		code, out := call(t, mux, method, path, request)
		if code != 500 || !strings.Contains(out, "恢复原设置") {
			t.Fatalf("%s: %d %s", op, code, out)
		}
		if len(keys) != 1 || keys["existing"] != "old-fixture-key" || len(s.cfg.Profiles) != 1 || s.cfg.Profiles[0] != p || s.cfg.Default != p.ID {
			t.Fatalf("%s did not restore configuration or vault", op)
		}
	}
}
