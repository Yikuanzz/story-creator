// Package ai provides explicit, user-initiated access to configured text services.
package ai

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

type profile struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	BaseURL string `json:"baseUrl"`
	Model   string `json:"model"`
	Kind    string `json:"kind"`
	HasKey  bool   `json:"hasKey"`
}
type settings struct {
	Profiles  []profile         `json:"profiles"`
	Default   string            `json:"default"`
	Overrides map[string]string `json:"overrides"`
}
type vault interface {
	get(string) (string, error)
	put(string, string) error
	remove(string) error
}
type service struct {
	mu     sync.Mutex
	cfg    settings
	file   string
	keys   vault
	client *http.Client
}
type message struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

// Register adds the local API. Credentials are kept in the current user's OS vault.
func Register(mux *http.ServeMux, dataDir string) error {
	if err := os.MkdirAll(dataDir, 0700); err != nil {
		return err
	}
	s := &service{file: filepath.Join(dataDir, "ai-profiles.json"), keys: systemVault{}, client: &http.Client{Timeout: 5 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	s.cfg = settings{Profiles: []profile{}, Overrides: map[string]string{}}
	b, err := os.ReadFile(s.file)
	if err == nil {
		if err = json.Unmarshal(b, &s.cfg); err != nil {
			return err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if s.cfg.Overrides == nil {
		s.cfg.Overrides = map[string]string{}
	}
	if s.cfg.Profiles == nil {
		s.cfg.Profiles = []profile{}
	}
	mux.HandleFunc("/api/ai/settings", s.settingsHandler)
	mux.HandleFunc("/api/ai/profiles", s.profileHandler)
	mux.HandleFunc("/api/ai/profiles/", s.profileHandler)
	mux.HandleFunc("/api/ai/test", s.testHandler)
	mux.HandleFunc("/api/ai/discover", s.discoverHandler)
	mux.HandleFunc("/api/ai/complete", s.completeHandler)
	return nil
}

// discoverHandler queries the current form's endpoint without persisting credentials.
func (s *service) discoverHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		fail(w, 405, "方法不支持")
		return
	}
	var input struct {
		ProfileID string `json:"profileId"`
		BaseURL   string `json:"baseUrl"`
		Kind      string `json:"kind"`
		Key       string `json:"key"`
		ClearKey  bool   `json:"clearKey"`
		Model     string `json:"model"`
		Operation string `json:"operation"`
	}
	if !decode(w, r, &input) {
		return
	}
	address := strings.TrimRight(strings.TrimSpace(input.BaseURL), "/")
	p := profile{Name: "连接检查", Model: input.Model, BaseURL: address, Kind: input.Kind}
	if input.Operation == "models" {
		p.Model = "discovery"
	}
	if !validProfile(p) || len(input.Key) > 2560 || strings.ContainsAny(input.Key, "\r\n") {
		fail(w, 400, "请填写有效地址、服务类型和所需模型名")
		return
	}
	key := input.Key
	if key == "" && !input.ClearKey && input.ProfileID != "" {
		s.mu.Lock()
		saved, ok := s.find(input.ProfileID)
		if ok && saved.HasKey && saved.BaseURL == address {
			var err error
			key, err = s.keys.get(saved.ID)
			if err != nil {
				s.mu.Unlock()
				fail(w, 400, "系统凭据不可用，请重新填写密钥")
				return
			}
		}
		s.mu.Unlock()
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if input.Operation == "test" {
		s.checkConnection(ctx, w, p, key)
		return
	}
	if input.Operation != "models" {
		fail(w, 400, "操作无效")
		return
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, modelBase(address)+"/models", nil)
	if err != nil {
		fail(w, 400, "地址无效")
		return
	}
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	start := time.Now()
	res, err := s.client.Do(req)
	if err != nil {
		fail(w, 502, connectionError(err))
		return
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		fail(w, 502, serviceError(res.StatusCode))
		return
	}
	var list struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&list) != nil || list.Data == nil {
		fail(w, 502, "模型列表格式不兼容")
		return
	}
	ids := []string{}
	seen := map[string]bool{}
	for _, model := range list.Data {
		if model.ID != "" && len(model.ID) <= 256 && !seen[model.ID] {
			ids = append(ids, model.ID)
			seen[model.ID] = true
		}
	}
	sort.Strings(ids)
	reply(w, 200, map[string]any{"models": ids, "elapsedMs": time.Since(start).Milliseconds()})
}
func reply(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func fail(w http.ResponseWriter, status int, msg string) {
	reply(w, status, map[string]string{"error": msg})
}
func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 4<<20)
	d := json.NewDecoder(r.Body)
	if d.Decode(v) != nil {
		fail(w, 400, "请求格式无效")
		return false
	}
	return true
}
func (s *service) save() error {
	b, e := json.MarshalIndent(s.cfg, "", "  ")
	if e != nil {
		return e
	}
	tmp := s.file + ".tmp"
	if e = os.WriteFile(tmp, b, 0600); e != nil {
		return e
	}
	return os.Rename(tmp, s.file)
}
func cloneSettings(c settings) settings {
	n := c
	n.Profiles = append([]profile(nil), c.Profiles...)
	n.Overrides = make(map[string]string, len(c.Overrides))
	for k, v := range c.Overrides {
		n.Overrides[k] = v
	}
	return n
}

// commitProfiles keeps the previous configuration and credential if a write fails.
// key == nil means leave the credential alone, and an empty key removes it.
func (s *service) commitProfiles(next settings, id string, key *string) string {
	old := s.cfg
	oldKey, hadKey := "", false
	if key != nil {
		if p, ok := s.find(id); ok && p.HasKey {
			var err error
			oldKey, err = s.keys.get(id)
			hadKey = err == nil
			if !hadKey && *key == "" {
				return "系统凭据不可用，请重新配置密钥"
			}
		}
		var err error
		if *key != "" {
			err = s.keys.put(id, *key)
		} else if hadKey {
			err = s.keys.remove(id)
		}
		if err != nil {
			return "系统凭据更新失败，请检查凭据管理器"
		}
	}
	s.cfg = next
	if err := s.save(); err != nil {
		s.cfg = old
		if key != nil {
			var rollback error
			if hadKey {
				rollback = s.keys.put(id, oldKey)
			} else if *key != "" {
				rollback = s.keys.remove(id)
			}
			if rollback != nil {
				return "配置保存失败，凭据恢复也失败，请重新配置该服务"
			}
		}
		return "配置保存失败，已恢复原设置"
	}
	return ""
}
func (s *service) find(id string) (profile, bool) {
	for _, p := range s.cfg.Profiles {
		if p.ID == id {
			return p, true
		}
	}
	return profile{}, false
}
func (s *service) settingsHandler(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch r.Method {
	case "GET":
		reply(w, 200, s.cfg)
	case "PUT":
		var v struct {
			Default   string            `json:"default"`
			Overrides map[string]string `json:"overrides"`
		}
		if !decode(w, r, &v) {
			return
		}
		if v.Default != "" {
			if _, ok := s.find(v.Default); !ok {
				fail(w, 400, "默认服务不存在")
				return
			}
		}
		for k, id := range v.Overrides {
			if k != "organize" && k != "draft" && k != "dialogue" && k != "research" {
				fail(w, 400, "用途无效")
				return
			}
			if id != "" && id != s.cfg.Overrides[k] {
				if _, ok := s.find(id); !ok {
					fail(w, 400, "指定服务不存在")
					return
				}
			}
		}
		old := s.cfg
		s.cfg.Default = v.Default
		s.cfg.Overrides = v.Overrides
		if e := s.save(); e != nil {
			s.cfg = old
			fail(w, 500, "配置保存失败")
			return
		}
		reply(w, 200, s.cfg)
	default:
		fail(w, 405, "方法不支持")
	}
}
func validProfile(p profile) bool {
	u, e := url.Parse(p.BaseURL)
	if e != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || strings.TrimSpace(p.Name) == "" || strings.TrimSpace(p.Model) == "" || len(p.Model) > 256 || len(p.Name) > 128 {
		return false
	}
	ip := net.ParseIP(u.Hostname())
	local := strings.EqualFold(u.Hostname(), "localhost") || (ip != nil && ip.IsLoopback())
	if p.Kind == "local" {
		return local && (u.Scheme == "http" || u.Scheme == "https")
	}
	return p.Kind == "remote" && (u.Scheme == "https" || (local && u.Scheme == "http"))
}
func (s *service) profileHandler(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	id := strings.TrimPrefix(r.URL.Path, "/api/ai/profiles/")
	if r.URL.Path == "/api/ai/profiles" {
		id = ""
	}
	if r.Method == "DELETE" && id != "" {
		p, ok := s.find(id)
		if !ok {
			fail(w, 404, "服务不存在")
			return
		}
		next := cloneSettings(s.cfg)
		for i, x := range next.Profiles {
			if x.ID == id {
				next.Profiles = append(next.Profiles[:i], next.Profiles[i+1:]...)
				break
			}
		}
		if next.Default == id {
			next.Default = ""
		} /* Keep missing overrides so an explicit assignment never silently falls back. */
		var key *string
		if p.HasKey {
			empty := ""
			key = &empty
		}
		if msg := s.commitProfiles(next, id, key); msg != "" {
			fail(w, 500, msg)
			return
		}
		reply(w, 200, s.cfg)
		return
	}
	if !((r.Method == "POST" && id == "") || (r.Method == "PUT" && id != "")) {
		fail(w, 405, "方法不支持")
		return
	}
	var v struct {
		profile
		Key        string `json:"key"`
		ClearKey   bool   `json:"clearKey"`
		SetDefault bool   `json:"setDefault"`
	}
	if !decode(w, r, &v) {
		return
	}
	p := v.profile
	p.BaseURL = strings.TrimRight(strings.TrimSpace(p.BaseURL), "/")
	p.Name = strings.TrimSpace(p.Name)
	p.Model = strings.TrimSpace(p.Model)
	if !validProfile(p) {
		fail(w, 400, "请填写有效名称、模型及地址。本机服务须使用回环地址，远程服务须使用 HTTPS")
		return
	}
	old, exists := s.find(id)
	if id != "" && !exists {
		fail(w, 404, "服务不存在")
		return
	}
	if id == "" {
		b := make([]byte, 16)
		if _, e := rand.Read(b); e != nil {
			fail(w, 500, "无法创建服务")
			return
		}
		id = hex.EncodeToString(b)
	}
	p.ID = id
	p.HasKey = old.HasKey
	if exists && old.HasKey && old.BaseURL != p.BaseURL && v.Key == "" && !v.ClearKey {
		fail(w, 400, "地址变更后请重新输入密钥或清除旧密钥")
		return
	}
	var key *string
	if v.Key != "" {
		if len(v.Key) > 2560 || strings.ContainsAny(v.Key, "\r\n") {
			fail(w, 400, "密钥格式无效")
			return
		}
		key = &v.Key
		p.HasKey = true
	} else if v.ClearKey && p.HasKey {
		empty := ""
		key = &empty
		p.HasKey = false
	}
	next := cloneSettings(s.cfg)
	if exists {
		for i := range next.Profiles {
			if next.Profiles[i].ID == id {
				next.Profiles[i] = p
				break
			}
		}
	} else {
		next.Profiles = append(next.Profiles, p)
	}
	if v.SetDefault {
		next.Default = id
	}
	if msg := s.commitProfiles(next, id, key); msg != "" {
		fail(w, 500, msg)
		return
	}
	reply(w, 200, s.cfg)
}
func (s *service) target(id string) (profile, string, string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.find(id)
	if !ok {
		return p, "", "指定服务不存在，请重新选择"
	}
	key := ""
	if p.HasKey {
		var e error
		key, e = s.keys.get(id)
		if e != nil {
			return p, "", "系统凭据不可用，请重新配置密钥"
		}
	}
	return p, key, ""
}
func modelBase(address string) string {
	base := strings.TrimRight(strings.TrimSpace(address), "/")
	if strings.HasSuffix(base, "/chat/completions") {
		return strings.TrimSuffix(base, "/chat/completions")
	}
	return strings.TrimSuffix(base, "/models")
}
func endpoint(base string) string {
	return modelBase(base) + "/chat/completions"
}
func (s *service) request(ctx context.Context, p profile, key string, m []message, stream bool) (*http.Response, string) {
	b, _ := json.Marshal(map[string]any{"model": p.Model, "messages": m, "stream": stream})
	req, e := http.NewRequestWithContext(ctx, "POST", endpoint(p.BaseURL), bytes.NewReader(b))
	if e != nil {
		return nil, "服务地址无效"
	}
	req.Header.Set("Content-Type", "application/json")
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	res, e := s.client.Do(req)
	if e != nil {
		return nil, connectionError(e)
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		res.Body.Close()
		return nil, serviceError(res.StatusCode)
	}
	return res, ""
}

// Never forward provider bodies or transport errors, which may contain credentials or user text.
func connectionError(err error) string {
	if errors.Is(err, context.DeadlineExceeded) {
		return "等待服务超时，请稍后重试或缩短发送内容"
	}
	if errors.Is(err, context.Canceled) {
		return "请求已停止"
	}
	return "无法连接模型服务，请检查网络和服务地址"
}

func serviceError(status int) string {
	var detail string
	switch status {
	case 400, 422:
		detail = "请检查模型 ID、发送长度与接口兼容性"
	case 401, 403:
		detail = "请检查密钥及模型访问权限"
	case 402:
		detail = "请检查服务余额或可用额度"
	case 404:
		detail = "模型或接口不可用，请核对地址和模型 ID"
	case 408, 504:
		detail = "模型服务超时，请稍后重试"
	case 413:
		detail = "发送内容过长，请缩小选区或减少前文"
	case 429:
		detail = "已触发限流或额度限制，请稍后重试或检查额度"
	case 500, 502, 503:
		detail = "模型服务暂时不可用，请稍后重试"
	default:
		detail = "服务拒绝请求，请核对配置"
	}
	return fmt.Sprintf("%s（HTTP %d）", detail, status)
}

type responseChunk struct {
	Error   json.RawMessage `json:"error"`
	Choices []struct {
		Message message `json:"message"`
		Delta   message `json:"delta"`
		Finish  *string `json:"finish_reason"`
	} `json:"choices"`
}

func (c responseChunk) problem() string {
	if len(c.Error) > 0 && string(c.Error) != "null" {
		return "模型服务返回错误，请核对模型和额度后重试"
	}
	if len(c.Choices) > 0 && c.Choices[0].Finish != nil {
		switch *c.Choices[0].Finish {
		case "length":
			return "输出达到服务长度上限，请缩小范围后重试"
		case "content_filter":
			return "服务中止了输出，请检查发送内容"
		}
	}
	return ""
}

func readCompletion(body io.Reader) (string, string) {
	var c responseChunk
	if err := json.NewDecoder(io.LimitReader(body, 16<<20)).Decode(&c); err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return "", connectionError(err)
		}
		return "", "服务返回无效响应，请核对接口地址和协议"
	}
	problem := c.problem()
	if len(c.Choices) == 0 || strings.TrimSpace(c.Choices[0].Message.Content) == "" {
		if problem == "" {
			problem = "服务没有返回正文，请核对模型是否支持文本对话"
		}
		return "", problem
	}
	return c.Choices[0].Message.Content, problem
}

