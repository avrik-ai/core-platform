//go:build unix

package authz

import (
	"os"
	"syscall"
)

// lockFile takes an exclusive lock on a spool file. With wait false it fails at once when another process holds it.
func lockFile(file *os.File, wait bool) error {
	how := syscall.LOCK_EX
	if !wait {
		how |= syscall.LOCK_NB
	}
	return syscall.Flock(int(file.Fd()), how)
}

func unlockFile(file *os.File) error {
	return syscall.Flock(int(file.Fd()), syscall.LOCK_UN)
}

// temporaryFilesystem reports a tmpfs spool directory, whose records disappear with the machine (Linux only).
func temporaryFilesystem(dir string) bool {
	var stat syscall.Statfs_t
	if syscall.Statfs(dir, &stat) != nil {
		return false
	}
	return int64(stat.Type) == 0x01021994
}
