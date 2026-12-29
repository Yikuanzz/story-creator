package localapi

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"path/filepath"
	"strings"

	"story-creator/internal/store"
)

type ExportRequest struct {
	Filename string `json:"filename"`
	Content  string `json:"content"`
	Format   string `json:"format"`
}

type ExportFunc func(ExportRequest) (bool, error)

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
func fail(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}
func decode(w http.ResponseWriter, r *http.Request, target any) bool {
	t, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || t != "application/json" {
		fail(w, 415, "请求必须为 JSON")
		return false
	}
	r.Body = http.MaxBytesReader(w, r.Body, 64<<20)
	d := json.NewDecoder(r.Body)
	if err = d.Decode(target); err != nil {
		fail(w, 400, "JSON 格式无效或内容过大")
		return false
	}
	var extra any
	if err = d.Decode(&extra); err != io.EOF {
		fail(w, 400, "JSON 包含额外内容")
		return false
	}
	return true
}

func Register(mux *http.ServeMux, s *store.Store, export ExportFunc) {
	mux.HandleFunc("GET /api/session", func(w http.ResponseWriter, r *http.Request) {
		id, err := s.LastBook()
		if err != nil {
			fail(w, 500, "读取工作台状态失败")
			return
		}
		writeJSON(w, 200, map[string]string{"lastBookId": id})
	})
	mux.HandleFunc("PUT /api/session", func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			LastBookID string `json:"lastBookId"`
		}
		if !decode(w, r, &request) {
			return
		}
		err := s.SetLastBook(request.LastBookID)
		if errors.Is(err, store.ErrNotFound) {
			fail(w, 404, "作品不存在")
			return
		}
		if err != nil {
			fail(w, 500, "保存工作台状态失败")
			return
		}
		writeJSON(w, 200, map[string]string{"lastBookId": request.LastBookID})
	})
	mux.HandleFunc("GET /api/config", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]bool{"desktop": export != nil})
	})
	mux.HandleFunc("GET /api/books", func(w http.ResponseWriter, r *http.Request) {
		list, err := s.List()
		if err != nil {
			fail(w, 500, "读取作品失败")
			return
		}
		writeJSON(w, 200, list)
	})
	mux.HandleFunc("POST /api/books", func(w http.ResponseWriter, r *http.Request) {
		var b store.Book
		if !decode(w, r, &b) {
			return
		}
		if b == nil {
			fail(w, 400, "作品必须为对象")
			return
		}
		record, err := s.Create(b)
		if err != nil {
			fail(w, 500, "创建作品失败")
			return
		}
		writeJSON(w, 201, record)
	})
	mux.HandleFunc("GET /api/books/{id}", func(w http.ResponseWriter, r *http.Request) {
		record, err := s.Get(r.PathValue("id"))
		if errors.Is(err, store.ErrNotFound) {
			fail(w, 404, "作品不存在")
			return
		}
		if err != nil {
			fail(w, 500, "读取作品失败")
			return
		}
		writeJSON(w, 200, record)
	})
	mux.HandleFunc("PUT /api/books/{id}", func(w http.ResponseWriter, r *http.Request) {
		var request store.Record
		if !decode(w, r, &request) {
			return
		}
		if request.Book == nil || request.Version < 1 {
			fail(w, 400, "缺少作品或版本号")
			return
		}
		record, err := s.Update(r.PathValue("id"), request.Version, request.Book)
		if errors.Is(err, store.ErrNotFound) {
			fail(w, 404, "作品不存在")
			return
		}
		if errors.Is(err, store.ErrConflict) {
			current, _ := s.Get(r.PathValue("id"))
			writeJSON(w, 409, map[string]any{"error": "作品已有更新，当前修改仍保留，请先处理版本冲突", "version": current.Version})
			return
		}
		if err != nil {
			fail(w, 500, "保存失败，请检查磁盘空间和目录权限")
			return
		}
		writeJSON(w, 200, record)
	})
	mux.HandleFunc("POST /api/export", func(w http.ResponseWriter, r *http.Request) {
		if export == nil {
			fail(w, 400, "浏览器模式请使用下载功能")
			return
		}
		var request ExportRequest
		if !decode(w, r, &request) {
			return
		}
		if (request.Format != "txt" && request.Format != "md") || strings.TrimSpace(request.Content) == "" {
			fail(w, 400, "请选择正文并指定文本或 Markdown 格式")
			return
		}
		request.Filename = filepath.Base(strings.ReplaceAll(request.Filename, "\\", "/"))
		if request.Filename == "." || request.Filename == "" {
			request.Filename = "正文." + request.Format
		}
		saved, err := export(request)
		if err != nil {
			fail(w, 500, "写入导出文件失败，请检查目标目录")
			return
		}
		writeJSON(w, 200, map[string]bool{"saved": saved})
	})
}

// Guard against DNS rebinding and requests initiated by other websites.
// Non-browser local clients can omit Origin. The listener must be loopback-only.
func Guard(host string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != host {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		if origin := r.Header.Get("Origin"); origin != "" && origin != "http://"+host {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		if site := r.Header.Get("Sec-Fetch-Site"); site == "cross-site" || site == "same-site" {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'")
		next.ServeHTTP(w, r)
	})
}
