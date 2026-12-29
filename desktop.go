package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"
	"story-creator/internal/localapi"
)

var desktopWindow atomic.Pointer[mygo.Window]

func runDesktop(origin, data string, smoke bool) error {
	// MyGo passes a path derived from LOCALAPPDATA to WebView2. Some elevated
	// hosts ignore WebView2's environment overrides, so also scope MyGo's
	// process-local base directory to the selected workspace.
	hostData := filepath.Join(data, "WebViewHost")
	profile := filepath.Join(hostData, "Feiye", "WebView2")
	oldLocal, hadLocal := os.LookupEnv("LOCALAPPDATA")
	oldProfile, hadProfile := os.LookupEnv("WEBVIEW2_USER_DATA_FOLDER")
	var restored sync.Once
	restoreEnvironment := func() {
		restored.Do(func() {
			if hadLocal {
				_ = os.Setenv("LOCALAPPDATA", oldLocal)
			} else {
				_ = os.Unsetenv("LOCALAPPDATA")
			}
			if hadProfile {
				_ = os.Setenv("WEBVIEW2_USER_DATA_FOLDER", oldProfile)
			} else {
				_ = os.Unsetenv("WEBVIEW2_USER_DATA_FOLDER")
			}
		})
	}
	defer restoreEnvironment()
	if err := os.Setenv("LOCALAPPDATA", hostData); err != nil {
		return err
	}
	if err := os.Setenv("WEBVIEW2_USER_DATA_FOLDER", profile); err != nil {
		return fmt.Errorf("设置桌面资料目录：%w", err)
	}
	mygo.App.SetName("Feiye")
	var smokeResult = make(chan error, 1)
	mygo.App.WhenReady(func() {
		win := mygo.NewWindow(mygo.WindowOptions{
			Title: "扉页 · 故事工作台", URL: origin + "/",
			Width: 1440, Height: 900, MinWidth: 800, MinHeight: 560, Hidden: smoke,
		})
		_ = win.SetIcon(appIcon)
		desktopWindow.Store(win)
		// The WebView environment now exists. Restore process environment before
		// the user opens file dialogs or accesses Windows credentials.
		win.Page().OnDidFinishLoad(restoreEnvironment)
		win.Page().OnDidFailLoad(func(*mygo.LoadError) { restoreEnvironment() })
		if smoke {
			var finished atomic.Bool
			finish := func(err error) {
				if !finished.CompareAndSwap(false, true) {
					return
				}
				smokeResult <- err
				win.Destroy()
				mygo.App.Quit()
			}
			win.Page().OnDidFinishLoad(func() {
				go func() {
					ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
					defer cancel()
					v, err := win.Page().EvalContext(ctx, `fetch("/api/config").then(r => r.json()).then(c => c.desktop === true && document.readyState === "complete")`)
					if ok, _ := v.(bool); err == nil && ok {
						finish(nil)
					} else {
						finish(fmt.Errorf("桌面页面检查失败：%v", err))
					}
				}()
			})
			win.Page().OnDidFailLoad(func(e *mygo.LoadError) { go finish(fmt.Errorf("桌面页面加载失败：%v", e)) })
			go func() {
				time.Sleep(30 * time.Second)
				if !finished.Load() {
					finish(fmt.Errorf("桌面启动超时"))
				}
			}()
			return
		}
		var closing atomic.Bool
		win.Page().OnWillNavigate(func(e *mygo.NavigateEvent) {
			if !strings.HasPrefix(e.URL, origin+"/") {
				e.PreventDefault()
			}
		})
		win.OnClose(func(e *mygo.CloseEvent) {
			e.PreventDefault()
			if !closing.CompareAndSwap(false, true) {
				return
			}
			go func() {
				defer closing.Store(false)
				ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
				defer cancel()
				result, err := win.Page().EvalContext(ctx, `typeof window.workbenchFlush === "function" ? window.workbenchFlush() : false`)
				if ok, _ := result.(bool); err == nil && ok {
					win.Destroy()
					return
				}
				res, dialogErr := mygo.Dialog.Message(mygo.MessageOptions{
					Parent: win, Type: mygo.MessageWarning, Title: "保存尚未完成",
					Message: "当前修改尚未确认保存。请返回工作台重试或另存文本。",
					Buttons: []string{"返回工作台", "放弃未保存的修改并关闭"}, DefaultButton: 0, CancelButton: 0,
				})
				if dialogErr == nil && res.Button == 1 {
					win.Destroy()
				}
			}()
		})
	})
	if err := mygo.App.Run(); err != nil {
		return err
	}
	if smoke {
		select {
		case err := <-smokeResult:
			if err == nil {
				fmt.Println("MyGo desktop smoke: OK")
			}
			return err
		default:
			return fmt.Errorf("桌面窗口未完成检查")
		}
	}
	return nil
}

func exportDesktop(request localapi.ExportRequest) (bool, error) {
	name := filepath.Base(strings.ReplaceAll(request.Filename, `\`, "/"))
	name = strings.Map(func(r rune) rune {
		if r < 32 || strings.ContainsRune(`<>:"/\|?*`, r) {
			return '_'
		}
		return r
	}, name)
	if name == "" || name == "." {
		name = "正文"
	}
	if !strings.EqualFold(filepath.Ext(name), "."+request.Format) {
		name += "." + request.Format
	}
	path, err := mygo.Dialog.Save(mygo.SaveDialogOptions{
		Parent: desktopWindow.Load(), Title: "导出正文", DefaultPath: name,
		Filters: []mygo.FileFilter{{Name: "正文文件", Extensions: []string{request.Format}}},
	})
	if err != nil || path == "" {
		return false, err
	}
	if err = writeExport(path, []byte(request.Content)); err != nil {
		return false, err
	}
	return true, nil
}

// Write to the destination directory first so a failed write cannot truncate an existing file.
func writeExport(path string, content []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".feiye-export-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	defer os.Remove(tmp)
	if _, err = f.Write(content); err != nil {
		f.Close()
		return err
	}
	if err = f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err = f.Close(); err != nil {
		return err
	}
	if err = os.Rename(tmp, path); err != nil {
		return fmt.Errorf("保存导出文件：%w", err)
	}
	return nil
}
