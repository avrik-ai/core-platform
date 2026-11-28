//go:build !unix

package authz

import "os"

const openNoFollow = 0

// Without flock, each process still writes its own file; abandoned files from exited processes are adopted only on
// unix systems.
func lockFile(_ *os.File, wait bool) error {
	if !wait {
		return os.ErrPermission
	}
	return nil
}

func unlockFile(_ *os.File) error { return nil }

func ownSpoolFile(*os.File) bool { return false }

func temporaryFilesystem(string) bool { return false }
