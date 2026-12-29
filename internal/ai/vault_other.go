//go:build !windows

package ai

import "errors"

// Never fall back to plaintext on systems without the Windows vault.
type systemVault struct{}

func (systemVault) put(string, string) error {
	return errors.New("system credential store unavailable")
}
func (systemVault) get(string) (string, error) {
	return "", errors.New("system credential store unavailable")
}
func (systemVault) remove(string) error { return errors.New("system credential store unavailable") }
