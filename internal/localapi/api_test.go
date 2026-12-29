package localapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"story-creator/internal/store"
)

func TestBooksSessionAndConflict(t *testing.T) {
	s, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	mux := http.NewServeMux()
	Register(mux, s, nil)
	call := func(method, path, body string, want int) []byte {
		t.Helper()
		req := httptest.NewRequest(method, path, bytes.NewBufferString(body))
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != want {
			t.Fatalf("%s %s: %d %s", method, path, rec.Code, rec.Body.String())
		}
		return rec.Body.Bytes()
	}
	var created store.Record
	if err = json.Unmarshal(call("POST", "/api/books", `{"title":"同名","draft":{"text":"第一句"}}`, 201), &created); err != nil {
		t.Fatal(err)
	}
	var id string
	if err = json.Unmarshal(created.Book["id"], &id); err != nil || id == "" {
		t.Fatal("missing id", err)
	}
	call("PUT", "/api/session", `{"lastBookId":"`+id+`"}`, 200)
	if got := string(call("GET", "/api/session", "", 200)); !bytes.Contains([]byte(got), []byte(id)) {
		t.Fatal(got)
	}
	call("PUT", "/api/session", `{"lastBookId":"missing"}`, 404)
	call("PUT", "/api/books/"+id, `{"version":1,"book":{"title":"同名","draft":{"text":"第二句"}}}`, 200)
	call("PUT", "/api/books/"+id, `{"version":1,"book":{"title":"旧稿"}}`, 409)
	if got := string(call("GET", "/api/books/"+id, "", 200)); !bytes.Contains([]byte(got), []byte("第二句")) {
		t.Fatal(got)
	}
	call("POST", "/api/books", `{} {}`, 400)
	call("POST", "/api/export", `{"format":"txt","content":"正文"}`, 400)
}

func TestGuard(t *testing.T) {
	handler := Guard("127.0.0.1:18740", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }))
	for _, tc := range []struct {
		host, origin, site string
		status             int
	}{
		{"127.0.0.1:18740", "", "", 204},
		{"127.0.0.1:18740", "http://127.0.0.1:18740", "same-origin", 204},
		{"evil.example", "", "", 403},
		{"127.0.0.1:18740", "https://evil.example", "cross-site", 403},
		{"127.0.0.1:18740", "", "cross-site", 403},
	} {
		req := httptest.NewRequest("GET", "http://"+tc.host+"/api/books", nil)
		req.Header.Set("Origin", tc.origin)
		req.Header.Set("Sec-Fetch-Site", tc.site)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != tc.status {
			t.Fatalf("%+v got %d", tc, rec.Code)
		}
	}
}