func (s *service) testHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		fail(w, 405, "方法不支持")
		return
	}
	var v struct {
		ID string `json:"profileId"`
	}
	if !decode(w, r, &v) {
		return
	}
	p, key, msg := s.target(v.ID)
	if msg != "" {
		fail(w, 400, msg)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	s.checkConnection(ctx, w, p, key)
}

func (s *service) checkConnection(ctx context.Context, w http.ResponseWriter, p profile, key string) {
	start := time.Now()
	res, msg := s.request(ctx, p, key, []message{{Role: "user", Content: "这是连接测试，请只回复：连接正常。"}}, false)
	if msg != "" {
		fail(w, 502, msg)
		return
	}
	defer res.Body.Close()
	if _, msg := readCompletion(res.Body); msg != "" {
		fail(w, 502, msg)
		return
	}
	reply(w, 200, map[string]any{"status": "连接成功", "model": p.Model, "elapsedMs": time.Since(start).Milliseconds()})
}
func event(w http.ResponseWriter, kind, content string) {
	b, _ := json.Marshal(map[string]string{"type": kind, "text": content})
	fmt.Fprintf(w, "data: %s\n\n", b)
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
}
func (s *service) completeHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		fail(w, 405, "方法不支持")
		return
	}
	var v struct {
		ID       string    `json:"profileId"`
		Messages []message `json:"messages"`
		Stream   bool      `json:"stream"`
		Target   *struct {
			BaseURL string `json:"baseUrl"`
			Model   string `json:"model"`
			Kind    string `json:"kind"`
		} `json:"target"`
	}
	if !decode(w, r, &v) {
		return
	}
	if len(v.Messages) == 0 || len(v.Messages) > 100 {
		fail(w, 400, "消息范围无效")
		return
	}
	for _, m := range v.Messages {
		if (m.Role != "user" && m.Role != "assistant" && m.Role != "system") || strings.TrimSpace(m.Content) == "" {
			fail(w, 400, "消息格式无效")
			return
		}
	}
	p, key, msg := s.target(v.ID)
	if msg != "" {
		fail(w, 400, msg)
		return
	}
	if v.Target == nil || v.Target.BaseURL != p.BaseURL || v.Target.Model != p.Model || v.Target.Kind != p.Kind {
		fail(w, 409, "服务目标已变化，请重新核对发送范围")
		return
	}
	res, msg := s.request(r.Context(), p, key, v.Messages, v.Stream)
	if msg != "" {
		fail(w, 502, msg)
		return
	}
	defer res.Body.Close()
	// Some compatible services ignore stream=true and send a complete JSON reply.
	// Consume that response directly; retrying could bill the same request twice.
	if !v.Stream || strings.HasPrefix(strings.ToLower(res.Header.Get("Content-Type")), "application/json") {
		text, problem := readCompletion(res.Body)
		if text == "" {
			fail(w, 502, problem)
			return
		}
		result := map[string]string{"text": text}
		if problem != "" {
			result["error"] = problem
		}
		reply(w, 200, result)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
	scan := bufio.NewScanner(io.LimitReader(res.Body, 16<<20))
	scan.Buffer(make([]byte, 4096), 2<<20)
	seen, done := false, false
	for scan.Scan() {
		line := strings.TrimSpace(scan.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "[DONE]" {
			done = true
			break
		}
		var c responseChunk
		if json.Unmarshal([]byte(data), &c) != nil {
			event(w, "error", "服务返回无效响应")
			return
		}
		if len(c.Choices) > 0 {
			ch := c.Choices[0]
			if ch.Delta.Content != "" {
				seen = seen || strings.TrimSpace(ch.Delta.Content) != ""
				event(w, "delta", ch.Delta.Content)
			}
		}
		if problem := c.problem(); problem != "" {
			event(w, "error", problem)
			return
		}
	}
	if errors.Is(scan.Err(), context.DeadlineExceeded) {
		event(w, "error", connectionError(scan.Err()))
		return
	}
	if scan.Err() != nil || !done {
		event(w, "error", "连接中断，未收到完整输出")
		return
	}
	if !seen {
		event(w, "error", "服务返回空白响应")
		return
	}
	event(w, "done", "")
}
