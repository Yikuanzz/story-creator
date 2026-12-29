package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWriteExportUTF8(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "正文.md")
	if err := writeExport(path, []byte("# 第一章\n\n你好，世界。\n")); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil || string(data) != "# 第一章\n\n你好，世界。\n" {
		t.Fatalf("%q %v", data, err)
	}
	if err = writeExport(path, []byte("替换正文")); err != nil {
		t.Fatal(err)
	}
	data, err = os.ReadFile(path)
	if err != nil || string(data) != "替换正文" {
		t.Fatalf("%q %v", data, err)
	}
	if err = writeExport(filepath.Join(path, "不存在.txt"), []byte("不可写")); err == nil {
		t.Fatal("expected invalid destination")
	}
	data, err = os.ReadFile(path)
	if err != nil || string(data) != "替换正文" {
		t.Fatalf("original modified: %q %v", data, err)
	}
}
