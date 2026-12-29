//go:build windows

package ai

import (
	"errors"
	"runtime"
	"syscall"
	"unsafe"
)

// Native generic credentials belong to the current Windows user.
type systemVault struct{}
type credential struct {
	Flags          uint32
	Type           uint32
	TargetName     *uint16
	Comment        *uint16
	LastWritten    syscall.Filetime
	BlobSize       uint32
	Blob           *byte
	Persist        uint32
	AttributeCount uint32
	Attributes     uintptr
	TargetAlias    *uint16
	UserName       *uint16
}

var advapi = syscall.NewLazyDLL("advapi32.dll")
var credWrite = advapi.NewProc("CredWriteW")
var credRead = advapi.NewProc("CredReadW")
var credDelete = advapi.NewProc("CredDeleteW")
var credFree = advapi.NewProc("CredFree")

func targetName(id string) (*uint16, error) { return syscall.UTF16PtrFromString("Feiye/AI/" + id) }
func (systemVault) put(id, key string) error {
	target, e := targetName(id)
	if e != nil {
		return e
	}
	b := []byte(key)
	if len(b) == 0 {
		return errors.New("empty credential")
	}
	c := credential{Type: 1, TargetName: target, BlobSize: uint32(len(b)), Blob: &b[0], Persist: 2}
	r, _, _ := credWrite.Call(uintptr(unsafe.Pointer(&c)), 0)
	runtime.KeepAlive(b)
	runtime.KeepAlive(target)
	if r == 0 {
		return errors.New("credential write failed")
	}
	return nil
}
func (systemVault) get(id string) (string, error) {
	target, e := targetName(id)
	if e != nil {
		return "", e
	}
	var ptr *credential
	r, _, _ := credRead.Call(uintptr(unsafe.Pointer(target)), 1, 0, uintptr(unsafe.Pointer(&ptr)))
	runtime.KeepAlive(target)
	if r == 0 || ptr == nil {
		return "", errors.New("credential read failed")
	}
	defer credFree.Call(uintptr(unsafe.Pointer(ptr)))
	if ptr.BlobSize == 0 || ptr.Blob == nil {
		return "", errors.New("empty credential")
	}
	return string(unsafe.Slice(ptr.Blob, ptr.BlobSize)), nil
}
func (systemVault) remove(id string) error {
	target, e := targetName(id)
	if e != nil {
		return e
	}
	r, _, _ := credDelete.Call(uintptr(unsafe.Pointer(target)), 1, 0)
	runtime.KeepAlive(target)
	if r == 0 {
		return errors.New("credential delete failed")
	}
	return nil
}
