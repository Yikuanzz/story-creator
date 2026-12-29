package main

import (
	"embed"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"story-creator/internal/ai"
	"story-creator/internal/localapi"
	"story-creator/internal/store"
)

//go:embed web/index.html web/app.js web/store.js web/model.js web/icons.js web/ai.js web/dialog.js web/profile.js web/style.css web/ai.css web/empty-crane.png web/bird.svg web/ai-core.mjs web/app-icon.png
var bundledWeb embed.FS

//go:embed web/app-icon.png
var appIcon []byte

func defaultDataDir() string {
	if p := os.Getenv("LOCALAPPDATA"); p != "" {
		return filepath.Join(p, "Feiye", "Workspace")
	}
	p, err := os.UserConfigDir()
	if err != nil {
		return filepath.Join(".", "FeiyeData")
	}
	return filepath.Join(p, "Feiye", "Workspace")
}

func main() {
	browser := flag.Bool("browser", false, "只运行本地服务，不打开桌面窗口")
	smoke := flag.Bool("smoke-desktop", false, "使用隐藏 MyGo 窗口验证桌面启动后退出")
	dev := flag.Bool("dev", false, "直接读取工作目录中的 web 文件")
	data := flag.String("data", defaultDataDir(), "本地数据目录")
	listen := flag.String("listen", "127.0.0.1:18740", "仅允许回环地址的监听地址")
	flag.Parse()
	if *browser && *smoke {
		log.Fatal("-browser 与 -smoke-desktop 不能同时使用")
	}
	if *smoke {
		explicit := map[string]bool{}
		flag.Visit(func(f *flag.Flag) { explicit[f.Name] = true })
		if !explicit["data"] {
			log.Fatal("-smoke-desktop 必须指定隔离的 -data 目录")
		}
		if !explicit["listen"] {
			*listen = "127.0.0.1:0"
		}
	}
	if err := run(*browser, *dev, *smoke, *data, *listen); err != nil {
		log.Print(err)
		if !*browser && !*smoke {
			showFatal(err.Error())
		}
		os.Exit(1)
	}
}

func run(browser, dev, smoke bool, data, addr string) error {
	host, _, err := net.SplitHostPort(addr)
	if err != nil || host != "127.0.0.1" {
		return fmt.Errorf("监听地址必须为 127.0.0.1:端口")
	}
	data, err = filepath.Abs(data)
	if err != nil {
		return err
	}
	s, err := store.Open(data)
	if err != nil {
		return fmt.Errorf("打开本地作品库失败：%w", err)
	}
	defer s.Close()
	ln, err := net.Listen("tcp4", addr)
	if err != nil {
		return err
	}
	defer ln.Close()
	host = ln.Addr().String()
	mux := http.NewServeMux()
	var export localapi.ExportFunc
	if !browser {
		export = exportDesktop
	}
	localapi.Register(mux, s, export)
	if err = ai.Register(mux, data); err != nil {
		return fmt.Errorf("初始化模型配置失败：%w", err)
	}
	var assets fs.FS
	if dev {
		assets = os.DirFS("web")
	} else {
		assets, err = fs.Sub(bundledWeb, "web")
		if err != nil {
			return err
		}
	}
	// Windows MIME registry entries differ between machines. ES modules need a JavaScript MIME type.
	if err = mime.AddExtensionType(".mjs", "text/javascript; charset=utf-8"); err != nil {
		return err
	}
	if err = mime.AddExtensionType(".js", "text/javascript; charset=utf-8"); err != nil {
		return err
	}
	mux.Handle("/", http.FileServer(http.FS(assets)))
	server := &http.Server{
		Handler:           localapi.Guard(host, mux),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	go func() {
		if e := server.Serve(ln); e != nil && e != http.ErrServerClosed {
			log.Printf("本地服务停止：%v", e)
		}
	}()
	defer server.Close()
	log.Printf("扉页本地地址 http://%s ，数据目录 %s", host, data)
	if browser {
		stop := make(chan os.Signal, 1)
		signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
		defer signal.Stop(stop)
		<-stop
		return nil
	}
	return runDesktop("http://"+host, data, smoke)
}
