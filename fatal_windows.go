//go:build windows

package main

import (
	"syscall"
	"unsafe"
)

func showFatal(message string) {
	text,err := syscall.UTF16PtrFromString(message)
	if err != nil { return }
	title,err := syscall.UTF16PtrFromString("扉页 · 启动失败")
	if err != nil { return }
	proc := syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW")
	_,_,_ = proc.Call(0,uintptr(unsafe.Pointer(text)),uintptr(unsafe.Pointer(title)),0x10)
}
