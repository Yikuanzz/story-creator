// A loopback-only, deterministic Chat Completions fixture for manual UI tests.
// It must only be used with synthetic text. No external connections are made.
package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"
)

var mu sync.Mutex
var received []map[string]any

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("/inspect", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(received)
	})
	mux.HandleFunc("/reset", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" {
			w.WriteHeader(405)
			return
		}
		mu.Lock()
		received = nil
		mu.Unlock()
		fmt.Fprint(w, "ok")
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || !(r.URL.Path == "/local/v1/chat/completions" || r.URL.Path == "/remote/v1/chat/completions") {
			http.NotFound(w, r)
			return
		}
		var p struct {
			Model    string `json:"model"`
			Messages []struct {
				Content string `json:"content"`
			} `json:"messages"`
			Stream bool `json:"stream"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&p) != nil {
			w.WriteHeader(400)
			return
		}
		mu.Lock()
		received = append(received, map[string]any{"path": r.URL.Path, "model": p.Model, "messages": p.Messages, "stream": p.Stream})
		mu.Unlock()
		if p.Model == "fixture-auth-error" {
			w.WriteHeader(401)
			fmt.Fprint(w, "sensitive fixture error")
			return
		}
		if p.Model == "fixture-model-error" {
			w.WriteHeader(404)
			return
		}
		if p.Model == "fixture-timeout" {
			<-r.Context().Done()
			return
		}
		if p.Model == "fixture-empty" {
			fmt.Fprint(w, `{"choices":[{"message":{"content":""}}]}`)
			return
		}
		text := "她把信压在杯子下面，转身去关火。"
		content := ""
		if len(p.Messages) > 0 {
			content = p.Messages[0].Content
		}
		if strings.HasPrefix(content, "【整理要求】") {
			quote := ""
			if i := strings.Index(content, "【原文】\n"); i >= 0 {
				quote = strings.TrimPrefix(content[i:], "【原文】\n")
				if n := strings.IndexAny(quote, "。！？\n"); n >= 0 {
					quote = quote[:n+1]
				}
			}
			annotations := []map[string]string{}
			if quote != "" {
				annotations = append(annotations, map[string]string{"type": "情节", "quote": quote, "text": "此处出现一个动作，可核对发生顺序。"})
			}
			textBytes, _ := json.Marshal(map[string]any{"annotations": annotations, "cuts": []any{}})
			text = string(textBytes)
		} else if strings.HasPrefix(content, "【对稿要求】") {
			data, _ := json.Marshal(map[string]any{"change": "动作替换了直接描述。", "tradeoff": "日常感增强，异常感减弱。", "hypothesis": "可能想延迟揭晓，仍需作者确认。", "question": "角色此刻看见线索了吗？", "suggestions": []map[string]string{{"text": "少写手抖"}, {"text": "先核对角色是否看见线索"}}})
			text = string(data)
		} else if strings.Contains(content, "这是连接测试") {
			text = "连接正常。"
		}
		if !p.Stream {
			json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": text}}}})
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		f, _ := w.(http.Flusher)
		runes := []rune(text)
		for len(runes) > 0 {
			n := 12
			if len(runes) < n {
				n = len(runes)
			}
			b, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"delta": map[string]string{"content": string(runes[:n])}}}})
			fmt.Fprintf(w, "data: %s\n\n", b)
			if f != nil {
				f.Flush()
			}
			runes = runes[n:]
			time.Sleep(20 * time.Millisecond)
		}
		if p.Model != "fixture-disconnect" {
			fmt.Fprint(w, "data: [DONE]\n\n")
		}
	})
	if err := http.ListenAndServe("127.0.0.1:18743", mux); err != nil {
		panic(err)
	}
}
